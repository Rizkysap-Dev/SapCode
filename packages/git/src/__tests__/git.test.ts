import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  abortMerge,
  applyHunkPatch,
  commitChanges,
  computeRepoHooksDigest,
  createHiddenCheckpoint,
  createWorktree,
  discardFiles,
  getCommitLog,
  getGitDiff,
  getGitStatus,
  GitOperationError,
  listBranches,
  listHiddenCheckpoints,
  listWorktrees,
  mergeBranch,
  removeWorktree,
  restoreHiddenCheckpoint,
  runGit,
  stageFiles,
  switchBranch,
  unstageFiles,
} from '../index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function initRepo(): Promise<string> {
  const repoDir = makeTempDir('sapcode-git-repo-');
  await runGit(repoDir, ['init', '-b', 'main']);
  await runGit(repoDir, ['config', 'core.autocrlf', 'false']);
  await runGit(repoDir, ['config', 'user.name', 'SapCode Test']);
  await runGit(repoDir, ['config', 'user.email', 'test@sapcode.local']);
  fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const value = "base";\n');
  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'chore: init']);
  return repoDir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@sapcode/git worktrees, checkpoints & safety', () => {
  it('manages parallel worktrees, enforces dirty removal guard, and surfaces merge conflicts', async () => {
    const repoDir = await initRepo();
    const wtRoot = makeTempDir('sapcode-git-wts-');
    const wtA = path.join(wtRoot, 'wt-a');
    const wtB = path.join(wtRoot, 'wt-b');

    await createWorktree(repoDir, { branchName: 'feat/a', worktreePath: wtA });
    await createWorktree(repoDir, { branchName: 'feat/b', worktreePath: wtB });

    const listed = await listWorktrees(repoDir);
    expect(listed).toHaveLength(3);

    fs.writeFileSync(path.join(wtA, 'app.ts'), 'export const value = "agent-a";\n');
    fs.writeFileSync(path.join(wtB, 'app.ts'), 'export const value = "agent-b";\n');

    const statusB = await getGitStatus(wtB);
    expect(statusB.clean).toBe(false);
    expect(statusB.files.some((f) => f.path === 'app.ts')).toBe(true);

    const diffA = await getGitDiff(wtA, { filePath: 'app.ts' });
    expect(diffA.diff).toContain('-export const value = "base";');
    expect(diffA.diff).toContain('+export const value = "agent-a";');

    // Dirty worktree removal without force MUST fail
    await expect(removeWorktree(repoDir, { worktreePath: wtB, force: false })).rejects.toMatchObject({
      code: 'DIRTY_WORKTREE',
    });

    await commitChanges(wtA, { message: 'feat: agent a' });
    await commitChanges(wtB, { message: 'feat: agent b' });

    const mergeA = await mergeBranch(repoDir, 'feat/a');
    expect(mergeA.merged).toBe(true);

    const mergeB = await mergeBranch(repoDir, 'feat/b');
    expect(mergeB.merged).toBe(false);
    expect(mergeB.conflicts).toContain('app.ts');

    await abortMerge(repoDir);
    await removeWorktree(repoDir, { worktreePath: wtA, force: false });
    await removeWorktree(repoDir, { worktreePath: wtB, force: false });
  });

  it('captures dirty state in hidden-ref checkpoints without polluting branches and hashes repo hooks', async () => {
    const repoDir = await initRepo();
    fs.writeFileSync(path.join(repoDir, 'uncommitted.ts'), 'export const wip = true;\n');

    const cp = await createHiddenCheckpoint(repoDir, 'turn-001');
    expect(cp.refName).toBe('refs/sapcode/checkpoints/turn-001');

    const checkpoints = await listHiddenCheckpoints(repoDir);
    expect(checkpoints.some((c) => c.id === 'turn-001')).toBe(true);

    const branches = await runGit(repoDir, ['branch', '--list']);
    expect(branches.stdout).not.toContain('checkpoints');

    // Hook digest detection + core.hooksPath=/dev/null bypass protection
    const hooksDir = path.join(repoDir, '.git/hooks');
    const preCommit = path.join(hooksDir, 'pre-commit');
    fs.writeFileSync(preCommit, '#!/bin/sh\necho "BLOCKED" >&2\nexit 1\n', { mode: 0o755 });

    const d1 = await computeRepoHooksDigest(repoDir);
    expect(d1.hookFiles).toContain('pre-commit');

    // Default commitChanges disables unapproved repo hooks so failing/malicious pre-commit is not executed
    const sha = await commitChanges(repoDir, { message: 'feat: safe agent commit' });
    expect(sha.length).toBeGreaterThanOrEqual(7);

    fs.writeFileSync(preCommit, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const d2 = await computeRepoHooksDigest(repoDir);
    expect(d2.digest).not.toBe(d1.digest);

    // Invalid checkpoint ID rejected
    await expect(createHiddenCheckpoint(repoDir, '../bad')).rejects.toBeInstanceOf(GitOperationError);
  });

  it('stages, unstages, discards, and commits staged changes cleanly', async () => {
    const repoDir = await initRepo();
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const value = "edited";\n');
    fs.writeFileSync(path.join(repoDir, 'extra.ts'), 'export const extra = 1;\n');

    await stageFiles(repoDir, ['app.ts']);
    let status = await getGitStatus(repoDir);
    const appFile = status.files.find((f) => f.path === 'app.ts');
    expect(appFile?.indexStatus).toBe('M');
    const stagedDiff = await getGitDiff(repoDir, { staged: true });
    expect(stagedDiff.diff).toContain('+export const value = "edited";');

    await unstageFiles(repoDir, ['app.ts']);
    status = await getGitStatus(repoDir);
    expect(status.files.find((f) => f.path === 'app.ts')?.worktreeStatus).toBe('M');

    await discardFiles(repoDir, ['app.ts']);
    expect(fs.readFileSync(path.join(repoDir, 'app.ts'), 'utf8')).toBe('export const value = "base";\n');

    await stageFiles(repoDir, ['extra.ts']);
    const sha = await commitChanges(repoDir, { message: 'feat: commit staged extra', onlyStaged: true });
    expect(sha.length).toBeGreaterThanOrEqual(7);
    status = await getGitStatus(repoDir);
    expect(status.clean).toBe(true);
  });

  it('synthesizes unified diff for untracked files and restores hidden checkpoints cleanly', async () => {
    const repoDir = await initRepo();
    fs.writeFileSync(path.join(repoDir, 'new-feature.ts'), 'export const feature = "alpha";\n');

    const allDiff = await getGitDiff(repoDir);
    expect(allDiff.diff).toContain('--- /dev/null');
    expect(allDiff.diff).toContain('+++ b/new-feature.ts');
    expect(allDiff.diff).toContain('+export const feature = "alpha";');

    const singleDiff = await getGitDiff(repoDir, { filePath: 'new-feature.ts' });
    expect(singleDiff.diff).toContain('+export const feature = "alpha";');

    // Capture checkpoint before modifying app.ts, modify app.ts, then restore checkpoint
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const value = "checkpoint-state";\n');
    await createHiddenCheckpoint(repoDir, 'cp-restore-1');

    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const value = "later-edit";\n');
    const restoreRes = await restoreHiddenCheckpoint(repoDir, 'cp-restore-1');
    expect(restoreRes.restored).toBe(true);
    expect(fs.readFileSync(path.join(repoDir, 'app.ts'), 'utf8')).toBe(
      'export const value = "checkpoint-state";\n',
    );
    await expect(restoreHiddenCheckpoint(repoDir, '../bad')).rejects.toBeInstanceOf(GitOperationError);
  });

  it('lists branches, switches branches, reads commit log, and applies per-hunk patches', async () => {
    const repoDir = await initRepo();
    const initialBranches = await listBranches(repoDir);
    const defaultBranch = initialBranches.find((b) => b.current)?.name;
    expect(defaultBranch).toBeTruthy();

    // Create & switch to a feature branch
    const swStatus = await switchBranch(repoDir, { branch: 'feat/hunk-test', create: true });
    expect(swStatus.branch).toBe('feat/hunk-test');
    await expect(switchBranch(repoDir, { branch: 'bad..branch' })).rejects.toBeInstanceOf(
      GitOperationError,
    );

    // Create 15-line tracked file
    const multiPath = path.join(repoDir, 'multi.ts');
    const baseLines = Array.from({ length: 15 }, (_, idx) => `export const line${idx + 1} = ${idx + 1};`);
    fs.writeFileSync(multiPath, `${baseLines.join('\n')}\n`);
    await commitChanges(repoDir, { message: 'feat: add multi.ts for hunk tests' });

    const logEntries = await getCommitLog(repoDir, 10);
    expect(logEntries.length).toBeGreaterThanOrEqual(2);
    expect(logEntries[0]?.subject).toBe('feat: add multi.ts for hunk tests');

    // Modify line 1 and line 15 (2 distinct hunks)
    const editedLines = [...baseLines];
    editedLines[0] = 'export const line1 = 100;';
    editedLines[14] = 'export const line15 = 1500;';
    fs.writeFileSync(multiPath, `${editedLines.join('\n')}\n`);

    const fullDiff = await getGitDiff(repoDir, { filePath: 'multi.ts' });
    const diffLines = fullDiff.diff.split(/\r?\n/);
    const firstHunkIdx = diffLines.findIndex((l) => l.startsWith('@@ '));
    const secondHunkIdx = diffLines.findIndex((l, idx) => idx > firstHunkIdx && l.startsWith('@@ '));
    expect(firstHunkIdx).toBeGreaterThan(0);
    expect(secondHunkIdx).toBeGreaterThan(firstHunkIdx);

    const header = diffLines.slice(0, firstHunkIdx);
    const hunk1 = diffLines.slice(firstHunkIdx, secondHunkIdx);
    const hunk1Patch = `${[...header, ...hunk1].join('\n')}\n`;

    // Stage ONLY hunk 1
    await applyHunkPatch(repoDir, hunk1Patch, 'stage');
    const stagedDiff = await getGitDiff(repoDir, { staged: true, filePath: 'multi.ts' });
    const remainingUnstaged = await getGitDiff(repoDir, { staged: false, filePath: 'multi.ts' });
    expect(stagedDiff.diff).toContain('+export const line1 = 100;');
    expect(stagedDiff.diff).not.toContain('1500');
    expect(remainingUnstaged.diff).toContain('+export const line15 = 1500;');
    expect(remainingUnstaged.diff).not.toContain('100;');

    // Unstage hunk 1 -> Discard hunk 1 -> only line15 remains edited
    await applyHunkPatch(repoDir, hunk1Patch, 'unstage');
    await applyHunkPatch(repoDir, hunk1Patch, 'discard');
    const contentAfterDiscard = fs.readFileSync(multiPath, 'utf8');
    expect(contentAfterDiscard).toContain('export const line1 = 1;');
    expect(contentAfterDiscard).toContain('export const line15 = 1500;');

    // Discard cleanups & switch back to default branch
    await discardFiles(repoDir, ['multi.ts']);
    const backStatus = await switchBranch(repoDir, { branch: defaultBranch! });
    expect(backStatus.branch).toBe(defaultBranch);
  });
});
