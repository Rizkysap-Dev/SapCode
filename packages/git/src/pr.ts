import { spawn } from 'node:child_process';
import type {
  CreateGitPrInput,
  GeneratePrDraftResponse,
  GitHubIssueComment,
  GitHubIssueDetail,
  GitHubIssuesListResponse,
  GitHubIssueSummary,
  GitHubItemKind,
  GitPrCheck,
  GitPrStatusResponse,
  GitPullRequestInfo,
  GitStatus,
} from '@sapcode/contracts';
import { getCommitLog, getGitDiff, getGitStatus, GitOperationError } from './driver.js';

function inferCommitScope(files: readonly string[]): string | undefined {
  const scopes = new Set<string>();
  for (const file of files) {
    const parts = file.split('/').filter(Boolean);
    if ((parts[0] === 'packages' || parts[0] === 'apps' || parts[0] === 'native') && parts[1]) {
      scopes.add(parts[1]);
    } else if (parts[0] === 'scripts' || parts[0] === 'docs') {
      scopes.add(parts[0]);
    }
  }
  if (scopes.size === 1) {
    return Array.from(scopes)[0];
  }
  return undefined;
}

/**
 * Generates a concise conventional commit message from the current git diff and file status.
 */
export function synthesizeCommitMessage(
  diff: string,
  status: GitStatus,
  staged: boolean,
): string {
  const targetFiles = status.files.filter((f) =>
    staged ? f.indexStatus !== ' ' && f.indexStatus !== '?' : true,
  );
  const paths = targetFiles.map((f) => f.path);
  if (paths.length === 0) {
    return 'chore: update repository changes';
  }

  const allDocs = paths.every((p) => p.endsWith('.md') || p.startsWith('docs/'));
  const allTests = paths.every(
    (p) => p.includes('__tests__/') || /\.(test|spec)\.[cm]?[jt]sx?$/u.test(p),
  );
  const hasAdded = targetFiles.some(
    (f) => f.indexStatus === 'A' || f.worktreeStatus === '?' || f.indexStatus === '?',
  );
  const allDeleted = targetFiles.every(
    (f) => f.indexStatus === 'D' || f.worktreeStatus === 'D',
  );
  const lowerDiff = diff.toLowerCase();
  const hasFixSignal =
    /\b(?:fix|bug|error|guard|prevent|hotfix|crash|fallback)\b/iu.test(lowerDiff) ||
    paths.some((p) => /\bfix\b/iu.test(p));

  let addedLines = 0;
  let removedLines = 0;
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith('+') && !line.startsWith('+++')) addedLines += 1;
    if (line.startsWith('-') && !line.startsWith('---')) removedLines += 1;
  }

  let type = 'chore';
  if (allDocs) {
    type = 'docs';
  } else if (allTests) {
    type = 'test';
  } else if (allDeleted) {
    type = 'refactor';
  } else if (hasAdded) {
    type = 'feat';
  } else if (hasFixSignal && addedLines <= 60) {
    type = 'fix';
  } else if (addedLines > removedLines) {
    type = 'feat';
  }

  const scope = inferCommitScope(paths);
  const prefix = scope ? `${type}(${scope}):` : `${type}:`;
  const basenames = paths.map((p) => p.split('/').pop() ?? p);
  const verb = allDeleted ? 'remove' : hasAdded && targetFiles.every((f) => f.indexStatus === 'A' || f.worktreeStatus === '?') ? 'add' : 'update';

  let subject: string;
  if (basenames.length === 1) {
    subject = `${prefix} ${verb} ${basenames[0]}`;
  } else if (basenames.length === 2) {
    const candidate = `${prefix} ${verb} ${basenames[0]} and ${basenames[1]}`;
    subject = candidate.length <= 72 ? candidate : `${prefix} ${verb} 2 files`;
  } else {
    subject = `${prefix} ${verb} ${basenames.length} files`;
  }

  return subject.slice(0, 72);
}

interface RawPrCheck {
  readonly name?: unknown;
  readonly context?: unknown;
  readonly status?: unknown;
  readonly state?: unknown;
  readonly conclusion?: unknown;
}

