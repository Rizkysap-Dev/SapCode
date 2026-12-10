import { z } from 'zod';
import { VaultCredentialRefSchema } from './extensions.js';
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
});
export type AgentHealth = z.infer<typeof AgentHealthSchema>;

export const AgentDescriptorSchema = z.object({
  runtimeId: z.string().min(1),
  displayName: z.string().min(1),
  protocol: AgentProtocolSchema,
  capabilities: CapabilityMatrixSchema,
  health: AgentHealthSchema,
});
export type AgentDescriptor = z.infer<typeof AgentDescriptorSchema>;
