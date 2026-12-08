import crypto from 'node:crypto';
import type {
  ActionCategory,
  ApprovalBinding,
  PermissionProfile,
  PolicyEffect,
  PolicyRule,
  PolicyScope,
} from '@sapcode/contracts';

const PROFILE_DEFAULTS: Record<PermissionProfile, Record<ActionCategory, PolicyEffect>> = {
  strict: {
    'file.read': 'allow',
    'file.write': 'deny',
    'process.exec': 'deny',
    'git.read': 'allow',
    'git.commit': 'deny',
    'git.push': 'deny',
    'network.egress': 'deny',
    'deploy.prod': 'deny',
  },
  balanced: {
    'file.read': 'allow',
    'file.write': 'ask',
    'process.exec': 'ask',
    'git.read': 'allow',
    'git.commit': 'ask',
    'git.push': 'ask',
    'network.egress': 'ask',
    'deploy.prod': 'deny',
  },
  trusted: {
    'file.read': 'allow',
    'file.write': 'allow',
    'process.exec': 'allow',
    'git.read': 'allow',
    'git.commit': 'allow',
    'git.push': 'ask',
    'network.egress': 'allow',
    'deploy.prod': 'ask',
  },
  unrestricted: {
    'file.read': 'allow',
    'file.write': 'allow',
    'process.exec': 'allow',
    'git.read': 'allow',
    'git.commit': 'allow',
    'git.push': 'allow',
    'network.egress': 'allow',
    'deploy.prod': 'ask',
  },
  custom: {
    'file.read': 'allow',
    'file.write': 'ask',
    'process.exec': 'ask',
    'git.read': 'allow',
    'git.commit': 'ask',
    'git.push': 'ask',
    'network.egress': 'ask',
    'deploy.prod': 'deny',
  },
};

const EFFECT_RANK: Record<PolicyEffect, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
};

export interface PolicyEvaluationResult {
  readonly effect: PolicyEffect;
  readonly decidedByScope: PolicyScope | 'profile';
  readonly reason: string;
}

/**
 * Evaluates effective policy across scopes with deny precedence:
 * any `deny` overrides `ask`/`allow`; any `ask` overrides `allow`.
 * When `parentCeiling` is provided, the resulting effect is capped so it can never be more permissive than the parent.
 */
export function evaluatePolicy(
  profile: PermissionProfile,
  category: ActionCategory,
  rules: readonly PolicyRule[],
  parentCeiling?: PolicyEffect,
): PolicyEvaluationResult {
  const baseEffect = PROFILE_DEFAULTS[profile][category];
  let winningEffect: PolicyEffect = baseEffect;
  let decidedByScope: PolicyScope | 'profile' = 'profile';
  let reason = `Default from profile "${profile}"`;

  const matching = rules.filter((r) => r.category === category);
  for (const rule of matching) {
    if (EFFECT_RANK[rule.effect] > EFFECT_RANK[winningEffect]) {
      winningEffect = rule.effect;
      decidedByScope = rule.scope;
      reason = rule.reason ?? `Restricted by ${rule.scope} rule`;
    }
  }

  // If no explicit restrict overrides, allow explicit custom rules to elevate only in `custom` profile when no deny/ask exists
  if (profile === 'custom' && matching.length > 0 && winningEffect === baseEffect) {
    const firstAllow = matching.find((r) => r.effect === 'allow');
    if (firstAllow && !matching.some((r) => r.effect === 'deny' || r.effect === 'ask')) {
      winningEffect = 'allow';
      decidedByScope = firstAllow.scope;
      reason = firstAllow.reason ?? `Allowed by custom ${firstAllow.scope} rule`;
    }
  }

  if (parentCeiling && EFFECT_RANK[parentCeiling] > EFFECT_RANK[winningEffect]) {
    return {
      effect: parentCeiling,
      decidedByScope: 'session',
      reason: `Capped by parent ceiling (${parentCeiling})`,
    };
  }

  return { effect: winningEffect, decidedByScope, reason };
}

export function enforceCeiling(parentEffect: PolicyEffect, childEffect: PolicyEffect): PolicyEffect {
  return EFFECT_RANK[parentEffect] >= EFFECT_RANK[childEffect] ? parentEffect : childEffect;
}

/**
 * Ensures a delegated child agent's permission profile does not grant any action category
 * more permissively than its parent profile (`allow` < `ask` < `deny`).
 */
export function validateDelegationCeiling(
  parentProfile: PermissionProfile,
  childProfile: PermissionProfile,
): { readonly ok: true } | { readonly ok: false; readonly escalatedCategories: readonly ActionCategory[] } {
  const parentDefaults = PROFILE_DEFAULTS[parentProfile];
  const childDefaults = PROFILE_DEFAULTS[childProfile];
  const escalated: ActionCategory[] = [];

  for (const category of Object.keys(parentDefaults) as ActionCategory[]) {
    const parentEff = parentDefaults[category];
    const childEff = childDefaults[category];
    if (EFFECT_RANK[childEff] < EFFECT_RANK[parentEff]) {
      escalated.push(category);
    }
  }

  return escalated.length === 0 ? { ok: true } : { ok: false, escalatedCategories: escalated };
}

function stableSortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortKeys);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = stableSortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function computeActionDigest(action: {
  readonly sessionId: string;
  readonly category: ActionCategory;
  readonly target: string;
  readonly args: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify(stableSortKeys(action));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function verifyApprovalBinding(
  binding: ApprovalBinding,
  expectedSessionId: string,
  expectedDigest: string,
  now: Date = new Date(),
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (binding.sessionId !== expectedSessionId) {
    return { ok: false, reason: 'APPROVAL_SESSION_MISMATCH' };
  }
  if (binding.actionDigest !== expectedDigest) {
    return { ok: false, reason: 'APPROVAL_DIGEST_MISMATCH' };
  }
  if (Date.parse(binding.expiresAt) <= now.getTime()) {
    return { ok: false, reason: 'APPROVAL_EXPIRED' };
  }
  if (binding.decision !== 'allow') {
    return { ok: false, reason: 'APPROVAL_DENIED' };
  }
  return { ok: true };
}
