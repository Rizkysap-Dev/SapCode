import { z } from 'zod';

export const McpTransportSchema = z.enum(['stdio', 'http']);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpScopeSchema = z.enum(['global', 'project']);
export type McpScope = z.infer<typeof McpScopeSchema>;

export const VaultCredentialRefSchema = z
  .string()
  .regex(/^vault:[a-zA-Z0-9._-]+$/u, 'Credential references must use vault:<key> format, never raw secrets');
export type VaultCredentialRef = z.infer<typeof VaultCredentialRefSchema>;

export const McpServerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  scope: McpScopeSchema,
  projectId: z.string().nullable(),
  transport: McpTransportSchema,
  command: z.string().nullable(),
  args: z.array(z.string()),
  url: z.string().nullable(),
  envRefs: z.record(z.string(), VaultCredentialRefSchema),
  allowedTools: z.array(z.string()),
  enabled: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type McpServer = z.infer<typeof McpServerSchema>;

export const CreateMcpServerInputSchema = z.object({
  name: z.string().min(1).max(120),
  scope: McpScopeSchema.default('project'),
  projectId: z.string().min(1).nullable().optional(),
  transport: McpTransportSchema,
  command: z.string().min(1).nullable().optional(),
  args: z.array(z.string()).default([]),
  url: z.string().url().nullable().optional(),
  envRefs: z.record(z.string(), VaultCredentialRefSchema).default({}),
  allowedTools: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
});
export type CreateMcpServerInput = z.infer<typeof CreateMcpServerInputSchema>;

export const UpdateMcpServerInputSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  command: z.string().min(1).nullable().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().url().nullable().optional(),
  envRefs: z.record(z.string(), VaultCredentialRefSchema).optional(),
  allowedTools: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateMcpServerInput = z.infer<typeof UpdateMcpServerInputSchema>;

export const McpHealthStatusSchema = z.enum(['healthy', 'disabled', 'error']);
export type McpHealthStatus = z.infer<typeof McpHealthStatusSchema>;

export const McpHealthResultSchema = z.object({
  serverId: z.string().min(1),
  status: McpHealthStatusSchema,
  serverName: z.string().optional(),
  discoveredTools: z.array(z.string()),
  scopedTools: z.array(z.string()),
  latencyMs: z.number().nonnegative(),
  diagnostic: z.string().optional(),
});
export type McpHealthResult = z.infer<typeof McpHealthResultSchema>;

export const McpToolCallInputSchema = z.object({
  toolName: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).default({}),
});
export type McpToolCallInput = z.infer<typeof McpToolCallInputSchema>;

export const SkillSelectionModeSchema = z.enum(['manual', 'auto']);
export type SkillSelectionMode = z.infer<typeof SkillSelectionModeSchema>;

export const SkillEntrySchema = z.object({
  id: z.string().min(1),
  projectId: z.string().nullable(),
  name: z.string().min(1),
  description: z.string(),
  sourcePath: z.string().min(1),
  contentSha256: z.string().length(64),
  version: z.string().nullable(),
  compatibleRuntimes: z.array(z.string()),
  selectionMode: SkillSelectionModeSchema,
  enabled: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type SkillEntry = z.infer<typeof SkillEntrySchema>;

export const UpdateSkillInputSchema = z.object({
  enabled: z.boolean().optional(),
  selectionMode: SkillSelectionModeSchema.optional(),
});
export type UpdateSkillInput = z.infer<typeof UpdateSkillInputSchema>;

export const OsSandboxEngineSchema = z.enum(['macos-seatbelt', 'linux-bwrap', 'none']);
export type OsSandboxEngine = z.infer<typeof OsSandboxEngineSchema>;

export const OsSandboxCapabilitiesSchema = z.object({
  platform: z.string(),
  supported: z.boolean(),
  engine: OsSandboxEngineSchema,
  diagnostic: z.string(),
});
export type OsSandboxCapabilities = z.infer<typeof OsSandboxCapabilitiesSchema>;
