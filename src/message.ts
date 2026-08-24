import { v7 as uuidv7 } from 'uuid';
import { VERSION } from './constants.js';
import { atomicWriteJson } from './io.js';
import { inside } from './paths.js';
import { readConfig } from './runtime.js';
import { getAgent } from './registry.js';
import { validateMessage } from './validation.js';
import { audit } from './audit.js';
import { BusError } from './errors.js';
import type { MessageEnvelope, MessageType, Priority } from './types.js';

export interface SendInput<T = unknown> {
  from: string;
  instanceId?: string;
  to: string[];
  type: MessageType;
  payload: T;
  conversationId?: string;
  correlationId?: string;
  causationId?: string | null;
  sequence?: number;
  priority?: Priority;
  ttlSeconds?: number;
  maxAttempts?: number;
  traceId?: string;
}

export async function createAndEnqueue<T>(root: string, input: SendInput<T>): Promise<MessageEnvelope<T>> {
  const config = await readConfig(root);
  await getAgent(root, input.from);
  const recipients = [...new Set(input.to)];
  if (recipients.length === 0 || recipients.length > config.messages.maxRecipients) {
    throw new BusError('INVALID_RECIPIENT_COUNT', `Recipient count must be between 1 and ${config.messages.maxRecipients}.`);
  }
  await Promise.all(recipients.map((agentId) => getAgent(root, agentId)));
  const now = new Date();
  const messageId = uuidv7();
  const correlationId = input.correlationId ?? messageId;
  const message: MessageEnvelope<T> = {
    schemaVersion: '1.0',
    messageId,
    type: input.type,
    sender: input.instanceId ? { agentId: input.from, instanceId: input.instanceId } : { agentId: input.from },
    recipients: recipients.map((agentId) => ({ agentId })),
    conversationId: input.conversationId ?? correlationId,
    correlationId,
    causationId: input.causationId ?? null,
    sequence: input.sequence ?? 1,
    priority: input.priority ?? 'normal',
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + (input.ttlSeconds ?? config.messages.defaultTtlSeconds) * 1_000).toISOString(),
    delivery: {
      mode: 'at-least-once',
      maxAttempts: input.maxAttempts ?? config.messages.defaultMaxAttempts,
      ackRequired: true,
    },
    payload: input.payload,
    metadata: {
      traceId: input.traceId ?? uuidv7(),
      contentType: 'application/json',
      producerVersion: VERSION,
    },
  };
  await validateMessage(message);
  const encoded = Buffer.byteLength(JSON.stringify(message));
  if (encoded > config.messages.maxSizeBytes) throw new BusError('MESSAGE_TOO_LARGE', 'Message exceeds configured size limit.');
  await atomicWriteJson(root, inside(root, 'outbox', input.from, `${messageId}.json`), message);
  await audit(root, 'message.published', input.from, { messageId }, { recipients });
  return message;
}
