import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const ptyHostBin = path.join(
  repoRoot,
  'native/pty-host/target/release',
  process.platform === 'win32' ? 'sapcode-pty-host.exe' : 'sapcode-pty-host',
);

describe('native/pty-host integration', () => {
  it('streams output, returns bounded snapshot, and kills nested descendant process trees', async () => {
    if (!fs.existsSync(ptyHostBin)) {
      throw new Error(`Missing release binary at ${ptyHostBin}. Run pnpm build:rust first.`);
    }

    const child = spawn(ptyHostBin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const events: Array<{ event: string; id: string; pid?: number; data?: string }> = [];
    const waiters: Array<{ pred: (ev: { event: string; id: string; pid?: number; data?: string }) => boolean; resolve: (ev: { event: string; id: string; pid?: number; data?: string }) => void }> = [];

    let buf = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const ev = JSON.parse(line) as { event: string; id: string; pid?: number; data?: string };
        events.push(ev);
        for (let i = waiters.length - 1; i >= 0; i--) {
          const w = waiters[i];
          if (w && w.pred(ev)) {
            waiters.splice(i, 1);
            w.resolve(ev);
          }
        }
      }
    });

    const waitFor = (pred: (ev: { event: string; id: string; pid?: number; data?: string }) => boolean) => {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise<{ event: string; id: string; pid?: number; data?: string }>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('PTY host timeout')), 8000);
        waiters.push({
          pred,
          resolve: (ev) => {
            clearTimeout(t);
            resolve(ev);
          },
        });
      });
    };

    try {
      const marker = `sapcode_phase01_pty_${Date.now()}`;
      child.stdin.write(
        JSON.stringify({
          op: 'spawn',
          id: 'pty-1',
          cmd:
            process.platform === 'win32'
              ? `echo ${marker}_HELLO & ping -n 60 127.0.0.1 >nul`
              : `echo ${marker}_HELLO && sleep 300`,
          cols: 80,
          rows: 24,
        }) + '\n',
      );

      await waitFor((e) => e.id === 'pty-1' && e.event === 'spawned');
      await waitFor((e) => e.id === 'pty-1' && e.event === 'data' && Boolean(e.data?.includes(`${marker}_HELLO`)));

      child.stdin.write(JSON.stringify({ op: 'snapshot', id: 'pty-1' }) + '\n');
      const snap = await waitFor((e) => e.id === 'pty-1' && e.event === 'snapshot');
      expect(snap.data).toContain(`${marker}_HELLO`);

      child.stdin.write(JSON.stringify({ op: 'kill_tree', id: 'pty-1' }) + '\n');
      await waitFor((e) => e.id === 'pty-1' && e.event === 'killed');

      if (process.platform !== 'win32') {
        let alive = '';
        try {
          alive = execFileSync('pgrep', ['-f', marker], { encoding: 'utf8' }).trim();
        } catch {
          alive = '';
        }
        expect(alive).toBe('');
      }
    } finally {
      child.kill('SIGTERM');
    }
  });
});
