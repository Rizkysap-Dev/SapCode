import { z } from 'zod';
import { ContextEntryKindSchema } from './context.js';
import { SCHEMA_VERSION_V1 } from './events.js';

export const MemoryScopeSchema = z.enum([
  'user',
  'workspace',
  'project',
  'agent',
  'session',
  'task',
]);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

export const MemoryEntrySchema = z.object({
  id: z.string().min(1),
  scope: MemoryScopeSchema,
  scopeId: z.string().min(1),
  projectId: z.string().nullable(),
  kind: ContextEntryKindSchema,
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(20_000),
  sourcePath: z.string().nullable(),
  sourceSha256: z.string().nullable(),
  pinned: z.boolean(),
  locked: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const MemoryEntryViewSchema = MemoryEntrySchema.extend({
  stale: z.boolean(),
});
export type MemoryEntryView = z.infer<typeof MemoryEntryViewSchema>;

export const CreateMemoryEntryInputSchema = z.object({
  scope: MemoryScopeSchema.default('project'),
  scopeId: z.string().min(1).optional(),
  kind: ContextEntryKindSchema,
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(20_000),
  sourcePath: z.string().min(1).nullable().optional(),
  pinned: z.boolean().default(false),
  locked: z.boolean().default(false),
});
export type CreateMemoryEntryInput = z.infer<typeof CreateMemoryEntryInputSchema>;

export const UpdateMemoryEntryInputSchema = z.object({
  kind: ContextEntryKindSchema.optional(),
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(20_000).optional(),
  pinned: z.boolean().optional(),
  locked: z.boolean().optional(),
});
export type UpdateMemoryEntryInput = z.infer<typeof UpdateMemoryEntryInputSchema>;

export const SearchMemoryInputSchema = z.object({
  query: z.string().min(1).max(500),
  scopes: z.array(MemoryScopeSchema).optional(),
  includeStale: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(10),
});
export type SearchMemoryInput = z.infer<typeof SearchMemoryInputSchema>;

export const MemorySearchHitSchema = z.object({
  entry: MemoryEntryViewSchema,
  score: z.number(),
  snippet: z.string(),
});
export type MemorySearchHit = z.infer<typeof MemorySearchHitSchema>;

export const MemoryExportBundleSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION_V1),
  exportedAt: z.string().datetime(),
  entries: z.array(CreateMemoryEntryInputSchema),
});
export type MemoryExportBundle = z.infer<typeof MemoryExportBundleSchema>;

export const CreateHandoffInputSchema = z.object({
  targetRuntimeId: z.string().min(1),
  targetTitle: z.string().min(1).max(200).optional(),
  maxEvents: z.number().int().min(1).max(100).default(25),
});
export type CreateHandoffInput = z.infer<typeof CreateHandoffInputSchema>;

export const HandoffBundleSchema = z.object({
  handoffId: z.string().min(1),
  projectId: z.string().min(1),
  fromSessionId: z.string().min(1),
  fromRuntimeId: z.string().min(1),
  toSessionId: z.string().min(1),
  toRuntimeId: z.string().min(1),
  summary: z.string().min(1),
  pinnedDecisions: z.array(z.string()),
  referencedFiles: z.array(z.string()),
  provenanceNote: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type HandoffBundle = z.infer<typeof HandoffBundleSchema>;
