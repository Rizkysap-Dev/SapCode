import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CreateWorktreeInput,
  GitBranchInfo,
  GitCheckpoint,
  GitDiffResult,
  GitFileChange,
  GitLogEntry,
  GitStatus,
  GitSwitchBranchInput,
  RemoveWorktreeInput,
  WorktreeInfo,
} from '@sapcode/contracts';
import { assertPathWithinRoot } from '@sapcode/security';

export type GitErrorCode =
  | 'GIT_COMMAND_FAILED'
  | 'DIRTY_WORKTREE'
  | 'INVALID_WORKTREE_PATH'
  | 'INVALID_CHECKPOINT_ID'
  | 'INVALID_BRANCH_NAME'
  | 'INVALID_PATCH';

export class GitOperationError extends Error {
  readonly code: GitErrorCode;

  constructor(code: GitErrorCode, message: string) {
    super(message);
    this.name = 'GitOperationError';
    this.code = code;
  }
}

export interface GitExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function runGit(
  cwd: string,
  args: readonly string[],
  options: {
    readonly allowNonZero?: boolean;
    readonly env?: Record<string, string>;
    readonly stdin?: string;
  } = {},
): Promise<GitExecResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...args],
      {
        cwd,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          ...(options.env ?? {}),
        },
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ exitCode: 0, stdout: String(stdout), stderr: String(stderr) });
          return;
        }
        const exitCode = typeof (err as { code?: unknown }).code === 'number'
          ? (err as { code: number }).code
          : 1;
        if (options.allowNonZero) {
          resolve({ exitCode, stdout: String(stdout), stderr: String(stderr) });
          return;
        }
        reject(
          new GitOperationError(
            'GIT_COMMAND_FAILED',
            `git ${args.join(' ')} failed (${exitCode}): ${String(stderr || err.message).trim()}`,
          ),
        );
      },
    );
    if (options.stdin !== undefined) {
      child.stdin?.end(options.stdin);
    }
  });
}

export async function getGitStatus(repoPath: string): Promise<GitStatus> {
  const res = await runGit(repoPath, ['status', '--porcelain=v2', '--branch']);
  const lines = res.stdout.split(/\r?\n/).filter((l) => l.length > 0);

  let branch: string | null = null;
  let headSha: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: GitFileChange[] = [];
  const conflicts: string[] = [];

  for (const line of lines) {
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length).trim();
      headSha = oid === '(initial)' ? null : oid;
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      branch = head === '(detached)' ? null : head;
    } else if (line.startsWith('# branch.ab ')) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        ahead = Number(m[1] ?? '0');
        behind = Number(m[2] ?? '0');
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ');
      const xy = parts[1] ?? '..';
      const filePath = line.startsWith('2 ')
        ? (line.split('\t').pop() ?? parts[parts.length - 1] ?? '')
        : (parts.slice(8).join(' ') || (parts[parts.length - 1] ?? ''));
      if (filePath) {
        files.push({
          path: filePath,
          indexStatus: xy[0] ?? '.',
          worktreeStatus: xy[1] ?? '.',
          unmerged: false,
        });
      }
    } else if (line.startsWith('u ')) {
      const parts = line.split(' ');
      const xy = parts[1] ?? 'UU';
      const filePath = parts.slice(10).join(' ');
      if (filePath) {
        conflicts.push(filePath);
        files.push({
          path: filePath,
          indexStatus: xy[0] ?? 'U',
          worktreeStatus: xy[1] ?? 'U',
          unmerged: true,
        });
      }
    } else if (line.startsWith('? ')) {
      const filePath = line.slice(2);
      if (filePath) {
        files.push({
          path: filePath,
          indexStatus: '?',
          worktreeStatus: '?',
          unmerged: false,
        });
      }
    }
  }

  return {
    branch,
    headSha,
    ahead,
    behind,
    clean: files.length === 0,
    files,
    conflicts,
  };
}

const MAX_UNTRACKED_DIFF_BYTES = 128 * 1024;
const MAX_UNTRACKED_DIFF_FILES = 20;

