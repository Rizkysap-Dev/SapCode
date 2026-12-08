import { z } from 'zod';
import { IsolationTierSchema } from './policy.js';

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.literal('sapcode-core'),
  version: z.string().min(1),
  pid: z.number().int().positive(),
  uptimeMs: z.number().nonnegative(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const WsTicketResponseSchema = z.object({
  ticket: z.string().min(16),
  expiresAt: z.string().datetime(),
});
export type WsTicketResponse = z.infer<typeof WsTicketResponseSchema>;

export const CapabilityMatrixSchema = z.object({
  runtimeId: z.string().min(1),
  streaming: z.boolean(),
  structuredApprovals: z.boolean(),
  cancellation: z.boolean(),
  sessionResume: z.boolean(),
  mcpSupport: z.boolean(),
  isolationTier: IsolationTierSchema,
});
export type CapabilityMatrix = z.infer<typeof CapabilityMatrixSchema>;
