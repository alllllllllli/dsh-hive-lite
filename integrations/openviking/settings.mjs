import { randomBytes } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { chmod, mkdir, open, readFile, rename, lstat, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';

const execFile = promisify(execFileCallback);
const configPath = resolve(process.env.HIVE_OPENVIKING_CONFIG || './data/openviking.json');
const maxResponseBytes = 1024 * 1024;
let saveQueue = Promise.resolve();
let storedConfig;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateApiKey(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[^\x21-\x7e]/.test(value)) {
    throw Object.assign(new Error('apiKey must be a string of at most 4096 visible ASCII characters'), { status: 400 });
  }
  return value;
}

export function normalizeOpenVikingUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) {
    throw Object.assign(new Error('url must be a string no longer than 2048 characters'), { status: 400 });
  }

  const input = value.trim();
  if (!input) return '';
  if (input.includes('?') || input.includes('#')) {
    throw Object.assign(new Error('url must not contain a query or fragment'), { status: 400 });
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw Object.assign(new Error('url must be an absolute HTTP or HTTPS URL'), { status: 400 });
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw Object.assign(new Error('url must be an HTTP or HTTPS URL without credentials'), { status: 400 });
  }

  return parsed.toString().replace(/\/+$/, '');
}

async function protectConfigFile(path) {
  if (process.platform !== 'win32') return chmod(path, 0o600);
  const script = `
$ErrorActionPreference = 'Stop'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = Get-Acl -LiteralPath $env:HIVE_OV_ACL_TARGET
$entries = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
if ($acl.AreAccessRulesProtected -and $entries.Count -eq 1 -and $entries[0].IdentityReference.Value -eq $identity.Value -and $entries[0].AccessControlType -eq 'Allow' -and $entries[0].FileSystemRights -eq 'FullControl') { exit 0 }
$acl.SetAccessRuleProtection($true, $false)
foreach ($entry in @($acl.Access)) { [void]$acl.RemoveAccessRuleSpecific($entry) }
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $env:HIVE_OV_ACL_TARGET -AclObject $acl
`;
  await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true, timeout: 10_000, env: { ...process.env, HIVE_OV_ACL_TARGET: path },
  });
}

