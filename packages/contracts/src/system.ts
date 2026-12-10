import { z } from 'zod';
import { OsSandboxCapabilitiesSchema } from './extensions.js';

export const TelemetryPreferencesSchema = z.object({
  enabled: z.boolean().default(false),
  crashReports: z.boolean().default(false),
  updatedAt: z.string().datetime().nullable().default(null),
});
export type TelemetryPreferences = z.infer<typeof TelemetryPreferencesSchema>;

export const UpdateTelemetryPreferencesInputSchema = z.object({
  enabled: z.boolean().optional(),
  crashReports: z.boolean().optional(),
});
export type UpdateTelemetryPreferencesInput = z.infer<
  typeof UpdateTelemetryPreferencesInputSchema
>;

export const MigrationRecordSchema = z.object({
  version: z.number().int().min(1),
  name: z.string().min(1),
  appliedAt: z.string().datetime(),
});
export type MigrationRecord = z.infer<typeof MigrationRecordSchema>;

export const DiagnosticsAuditEntrySchema = z.object({
  id: z.string().min(1),
  actor: z.string(),
  action: z.string(),
  target: z.string(),
  decision: z.string(),
  createdAt: z.string().datetime(),
});
export type DiagnosticsAuditEntry = z.infer<typeof DiagnosticsAuditEntrySchema>;

export const StorageDiagnosticsSchema = z.object({
  schemaVersion: z.number().int().min(1),
  migrations: z.array(MigrationRecordSchema),
  counts: z.object({
    projects: z.number().int().min(0),
    sessions: z.number().int().min(0),
    workflows: z.number().int().min(0),
    workflowRuns: z.number().int().min(0),
    pairedNodes: z.number().int().min(0),
    mcpServers: z.number().int().min(0),
    skills: z.number().int().min(0),
  }),
});
export type StorageDiagnostics = z.infer<typeof StorageDiagnosticsSchema>;

export const DiagnosticsBundleSchema = z.object({
  schemaVersion: z.literal('1.0'),
  generatedAt: z.string().datetime(),
  redacted: z.literal(true),
  appVersion: z.string().min(1),
  runtime: z.object({
    nodeVersion: z.string(),
    platform: z.string(),
    arch: z.string(),
    uptimeMs: z.number().int().min(0),
    pid: z.number().int().min(1),
  }),
  storage: StorageDiagnosticsSchema,
  sandbox: OsSandboxCapabilitiesSchema,
  agents: z.array(
    z.object({
      runtimeId: z.string(),
      displayName: z.string(),
      status: z.string(),
      version: z.string().optional(),
    }),
  ),
  telemetry: TelemetryPreferencesSchema,
  recentAuditEntries: z.array(DiagnosticsAuditEntrySchema),
});
export type DiagnosticsBundle = z.infer<typeof DiagnosticsBundleSchema>;

export const RuntimeUsageSummarySchema = z.object({
  runtimeId: z.string().min(1),
  sessions: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  avgLatencyMs: z.number().nonnegative(),
});
export type RuntimeUsageSummary = z.infer<typeof RuntimeUsageSummarySchema>;

export const ProjectUsageSummarySchema = z.object({
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  sessions: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type ProjectUsageSummary = z.infer<typeof ProjectUsageSummarySchema>;

export const GlobalUsageSummaryResponseSchema = z.object({
  totalSessions: z.number().int().nonnegative(),
  totalTurns: z.number().int().nonnegative(),
  totalInputTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  byRuntime: z.array(RuntimeUsageSummarySchema),
  byProject: z.array(ProjectUsageSummarySchema),
});
export type GlobalUsageSummaryResponse = z.infer<typeof GlobalUsageSummaryResponseSchema>;
