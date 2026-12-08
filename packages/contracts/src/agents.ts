import { z } from 'zod';
import { CapabilityMatrixSchema } from './rpc.js';

export const AgentProtocolSchema = z.enum([
  'codex-app-server',
  'claude-cli',
  'acp',
  'replay-fixture',
]);
export type AgentProtocol = z.infer<typeof AgentProtocolSchema>;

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
