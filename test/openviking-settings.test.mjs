import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const adminKey = 'test-admin-key-with-at-least-24-characters';
const execFile = promisify(execFileCallback);
const settingsPath = '/v1/integrations/openviking';

async function unusedPort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, '127.0.0.1', resolve).once('error', reject));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

async function request(base, path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.json() };
}

async function startHive(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'hive-openviking-'));
  const port = await unusedPort();
  const dbPath = join(directory, 'hive.json');
  const configPath = join(directory, 'openviking.json');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      HIVE_ADMIN_KEY: adminKey,
      HIVE_DB: dbPath,
      HIVE_OPENVIKING_CONFIG: configPath,
      ...options,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdout.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    if (child.exitCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        child.kill();
      });
    }
    await rm(directory, { recursive: true, force: true });
  });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Hive exited during startup: ${stderr}`);
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return { base, configPath: options.HIVE_OPENVIKING_CONFIG || configPath, child, logs: () => stderr };
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Hive did not start: ${stderr}`);
}

async function startMcp(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw);
}

function json(res, value, headers = {}) {
  res.writeHead(200, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
}

test('GET returns only the normalized URL and API-key presence', { timeout: 3000 }, async t => {
  const { base } = await startHive(t);
  assert.deepEqual(await request(base, '/v1/integrations/openviking', { token: adminKey }), {
    status: 200,
    body: { url: '', hasApiKey: false },
  });
});

test('PUT normalizes URLs, persists the secret privately, and supports key retention and clearing', { timeout: 15000 }, async t => {
  const { base, configPath } = await startHive(t);
  assert.deepEqual(await request(base, '/v1/integrations/openviking', {
    method: 'PUT', token: adminKey, body: { url: 'http://127.0.0.1:1933/', apiKey: 'stored-secret' },
  }), { status: 200, body: { url: 'http://127.0.0.1:1933', hasApiKey: true } });
  assert.deepEqual(await request(base, '/v1/integrations/openviking', {
    method: 'PUT', token: adminKey, body: { url: 'https://example.test/mcp' },
  }), { status: 200, body: { url: 'https://example.test/mcp', hasApiKey: true } });
  assert.equal(JSON.parse(await readFile(configPath, 'utf8')).apiKey, 'stored-secret');
  assert.equal((await request(base, settingsPath, {
    method: 'PUT', token: adminKey, body: { url: 'https://example.test', apiKey: null },
  })).status, 400);
  assert.deepEqual(await request(base, '/v1/integrations/openviking', {
    method: 'PUT', token: adminKey, body: { url: 'https://example.test', apiKey: '' },
  }), { status: 200, body: { url: 'https://example.test', hasApiKey: false } });
  const stored = await readFile(configPath, 'utf8');
  assert.deepEqual(JSON.parse(stored), { url: 'https://example.test', apiKey: '' });
  assert.ok(!JSON.stringify((await request(base, '/v1/integrations/openviking', { token: adminKey })).body).includes('stored-secret'));
  if (process.platform === 'win32') {
    const { stdout } = await execFile('icacls.exe', [configPath], { windowsHide: true });
    assert.match(stdout, /\(F\)/);
    assert.doesNotMatch(stdout, /\(I\)/);
    assert.doesNotMatch(stdout, /(?:Everyone|BUILTIN\\Users):.*\(F\)/i);
  } else {
    assert.equal((await stat(configPath)).mode & 0o777, 0o600);
  }
});

test('invalid PUT inputs return 400 and leave the saved configuration intact', { timeout: 15000 }, async t => {
  const { base, configPath } = await startHive(t);
  await request(base, '/v1/integrations/openviking', {
    method: 'PUT', token: adminKey, body: { url: 'https://valid.test', apiKey: 'keep-this' },
  });
  for (const body of [{}, { url: '   ' }, { url: 'file:///tmp/config' }, { url: 'https://user:pass@example.test' }, { url: 'https://x.test?q=1' }, { url: 'https://x.test', apiKey: 42 }, { url: 'https://x.test', apiKey: null }, { url: 'https://x.test', apiKey: 'bad\nkey' }]) {
    const result = await request(base, '/v1/integrations/openviking', { method: 'PUT', token: adminKey, body });
    assert.equal(result.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), { url: 'https://valid.test', apiKey: 'keep-this' });
  const invalidJson = await fetch(`${base}/v1/integrations/openviking`, {
    method: 'PUT', headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' }, body: '{', signal: AbortSignal.timeout(1500),
  });
  assert.equal(invalidJson.status, 400);
});

test('GET, PUT, and test routes distinguish unauthenticated callers from enrolled devices', { timeout: 3000 }, async t => {
  const { base } = await startHive(t);
  const code = await request(base, '/v1/pairing-codes', { method: 'POST', token: adminKey });
  const enrolled = await request(base, '/v1/devices/enroll', {
    method: 'POST', body: { code: code.body.code, name: 'test device' },
  });
  for (const [method, path, body] of [
    ['GET', '/v1/integrations/openviking'],
    ['PUT', '/v1/integrations/openviking', { url: 'https://example.test' }],
    ['POST', '/v1/integrations/openviking/test', { url: 'https://example.test' }],
  ]) {
    assert.equal((await request(base, path, { method, body })).status, 401, `${method} anonymous`);
    assert.equal((await request(base, path, { method, body, token: enrolled.body.credential })).status, 403, `${method} device`);
    assert.equal((await request(base, path, { method, body, token: 'wrong-bearer-token' })).status, 401, `${method} wrong bearer`);
  }
});

test('Hive health, enrollment, and task dispatch remain available', { timeout: 3000 }, async t => {
  const { base } = await startHive(t);
  assert.deepEqual(await request(base, '/healthz'), { status: 200, body: { ok: true, protocol: 'dsh-hive-lite/1' } });
  const code = await request(base, '/v1/pairing-codes', { method: 'POST', token: adminKey });
  const enrolled = await request(base, '/v1/devices/enroll', { method: 'POST', body: { code: code.body.code, name: 'task device' } });
  assert.equal(enrolled.status, 201);
  const created = await request(base, '/v1/tasks', { method: 'POST', token: adminKey, body: { deviceId: enrolled.body.id, prompt: 'check dispatch' } });
  assert.equal(created.status, 201);
  assert.deepEqual(await request(base, '/v1/tasks/next', { token: enrolled.body.credential }), {
    status: 200, body: { task: { id: created.body.task.id, prompt: 'check dispatch' } },
  });
  assert.equal((await request(base, `/v1/tasks/${created.body.task.id}/result`, {
    method: 'POST', token: enrolled.body.credential, body: { result: 'completed' },
  })).status, 200);
  assert.equal((await request(base, `/v1/tasks/${created.body.task.id}`, { token: adminKey })).body.task.state, 'done');
});

test('test POST performs initialize, initialized notification, and tools/list with session headers', { timeout: 3000 }, async t => {
  const apiKey = 'ov-private-test-key';
  const seen = [];
  const ov = await startMcp(t, async (req, res) => {
    const message = await readJson(req);
    seen.push({ message, authorization: req.headers.authorization, session: req.headers['mcp-session-id'], protocol: req.headers['mcp-protocol-version'] });
    if (message.method === 'initialize') return json(res, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'test', version: '1' } } }, { 'mcp-session-id': 'session-123' });
    if (message.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    return json(res, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'search', description: 'Search memories' }, { name: 'private-' + apiKey, description: 'mentions ' + apiKey }] } });
  });
  const { base } = await startHive(t);
  const result = await request(base, '/v1/integrations/openviking/test', {
    method: 'POST', token: adminKey, body: { url: ov, apiKey },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, toolCount: 2, tools: [{ name: 'search', description: 'Search memories' }, { name: 'private-[redacted]', description: 'mentions [redacted]' }] });
  assert.deepEqual(seen.map(item => item.message.method), ['initialize', 'notifications/initialized', 'tools/list']);
  assert.ok(seen.every(item => item.authorization === `Bearer ${apiKey}`));
  assert.equal(seen[0].message.params.protocolVersion, '2024-11-05');
  assert.equal(seen[0].message.params.clientInfo.name, 'dsh-hive-lite');
  assert.equal(seen[1].session, 'session-123');
  assert.equal(seen[1].protocol, '2024-11-05');
  assert.equal(seen[2].session, 'session-123');
  assert.equal(seen[2].protocol, '2024-11-05');
});

