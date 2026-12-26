import { spawn } from 'node:child_process';

const cwd = process.env.HIVE_WORKSPACE || process.cwd();
const executable = process.env.CODEX_BIN || 'codex';
const timeoutMs = Number(process.env.HIVE_TASK_TIMEOUT_MS || 900000);

export function runTask({ prompt }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', prompt], {
      cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', settled = false;
    const timer = setTimeout(() => { child.kill(); finish(new Error('Codex task exceeded its time limit.')); }, timeoutMs);
    const append = (target, chunk) => chunk.toString('utf8').slice(0, Math.max(0, 1_000_000 - target.length));
    child.stdout.on('data', chunk => { stdout += append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr += append(stderr, chunk); });
    const finish = error => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error);
    };
    child.on('error', finish);
    child.on('close', code => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (code !== 0) return reject(new Error(`Codex exited with code ${code}: ${stderr.slice(-4000)}`));
      const messages = stdout.split(/\r?\n/).filter(Boolean).flatMap(line => {
        try { const item = JSON.parse(line); return item.type === 'item.completed' && item.item?.type === 'agent_message' ? [item.item.text] : []; }
        catch { return []; }
      });
      resolve(messages.at(-1) || stdout || 'Codex completed.');
    });
  });
}
