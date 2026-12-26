import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

async function createFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hive-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await copyFile(new URL('./start-local.js', import.meta.url), join(root, 'start-local.js'));
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  await writeFile(join(root, 'server.js'), `
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(fileURLToPath(import.meta.url));
if (process.cwd() !== root) throw new Error('fixture-cwd-mismatch');
const expected = process.env.HIVE_TEST_EXPECTED_KEY ??
  (await readFile(resolve(root, process.env.HIVE_ADMIN_KEY_FILE || 'data/admin.key'), 'utf8')).trim();
if (process.env.HIVE_ADMIN_KEY !== expected) throw new Error('fixture-key-mismatch');
if (process.env.HIVE_TEST_FAIL_IMPORT) throw new Error('fixture-failure ' + process.env.HIVE_ADMIN_KEY);
console.log('fixture-server-ready');
`);
  return root;
}

function runFixture(root, overrides = {}) {
  const env = { ...process.env };
  delete env.HIVE_ADMIN_KEY;
  delete env.HIVE_ADMIN_KEY_FILE;
  delete env.PORT;
  Object.assign(env, overrides);
  return new Promise(resolveResult => {
    execFile(process.execPath, [join(root, 'start-local.js')], {
      cwd: tmpdir(),
      env,
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    }, (error, stdout, stderr) => resolveResult({ code: error?.code ?? 0, stdout, stderr }));
  });
}

function assertStarted(result, key) {
  assert.equal(result.code, 0, 'local startup should succeed');
  assert.ok(result.stdout.includes('fixture-server-ready'), 'server should be imported');
  assert.ok(!`${result.stdout}${result.stderr}`.includes(key), 'logs must keep the key private');
}

test('first startup persists a private key, resolves paths from the project, and reuses it', async t => {
  const root = await createFixture(t);
  const first = await runFixture(root);
  const keyPath = join(root, 'data', 'admin.key');
  const saved = await readFile(keyPath, 'utf8');
  const key = saved.trim();
  assert.ok(/^[A-Za-z0-9_-]{43}/.test(saved) && saved.endsWith(String.fromCharCode(10)), 'key file should contain a complete random key');
  assertStarted(first, key);
  assert.ok(first.stdout.includes(keyPath), 'startup should show the key file path');
  assert.ok(first.stdout.includes('http://127.0.0.1:8790/'), 'startup should show the browser address');
  const second = await runFixture(root, { PORT: '18970' });
  assertStarted(second, key);
  assert.ok(second.stdout.includes('http://127.0.0.1:18970/'), 'browser hint should honor PORT');
  assert.ok(await readFile(keyPath, 'utf8') === saved, 'restarts should preserve the key file');
  assert.deepEqual(await readdir(dirname(keyPath)), ['admin.key']);
  if (process.platform !== 'win32') assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
});

test('an external key takes priority over an invalid file and never creates a key file', async t => {
  const root = await createFixture(t);
  const key = 'external-admin-key-for-local-testing';
  const file = join(root, 'invalid.key');
  await writeFile(file, 'invalid');
  const overrides = { HIVE_ADMIN_KEY: key, HIVE_TEST_EXPECTED_KEY: key };
  assertStarted(await runFixture(root, { ...overrides, HIVE_ADMIN_KEY_FILE: file }), key);
  assert.ok(await readFile(file, 'utf8') === 'invalid', 'existing file should be preserved');
  const missing = join(root, 'unused', 'admin.key');
  assertStarted(await runFixture(root, { ...overrides, HIVE_ADMIN_KEY_FILE: missing }), key);
  await assert.rejects(stat(dirname(missing)), { code: 'ENOENT' });
  await assert.rejects(stat(join(root, 'data')), { code: 'ENOENT' });
});

test('invalid external keys fail without falling back to a generated key', async t => {
  const root = await createFixture(t);
  for (const key of ['', 'short-secret', ' '.repeat(24)]) {
    const result = await runFixture(root, { HIVE_ADMIN_KEY: key });
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes('HIVE_ADMIN_KEY'), 'failure should identify the environment variable');
    assert.ok(!result.stdout.includes('fixture-server-ready'), 'server should stay stopped');
    if (key) assert.ok(!result.stderr.includes(key), 'failure should keep the supplied key private');
  }
  await assert.rejects(stat(join(root, 'data')), { code: 'ENOENT' });
});

test('relative and absolute key file overrides reuse existing keys including CRLF', async t => {
  const root = await createFixture(t);
  const key = 'existing-admin-key-for-local-testing';
  const path = join(root, 'private keys', 'existing.key');
  const content = ` ${key}${String.fromCharCode(13, 10)}`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  for (const file of ['private keys/existing.key', path]) {
    assertStarted(await runFixture(root, { HIVE_ADMIN_KEY_FILE: file }), key);
    assert.ok(await readFile(path, 'utf8') === content, 'existing key files should remain intact');
  }
  await assert.rejects(stat(join(root, 'data')), { code: 'ENOENT' });
});

test('concurrent first startup processes all import the server with the published key', async t => {
  const root = await createFixture(t);
  const file = join(root, 'shared keys', 'admin.key');
  const results = await Promise.all(Array.from({ length: 12 }, () =>
    runFixture(root, { HIVE_ADMIN_KEY_FILE: file })));
  const key = (await readFile(file, 'utf8')).trim();
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(key), 'published key should be complete');
  for (const result of results) assertStarted(result, key);
  assert.deepEqual(await readdir(dirname(file)), ['admin.key']);
});

test('invalid existing key files fail and preserve their contents', async t => {
  const root = await createFixture(t);
  const file = join(root, 'invalid.key');
  for (const content of ['', 'private-short-key' + String.fromCharCode(13, 10), ' '.repeat(24)]) {
    await writeFile(file, content);
    const result = await runFixture(root, { HIVE_ADMIN_KEY_FILE: file });
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes(file), 'failure should identify the key file');
    assert.ok(!result.stdout.includes('fixture-server-ready'), 'server should stay stopped');
    assert.ok(await readFile(file, 'utf8') === content, 'invalid keys should stay available for correction');
    if (content.trim()) assert.ok(!result.stderr.includes(content.trim()), 'failure should keep file contents private');
  }
});

test('file access and publication errors stop startup and clean up temporary files', async t => {
  const root = await createFixture(t);
  const directory = join(root, 'directory.key');
  await mkdir(directory);
  const readFailure = await runFixture(root, { HIVE_ADMIN_KEY_FILE: directory });
  assert.equal(readFailure.code, 1);
  assert.ok(!readFailure.stdout.includes('fixture-server-ready'), 'server should stay stopped on file errors');

  const blocker = join(root, 'blocker');
  await writeFile(blocker, 'file');
  const writeFailure = await runFixture(root, { HIVE_ADMIN_KEY_FILE: join(blocker, 'admin.key') });
  assert.equal(writeFailure.code, 1);
  assert.ok(!writeFailure.stdout.includes('fixture-server-ready'), 'server should stay stopped on write errors');
  assert.ok(!(await readdir(root)).some(name => name.endsWith('.tmp')), 'failed startup should leave no temporary key');
});

test('server import failures return an error while keeping the administrator key private', async t => {
  const root = await createFixture(t);
  const result = await runFixture(root, { HIVE_TEST_FAIL_IMPORT: '1' });
  const key = (await readFile(join(root, 'data', 'admin.key'), 'utf8')).trim();
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes('fixture-failure'), 'failure should retain the diagnostic message');
  assert.ok(!`${result.stdout}${result.stderr}`.includes(key), 'failure logs must keep the key private');
});