function buildUntrackedUnifiedDiff(repoPath: string, relPath: string): string {
  try {
    const absPath = assertPathWithinRoot(repoPath, relPath, { allowGitMetadata: false });
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return '';
    if (stat.size > MAX_UNTRACKED_DIFF_BYTES) {
      return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,1 @@\n+[File exceeds 128 KB diff preview limit (${stat.size} bytes)]\n`;
    }
    const buf = fs.readFileSync(absPath);
    if (buf.includes(0)) {
      return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary files /dev/null and b/${relPath} differ\n`;
    }
    const text = buf.toString('utf8');
    const rawLines = text.split(/\r?\n/);
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }
    const lineCount = rawLines.length;
    const plusLines = rawLines.map((l) => `+${l}`).join('\n');
    return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lineCount} @@\n${plusLines}\n`;
  } catch {
    return '';
  }
}

export async function getGitDiff(
  repoPath: string,
  options: { readonly staged?: boolean; readonly filePath?: string } = {},
): Promise<GitDiffResult> {
  const staged = options.staged ?? false;
  const args = ['diff', '--unified=3'];
  if (staged) args.push('--cached');

  let safeFilePath: string | undefined;
  if (options.filePath !== undefined && options.filePath.length > 0) {
    const abs = assertPathWithinRoot(repoPath, options.filePath, { allowGitMetadata: false });
    safeFilePath = path.relative(fs.realpathSync(repoPath), abs);
    args.push('--', safeFilePath);
  }

  const res = await runGit(repoPath, args);
  let diffText = res.stdout;

  if (!staged) {
    const status = await getGitStatus(repoPath);
    if (safeFilePath !== undefined) {
      if (diffText.trim().length === 0) {
        const isUntracked = status.files.some(
          (f) => f.path === safeFilePath && f.indexStatus === '?' && f.worktreeStatus === '?',
        );
        if (isUntracked) {
          diffText = buildUntrackedUnifiedDiff(repoPath, safeFilePath);
        }
      }
    } else {
      const untracked = status.files
        .filter((f) => f.indexStatus === '?' && f.worktreeStatus === '?')
        .slice(0, MAX_UNTRACKED_DIFF_FILES);
      const chunks = untracked
        .map((f) => buildUntrackedUnifiedDiff(repoPath, f.path))
        .filter(Boolean);
      if (chunks.length > 0) {
        diffText = diffText ? `${diffText.replace(/\s+$/u, '')}\n${chunks.join('')}` : chunks.join('');
      }
    }
  }

  return {
    diff: diffText,
    staged,
    ...(safeFilePath !== undefined ? { filePath: safeFilePath } : {}),
  };
}

export async function listWorktrees(repoPath: string): Promise<WorktreeInfo[]> {
  const res = await runGit(repoPath, ['worktree', 'list', '--porcelain']);
  const blocks = res.stdout.trim().split(/\r?\n\r?\n/).filter((b) => b.length > 0);
  const worktrees: WorktreeInfo[] = [];

  for (const block of blocks) {
    let wtPath = '';
    let headSha: string | null = null;
    let branch: string | null = null;
    let bare = false;
    let detached = false;
    let locked = false;

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) {
        wtPath = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        headSha = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'bare') {
        bare = true;
      } else if (line === 'detached') {
        detached = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        locked = true;
      }
    }

    if (wtPath) {
      worktrees.push({ path: wtPath, headSha, branch, bare, detached, locked });
    }
  }

  return worktrees;
}

function normalizePathForCompare(targetPath: string): string {
  try {
    const real = fs.realpathSync.native(targetPath);
    return process.platform === 'win32' ? real.toLowerCase() : real;
  } catch {
    const resolved = path.resolve(targetPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }
}

export async function createWorktree(
  repoPath: string,
  input: CreateWorktreeInput,
): Promise<WorktreeInfo> {
  const resolvedTarget = path.resolve(repoPath, input.worktreePath);
  const args = ['worktree', 'add', '-b', input.branchName, resolvedTarget];
  if (input.baseRef) {
    args.push(input.baseRef);
  }
  await runGit(repoPath, args);

  const list = await listWorktrees(repoPath);
  const canonicalTarget = normalizePathForCompare(resolvedTarget);
  const created = list.find((w) => normalizePathForCompare(w.path) === canonicalTarget);
  if (!created) {
    throw new GitOperationError('GIT_COMMAND_FAILED', `Worktree created but missing from list: ${resolvedTarget}`);
  }
  return created;
}

export async function removeWorktree(repoPath: string, input: RemoveWorktreeInput): Promise<void> {
  const targetPath = path.resolve(repoPath, input.worktreePath);
  if (!fs.existsSync(targetPath)) {
    throw new GitOperationError('INVALID_WORKTREE_PATH', `Worktree path does not exist: ${targetPath}`);
  }

  if (!input.force) {
    const status = await getGitStatus(targetPath);
    if (!status.clean) {
      throw new GitOperationError(
        'DIRTY_WORKTREE',
        `Refusing to remove dirty worktree (${status.files.length} changed file(s)); pass force=true after explicit confirmation.`,
      );
    }
  }

  const args = ['worktree', 'remove'];
  if (input.force) args.push('--force');
  args.push(targetPath);
  await runGit(repoPath, args);
}

function resolveRelativeRepoPaths(
  repoPath: string,
  paths: readonly string[],
): string[] {
  const canonicalRoot = fs.realpathSync(repoPath);
  return paths.map((p) => {
    const abs = assertPathWithinRoot(repoPath, p, { allowGitMetadata: false });
    return path.relative(canonicalRoot, abs);
  });
}

export async function stageFiles(repoPath: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  const relPaths = resolveRelativeRepoPaths(repoPath, paths);
  await runGit(repoPath, ['add', '--', ...relPaths]);
}

export async function unstageFiles(repoPath: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  const relPaths = resolveRelativeRepoPaths(repoPath, paths);
  const res = await runGit(repoPath, ['restore', '--staged', '--', ...relPaths], {
    allowNonZero: true,
  });
  if (res.exitCode !== 0) {
    await runGit(repoPath, ['rm', '--cached', '--', ...relPaths]);
  }
}

export async function discardFiles(repoPath: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  const relPaths = resolveRelativeRepoPaths(repoPath, paths);
  await runGit(repoPath, ['restore', '--worktree', '--', ...relPaths]);
}

export async function commitChanges(
  repoPath: string,
  options: {
    readonly message: string;
    readonly paths?: readonly string[];
    readonly disableHooks?: boolean;
    readonly onlyStaged?: boolean;
  },
): Promise<string> {
  const disableHooks = options.disableHooks ?? true;
  if (options.paths && options.paths.length > 0) {
    const relPaths = resolveRelativeRepoPaths(repoPath, options.paths);
    await runGit(repoPath, ['add', '--', ...relPaths]);
  } else if (!options.onlyStaged) {
    await runGit(repoPath, ['add', '-A']);
  }

  const commitArgs: string[] = [];
  if (disableHooks) {
    commitArgs.push('-c', 'core.hooksPath=/dev/null');
  }
  commitArgs.push('commit', '-m', options.message);
  await runGit(repoPath, commitArgs);

  const rev = await runGit(repoPath, ['rev-parse', 'HEAD']);
  return rev.stdout.trim();
}

export async function createHiddenCheckpoint(
  repoPath: string,
  checkpointId: string,
): Promise<GitCheckpoint> {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(checkpointId)) {
    throw new GitOperationError(
      'INVALID_CHECKPOINT_ID',
      'Checkpoint ID must match ^[A-Za-z0-9._-]{1,80}$',
    );
  }

  const tempIndex = path.join(os.tmpdir(), `sapcode-idx-${crypto.randomUUID()}`);
  try {
    await runGit(repoPath, ['add', '-A'], { env: { GIT_INDEX_FILE: tempIndex } });
    const treeRes = await runGit(repoPath, ['write-tree'], { env: { GIT_INDEX_FILE: tempIndex } });
    const treeSha = treeRes.stdout.trim();

    const headRes = await runGit(repoPath, ['rev-parse', '--verify', 'HEAD'], { allowNonZero: true });
    const commitTreeArgs = ['commit-tree', treeSha];
    if (headRes.exitCode === 0 && headRes.stdout.trim().length > 0) {
      commitTreeArgs.push('-p', headRes.stdout.trim());
    }
    commitTreeArgs.push('-m', `sapcode checkpoint ${checkpointId}`);

    const commitRes = await runGit(repoPath, commitTreeArgs);
    const commitSha = commitRes.stdout.trim();
    const refName = `refs/sapcode/checkpoints/${checkpointId}`;
    await runGit(repoPath, ['update-ref', refName, commitSha]);

    return {
      id: checkpointId,
      refName,
      commitSha,
      createdAt: new Date().toISOString(),
    };
  } finally {
    fs.rmSync(tempIndex, { force: true });
  }
}

export async function listHiddenCheckpoints(repoPath: string): Promise<GitCheckpoint[]> {
  const res = await runGit(repoPath, [
    'for-each-ref',
    '--format=%(refname)\t%(objectname)\t%(creatordate:iso-strict)',
    'refs/sapcode/checkpoints/',
  ]);
  const lines = res.stdout.trim().split(/\r?\n/).filter((l) => l.length > 0);
  return lines.map((line) => {
    const [refName = '', commitSha = '', createdAt = new Date().toISOString()] = line.split('\t');
    const id = refName.replace(/^refs\/sapcode\/checkpoints\//, '');
    return { id, refName, commitSha, createdAt };
  });
}

export async function restoreHiddenCheckpoint(
  repoPath: string,
  checkpointId: string,
): Promise<{ readonly restored: true; readonly checkpointId: string; readonly commitSha: string }> {
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(checkpointId)) {
    throw new GitOperationError(
      'INVALID_CHECKPOINT_ID',
      'Checkpoint ID must match ^[A-Za-z0-9._-]{1,80}$',
    );
  }
  const refName = `refs/sapcode/checkpoints/${checkpointId}`;
  const rev = await runGit(repoPath, ['rev-parse', '--verify', refName]);
  const commitSha = rev.stdout.trim();
  await runGit(repoPath, ['checkout', commitSha, '--', '.']);
  await runGit(repoPath, ['reset']);
  return { restored: true, checkpointId, commitSha };
}

export async function mergeBranch(
  repoPath: string,
  branchName: string,
): Promise<{ readonly merged: boolean; readonly conflicts: readonly string[] }> {
  const res = await runGit(
    repoPath,
    ['-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', branchName, '-m', `Merge ${branchName}`],
    { allowNonZero: true },
  );
  if (res.exitCode === 0) {
    return { merged: true, conflicts: [] };
  }
  const status = await getGitStatus(repoPath);
  if (status.conflicts.length > 0) {
    return { merged: false, conflicts: status.conflicts };
  }
  throw new GitOperationError('GIT_COMMAND_FAILED', `git merge failed: ${res.stderr.trim()}`);
}

export async function abortMerge(repoPath: string): Promise<void> {
  await runGit(repoPath, ['merge', '--abort']);
}

function assertValidBranchName(branch: string): string {
  const trimmed = branch.trim();
  if (
    !/^[A-Za-z0-9._/-]{1,200}$/.test(trimmed) ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed.includes('..') ||
    trimmed.includes('//')
  ) {
    throw new GitOperationError('INVALID_BRANCH_NAME', `Invalid branch name: ${branch}`);
  }
  return trimmed;
}

export async function listBranches(repoPath: string): Promise<GitBranchInfo[]> {
  const res = await runGit(
    repoPath,
    [
      'for-each-ref',
      '--format=%(HEAD)\t%(refname:short)\t%(objectname:short)\t%(upstream:short)',
      'refs/heads',
    ],
    { allowNonZero: true },
  );
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];
  const lines = res.stdout.trim().split(/\r?\n/).filter((l) => l.length > 0);
  const branches: GitBranchInfo[] = [];
  for (const line of lines) {
    const [head = '', name = '', commitSha = '', upstream = ''] = line.split('\t');
    if (!name) continue;
    branches.push({
      name,
      current: head === '*',
      commitSha,
      upstream: upstream.length > 0 ? upstream : null,
    });
  }
  return branches;
}

export async function switchBranch(
  repoPath: string,
  input: GitSwitchBranchInput,
): Promise<GitStatus> {
  const targetBranch = assertValidBranchName(input.branch);
  const args = ['checkout'];
  if (input.create) {
    args.push('-b', targetBranch);
    if (input.baseRef) {
      args.push(assertValidBranchName(input.baseRef));
    }
  } else {
    args.push(targetBranch);
  }
  await runGit(repoPath, args);
  return await getGitStatus(repoPath);
}

export async function getCommitLog(repoPath: string, limit = 25): Promise<GitLogEntry[]> {
  const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
  const res = await runGit(
    repoPath,
    ['log', '-n', String(bounded), '--format=%H\x1f%h\x1f%an\x1f%aI\x1f%s'],
    { allowNonZero: true },
  );
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];
  const entries: GitLogEntry[] = [];
  for (const line of res.stdout.trim().split(/\r?\n/)) {
    if (!line) continue;
    const [sha = '', shortSha = '', author = '', date = '', subject = ''] = line.split('\x1f');
    if (!sha) continue;
    entries.push({ sha, shortSha, author, date, subject });
  }
  return entries;
}

export async function applyHunkPatch(
  repoPath: string,
  patch: string,
  action: 'stage' | 'unstage' | 'discard',
): Promise<GitStatus> {
  if (!patch.includes('diff --git ') || !patch.includes('@@ ')) {
    throw new GitOperationError(
      'INVALID_PATCH',
      'Hunk patch must include diff header and @@ hunk range',
    );
  }
  const normalizedPatch = patch.endsWith('\n') ? patch : `${patch}\n`;
  const args =
    action === 'stage'
      ? ['apply', '--cached', '--unidiff-zero', '-']
      : action === 'unstage'
        ? ['apply', '--cached', '-R', '--unidiff-zero', '-']
        : ['apply', '-R', '--unidiff-zero', '-'];
  await runGit(repoPath, args, { stdin: normalizedPatch });
  return await getGitStatus(repoPath);
}