export function parseGhPrJson(raw: string): GitPullRequestInfo | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const number = typeof parsed.number === 'number' ? parsed.number : Number(parsed.number);
  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
  const state = typeof parsed.state === 'string' ? parsed.state.trim() : 'OPEN';
  const headRefName = typeof parsed.headRefName === 'string' ? parsed.headRefName.trim() : '';
  const baseRefName = typeof parsed.baseRefName === 'string' ? parsed.baseRefName.trim() : 'main';
  if (!Number.isFinite(number) || number <= 0 || !title || !url || !headRefName) {
    return null;
  }

  const checksRaw = Array.isArray(parsed.statusCheckRollup)
    ? (parsed.statusCheckRollup as RawPrCheck[])
    : [];
  const checks: GitPrCheck[] = [];
  for (const item of checksRaw) {
    if (!item || typeof item !== 'object') continue;
    const name =
      typeof item.name === 'string' && item.name.trim()
        ? item.name.trim()
        : typeof item.context === 'string' && item.context.trim()
          ? item.context.trim()
          : '';
    if (!name) continue;
    const status =
      typeof item.status === 'string' && item.status.trim()
        ? item.status.trim()
        : typeof item.state === 'string' && item.state.trim()
          ? item.state.trim()
          : 'UNKNOWN';
    const conclusion =
      typeof item.conclusion === 'string' && item.conclusion.trim()
        ? item.conclusion.trim()
        : undefined;
    checks.push({
      name,
      status,
      ...(conclusion !== undefined ? { conclusion } : {}),
    });
  }

  return {
    number,
    title,
    url,
    state,
    isDraft: parsed.isDraft === true,
    headRefName,
    baseRefName,
    ...(typeof parsed.reviewDecision === 'string' && parsed.reviewDecision.trim()
      ? { reviewDecision: parsed.reviewDecision.trim() }
      : {}),
    ...(typeof parsed.mergeable === 'string' && parsed.mergeable.trim()
      ? { mergeable: parsed.mergeable.trim() }
      : {}),
    checks,
  };
}

function execGh(
  cwd: string,
  command: string,
  args: readonly string[],
  timeoutMs = 5_000,
): Promise<{
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(command, [...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        exitCode: null,
        stdout,
        stderr,
        errorCode: 'ETIMEDOUT',
        errorMessage: `gh timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: null,
        stdout,
        stderr,
        ...(err.code ? { errorCode: err.code } : {}),
        errorMessage: err.message,
      });
    });
    child.on('exit', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, stdout, stderr });
    });
  });
}

export async function getPullRequestStatus(
  repoRoot: string,
  ghCommand = 'gh',
): Promise<GitPrStatusResponse> {
  const status = await getGitStatus(repoRoot).catch(() => null);
  const branch = status?.branch ?? null;

  const ver = await execGh(repoRoot, ghCommand, ['--version'], 3_000);
  if (ver.errorCode === 'ENOENT' || ver.exitCode === null) {
    return {
      ghAvailable: false,
      authenticated: false,
      branch,
      pr: null,
      diagnostic: 'GitHub CLI (gh) not found on PATH.',
    };
  }

  const view = await execGh(
    repoRoot,
    ghCommand,
    [
      'pr',
      'view',
      '--json',
      'number,title,url,state,isDraft,headRefName,baseRefName,reviewDecision,mergeable,statusCheckRollup',
    ],
    5_000,
  );
  if (view.exitCode === 0) {
    return {
      ghAvailable: true,
      authenticated: true,
      branch,
      pr: parseGhPrJson(view.stdout),
    };
  }

  const errText = (view.stderr || view.stdout || view.errorMessage || '').trim();
  if (/not logged|auth login|authentication/iu.test(errText)) {
    return {
      ghAvailable: true,
      authenticated: false,
      branch,
      pr: null,
      diagnostic: 'Run `gh auth login` to enable PR status & creation.',
    };
  }

  return {
    ghAvailable: true,
    authenticated: true,
    branch,
    pr: null,
    ...(errText ? { diagnostic: errText } : {}),
  };
}

export async function createPullRequest(
  repoRoot: string,
  input: CreateGitPrInput,
  ghCommand = 'gh',
): Promise<GitPullRequestInfo> {
  const args = [
    'pr',
    'create',
    '--title',
    input.title,
    '--body',
    input.body,
    ...(input.base ? ['--base', input.base] : []),
    ...(input.draft ? ['--draft'] : []),
  ];
  const created = await execGh(repoRoot, ghCommand, args, 15_000);
  if (created.exitCode !== 0) {
    throw new GitOperationError(
      'GIT_COMMAND_FAILED',
      (created.stderr || created.stdout || created.errorMessage || 'gh pr create failed').trim(),
    );
  }

  const refreshed = await getPullRequestStatus(repoRoot, ghCommand);
  if (refreshed.pr) {
    return refreshed.pr;
  }

  const urlMatch = created.stdout.match(/https:\/\/\S+/u);
  const prUrl = urlMatch?.[0] ?? 'https://github.com';
  const numMatch = prUrl.match(/\/pull\/(\d+)/u);
  const prNumber = numMatch?.[1] ? Number(numMatch[1]) : 1;
  return {
    number: prNumber,
    title: input.title,
    url: prUrl,
    state: 'OPEN',
    isDraft: input.draft,
    headRefName: refreshed.branch ?? 'HEAD',
    baseRefName: input.base ?? 'main',
    checks: [],
  };
}

export async function synthesizePrDraft(repoRoot: string): Promise<GeneratePrDraftResponse> {
  const [status, logs, diffRes] = await Promise.all([
    getGitStatus(repoRoot),
    getCommitLog(repoRoot, 10).catch(() => []),
    getGitDiff(repoRoot, { staged: false }).catch(() => ({ diff: '', staged: false })),
  ]);

  const stagedCount = status.files.filter(
    (f) => f.indexStatus !== ' ' && f.indexStatus !== '?',
  ).length;
  const fallbackTitle = synthesizeCommitMessage(diffRes.diff, status, stagedCount > 0 && status.files.length === stagedCount);
  const title =
    logs[0]?.subject && logs[0].subject.trim().length > 0 && logs[0].subject.length <= 120
      ? logs[0].subject.trim()
      : fallbackTitle;

  const lines: string[] = ['## Summary'];
  if (logs.length > 0) {
    lines.push('', '### Recent Commits');
    for (const entry of logs.slice(0, 6)) {
      lines.push(`- \`${entry.shortSha}\` ${entry.subject}`);
    }
  }
  if (status.files.length > 0) {
    lines.push('', '### Working Tree Changes');
    for (const f of status.files.slice(0, 15)) {
      lines.push(`- \`${f.path}\``);
    }
  }
  if (logs.length === 0 && status.files.length === 0) {
    lines.push('', '- Update workspace implementation.');
  }

  return {
    title,
    body: lines.join('\n'),
    branch: status.branch,
    commits: logs.length,
    filesChanged: status.files.length,
  };
}