test('test POST accepts CRLF SSE JSON-RPC responses and filters by request id', { timeout: 3000 }, async t => {
  const ov = await startMcp(t, async (req, res) => {
    const message = await readJson(req);
    const result = message.method === 'initialize'
      ? { protocolVersion: '2024-11-05' }
      : { tools: [{ name: 'memory-search', description: 'Find context' }] };
    const response = { jsonrpc: '2.0', id: message.id, result };
    const irrelevant = { jsonrpc: '2.0', id: 999, result: {} };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (message.method === 'notifications/initialized') return res.end('event: ready\r\ndata: {"jsonrpc":"2.0","method":"notice"}\r\n\r\n');
    res.end(`id: ignored\r\ndata: ${JSON.stringify(irrelevant)}\r\n\r\ndata: ${JSON.stringify(response)}\r\n\r\n`);
  });
  const { base } = await startHive(t);
  const result = await request(base, '/v1/integrations/openviking/test', {
    method: 'POST', token: adminKey, body: { url: ov },
  });
  assert.deepEqual(result.body, { ok: true, toolCount: 1, tools: [{ name: 'memory-search', description: 'Find context' }] });
});

test('test POST defaults to stored settings, preserves omitted keys, and supports explicit keyless probes', { timeout: 15000 }, async t => {
  const received = [];
  const ov = await startMcp(t, async (req, res) => {
    received.push(req.headers.authorization);
    const message = await readJson(req);
    const result = message.method === 'initialize' ? { protocolVersion: '2024-11-05' } : { tools: [] };
    if (message.method === 'notifications/initialized') { res.writeHead(202).end(); return; }
    json(res, { jsonrpc: '2.0', id: message.id, result });
  });
  const { base } = await startHive(t);
  await request(base, '/v1/integrations/openviking', { method: 'PUT', token: adminKey, body: { url: ov, apiKey: 'saved-secret' } });
  for (const body of [undefined, {}, { url: ov }, { apiKey: '' }, { apiKey: 'override-secret' }]) {
    assert.equal((await request(base, '/v1/integrations/openviking/test', { method: 'POST', token: adminKey, body })).status, 200);
  }
  assert.deepEqual(received, [...Array(9).fill('Bearer saved-secret'), ...Array(3).fill(undefined), ...Array(3).fill('Bearer override-secret')]);
  assert.equal((await request(base, settingsPath + '/test', { method: 'POST', token: adminKey, body: { apiKey: null } })).status, 400);
  assert.deepEqual((await request(base, settingsPath, { token: adminKey })).body, { url: ov, hasApiKey: true });
});