async function prepareConfigDirectory() {
  const directory = dirname(configPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
}

async function loadStoredConfig() {
  try {
    const info = await lstat(configPath);
    if (!info.isFile() || info.size > 65536) throw new Error('Invalid config file');
    await protectConfigFile(configPath);
    const stored = JSON.parse(await readFile(configPath, 'utf8'));
    if (!isObject(stored)) throw new Error('Invalid config');
    return {
      url: normalizeOpenVikingUrl(typeof stored.url === 'string' ? stored.url : ''),
      apiKey: validateApiKey(stored.apiKey ?? ''),
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { url: '', apiKey: '' };
    throw new Error('OpenViking configuration is unreadable');
  }
}

function readStoredConfig() {
  if (!storedConfig) storedConfig = loadStoredConfig().catch(error => { storedConfig = undefined; throw error; });
  return storedConfig;
}

export async function getOpenVikingSettings() {
  const { url, apiKey } = await readStoredConfig();
  return { url, hasApiKey: Boolean(apiKey) };
}

async function replaceConfigAtomically(contents) {
  await prepareConfigDirectory();
  const directory = dirname(configPath);
  const suffix = randomBytes(8).toString('hex');
  const temporaryPath = resolve(directory, `.openviking-${process.pid}-${suffix}.tmp`);
  const handle = await open(temporaryPath, 'wx', 0o600);
  try {
    await protectConfigFile(temporaryPath);
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await handle.close();
    await rename(temporaryPath, configPath);
    if (process.platform !== 'win32') {
      const directoryHandle = await open(directory, 'r');
      try { await directoryHandle.sync(); }
      finally { await directoryHandle.close(); }
    }
  } finally {
    await handle.close().catch(() => {});
    await unlink(temporaryPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export function saveOpenVikingSettings(body = {}) {
  if (!isObject(body)) {
    throw Object.assign(new Error('request body must be an object'), { status: 400 });
  }
  const { url, apiKey } = body;
  const operation = saveQueue.then(async () => {
    if (!url || typeof url !== 'string') {
      throw Object.assign(new Error('url is required'), { status: 400 });
    }
    const normalizedUrl = normalizeOpenVikingUrl(url);
    if (!normalizedUrl) throw Object.assign(new Error('url is required'), { status: 400 });
    const current = await readStoredConfig();
    let nextApiKey = current.apiKey;
    if (Object.hasOwn(body, 'apiKey')) nextApiKey = validateApiKey(apiKey);
    await replaceConfigAtomically(`${JSON.stringify({ url: normalizedUrl, apiKey: nextApiKey }, null, 2)}\n`);
    storedConfig = Promise.resolve({ url: normalizedUrl, apiKey: nextApiKey });
    return { url: normalizedUrl, hasApiKey: Boolean(nextApiKey) };
  });
  saveQueue = operation.catch(() => {});
  return operation;
}

async function readLimitedBody(response) {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxResponseBytes) {
    await response.body?.cancel();
    throw new Error('OpenViking response exceeded 1 MiB');
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('OpenViking response exceeded 1 MiB');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readMcpMessage(response, requestId) {
  const mediaType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  let message;
  try {
    if (mediaType === 'application/json') message = JSON.parse(await readLimitedBody(response));
    else if (mediaType === 'text/event-stream') message = await readSseMessage(response, requestId);
    else throw new Error('unsupported content type');
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw error;
    await response.body?.cancel().catch(() => {});
    throw new Error('OpenViking returned an invalid MCP response');
  }
  if (message?.jsonrpc !== '2.0' || message.id !== requestId || Object.hasOwn(message, 'error') || !isObject(message.result)) {
    throw new Error('OpenViking returned an invalid MCP response');
  }
  return message.result;
}

async function readSseMessage(response, requestId) {
  if (!response.body || Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel();
    throw new Error('OpenViking response exceeded its limit');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '', size = 0;
  let dataLines = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      size += value?.byteLength || 0;
      if (size > maxResponseBytes) throw new Error('OpenViking response exceeded its limit');
      pending += decoder.decode(value, { stream: !done });
      while (true) {
        const newline = pending.search(/[\r\n]/);
        if (newline < 0 || (!done && pending[newline] === '\r' && newline === pending.length - 1)) break;
        const line = pending.slice(0, newline);
        const delimiterLength = pending.slice(newline, newline + 2) === '\r\n' ? 2 : 1;
        pending = pending.slice(newline + delimiterLength);
        if (line === '') {
          if (!dataLines.length) continue;
          const message = JSON.parse(dataLines.join('\n'));
          dataLines = [];
          if (message?.id === requestId) return message;
        } else if (line === 'data' || line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      }
      if (done) throw new Error('OpenViking SSE ended without a matching response');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function redact(value, apiKey) {
  return apiKey ? value.split(apiKey).join('[redacted]') : value;
}

async function postMcp(url, apiKey, body, options = {}) {
  const headers = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  if (options.sessionId) headers['mcp-session-id'] = options.sessionId;
  if (options.protocolVersion) headers['mcp-protocol-version'] = options.protocolVersion;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: options.signal,
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new Error('OpenViking redirected the MCP request');
  }
  return response;
}

export async function testOpenVikingConnection(body = {}) {
  if (!isObject(body)) {
    throw Object.assign(new Error('request body must be an object'), { status: 400 });
  }
  const stored = await readStoredConfig();
  const url = Object.hasOwn(body, 'url') ? normalizeOpenVikingUrl(body.url) : stored.url;
  if (!url) throw Object.assign(new Error('url is required'), { status: 400 });
  const endpoint = url.endsWith('/mcp') ? url : `${url}/mcp`;
  const effectiveKey = Object.hasOwn(body, 'apiKey') ? validateApiKey(body.apiKey) : stored.apiKey;

  const signal = AbortSignal.timeout(10_000);
  try {
    const initializeResponse = await postMcp(endpoint, effectiveKey, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'dsh-hive-lite', version: '0.1.0' },
      },
    }, { signal });
    if (initializeResponse.status !== 200) {
      await initializeResponse.body?.cancel();
      throw new Error(`OpenViking returned HTTP ${initializeResponse.status}`);
    }
    const initialized = await readMcpMessage(initializeResponse, 1);
    if (!['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(initialized.protocolVersion)) throw new Error('OpenViking returned an invalid MCP response');
    let sessionId = initializeResponse.headers.get('mcp-session-id') || '';
    const protocolVersion = initialized.protocolVersion;

    const notificationResponse = await postMcp(endpoint, effectiveKey, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }, { signal, sessionId, protocolVersion });
    if (notificationResponse.status !== 200 && notificationResponse.status !== 202) {
      await notificationResponse.body?.cancel();
      if (notificationResponse.status >= 300 && notificationResponse.status < 400) {
        throw new Error('OpenViking redirected the MCP request');
      }
      throw new Error(`OpenViking returned HTTP ${notificationResponse.status}`);
    }
    sessionId = notificationResponse.headers.get('mcp-session-id') || sessionId;
    await notificationResponse.body?.cancel();

    const toolsResponse = await postMcp(endpoint, effectiveKey, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    }, { signal, sessionId, protocolVersion });
    if (toolsResponse.status !== 200) {
      await toolsResponse.body?.cancel();
      if (toolsResponse.status >= 300 && toolsResponse.status < 400) {
        throw new Error('OpenViking redirected the MCP request');
      }
      throw new Error(`OpenViking returned HTTP ${toolsResponse.status}`);
    }
    const listed = await readMcpMessage(toolsResponse, 2);
    if (!Array.isArray(listed.tools) || listed.tools.some(tool => !tool || typeof tool.name !== 'string')) {
      throw new Error('OpenViking returned an invalid MCP tool list');
    }
    const tools = listed.tools.map(tool => ({
      name: redact(tool.name, effectiveKey),
      ...(typeof tool.description === 'string' ? { description: redact(tool.description, effectiveKey) } : {}),
    }));
    return { ok: true, toolCount: tools.length, tools };
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw Object.assign(new Error('OpenViking request timed out after 10 seconds'), { status: 504 });
    }
    if (error.status) throw error;
    throw Object.assign(new Error(error.message.startsWith('OpenViking ') ? error.message : 'Unable to complete the OpenViking MCP check'), { status: 502 });
  }
}
