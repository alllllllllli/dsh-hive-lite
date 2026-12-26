import http from 'node:http';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { getOpenVikingSettings, saveOpenVikingSettings, testOpenVikingConnection } from './integrations/openviking/settings.mjs';

const port = Number(process.env.PORT || 8790);
const adminKey = process.env.HIVE_ADMIN_KEY;
const dbPath = resolve(process.env.HIVE_DB || './data/hive.json');
if (!adminKey || adminKey.length < 24) throw new Error('Set HIVE_ADMIN_KEY to a random value of at least 24 characters.');

let state;
try { state = JSON.parse(await readFile(dbPath, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; state = { devices: {}, codes: {}, tasks: {} }; }
const persist = async () => { await mkdir(dirname(dbPath), { recursive: true }); await writeFile(dbPath, JSON.stringify(state, null, 2), { mode: 0o600 }); };
const hash = value => createHash('sha256').update(value).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const json = (res, status, body) => { const data = JSON.stringify(body); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data) }); res.end(data); };
const readBody = req => new Promise((resolveBody, reject) => {
  let raw = '', settled = false;
  const fail = error => { if (!settled) { settled = true; reject(error); } };
  req.on('data', chunk => {
    if (settled) return;
    raw += chunk;
    if (Buffer.byteLength(raw) > 65536) {
      raw = '';
      fail(Object.assign(new Error('Request too large'), { status: 413 }));
    }
  });
  req.on('end', () => {
    if (settled) return;
    try {
      const body = raw ? JSON.parse(raw) : {};
      settled = true;
      resolveBody(body);
    }
    catch { fail(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
  });
  req.on('error', fail);
});
const publicDevice = d => ({ id: d.id, name: d.name, platform: d.platform, capabilities: d.capabilities, online: Date.now() - d.lastSeen < 45000, lastSeen: d.lastSeen });
const enrollmentAttempts = new Map();
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true, protocol: 'dsh-hive-lite/1' });
    if (req.method === 'GET' && url.pathname === '/') {
      const page = await readFile(new URL('./public/index.html', import.meta.url));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(page);
    }
    if (req.method === 'GET' && url.pathname === '/join') {
      const page = await readFile(new URL('./public/join.html', import.meta.url));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(page);
    }
    if (req.method === 'GET' && url.pathname === '/openviking') {
      const page = await readFile(new URL('./public/openviking.html', import.meta.url));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(page);
    }
    const authorization = req.headers.authorization || '';
    const token = authorization.replace(/^Bearer\s+/i, '');
    const isAdmin = same(token, adminKey);
    const tokenHash = hash(token);
    const device = Object.values(state.devices).find(d => same(tokenHash, d.tokenHash));
    const openVikingPath = '/v1/integrations/openviking';
    const isOpenVikingAdmin = /^Bearer\s+\S+$/i.test(authorization) && isAdmin;
    if (url.pathname === openVikingPath && ['GET', 'PUT'].includes(req.method)) {
      if (!isOpenVikingAdmin) return json(res, device ? 403 : 401, { error: device ? 'admin-required' : 'unauthorized' });
      if (req.method === 'GET') return json(res, 200, await getOpenVikingSettings());
      const body = await readBody(req);
      return json(res, 200, await saveOpenVikingSettings(body));
    }
    if (req.method === 'POST' && url.pathname === `${openVikingPath}/test`) {
      if (!isOpenVikingAdmin) return json(res, device ? 403 : 401, { error: device ? 'admin-required' : 'unauthorized' });
      const body = await readBody(req);
      return json(res, 200, await testOpenVikingConnection(body));
    }
    if (req.method === 'POST' && url.pathname === '/v1/pairing-codes') {
      if (!isAdmin) return json(res, 401, { error: 'unauthorized' });
      const code = randomBytes(4).toString('hex').toUpperCase();
      state.codes[hash(code)] = Date.now() + 5 * 60_000;
      await persist(); return json(res, 201, { code, expiresInSeconds: 300 });
    }
    if (req.method === 'POST' && url.pathname === '/v1/devices/enroll') {
      const ip = req.socket.remoteAddress || 'unknown', now = Date.now();
      const attempt = enrollmentAttempts.get(ip) || { count: 0, since: now };
      if (now - attempt.since > 5 * 60_000) { attempt.count = 0; attempt.since = now; }
      if (++attempt.count > 12) { enrollmentAttempts.set(ip, attempt); return json(res, 429, { error: 'too-many-pairing-attempts' }); }
      enrollmentAttempts.set(ip, attempt);
      const body = await readBody(req), codeHash = hash(String(body.code || '').trim().toUpperCase());
      const expiry = state.codes[codeHash];
      if (!expiry || expiry < Date.now()) return json(res, 403, { error: 'pairing-code-invalid-or-expired' });
      delete state.codes[codeHash];
      const id = randomBytes(12).toString('hex'), credential = randomBytes(32).toString('base64url');
      state.devices[id] = { id, name: String(body.name || 'Device').slice(0, 80), platform: String(body.platform || 'unknown').slice(0, 40), capabilities: Array.isArray(body.capabilities) ? body.capabilities.slice(0, 32) : [], tokenHash: hash(credential), lastSeen: Date.now() };
      await persist(); return json(res, 201, { id, credential });
    }
    if (!isAdmin && !device) return json(res, 401, { error: 'unauthorized' });
    if (req.method === 'GET' && url.pathname === '/v1/devices') {
      if (!isAdmin) return json(res, 403, { error: 'admin-required' });
      return json(res, 200, { devices: Object.values(state.devices).map(publicDevice) });
    }
    const deviceMatch = url.pathname.match(/^\/v1\/devices\/([a-f0-9]+)$/);
    if (deviceMatch && req.method === 'DELETE') {
      if (!isAdmin) return json(res, 403, { error: 'admin-required' });
      const target = state.devices[deviceMatch[1]];
      if (!target) return json(res, 404, { error: 'device-not-found' });
      delete state.devices[deviceMatch[1]];
      for (const task of Object.values(state.tasks)) {
        if (task.deviceId === deviceMatch[1] && task.state !== 'done') task.state = 'cancelled';
      }
      await persist(); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/v1/heartbeat') {
      if (!device) return json(res, 403, { error: 'device-credential-required' });
      device.lastSeen = Date.now(); await persist(); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/v1/tasks') {
      if (!isAdmin) return json(res, 403, { error: 'admin-required' });
      const body = await readBody(req);
      if (!state.devices[body.deviceId]) return json(res, 404, { error: 'device-not-found' });
      if (typeof body.prompt !== 'string' || !body.prompt.trim()) return json(res, 400, { error: 'prompt-required' });
      const id = randomBytes(12).toString('hex');
      state.tasks[id] = { id, deviceId: body.deviceId, prompt: body.prompt.slice(0, 20000), state: 'queued', createdAt: Date.now() };
      await persist(); return json(res, 201, { task: state.tasks[id] });
    }
    if (req.method === 'GET' && url.pathname === '/v1/tasks/next') {
      if (!device) return json(res, 403, { error: 'device-credential-required' });
      const task = Object.values(state.tasks).find(t => t.deviceId === device.id && t.state === 'queued');
      if (task) { task.state = 'running'; task.startedAt = Date.now(); await persist(); }
      return json(res, 200, { task: task ? { id: task.id, prompt: task.prompt } : null });
    }
    if (req.method === 'GET' && url.pathname === '/v1/tasks') {
      if (!isAdmin) return json(res, 403, { error: 'admin-required' });
      return json(res, 200, { tasks: Object.values(state.tasks).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100) });
    }
    const taskMatch = url.pathname.match(/^\/v1\/tasks\/([a-f0-9]+)(?:\/result)?$/);
    if (taskMatch && req.method === 'POST' && url.pathname.endsWith('/result')) {
      if (!device) return json(res, 403, { error: 'device-credential-required' });
      const task = state.tasks[taskMatch[1]];
      if (!task || task.deviceId !== device?.id) return json(res, 404, { error: 'task-not-found' });
      const body = await readBody(req); task.state = body.state === 'failed' ? 'failed' : 'done'; task.result = String(body.result || '').slice(0, 100000); task.finishedAt = Date.now(); await persist(); return json(res, 200, { ok: true });
    }
    if (taskMatch && req.method === 'POST') {
      if (!isAdmin) return json(res, 403, { error: 'admin-required' });
      const task = state.tasks[taskMatch[1]];
      if (!task) return json(res, 404, { error: 'task-not-found' });
      if (task.state === 'queued') task.state = 'cancelled';
      await persist(); return json(res, 200, { task });
    }
    if (taskMatch && req.method === 'GET') {
      if (!isAdmin) return json(res, 403, { error: 'admin-required' });
      const task = state.tasks[taskMatch[1]]; return task ? json(res, 200, { task }) : json(res, 404, { error: 'task-not-found' });
    }
    return json(res, 404, { error: 'not-found' });
  } catch (error) { json(res, error.status || 500, { error: error.status ? error.message : 'internal-error' }); }
});
server.listen(port, '127.0.0.1', () => console.log(`DSH Hive Lite listening on 127.0.0.1:${port}`));
