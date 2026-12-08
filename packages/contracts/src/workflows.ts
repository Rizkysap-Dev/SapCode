import { z } from 'zod';

export const WorkflowTriggerKindSchema = z.enum(['manual', 'schedule', 'event', 'webhook']);
export type WorkflowTriggerKind = z.infer<typeof WorkflowTriggerKindSchema>;

export const WorkflowTriggerSchema = z.object({
  kind: WorkflowTriggerKindSchema,
  cron: z.string().min(5).max(120).optional(),
  eventName: z.string().min(1).max(120).optional(),
});
export type WorkflowTrigger = z.infer<typeof WorkflowTriggerSchema>;

export const WorkflowStepKindSchema = z.enum([
  'command',
  'quality_gate',
  'manual_approval',
  'agent_turn',
]);
export type WorkflowStepKind = z.infer<typeof WorkflowStepKindSchema>;

export const WorkflowStepConditionSchema = z.enum(['on_success', 'on_failure', 'always']);
export type WorkflowStepCondition = z.infer<typeof WorkflowStepConditionSchema>;

export const WorkflowStepSpecSchema = z.object({
  stepKey: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_-]+$/u, 'stepKey must use alphanumeric, underscore, or hyphen'),
  name: z.string().min(1).max(120),
  kind: WorkflowStepKindSchema,
  dependsOn: z.array(z.string().min(1)).default([]),
  condition: WorkflowStepConditionSchema.default('on_success'),
  command: z.string().min(1).max(2000).optional(),
  args: z.array(z.string()).default([]),
  cwdRelative: z.string().max(400).optional(),
  timeoutMs: z.number().int().min(500).max(600_000).default(30_000),
  maxRetries: z.number().int().min(0).max(5).default(0),
  runtimeId: z.string().min(1).max(60).optional(),
  prompt: z.string().min(1).max(8000).optional(),
  approvalMessage: z.string().min(1).max(1000).optional(),
  artifactPaths: z.array(z.string().min(1)).default([]),
});
export type WorkflowStepSpec = z.infer<typeof WorkflowStepSpecSchema>;

export const WorkflowDefinitionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(1000),
  schemaVersion: z.literal('1.0'),
  version: z.number().int().min(1),
  enabled: z.boolean(),
  triggers: z.array(WorkflowTriggerSchema).min(1),
  steps: z.array(WorkflowStepSpecSchema).min(1).max(32),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

export const CreateWorkflowDefinitionInputSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(1000).default(''),
  enabled: z.boolean().default(true),
  triggers: z.array(WorkflowTriggerSchema).min(1).default([{ kind: 'manual' }]),
  steps: z.array(WorkflowStepSpecSchema).min(1).max(32),
});
export type CreateWorkflowDefinitionInput = z.infer<typeof CreateWorkflowDefinitionInputSchema>;

export const UpdateWorkflowDefinitionInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  enabled: z.boolean().optional(),
  triggers: z.array(WorkflowTriggerSchema).min(1).optional(),
  steps: z.array(WorkflowStepSpecSchema).min(1).max(32).optional(),
});
export type UpdateWorkflowDefinitionInput = z.infer<typeof UpdateWorkflowDefinitionInputSchema>;

export const WorkflowRunStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>;

export const WorkflowStepRunStatusSchema = z.enum([
  'pending',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'skipped',
  'cancelled',
]);
export type WorkflowStepRunStatus = z.infer<typeof WorkflowStepRunStatusSchema>;

export const WorkflowArtifactSchema = z.object({
  path: z.string().min(1),
  sha256: z.string().min(1),
  bytes: z.number().int().min(0),
});
export type WorkflowArtifact = z.infer<typeof WorkflowArtifactSchema>;

export const WorkflowStepRunSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  stepKey: z.string().min(1),
  name: z.string().min(1),
  kind: WorkflowStepKindSchema,
  status: WorkflowStepRunStatusSchema,
  attempt: z.number().int().min(0),
  maxRetries: z.number().int().min(0),
  exitCode: z.number().int().nullable(),
  output: z.string(),
  artifacts: z.array(WorkflowArtifactSchema),
  error: z.string().nullable(),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
});
export type WorkflowStepRun = z.infer<typeof WorkflowStepRunSchema>;

export const WorkflowRunSchema = z.object({
  id: z.string().min(1),
  workflowId: z.string().min(1),
  projectId: z.string().min(1),
  triggerKind: WorkflowTriggerKindSchema,
  triggerKey: z.string().nullable(),
  deduplicationKey: z.string().nullable(),
  status: WorkflowRunStatusSchema,
  workflowVersion: z.number().int().min(1),
  steps: z.array(WorkflowStepRunSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;

export const TriggerWorkflowRunInputSchema = z.object({
  triggerKind: WorkflowTriggerKindSchema.default('manual'),
  triggerKey: z.string().min(1).max(120).optional(),
  deduplicationKey: z.string().min(1).max(200).optional(),
});
export type TriggerWorkflowRunInput = z.infer<typeof TriggerWorkflowRunInputSchema>;

export const TriggerWorkflowRunResponseSchema = z.object({
  run: WorkflowRunSchema,
  deduplicated: z.boolean(),
});
export type TriggerWorkflowRunResponse = z.infer<typeof TriggerWorkflowRunResponseSchema>;

export const ResolveWorkflowApprovalInputSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(1000).optional(),
});
export type ResolveWorkflowApprovalInput = z.infer<typeof ResolveWorkflowApprovalInputSchema>;
