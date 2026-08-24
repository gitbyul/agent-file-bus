import { v7 as uuidv7 } from 'uuid';
import { atomicWriteJson } from './io.js';
import { inside } from './paths.js';
import { dayPath } from './runtime.js';
import type { AuditEvent } from './types.js';

export async function audit(
  root: string,
  eventType: string,
  actor: string,
  ids: { messageId?: string | null; deliveryId?: string | null } = {},
  details: Record<string, unknown> = {},
): Promise<void> {
  const event: AuditEvent = {
    schemaVersion: '1.0',
    eventId: uuidv7(),
    eventType,
    messageId: ids.messageId ?? null,
    deliveryId: ids.deliveryId ?? null,
    actor,
    occurredAt: new Date().toISOString(),
    details,
  };
  await atomicWriteJson(root, inside(root, 'audit', dayPath(), `${event.eventId}.json`), event);
}
