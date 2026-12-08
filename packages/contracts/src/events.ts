import { z } from 'zod';

export const SCHEMA_VERSION_V1 = '1.0' as const;

export const EventTypeSchema = z.enum([
  'message.delta',
  'message.completed',
  'tool.started',
  'tool.completed',
  'approval.requested',
  'approval.resolved',
  'files.changed',
  'usage.updated',
  'session.status',
  'error',
]);
export type EventType = z.infer<typeof EventTypeSchema>;

export const EventEnvelopeV1Schema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION_V1),
  eventId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  correlationId: z.string().min(1),
  sessionId: z.string().min(1),
  runId: z.string().min(1),
  timestamp: z.string().datetime(),
  type: EventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type EventEnvelopeV1 = z.infer<typeof EventEnvelopeV1Schema>;

export const AppendEventInputSchema = z.object({
  correlationId: z.string().min(1),
  runId: z.string().min(1),
  type: EventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type AppendEventInput = z.infer<typeof AppendEventInputSchema>;
