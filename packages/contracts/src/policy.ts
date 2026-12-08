import { z } from 'zod';

export const PermissionProfileSchema = z.enum([
  'strict',
  'balanced',
  'trusted',
  'unrestricted',
  'custom',
]);
export type PermissionProfile = z.infer<typeof PermissionProfileSchema>;

export const IsolationTierSchema = z.enum([
  'os_sandboxed',
  'protocol_gated',
  'unconfined',
]);
export type IsolationTier = z.infer<typeof IsolationTierSchema>;

export const PolicyScopeSchema = z.enum([
  'global',
  'host',
  'workspace',
  'project',
  'agent',
  'session',
  'task',
  'plugin',
]);
export type PolicyScope = z.infer<typeof PolicyScopeSchema>;

export const ActionCategorySchema = z.enum([
  'file.read',
  'file.write',
  'process.exec',
  'git.read',
  'git.commit',
  'git.push',
  'network.egress',
  'deploy.prod',
]);
export type ActionCategory = z.infer<typeof ActionCategorySchema>;

export const PolicyEffectSchema = z.enum(['allow', 'ask', 'deny']);
export type PolicyEffect = z.infer<typeof PolicyEffectSchema>;

export const PolicyRuleSchema = z.object({
  scope: PolicyScopeSchema,
  category: ActionCategorySchema,
  effect: PolicyEffectSchema,
  reason: z.string().min(1).optional(),
});
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

export const ApprovalBindingSchema = z.object({
  approvalId: z.string().min(1),
  sessionId: z.string().min(1),
  actionDigest: z.string().length(64),
  expiresAt: z.string().datetime(),
  decision: z.enum(['allow', 'deny']),
  decidedBy: z.string().min(1),
});
export type ApprovalBinding = z.infer<typeof ApprovalBindingSchema>;
