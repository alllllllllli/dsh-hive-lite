import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';

const saved = process.env.HIVE_CREDENTIAL_FILE ? JSON.parse(await readFile(resolve(process.env.HIVE_CREDENTIAL_FILE), 'utf8')) : {};
const base = (process.env.HIVE_SERVER || saved.server || 'http://127.0.0.1:8790').replace(/\/$/, '');
const credential = process.env.HIVE_DEVICE_CREDENTIAL || saved.credential;
const deviceId = process.env.HIVE_DEVICE_ID || saved.id;
const adapterPath = process.env.HIVE_ADAPTER_MODULE;
if (!credential || !deviceId || !adapterPath) {
  throw new Error('Set HIVE_DEVICE_ID, HIVE_DEVICE_CREDENTIAL, and HIVE_ADAPTER_MODULE.');
}
const adapter = await import(pathToFileURL(resolve(adapterPath)).href);
if (typeof adapter.runTask !== 'function') throw new Error('Adapter module must export async runTask({ id, prompt }).');

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { authorization: `Bearer ${credential}`, ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Hive service returned HTTP ${response.status}`);
  return response.json();
}

let lastHeartbeat = 0;
console.log(`Hive agent ${deviceId} connected to ${base}`);
for (;;) {
  try {
    if (Date.now() - lastHeartbeat > 15000) {
      await request('/v1/heartbeat', { method: 'POST' });
      lastHeartbeat = Date.now();
    }
    const { task } = await request('/v1/tasks/next');
    if (!task) { await new Promise(done => setTimeout(done, 2000)); continue; }
    let result;
    let taskState = 'done';
    try { result = await adapter.runTask({ id: task.id, prompt: task.prompt }); }
    catch (error) { result = `Adapter error: ${error.message}`; taskState = 'failed'; }
    await request(`/v1/tasks/${task.id}/result`, { method: 'POST', body: JSON.stringify({ result: String(result ?? ''), state: taskState }) });
  } catch (error) {
    console.error(error.message);
    await new Promise(done => setTimeout(done, 3000));
  }
}
