import { z } from 'zod';
import { SCHEMA_VERSION_V1 } from './events.js';
import { IsolationTierSchema, PermissionProfileSchema } from './policy.js';

export const CustomAgentSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  name: z.string().min(1).max(120),
  role: z.string().min(1).max(120),
  instructions: z.string().min(1).max(20_000),
  runtimeId: z.string().min(1),
  model: z.string().nullable(),
  policyProfile: PermissionProfileSchema,
  isolationTier: IsolationTierSchema,
  toolAllowlist: z.array(z.string()),
  maxTurns: z.number().int().min(1).max(100),
  maxBudgetUsd: z.number().positive().nullable(),
  archived: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CustomAgent = z.infer<typeof CustomAgentSchema>;

export const CreateCustomAgentInputSchema = z.object({
  name: z.string().min(1).max(120),
  role: z.string().min(1).max(120),
  instructions: z.string().min(1).max(20_000),
  runtimeId: z.string().min(1),
  model: z.string().min(1).nullable().optional(),
  policyProfile: PermissionProfileSchema.default('balanced'),
  isolationTier: IsolationTierSchema.default('protocol_gated'),
  toolAllowlist: z.array(z.string()).default([]),
  maxTurns: z.number().int().min(1).max(100).default(10),
  maxBudgetUsd: z.number().positive().nullable().optional(),
});
export type CreateCustomAgentInput = z.infer<typeof CreateCustomAgentInputSchema>;

export const UpdateCustomAgentInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  role: z.string().min(1).max(120).optional(),
  instructions: z.string().min(1).max(20_000).optional(),
  runtimeId: z.string().min(1).optional(),
  model: z.string().min(1).nullable().optional(),
  policyProfile: PermissionProfileSchema.optional(),
  isolationTier: IsolationTierSchema.optional(),
  toolAllowlist: z.array(z.string()).optional(),
  maxTurns: z.number().int().min(1).max(100).optional(),
  maxBudgetUsd: z.number().positive().nullable().optional(),
  archived: z.boolean().optional(),
});
export type UpdateCustomAgentInput = z.infer<typeof UpdateCustomAgentInputSchema>;

export const CustomAgentExportBundleSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION_V1),
  exportedAt: z.string().datetime(),
  agents: z.array(CreateCustomAgentInputSchema),
});
export type CustomAgentExportBundle = z.infer<typeof CustomAgentExportBundleSchema>;

export const OrchestrationStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);
export type OrchestrationStatus = z.infer<typeof OrchestrationStatusSchema>;

export const OrchestrationTaskStatusSchema = z.enum([
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'skipped',
]);
export type OrchestrationTaskStatus = z.infer<typeof OrchestrationTaskStatusSchema>;

export const CreateOrchestrationTaskInputSchema = z.object({
  taskKey: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(50_000),
  runtimeId: z.string().min(1).optional(),
  customAgentId: z.string().min(1).optional(),
  policyProfile: PermissionProfileSchema.optional(),
  dependsOn: z.array(z.string().min(1)).default([]),
  ownedPaths: z.array(z.string().min(1)).default([]),
  useIsolatedWorktree: z.boolean().default(false),
});
export type CreateOrchestrationTaskInput = z.infer<typeof CreateOrchestrationTaskInputSchema>;

export const CreateOrchestrationRunInputSchema = z.object({
  title: z.string().min(1).max(200),
  parentPolicyProfile: PermissionProfileSchema.default('balanced'),
  maxConcurrency: z.number().int().min(1).max(6).default(2),
  tasks: z.array(CreateOrchestrationTaskInputSchema).min(1).max(20),
});
export type CreateOrchestrationRunInput = z.infer<typeof CreateOrchestrationRunInputSchema>;

export const OrchestrationTaskSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  taskKey: z.string().min(1),
  title: z.string().min(1),
  prompt: z.string().min(1),
  runtimeId: z.string().min(1),
  customAgentId: z.string().nullable(),
  policyProfile: PermissionProfileSchema,
  dependsOn: z.array(z.string()),
  ownedPaths: z.array(z.string()),
  useIsolatedWorktree: z.boolean(),
  worktreePath: z.string().nullable(),
  sessionId: z.string().nullable(),
  status: OrchestrationTaskStatusSchema,
  outputSummary: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OrchestrationTask = z.infer<typeof OrchestrationTaskSchema>;

export const OrchestrationRunSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  parentPolicyProfile: PermissionProfileSchema,
  maxConcurrency: z.number().int().positive(),
  status: OrchestrationStatusSchema,
  tasks: z.array(OrchestrationTaskSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OrchestrationRun = z.infer<typeof OrchestrationRunSchema>;

export const OrchestrationTaskDiffResponseSchema = z.object({
  taskId: z.string().min(1),
  taskKey: z.string().min(1),
  runtimeId: z.string().min(1),
  worktreePath: z.string().min(1),
  changedFiles: z.array(z.string()),
  diff: z.string(),
  summary: z.string().optional(),
});
export type OrchestrationTaskDiffResponse = z.infer<typeof OrchestrationTaskDiffResponseSchema>;

export const ApplyOrchestrationTaskResponseSchema = z.object({
  taskId: z.string().min(1),
  appliedFiles: z.array(z.string()),
  deletedFiles: z.array(z.string()),
  checkpointId: z.string().min(1).optional(),
});
export type ApplyOrchestrationTaskResponse = z.infer<typeof ApplyOrchestrationTaskResponseSchema>;

export const SubAgentPresetIdSchema = z.enum([
  'researcher',
  'reviewer',
  'security',
  'tester',
  'custom',
]);
export type SubAgentPresetId = z.infer<typeof SubAgentPresetIdSchema>;

export const SubAgentPresetSchema = z.object({
  id: SubAgentPresetIdSchema,
  name: z.string().min(1).max(80),
  role: z.string().min(1).max(80),
  description: z.string().min(1).max(300),
  instructions: z.string().min(1).max(10_000),
  defaultPolicyProfile: PermissionProfileSchema,
  readOnly: z.boolean(),
});
export type SubAgentPreset = z.infer<typeof SubAgentPresetSchema>;

export const SubAgentRunStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);
export type SubAgentRunStatus = z.infer<typeof SubAgentRunStatusSchema>;

export const SpawnSubAgentInputSchema = z.object({
  presetId: SubAgentPresetIdSchema.optional(),
  customAgentId: z.string().min(1).optional(),
  role: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(160).optional(),
  prompt: z.string().trim().min(1).max(50_000),
  runtimeId: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  policyProfile: PermissionProfileSchema.optional(),
  useIsolatedWorktree: z.boolean().optional(),
  injectSummaryToParent: z.boolean().optional(),
});
export type SpawnSubAgentInput = z.infer<typeof SpawnSubAgentInputSchema>;

export const SubAgentRunSchema = z.object({
  id: z.string().min(1),
  parentSessionId: z.string().min(1),
  childSessionId: z.string().min(1),
  projectId: z.string().min(1),
  role: z.string().min(1),
  presetId: SubAgentPresetIdSchema.optional(),
  title: z.string().min(1),
  prompt: z.string().min(1),
  runtimeId: z.string().min(1),
  model: z.string().optional(),
  policyProfile: PermissionProfileSchema,
  worktreePath: z.string().optional(),
  status: SubAgentRunStatusSchema,
  summary: z.string().optional(),
  error: z.string().optional(),
  depth: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SubAgentRun = z.infer<typeof SubAgentRunSchema>;
