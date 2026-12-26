import readline from 'node:readline';

const base = (process.env.HIVE_SERVER || 'http://127.0.0.1:8790').replace(/\/$/, '');
const adminKey = process.env.HIVE_ADMIN_KEY;
const protocolVersion = '2024-11-05';

const tools = [
  {
    name: 'hive_list_devices',
    description: 'List devices enrolled in DSH Hive Lite and their online status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'hive_list_tasks',
    description: 'List recent DSH Hive Lite tasks and their states and results.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'hive_get_task',
    description: 'Read one DSH Hive Lite task by its ID.',
    inputSchema: { type: 'object', properties: { task_id: { type: 'string', description: 'Task ID returned by DSH Hive Lite.' } }, required: ['task_id'], additionalProperties: false },
  },
  {
    name: 'hive_dispatch_task',
    description: 'Dispatch a prompt to an enrolled execution device. The selected device runs its configured local Harness adapter.',
    inputSchema: { type: 'object', properties: { device_id: { type: 'string', description: 'Target device ID from hive_list_devices.' }, prompt: { type: 'string', minLength: 1, maxLength: 20000, description: 'Task instructions for the device Harness.' } }, required: ['device_id', 'prompt'], additionalProperties: false },
  },
  {
    name: 'hive_cancel_task',
    description: 'Cancel a DSH Hive Lite task that is still queued.',
    inputSchema: { type: 'object', properties: { task_id: { type: 'string', description: 'Task ID to cancel.' } }, required: ['task_id'], additionalProperties: false },
  },
];

async function hive(path, method = 'GET', body) {
  if (!adminKey) throw new Error('HIVE_ADMIN_KEY is not configured for the DSH Hive MCP server.');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${adminKey}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `DSH Hive returned HTTP ${response.status}`);
  return data;
}

async function callTool(name, args) {
  if (name === 'hive_list_devices') return hive('/v1/devices');
  if (name === 'hive_list_tasks') return hive('/v1/tasks');
  if (name === 'hive_get_task') return hive(`/v1/tasks/${encodeURIComponent(args.task_id)}`);
  if (name === 'hive_dispatch_task') return hive('/v1/tasks', 'POST', { deviceId: args.device_id, prompt: args.prompt });
  if (name === 'hive_cancel_task') return hive(`/v1/tasks/${encodeURIComponent(args.task_id)}`, 'POST');
  throw new Error(`Unknown tool: ${name}`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  if (!message || typeof message !== 'object') return;
  const { id, method, params = {} } = message;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'dsh-hive', version: '0.1.0' } } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools } });
  if (method === 'tools/call') {
    try {
      const result = await callTool(params.name, params.arguments || {});
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false } });
    } catch (error) {
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: error.message }], isError: true } });
    }
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  try { await handle(JSON.parse(line)); }
  catch (error) { process.stderr.write(`Invalid MCP request: ${error.message}\n`); }
}
