import { z } from 'zod';
import { SessionStatusSchema } from './projects.js';

export const ContextEntryKindSchema = z.enum([
  'fact',
  'decision',
  'summary',
  'convention',
]);
export type ContextEntryKind = z.infer<typeof ContextEntryKindSchema>;

export const ContextEntrySchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  sessionId: z.string().nullable(),
  kind: ContextEntryKindSchema,
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(20_000),
  pinned: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ContextEntry = z.infer<typeof ContextEntrySchema>;

export const CreateContextEntryInputSchema = z.object({
  sessionId: z.string().min(1).nullable().optional(),
  kind: ContextEntryKindSchema,
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(20_000),
  pinned: z.boolean().default(false),
});
export type CreateContextEntryInput = z.infer<typeof CreateContextEntryInputSchema>;

export const UpdateContextEntryInputSchema = z.object({
  kind: ContextEntryKindSchema.optional(),
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(20_000).optional(),
  pinned: z.boolean().optional(),
});
export type UpdateContextEntryInput = z.infer<typeof UpdateContextEntryInputSchema>;

export const RecoveredSessionSchema = z.object({
  sessionId: z.string().min(1),
  previousStatus: SessionStatusSchema,
  newStatus: z.literal('interrupted_unknown'),
  seq: z.number().int().nonnegative(),
});
export type RecoveredSession = z.infer<typeof RecoveredSessionSchema>;
