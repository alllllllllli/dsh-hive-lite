import { randomBytes, randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

async function readOrCreateKey(keyPath) {
  try {
    return (await readFile(keyPath, 'utf8')).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  await mkdir(dirname(keyPath), { recursive: true });
  const temporaryPath = `${keyPath}.${process.pid}.${randomUUID()}.tmp`;
  const temporaryFile = await open(temporaryPath, 'wx', 0o600);
  try {
    await temporaryFile.writeFile(`${randomBytes(32).toString('base64url')}\n`, 'utf8');
    await temporaryFile.sync();
    await temporaryFile.close();
    try {
      // Publish a complete file without replacing another starter's winning key.
      await link(temporaryPath, keyPath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return (await readFile(keyPath, 'utf8')).trim();
  } finally {
    await temporaryFile.close();
    await rm(temporaryPath, { force: true });
  }
}

try {
  process.chdir(root);
  let key = process.env.HIVE_ADMIN_KEY;
  if (key !== undefined) {
    if (key.trim().length < 24) {
      throw new Error('HIVE_ADMIN_KEY 去除首尾空白后至少需要 24 个字符，请检查环境变量。');
    }
    console.log('已使用环境变量 HIVE_ADMIN_KEY 中的管理员密钥。');
  } else {
    const keyPath = resolve(root, process.env.HIVE_ADMIN_KEY_FILE || 'data/admin.key');
    key = await readOrCreateKey(keyPath);
    if (key.length < 24) {
      throw new Error(`管理员密钥文件 ${keyPath} 至少需要 24 个字符，请检查文件内容。`);
    }
    console.log(`管理员密钥文件 ${keyPath}`);
    console.log('请从该文件复制密钥，在浏览器管理面板中粘贴登录。');
  }

  process.env.HIVE_ADMIN_KEY = key;
  console.log(`服务启动后，请在浏览器打开 http://127.0.0.1:${Number(process.env.PORT || 8790)}/`);
  await import('./server.js');
} catch (error) {
  const key = process.env.HIVE_ADMIN_KEY;
  const message = key ? error.message.replaceAll(key, '[redacted]') : error.message;
  console.error(`本机启动失败。${message}`);
  process.exitCode = 1;
}
