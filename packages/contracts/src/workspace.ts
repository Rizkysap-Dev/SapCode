import { z } from 'zod';
import { AgentReasoningEffortSchema } from './agents.js';

export const FileEntryKindSchema = z.enum(['file', 'directory']);
export type FileEntryKind = z.infer<typeof FileEntryKindSchema>;

export const FileEntrySchema = z.object({
  name: z.string().min(1),
  relativePath: z.string().min(1),
  kind: FileEntryKindSchema,
  size: z.number().int().nonnegative(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const ReadFileResponseSchema = z.object({
  relativePath: z.string().min(1),
  content: z.string(),
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  isBinary: z.boolean(),
});
export type ReadFileResponse = z.infer<typeof ReadFileResponseSchema>;

export const WriteFileInputSchema = z.object({
  relativePath: z.string().min(1),
  content: z.string(),
});
export type WriteFileInput = z.infer<typeof WriteFileInputSchema>;

export const ImageMimeTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export type ImageMimeType = z.infer<typeof ImageMimeTypeSchema>;

export const ImageAttachmentSchema = z.object({
  name: z.string().min(1).max(200),
  mimeType: ImageMimeTypeSchema,
  dataBase64: z.string().min(1).max(10_000_000),
});
export type ImageAttachment = z.infer<typeof ImageAttachmentSchema>;

export const SendTurnInputSchema = z.object({
  prompt: z.string().min(1).max(200_000),
  runtimeId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  effort: AgentReasoningEffortSchema.optional(),
  includeProjectContext: z.boolean().default(true),
  maxContextChars: z.number().int().min(200).max(32_000).default(8_000),
  skillIds: z.array(z.string().min(1)).optional(),
  mentionedFiles: z.array(z.string().min(1).max(500)).max(20).optional(),
  attachments: z.array(ImageAttachmentSchema).max(6).optional(),
});
export type SendTurnInput = z.infer<typeof SendTurnInputSchema>;

export const ApprovalDecisionValueSchema = z.enum(['allow', 'deny']);
export type ApprovalDecisionValue = z.infer<typeof ApprovalDecisionValueSchema>;

export const ApprovalDecisionInputSchema = z.object({
  approvalId: z.string().min(1),
  actionDigest: z.string().min(1),
  decision: ApprovalDecisionValueSchema,
  decidedBy: z.string().min(1).default('user'),
});
export type ApprovalDecisionInput = z.infer<typeof ApprovalDecisionInputSchema>;

export const CreatePtyInputSchema = z.object({
  projectId: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  cmd: z.string().min(1).optional(),
  cols: z.number().int().min(10).max(500).default(100),
  rows: z.number().int().min(4).max(200).default(28),
});
export type CreatePtyInput = z.infer<typeof CreatePtyInputSchema>;

export const PtyInfoSchema = z.object({
  ptyId: z.string().min(1),
  cwd: z.string().min(1),
  cmd: z.string().min(1),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  running: z.boolean(),
  exitCode: z.number().int().optional(),
  createdAt: z.string().datetime(),
});
export type PtyInfo = z.infer<typeof PtyInfoSchema>;

export const PtyWriteInputSchema = z.object({
  data: z.string(),
});
export type PtyWriteInput = z.infer<typeof PtyWriteInputSchema>;

export const PtyResizeInputSchema = z.object({
  cols: z.number().int().min(10).max(500),
  rows: z.number().int().min(4).max(200),
});
export type PtyResizeInput = z.infer<typeof PtyResizeInputSchema>;