test('test POST returns bounded JSON errors for failed or invalid MCP responses', { timeout: 3000 }, async t => {
  const { base } = await startHive(t);
  for (const [handler, expected] of [
    [(_req, res) => { res.writeHead(403).end(); }, 'OpenViking returned HTTP 403'],
    [(_req, res) => json(res, { jsonrpc: '2.0', id: 1, error: { code: -1, message: 'denied' } }), 'OpenViking returned an invalid MCP response'],
  ]) {
    const ov = await startMcp(t, handler);
    const result = await request(base, '/v1/integrations/openviking/test', {
      method: 'POST', token: adminKey, body: { url: ov, apiKey: 'sensitive' },
    });
    assert.equal(result.status, 502);
    assert.deepEqual(result.body, { error: expected });
    assert.ok(!JSON.stringify(result.body).includes('sensitive'));
  }
});

test('test POST validates input and keeps API keys out of error bodies', { timeout: 3000 }, async t => {
  const { base } = await startHive(t);
  for (const body of [{}, { url: '' }, { url: 'ftp://invalid.test', apiKey: 'secret' }, { url: 'http://example.test', apiKey: 'x'.repeat(4097) }]) {
    const result = await request(base, '/v1/integrations/openviking/test', { method: 'POST', token: adminKey, body });
    assert.equal(result.status, 400);
    assert.ok(!JSON.stringify(result.body).includes('secret'));
  }
});

