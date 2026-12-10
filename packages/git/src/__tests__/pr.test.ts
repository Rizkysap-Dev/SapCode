import { describe, expect, it } from 'vitest';
import type { GitStatus } from '@sapcode/contracts';
import {
  formatGitHubDetailAsContext,
  parseGhIssueDetailJson,
  parseGhIssueListJson,
  parseGhPrJson,
  synthesizeCommitMessage,
} from '../pr.js';

function makeStatus(files: GitStatus['files']): GitStatus {
  return {
    branch: 'feat/v02',
    headSha: 'abc1234',
    ahead: 0,
    behind: 0,
    clean: files.length === 0,
    files,
    conflicts: [],
  };
}

describe('@sapcode/git PR & commit message helpers', () => {
  it('synthesizes conventional commit messages across feat, fix, docs, and test diffs', () => {
    expect(
      synthesizeCommitMessage(
        '+export const hello = 1;\n',
        makeStatus([{ path: 'apps/desktop/src/renderer/ChatPanel.tsx', indexStatus: 'A', worktreeStatus: ' ', unmerged: false }]),
        true,
      ),
    ).toBe('feat(desktop): add ChatPanel.tsx');

    expect(
      synthesizeCommitMessage(
        '+// docs\n',
        makeStatus([{ path: 'docs/OPERATIONS_AND_RECOVERY.md', indexStatus: 'M', worktreeStatus: ' ', unmerged: false }]),
        true,
      ),
    ).toBe('docs(docs): update OPERATIONS_AND_RECOVERY.md');

    expect(
      synthesizeCommitMessage(
        '+it("works", () => {});\n',
        makeStatus([{ path: 'packages/core/src/__tests__/pr.test.ts', indexStatus: 'M', worktreeStatus: ' ', unmerged: false }]),
        true,
      ),
    ).toBe('test(core): update pr.test.ts');

    expect(
      synthesizeCommitMessage(
        '+if (!guard) return; // fix crash\n',
        makeStatus([{ path: 'packages/git/src/driver.ts', indexStatus: 'M', worktreeStatus: ' ', unmerged: false }]),
        true,
      ),
    ).toBe('fix(git): update driver.ts');
  });

  it('parses gh pr view JSON payload including CI check rollup', () => {
    const parsed = parseGhPrJson(
      JSON.stringify({
        number: 42,
        title: 'feat(core): add subscription providers',
        url: 'https://github.com/example/sapcode/pull/42',
        state: 'OPEN',
        isDraft: false,
        headRefName: 'feat/providers',
        baseRefName: 'main',
        reviewDecision: 'APPROVED',
        mergeable: 'MERGEABLE',
        statusCheckRollup: [
          { name: 'pnpm check', status: 'COMPLETED', conclusion: 'SUCCESS' },
          { context: 'rust-clippy', state: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
      }),
    );

    expect(parsed).toEqual({
      number: 42,
      title: 'feat(core): add subscription providers',
      url: 'https://github.com/example/sapcode/pull/42',
      state: 'OPEN',
      isDraft: false,
      headRefName: 'feat/providers',
      baseRefName: 'main',
      reviewDecision: 'APPROVED',
      mergeable: 'MERGEABLE',
      checks: [
        { name: 'pnpm check', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'rust-clippy', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ],
    });
  });

  it('parses gh issue/pr list and detail JSON and formats context cleanly', () => {
    const list = parseGhIssueListJson(
      JSON.stringify([
        {
          number: 108,
          title: 'Fix OAuth token refresh loop',
          state: 'OPEN',
          url: 'https://github.com/example/sapcode/issues/108',
          author: { login: 'rizky' },
          labels: [{ name: 'bug' }, { name: 'auth' }],
          updatedAt: '2026-12-10T10:00:00Z',
        },
      ]),
      'issue',
    );
    expect(list).toHaveLength(1);
    expect(list[0]?.author).toBe('rizky');
    expect(list[0]?.labels).toEqual(['bug', 'auth']);

    const detail = parseGhIssueDetailJson(
      JSON.stringify({
        number: 108,
        title: 'Fix OAuth token refresh loop',
        state: 'OPEN',
        url: 'https://github.com/example/sapcode/issues/108',
        author: { login: 'rizky' },
        labels: [{ name: 'bug' }],
        updatedAt: '2026-12-10T10:00:00Z',
        body: 'Refresh token spins infinitely when expired.',
        comments: [{ author: { login: 'reviewer' }, body: 'Reproduced on macOS.', createdAt: '2026-12-10T11:00:00Z' }],
      }),
      'issue',
    );
    expect(detail?.comments).toHaveLength(1);
    const formatted = formatGitHubDetailAsContext(detail!);
    expect(formatted).toContain('GitHub Issue #108: Fix OAuth token refresh loop');
    expect(formatted).toContain('@reviewer: Reproduced on macOS.');
  });
});