function extractGhAuthorLogin(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const login = (raw as { login?: unknown }).login;
    if (typeof login === 'string' && login.trim()) return login.trim();
  }
  return 'unknown';
}

function extractGhLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const labels: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      labels.push(item.trim());
    } else if (item && typeof item === 'object') {
      const name = (item as { name?: unknown }).name;
      if (typeof name === 'string' && name.trim()) {
        labels.push(name.trim());
      }
    }
  }
  return labels;
}

export function parseGhIssueListJson(raw: string, kind: GitHubItemKind): GitHubIssueSummary[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const items: GitHubIssueSummary[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const number = typeof obj.number === 'number' ? obj.number : Number(obj.number);
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    const state = typeof obj.state === 'string' ? obj.state.trim() : 'OPEN';
    const updatedAt =
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : new Date(0).toISOString();
    if (!Number.isInteger(number) || number <= 0 || !title || !url) continue;
    items.push({
      number,
      title,
      state,
      url,
      author: extractGhAuthorLogin(obj.author),
      labels: extractGhLabels(obj.labels),
      kind,
      updatedAt,
    });
  }
  return items;
}

export function parseGhIssueDetailJson(raw: string, kind: GitHubItemKind): GitHubIssueDetail | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const number = typeof obj.number === 'number' ? obj.number : Number(obj.number);
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  const state = typeof obj.state === 'string' ? obj.state.trim() : 'OPEN';
  const body = typeof obj.body === 'string' ? obj.body : '';
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : new Date(0).toISOString();
  if (!Number.isInteger(number) || number <= 0 || !title || !url) return null;

  const comments: GitHubIssueComment[] = [];
  if (Array.isArray(obj.comments)) {
    for (const c of obj.comments) {
      if (!c || typeof c !== 'object') continue;
      const cObj = c as Record<string, unknown>;
      const cBody = typeof cObj.body === 'string' ? cObj.body.trim() : '';
      if (!cBody) continue;
      comments.push({
        author: extractGhAuthorLogin(cObj.author),
        body: cBody,
        createdAt:
          typeof cObj.createdAt === 'string' && cObj.createdAt.trim()
            ? cObj.createdAt.trim()
            : updatedAt,
      });
    }
  }

  return {
    number,
    title,
    state,
    url,
    author: extractGhAuthorLogin(obj.author),
    labels: extractGhLabels(obj.labels),
    kind,
    updatedAt,
    body,
    comments,
  };
}

