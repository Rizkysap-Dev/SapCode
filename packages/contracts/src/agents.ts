import { z } from 'zod';
import { VaultCredentialRefSchema } from './extensions.js';
import { SessionSchema } from './projects.js';
import { CapabilityMatrixSchema } from './rpc.js';

export const AgentProtocolSchema = z.enum([
  'codex-app-server',
  'claude-cli',
  'acp',
  'openai-compatible',
  'anthropic-api',
  'replay-fixture',
]);
export type AgentProtocol = z.infer<typeof AgentProtocolSchema>;

export const NativeProviderKindSchema = z.enum([
  'openai-compatible',
  'anthropic-api',
]);
export type NativeProviderKind = z.infer<typeof NativeProviderKindSchema>;

export const NativeProviderIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/u, 'Provider ID must be 2-48 lowercase alphanumeric characters, hyphens, or underscores');
export type NativeProviderId = z.infer<typeof NativeProviderIdSchema>;

export const NativeProviderConfigSchema = z.object({
  id: NativeProviderIdSchema,
  displayName: z.string().min(1).max(80),
  kind: NativeProviderKindSchema,
  baseUrl: z.string().url(),
  defaultModel: z.string().min(1).max(160),
  apiKeyRef: VaultCredentialRefSchema.optional(),
  enabled: z.boolean().default(true),
  timeoutMs: z.number().int().min(1000).max(300_000).default(60_000),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type NativeProviderConfig = z.infer<typeof NativeProviderConfigSchema>;

export const CreateNativeProviderInputSchema = z.object({
  id: NativeProviderIdSchema,
  displayName: z.string().min(1).max(80),
  kind: NativeProviderKindSchema,
  baseUrl: z.string().url(),
  defaultModel: z.string().min(1).max(160),
  apiKeyRef: VaultCredentialRefSchema.optional(),
  enabled: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(300_000).optional(),
});
export type CreateNativeProviderInput = z.infer<typeof CreateNativeProviderInputSchema>;

export const UpdateNativeProviderInputSchema = z.object({
  displayName: z.string().min(1).max(80).optional(),
  baseUrl: z.string().url().optional(),
  defaultModel: z.string().min(1).max(160).optional(),
  apiKeyRef: VaultCredentialRefSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  timeoutMs: z.number().int().min(1000).max(300_000).optional(),
});
export type UpdateNativeProviderInput = z.infer<typeof UpdateNativeProviderInputSchema>;

export const VaultKeySchema = z
  .string()
  .regex(/^[a-zA-Z0-9._-]{1,64}$/u, 'Vault key must contain only letters, digits, dots, underscores, or hyphens');
export type VaultKey = z.infer<typeof VaultKeySchema>;

export const SetVaultSecretInputSchema = z.object({
  key: VaultKeySchema,
  secret: z.string().min(1).max(8192),
});
export type SetVaultSecretInput = z.infer<typeof SetVaultSecretInputSchema>;

export const VaultStatusSchema = z.object({
  backendName: z.string().min(1),
  available: z.boolean(),
  keys: z.array(VaultKeySchema),
  diagnostic: z.string().optional(),
});
export type VaultStatus = z.infer<typeof VaultStatusSchema>;

export const AgentAuthStatusSchema = z.enum([
  'authenticated',
  'unauthenticated',
  'unknown',
  'not_required',
]);
export type AgentAuthStatus = z.infer<typeof AgentAuthStatusSchema>;

export const AgentAuthInfoSchema = z.object({
  status: AgentAuthStatusSchema,
  method: z.string().min(1).optional(),
  plan: z.string().min(1).optional(),
  accountLabel: z.string().min(1).optional(),
  loginCommand: z.array(z.string().min(1)).optional(),
  loginHint: z.string().min(1).optional(),
});
export type AgentAuthInfo = z.infer<typeof AgentAuthInfoSchema>;

export const AgentUsageWindowSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.string().min(1).optional(),
});
export type AgentUsageWindow = z.infer<typeof AgentUsageWindowSchema>;

export const AgentModelOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  efforts: z.array(z.string().min(1)).optional(),
  isDefault: z.boolean().optional(),
});
export type AgentModelOption = z.infer<typeof AgentModelOptionSchema>;

