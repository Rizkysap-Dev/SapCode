import { z } from 'zod';

export const NodeRoleSchema = z.enum(['client', 'worker']);
export type NodeRole = z.infer<typeof NodeRoleSchema>;

export const NodeStatusSchema = z.enum(['active', 'revoked']);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

export const PairedNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  platform: z.string().min(1).max(60),
  role: NodeRoleSchema,
  capabilities: z.array(z.string()),
  status: NodeStatusSchema,
  pairedAt: z.string().datetime(),
  lastSeenAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});
export type PairedNode = z.infer<typeof PairedNodeSchema>;

export const CreatePairingTokenInputSchema = z.object({
  ttlSeconds: z.number().int().min(30).max(900).default(300),
  label: z.string().min(1).max(120).optional(),
});
export type CreatePairingTokenInput = z.infer<typeof CreatePairingTokenInputSchema>;

export const PairingTokenResponseSchema = z.object({
  pairingToken: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export type PairingTokenResponse = z.infer<typeof PairingTokenResponseSchema>;

export const PairNodeInputSchema = z.object({
  pairingToken: z.string().min(1),
  name: z.string().min(1).max(120),
  platform: z.string().min(1).max(60),
  role: NodeRoleSchema.default('client'),
  capabilities: z.array(z.string()).default([]),
});
export type PairNodeInput = z.infer<typeof PairNodeInputSchema>;

export const PairNodeResponseSchema = z.object({
  node: PairedNodeSchema,
  nodeToken: z.string().min(1),
});
export type PairNodeResponse = z.infer<typeof PairNodeResponseSchema>;

export const NodeHeartbeatInputSchema = z.object({
  capabilities: z.array(z.string()).optional(),
});
export type NodeHeartbeatInput = z.infer<typeof NodeHeartbeatInputSchema>;