export function formatGitHubDetailAsContext(detail: GitHubIssueDetail): string {
  const lines = [
    `GitHub ${detail.kind === 'pr' ? 'Pull Request' : 'Issue'} #${detail.number}: ${detail.title}`,
    `URL: ${detail.url}`,
    `Author: @${detail.author} · State: ${detail.state}`,
    ...(detail.labels.length > 0 ? [`Labels: ${detail.labels.join(', ')}`] : []),
    '',
    detail.body.trim() || '(No description provided.)',
  ];
  if (detail.comments.length > 0) {
    lines.push('', '--- Recent Discussion ---');
    for (const c of detail.comments.slice(-6)) {
      lines.push(`@${c.author}: ${c.body.slice(0, 600)}`);
    }
  }
  return lines.join('\n').slice(0, 14_000);
}

export async function listGitHubIssuesAndPrs(
  repoRoot: string,
  limit = 15,
  ghCommand = 'gh',
): Promise<GitHubIssuesListResponse> {
  const ver = await execGh(repoRoot, ghCommand, ['--version'], 3_000);
  if (ver.errorCode === 'ENOENT' || ver.exitCode === null) {
    return {
      ghAvailable: false,
      authenticated: false,
      items: [],
      diagnostic: 'GitHub CLI (gh) not found on PATH.',
    };
  }

  const perKindLimit = Math.max(1, Math.min(25, Math.ceil(limit / 2)));
  const [issuesRes, prsRes] = await Promise.all([
    execGh(
      repoRoot,
      ghCommand,
      [
        'issue',
        'list',
        '--limit',
        String(perKindLimit),
        '--json',
        'number,title,state,url,author,labels,updatedAt',
      ],
      5_000,
    ),
    execGh(
      repoRoot,
      ghCommand,
      [
        'pr',
        'list',
        '--limit',
        String(perKindLimit),
        '--json',
        'number,title,state,url,author,labels,updatedAt',
      ],
      5_000,
    ),
  ]);

  const combinedErr = `${issuesRes.stderr}\n${prsRes.stderr}`.trim();
  if (/not logged into|gh auth login|authentication/iu.test(combinedErr)) {
    return {
      ghAvailable: true,
      authenticated: false,
      items: [],
      diagnostic: 'Run `gh auth login` to browse GitHub issues & PRs.',
    };
  }

  const items = [
    ...(issuesRes.exitCode === 0 ? parseGhIssueListJson(issuesRes.stdout, 'issue') : []),
    ...(prsRes.exitCode === 0 ? parseGhIssueListJson(prsRes.stdout, 'pr') : []),
  ]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);

  const diagnostic =
    issuesRes.exitCode !== 0 && prsRes.exitCode !== 0 && combinedErr
      ? combinedErr.split(/\r?\n/u)[0]
      : undefined;

  return {
    ghAvailable: true,
    authenticated: true,
    items,
    ...(diagnostic ? { diagnostic } : {}),
  };
}

export async function getGitHubIssueOrPrDetail(
  repoRoot: string,
  number: number,
  kind: GitHubItemKind,
  ghCommand = 'gh',
): Promise<{
  readonly ok: true;
  readonly detail: GitHubIssueDetail;
} | {
  readonly ok: false;
  readonly diagnostic: string;
}> {
  const subcmd = kind === 'pr' ? 'pr' : 'issue';
  const res = await execGh(
    repoRoot,
    ghCommand,
    [
      subcmd,
      'view',
      String(number),
      '--json',
      'number,title,state,url,author,labels,updatedAt,body,comments',
    ],
    6_000,
  );
  if (res.errorCode === 'ENOENT' || res.exitCode === null) {
    return { ok: false, diagnostic: 'GitHub CLI (gh) not found on PATH.' };
  }
  if (res.exitCode !== 0) {
    return {
      ok: false,
      diagnostic: (res.stderr || res.stdout || res.errorMessage || `gh ${subcmd} view failed`).trim(),
    };
  }
  const parsed = parseGhIssueDetailJson(res.stdout, kind);
  if (!parsed) {
    return { ok: false, diagnostic: `Failed to parse gh ${subcmd} view output.` };
  }
  return { ok: true, detail: parsed };
}
