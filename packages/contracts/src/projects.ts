import { z } from 'zod';
import { IsolationTierSchema, PermissionProfileSchema } from './policy.js';

export const SessionStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
  'disconnected',
  'interrupted_unknown',
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const ProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  rootPath: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const CreateProjectInputSchema = z.object({
  name: z.string().min(1).max(120),
  rootPath: z.string().min(1),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;

export const SessionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1).max(200),
  runtimeId: z.string().min(1),
  policyProfile: PermissionProfileSchema,
  isolationTier: IsolationTierSchema,
  status: SessionStatusSchema,
  lastSeq: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Session = z.infer<typeof SessionSchema>;

export const CreateSessionInputSchema = z.object({
  title: z.string().min(1).max(200),
  runtimeId: z.string().min(1).default('unassigned'),
  policyProfile: PermissionProfileSchema.default('balanced'),
  isolationTier: IsolationTierSchema.default('protocol_gated'),
});
export type CreateSessionInput = z.infer<typeof CreateSessionInputSchema>;

export const UpdateSessionInputSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  policyProfile: PermissionProfileSchema.optional(),
  runtimeId: z.string().min(1).optional(),
});
export type UpdateSessionInput = z.infer<typeof UpdateSessionInputSchema>;

export const ProjectScriptSchema = z.object({
  name: z.string().trim().min(1).max(80),
  command: z.string().trim().min(1).max(2000),
  runOnWorktreeCreate: z.boolean().default(false),
});
export type ProjectScript = z.infer<typeof ProjectScriptSchema>;

export const SapCodeProjectConfigSchema = z.object({
  copyFiles: z.array(z.string().min(1).max(260)).max(50).default([]),
  worktreeSetupCommands: z.array(z.string().trim().min(1).max(2000)).max(20).default([]),
  scripts: z.array(ProjectScriptSchema).max(50).default([]),
  defaultRuntime: z.string().min(1).max(80).optional(),
  defaultBranch: z.string().min(1).max(200).optional(),
});
export type SapCodeProjectConfig = z.infer<typeof SapCodeProjectConfigSchema>;

export const ProjectConfigResponseSchema = z.object({
  exists: z.boolean(),
  path: z.string().min(1),
  config: SapCodeProjectConfigSchema,
});
export type ProjectConfigResponse = z.infer<typeof ProjectConfigResponseSchema>;