test('invalid JSON returns 400 and oversized chunked requests return 413 promptly', { timeout: 5000 }, async t => {
  const { base } = await startHive(t);
  for (const method of ['PUT', 'POST']) {
    const path = method === 'PUT' ? settingsPath : `${settingsPath}/test`;
    const response = await fetch(base + path, {
      method, headers: { authorization: `Bearer ${adminKey}` }, body: '{', signal: AbortSignal.timeout(1500),
    });
    assert.equal(response.status, 400);
  }
  const status = await new Promise((resolve, reject) => {
    const req = http.request(base + settingsPath, {
      method: 'PUT', headers: { authorization: `Bearer ${adminKey}`, 'transfer-encoding': 'chunked' },
    }, res => { res.resume(); resolve(res.statusCode); req.end(); });
    req.on('error', reject);
    req.setTimeout(1500, () => req.destroy(new Error('oversized request stalled')));
    for (let index = 0; index < 16; index++) req.write('x'.repeat(8192));
  });
  assert.equal(status, 413);
  assert.equal((await request(base, '/healthz')).status, 200);
});

test('open, fragmented multi-line SSE completes at the matching event and cancels readers', { timeout: 5000 }, async t => {
  const observed = [];
  let cancelled = 0;
  const ov = await startMcp(t, async (req, res) => {
    const message = await readJson(req);
    observed.push(req.headers['mcp-session-id']);
    res.on('close', () => { cancelled++; });
    if (message.method === 'notifications/initialized') {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.flushHeaders();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'fragmented-session' });
    res.write(': heartbeat\r\ndata: {"jsonrpc":"2.0","method":"notice"}\r\n\r\n');
    res.write('data: {"jsonrpc":"2.0","id":999,"result":{}}\r\n\r\n');
    const result = message.method === 'initialize' ? { protocolVersion: '2024-11-05' } : { tools: [{ name: '查找', description: '上下文' }] };
    const event = Buffer.from(`data: {"jsonrpc":"2.0",\r\ndata: "id":${message.id},"result":${JSON.stringify(result)}}\r\n\r\n`);
    for (let offset = 0; offset < event.length; offset += 7) {
      if (res.destroyed) return;
      res.write(event.subarray(offset, offset + 7));
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    // Intentionally leave both RPC streams open after their complete matching events.
  });
  const { base } = await startHive(t);
  const began = Date.now();
  const response = await fetch(`${base}${settingsPath}/test`, {
    method: 'POST', headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ url: ov }), signal: AbortSignal.timeout(2000),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, toolCount: 1, tools: [{ name: '查找', description: '上下文' }] });
  assert.ok(Date.now() - began < 2000);
  assert.deepEqual(observed, [undefined, 'fragmented-session', 'fragmented-session']);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(cancelled, 3);
});

test('SSE without a session header supports dev mode', { timeout: 3000 }, async t => {
  const ov = await startMcp(t, async (req, res) => {
    const message = await readJson(req);
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers['mcp-session-id'], undefined);
    if (message.method === 'notifications/initialized') return res.writeHead(202, { 'content-type': 'application/json' }).end();
    const result = message.method === 'initialize' ? { protocolVersion: '2024-11-05' } : { tools: [] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
  });
  const { base } = await startHive(t);
  assert.deepEqual((await request(base, `${settingsPath}/test`, { method: 'POST', token: adminKey, body: { url: ov } })).body, { ok: true, toolCount: 0, tools: [] });
});

