import { z } from 'zod';

export const GitFileChangeSchema = z.object({
  path: z.string().min(1),
  indexStatus: z.string(),
  worktreeStatus: z.string(),
  unmerged: z.boolean(),
});
export type GitFileChange = z.infer<typeof GitFileChangeSchema>;

export const GitStatusSchema = z.object({
  branch: z.string().nullable(),
  headSha: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  clean: z.boolean(),
  files: z.array(GitFileChangeSchema),
  conflicts: z.array(z.string()),
});
export type GitStatus = z.infer<typeof GitStatusSchema>;

export const WorktreeInfoSchema = z.object({
  path: z.string().min(1),
  headSha: z.string().nullable(),
  branch: z.string().nullable(),
  bare: z.boolean(),
  detached: z.boolean(),
  locked: z.boolean(),
});
export type WorktreeInfo = z.infer<typeof WorktreeInfoSchema>;

export const CreateWorktreeInputSchema = z.object({
  branchName: z.string().min(1).max(200),
  worktreePath: z.string().min(1),
  baseRef: z.string().min(1).optional(),
});
export type CreateWorktreeInput = z.infer<typeof CreateWorktreeInputSchema>;

export const RemoveWorktreeInputSchema = z.object({
  worktreePath: z.string().min(1),
  force: z.boolean().default(false),
});
export type RemoveWorktreeInput = z.infer<typeof RemoveWorktreeInputSchema>;

export const GitDiffResultSchema = z.object({
  diff: z.string(),
  staged: z.boolean(),
  filePath: z.string().optional(),
});
export type GitDiffResult = z.infer<typeof GitDiffResultSchema>;

export const GitCheckpointSchema = z.object({
  id: z.string().min(1),
  refName: z.string().min(1),
  commitSha: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type GitCheckpoint = z.infer<typeof GitCheckpointSchema>;

export const GitPathsInputSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
});
export type GitPathsInput = z.infer<typeof GitPathsInputSchema>;

export const GitCommitInputSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  paths: z.array(z.string().min(1)).optional(),
  disableHooks: z.boolean().optional(),
});
export type GitCommitInput = z.infer<typeof GitCommitInputSchema>;

export const GitCommitResultSchema = z.object({
  commitSha: z.string().min(1),
  message: z.string().min(1),
});
export type GitCommitResult = z.infer<typeof GitCommitResultSchema>;

export const GitBranchInfoSchema = z.object({
  name: z.string().min(1),
  current: z.boolean(),
  commitSha: z.string().min(1),
  upstream: z.string().nullable(),
});
export type GitBranchInfo = z.infer<typeof GitBranchInfoSchema>;

export const GitLogEntrySchema = z.object({
  sha: z.string().min(1),
  shortSha: z.string().min(1),
  author: z.string(),
  date: z.string(),
  subject: z.string(),
});
export type GitLogEntry = z.infer<typeof GitLogEntrySchema>;

export const GitSwitchBranchInputSchema = z.object({
  branch: z.string().min(1).max(200),
  create: z.boolean().optional(),
  baseRef: z.string().min(1).max(200).optional(),
});
export type GitSwitchBranchInput = z.infer<typeof GitSwitchBranchInputSchema>;

export const GitApplyHunkInputSchema = z.object({
  patch: z.string().min(1).max(500_000),
  action: z.enum(['stage', 'unstage', 'discard']),
});
export type GitApplyHunkInput = z.infer<typeof GitApplyHunkInputSchema>;

export const GitPrCheckSchema = z.object({
  name: z.string().min(1),
  status: z.string().min(1),
  conclusion: z.string().optional(),
});
export type GitPrCheck = z.infer<typeof GitPrCheckSchema>;

export const GitPullRequestInfoSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().min(1),
  url: z.string().url(),
  state: z.string().min(1),
  isDraft: z.boolean(),
  headRefName: z.string().min(1),
  baseRefName: z.string().min(1),
  reviewDecision: z.string().optional(),
  mergeable: z.string().optional(),
  checks: z.array(GitPrCheckSchema),
});
export type GitPullRequestInfo = z.infer<typeof GitPullRequestInfoSchema>;

export const GitPrStatusResponseSchema = z.object({
  ghAvailable: z.boolean(),
  authenticated: z.boolean(),
  branch: z.string().nullable(),
  pr: GitPullRequestInfoSchema.nullable(),
  diagnostic: z.string().optional(),
});
export type GitPrStatusResponse = z.infer<typeof GitPrStatusResponseSchema>;

export const CreateGitPrInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(16_000).default(''),
  base: z.string().trim().min(1).max(200).optional(),
  draft: z.boolean().default(false),
});
export type CreateGitPrInput = z.infer<typeof CreateGitPrInputSchema>;

export const GenerateCommitMessageInputSchema = z.object({
  staged: z.boolean().optional(),
});
export type GenerateCommitMessageInput = z.infer<typeof GenerateCommitMessageInputSchema>;

export const GenerateCommitMessageResponseSchema = z.object({
  message: z.string().min(1),
  staged: z.boolean(),
  filesChanged: z.number().int().nonnegative(),
  source: z.enum(['heuristic', 'ai']),
});
export type GenerateCommitMessageResponse = z.infer<typeof GenerateCommitMessageResponseSchema>;

export const GeneratePrDraftResponseSchema = z.object({
  title: z.string().min(1),
  body: z.string(),
  branch: z.string().nullable(),
  commits: z.number().int().nonnegative(),
  filesChanged: z.number().int().nonnegative(),
});
export type GeneratePrDraftResponse = z.infer<typeof GeneratePrDraftResponseSchema>;

export const GitHubItemKindSchema = z.enum(['issue', 'pr']);
export type GitHubItemKind = z.infer<typeof GitHubItemKindSchema>;

export const GitHubIssueSummarySchema = z.object({
  number: z.number().int().positive(),
  title: z.string().min(1),
  state: z.string().min(1),
  url: z.string().url(),
  author: z.string().min(1),
  labels: z.array(z.string()),
  kind: GitHubItemKindSchema,
  updatedAt: z.string().min(1),
});
export type GitHubIssueSummary = z.infer<typeof GitHubIssueSummarySchema>;

export const GitHubIssueCommentSchema = z.object({
  author: z.string().min(1),
  body: z.string(),
  createdAt: z.string().min(1),
});
export type GitHubIssueComment = z.infer<typeof GitHubIssueCommentSchema>;

export const GitHubIssueDetailSchema = GitHubIssueSummarySchema.extend({
  body: z.string(),
  comments: z.array(GitHubIssueCommentSchema),
});
export type GitHubIssueDetail = z.infer<typeof GitHubIssueDetailSchema>;

export const GitHubIssuesListResponseSchema = z.object({
  ghAvailable: z.boolean(),
  authenticated: z.boolean(),
  items: z.array(GitHubIssueSummarySchema),
  diagnostic: z.string().optional(),
});
export type GitHubIssuesListResponse = z.infer<typeof GitHubIssuesListResponseSchema>;

export const ImportGitHubContextInputSchema = z.object({
  number: z.number().int().positive(),
  kind: GitHubItemKindSchema,
  pinned: z.boolean().optional(),
});
export type ImportGitHubContextInput = z.infer<typeof ImportGitHubContextInputSchema>;
