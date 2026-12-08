import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runGit } from './driver.js';

export interface RepoHooksDigest {
  readonly hooksDir: string;
  readonly hookFiles: readonly string[];
  readonly digest: string;
}

/**
 * Computes a deterministic SHA-256 digest over active repository Git hook files
 * so humans can explicitly approve exact hook contents before un-sandboxed pushes.
 */
export async function computeRepoHooksDigest(repoPath: string): Promise<RepoHooksDigest> {
  const cfg = await runGit(repoPath, ['config', '--get', 'core.hooksPath'], { allowNonZero: true });
  let hooksDir: string;
  if (cfg.exitCode === 0 && cfg.stdout.trim().length > 0) {
    hooksDir = path.resolve(repoPath, cfg.stdout.trim());
  } else {
    const gitDirRes = await runGit(repoPath, ['rev-parse', '--git-path', 'hooks']);
    hooksDir = path.resolve(repoPath, gitDirRes.stdout.trim());
  }

  const hash = crypto.createHash('sha256');
  if (!fs.existsSync(hooksDir)) {
    return { hooksDir, hookFiles: [], digest: hash.digest('hex') };
  }

  const entries = fs
    .readdirSync(hooksDir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.endsWith('.sample'))
    .map((e) => e.name)
    .sort();

  for (const name of entries) {
    const full = path.join(hooksDir, name);
    const bytes = fs.readFileSync(full);
    hash.update(name);
    hash.update('\0');
    hash.update(bytes);
    hash.update('\0');
  }

  return {
    hooksDir,
    hookFiles: entries,
    digest: hash.digest('hex'),
  };
}