async function permissions(path) {
  if (process.platform !== 'win32') return (await stat(path)).mode & 0o777;
  const { stdout } = await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Acl -LiteralPath $env:HIVE_TEST_ACL_PATH).Sddl'], {
    windowsHide: true, env: { ...process.env, HIVE_TEST_ACL_PATH: path },
  });
  return stdout.trim();
}

test('concurrent saves retain secrets, preserve parent ACLs and recover configuration after restart', { timeout: 20000 }, async t => {
  const hive = await startHive(t);
  const parent = dirname(hive.configPath);
  const before = await permissions(parent);
  assert.equal((await request(hive.base, settingsPath, { method: 'PUT', token: adminKey, body: { url: 'http://example.test', apiKey: 'concurrent-secret' } })).status, 200);
  const results = await Promise.all(Array.from({ length: 5 }, (_, index) => request(hive.base, settingsPath, {
    method: 'PUT', token: adminKey, body: { url: `http://example.test/${index}` },
  })));
  assert.ok(results.every(result => result.status === 200 && result.body.hasApiKey));
  const stored = JSON.parse(await readFile(hive.configPath, 'utf8'));
  assert.equal(stored.apiKey, 'concurrent-secret');
  assert.equal(await permissions(parent), before);
  assert.ok(!(await readdir(parent)).some(name => name.endsWith('.tmp') || name.endsWith('.bak')));
  assert.ok(!hive.logs().includes('concurrent-secret'));
  const stopped = new Promise(resolve => hive.child.once('exit', resolve));
  hive.child.kill();
  await stopped;
  const restarted = await startHive(t, { HIVE_OPENVIKING_CONFIG: hive.configPath });
  assert.deepEqual((await request(restarted.base, settingsPath, { token: adminKey })).body, { url: stored.url, hasApiKey: true });
  assert.equal(await permissions(parent), before);
});

test('all MCP stages reject redirects and never forward the API key to the destination', { timeout: 6000 }, async t => {
  let leakedRequests = 0;
  const target = await startMcp(t, (_req, res) => { leakedRequests++; res.end(); });
  const { base } = await startHive(t);
  for (const stage of ['initialize', 'notifications/initialized', 'tools/list']) {
    const ov = await startMcp(t, async (req, res) => {
      const message = await readJson(req);
      if (message.method === stage) return res.writeHead(307, { location: target + '/mcp' }).end();
      if (message.method === 'notifications/initialized') return res.writeHead(202).end();
      json(res, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05' } });
    });
    const result = await request(base, `${settingsPath}/test`, { method: 'POST', token: adminKey, body: { url: ov, apiKey: 'redirect-secret' } });
    assert.equal(result.status, 502);
    assert.ok(!JSON.stringify(result.body).includes('redirect-secret'));
  }
  assert.equal(leakedRequests, 0);
});

test('upstream HTTP, RPC, malformed, oversized and network errors stay bounded and redact secrets', { timeout: 8000 }, async t => {
  const hive = await startHive(t);
  for (const handler of [
    (_req, res) => res.writeHead(403).end('Bearer upstream-secret'),
    (_req, res) => json(res, { jsonrpc: '2.0', id: 1, error: { code: -1, message: 'upstream-secret' } }),
    (_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{upstream-secret'),
    (_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('x'.repeat(1024 * 1024 + 1)),
  ]) {
    const ov = await startMcp(t, handler);
    const result = await request(hive.base, `${settingsPath}/test`, { method: 'POST', token: adminKey, body: { url: ov, apiKey: 'upstream-secret' } });
    assert.equal(result.status, 502);
    assert.ok(JSON.stringify(result.body).length < 500);
    assert.ok(!JSON.stringify(result.body).includes('upstream-secret'));
  }
  const unavailable = `http://127.0.0.1:${await unusedPort()}`;
  assert.equal((await request(hive.base, `${settingsPath}/test`, { method: 'POST', token: adminKey, body: { url: unavailable } })).status, 502);
  assert.ok(!hive.logs().includes('upstream-secret'));
});