export const AgentLoginFlowResponseSchema = z.object({
  runtimeId: z.string().min(1),
  mode: z.enum(['url', 'terminal']),
  url: z.string().url().optional(),
  command: z.array(z.string().min(1)).optional(),
  instructions: z.string().min(1),
});
export type AgentLoginFlowResponse = z.infer<typeof AgentLoginFlowResponseSchema>;

export const AgentReasoningEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type AgentReasoningEffort = z.infer<typeof AgentReasoningEffortSchema>;

export const CustomAcpProviderConfigSchema = z.object({
  id: NativeProviderIdSchema,
  displayName: z.string().min(1).max(80),
  command: z.string().min(1).max(260),
  args: z.array(z.string().max(260)).max(32).default(['acp']),
  healthArgs: z.array(z.string().max(260)).max(16).default(['--version']),
  loginCommand: z.array(z.string().min(1).max(260)).max(16).optional(),
  enabled: z.boolean().default(true),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CustomAcpProviderConfig = z.infer<typeof CustomAcpProviderConfigSchema>;

export const CreateCustomAcpProviderInputSchema = z.object({
  id: NativeProviderIdSchema,
  displayName: z.string().min(1).max(80),
  command: z.string().min(1).max(260),
  args: z.array(z.string().max(260)).max(32).optional(),
  healthArgs: z.array(z.string().max(260)).max(16).optional(),
  loginCommand: z.array(z.string().min(1).max(260)).max(16).optional(),
  enabled: z.boolean().optional(),
});
export type CreateCustomAcpProviderInput = z.infer<typeof CreateCustomAcpProviderInputSchema>;

export const UpdateCustomAcpProviderInputSchema = z.object({
  displayName: z.string().min(1).max(80).optional(),
  command: z.string().min(1).max(260).optional(),
  args: z.array(z.string().max(260)).max(32).optional(),
  healthArgs: z.array(z.string().max(260)).max(16).optional(),
  loginCommand: z.array(z.string().min(1).max(260)).max(16).nullable().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateCustomAcpProviderInput = z.infer<typeof UpdateCustomAcpProviderInputSchema>;

export const AgentHealthStatusSchema = z.enum([
  'ready',
  'missing_binary',
  'binary_crashed',
  'auth_required',
  'error',
]);
export type AgentHealthStatus = z.infer<typeof AgentHealthStatusSchema>;

export const AgentHealthSchema = z.object({
  runtimeId: z.string().min(1),
  status: AgentHealthStatusSchema,
  version: z.string().optional(),
  binaryPath: z.string().optional(),
  diagnostic: z.string().optional(),
  auth: AgentAuthInfoSchema.optional(),
  usageWindows: z.array(AgentUsageWindowSchema).optional(),
});
export type AgentHealth = z.infer<typeof AgentHealthSchema>;

export const AgentDescriptorSchema = z.object({
  runtimeId: z.string().min(1),
  displayName: z.string().min(1),
  protocol: AgentProtocolSchema,
  capabilities: CapabilityMatrixSchema,
  health: AgentHealthSchema,
  source: z.enum(['builtin', 'custom-acp', 'native-http']).optional(),
  subscriptionSupported: z.boolean().optional(),
  loginCommand: z.array(z.string().min(1)).optional(),
});
export type AgentDescriptor = z.infer<typeof AgentDescriptorSchema>;

export const ExternalSessionSourceSchema = z.enum(['codex', 'claude']);
export type ExternalSessionSource = z.infer<typeof ExternalSessionSourceSchema>;

export const ExternalSessionSummarySchema = z.object({
  externalId: z.string().min(1),
  source: ExternalSessionSourceSchema,
  title: z.string().min(1),
  cwd: z.string().optional(),
  updatedAt: z.string().datetime(),
  messageCount: z.number().int().nonnegative(),
  filePath: z.string().min(1),
});
export type ExternalSessionSummary = z.infer<typeof ExternalSessionSummarySchema>;

export const ImportExternalSessionInputSchema = z.object({
  source: ExternalSessionSourceSchema,
  externalId: z.string().min(1),
  targetRuntimeId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
export type ImportExternalSessionInput = z.infer<typeof ImportExternalSessionInputSchema>;

export const ImportExternalSessionResponseSchema = z.object({
  session: SessionSchema,
  importedMessages: z.number().int().nonnegative(),
  source: ExternalSessionSourceSchema,
  externalId: z.string().min(1),
});
export type ImportExternalSessionResponse = z.infer<typeof ImportExternalSessionResponseSchema>;

export const SubscriptionProviderKindSchema = z.enum(['antigravity', 'codex', 'claude']);
export type SubscriptionProviderKind = z.infer<typeof SubscriptionProviderKindSchema>;

export const SubscriptionAccountProfileSchema = z.object({
  id: NativeProviderIdSchema,
  provider: SubscriptionProviderKindSchema,
  label: z.string().trim().min(1).max(80),
  homeDir: z.string().min(1),
  active: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SubscriptionAccountProfile = z.infer<typeof SubscriptionAccountProfileSchema>;

export const CreateSubscriptionAccountInputSchema = z.object({
  id: NativeProviderIdSchema,
  provider: SubscriptionProviderKindSchema,
  label: z.string().trim().min(1).max(80),
});
export type CreateSubscriptionAccountInput = z.infer<typeof CreateSubscriptionAccountInputSchema>;

export const FailoverReasonSchema = z.enum([
  'rate_limit',
  'quota_exhausted',
  'overloaded',
  'auth_error',
  'preemptive_quota',
]);
export type FailoverReason = z.infer<typeof FailoverReasonSchema>;

export const FailoverModeSchema = z.enum(['auto_continue', 'confirm_first']);
export type FailoverMode = z.infer<typeof FailoverModeSchema>;

export const FailoverStepSchema = z.object({
  runtimeId: z.string().min(1).max(80),
  model: z.string().trim().min(1).max(200).optional(),
  accountId: NativeProviderIdSchema.optional(),
  enabled: z.boolean().default(true),
});
export type FailoverStep = z.infer<typeof FailoverStepSchema>;

export const FailoverTriggersSchema = z.object({
  onRateLimit: z.boolean().default(true),
  onOverloaded: z.boolean().default(true),
  onAuthError: z.boolean().default(false),
  preEmptiveQuotaPercent: z.number().int().min(0).max(50).default(0),
});
export type FailoverTriggers = z.infer<typeof FailoverTriggersSchema>;

export const FailoverConfigSchema = z.object({
  enabled: z.boolean().default(false),
  mode: FailoverModeSchema.default('auto_continue'),
  maxHopsPerTurn: z.number().int().min(1).max(5).default(3),
  cooldownMinutes: z.number().int().min(1).max(120).default(15),
  persistRuntimeOnSwitch: z.boolean().default(true),
  triggers: FailoverTriggersSchema.default({}),
  chain: z.array(FailoverStepSchema).max(20).default([]),
});
export type FailoverConfig = z.infer<typeof FailoverConfigSchema>;

export const FailoverCooldownSchema = z.object({
  key: z.string().min(1),
  runtimeId: z.string().min(1),
  accountId: z.string().min(1).optional(),
  reason: FailoverReasonSchema,
  until: z.string().datetime(),
  remainingSeconds: z.number().int().nonnegative(),
  detail: z.string().optional(),
});
export type FailoverCooldown = z.infer<typeof FailoverCooldownSchema>;

export const FailoverHistoryEntrySchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  fromRuntimeId: z.string().min(1),
  fromAccountId: z.string().min(1).optional(),
  toRuntimeId: z.string().min(1),
  toModel: z.string().min(1).optional(),
  toAccountId: z.string().min(1).optional(),
  reason: FailoverReasonSchema,
  mode: FailoverModeSchema,
  detail: z.string().optional(),
  timestamp: z.string().datetime(),
});
export type FailoverHistoryEntry = z.infer<typeof FailoverHistoryEntrySchema>;

export const FailoverStatusResponseSchema = z.object({
  config: FailoverConfigSchema,
  cooldowns: z.array(FailoverCooldownSchema),
  history: z.array(FailoverHistoryEntrySchema),
});
export type FailoverStatusResponse = z.infer<typeof FailoverStatusResponseSchema>;
