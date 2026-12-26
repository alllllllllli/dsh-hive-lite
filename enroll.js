import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [code, name = 'Device', platform = process.platform] = process.argv.slice(2);
const server = (process.env.HIVE_SERVER || 'http://127.0.0.1:8790').replace(/\/$/, '');
if (!code) throw new Error('Usage: node enroll.js <pairing-code> [device-name] [platform]');
const response = await fetch(`${server}/v1/devices/enroll`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code, name, platform, capabilities: ['harness:codex', 'harness:opencode'] }),
  signal: AbortSignal.timeout(15000),
});
const data = await response.json();
if (!response.ok) throw new Error(data.error || `Enrollment failed with HTTP ${response.status}`);
const output = resolve(process.env.HIVE_CREDENTIAL_FILE || './device-credential.json');
await writeFile(output, `${JSON.stringify({ id: data.id, credential: data.credential, server }, null, 2)}\n`, { mode: 0o600 });
console.log(`Device enrolled as ${data.id}. Credential saved to ${output}.`);
