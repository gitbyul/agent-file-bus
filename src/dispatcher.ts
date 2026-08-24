import path from 'node:path';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { v7 as uuidv7 } from 'uuid';
import { audit } from './audit.js';
import { BusError } from './errors.js';
import { atomicWriteJson, pathExists, readJson } from './io.js';
import { withDispatcherLock } from './lock.js';
import { inside } from './paths.js';
import { ensureNotification } from './notifications.js';
import { getAgent } from './registry.js';
import { dayPath, listJsonFiles, readConfig } from './runtime.js';
import { validateMessage } from './validation.js';
import type { BusConfig, Delivery, MessageEnvelope, SafeError } from './types.js';

export interface DispatchSummary {
  routed: number;
  recovered: number;
  expired: number;
  deadLettered: number;
  errors: Array<{ file: string; code: string }>;
}

async function move(file: string, target: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  await rename(file, target);
}

function deliveryFileName(messageId: string, recipient: string): string {
  return `${messageId}--${recipient}.json`;
}

async function quarantineMessage(root: string, file: string, code: string, summary: DispatchSummary): Promise<void> {
  const name = `${uuidv7()}--${path.basename(file)}`;
  await move(file, inside(root, 'dead-letter', 'messages', name));
  summary.deadLettered += 1;
  summary.errors.push({ file: path.basename(file), code });
  await audit(root, 'message.dead-lettered', 'dispatcher', {}, { code, sourceFile: path.basename(file) });
}

async function archiveDelivery(root: string, file: string, delivery: Delivery, state: 'expired' | 'failed'): Promise<void> {
  delivery.status = state;
  delivery.updatedAt = new Date().toISOString();
  await atomicWriteJson(root, inside(root, 'dead-letter', 'deliveries', path.basename(file)), delivery);
  await unlink(file);
  await audit(root, `delivery.${state}`, 'dispatcher', { messageId: delivery.messageId, deliveryId: delivery.deliveryId });
}

async function routeFile(root: string, file: string, expectedSender: string, config: BusConfig, summary: DispatchSummary): Promise<void> {
  let message: MessageEnvelope;
  try {
    message = await readJson<MessageEnvelope>(file, config.messages.maxSizeBytes);
    await validateMessage(message);
    if (message.sender.agentId !== expectedSender) throw new BusError('SENDER_MISMATCH', 'Envelope sender does not own the source outbox.');
    await getAgent(root, message.sender.agentId);
    await Promise.all(message.recipients.map((recipient) => getAgent(root, recipient.agentId)));
  } catch (error) {
    const code = error instanceof BusError ? error.code : 'INVALID_MESSAGE';
    await quarantineMessage(root, file, code, summary);
    return;
  }
  if (new Date(message.expiresAt).getTime() <= Date.now()) {
    await quarantineMessage(root, file, 'MESSAGE_EXPIRED', summary);
    summary.expired += 1;
    return;
  }
  for (const recipient of message.recipients) {
    const agent = await getAgent(root, recipient.agentId);
    const fileName = deliveryFileName(message.messageId, recipient.agentId);
    const pendingPath = inside(root, 'inbox', recipient.agentId, 'pending', fileName);
    const delivery: Delivery = {
      schemaVersion: '1.0',
      deliveryId: `${message.messageId}:${recipient.agentId}`,
      messageId: message.messageId,
      recipientAgentId: recipient.agentId,
      status: 'pending',
      attempt: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nextAttemptAt: null,
      claimedAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: null,
      message,
    };
    if (await atomicWriteJson(root, pendingPath, delivery)) {
      summary.routed += 1;
      await audit(root, 'delivery.pending', 'dispatcher', { messageId: message.messageId, deliveryId: delivery.deliveryId }, { recipient: recipient.agentId });
    }
    await ensureNotification(root, delivery, agent);
  }
  const archivePath = inside(root, 'archive', 'messages', dayPath(new Date(message.createdAt)), `${message.messageId}.json`);
  await atomicWriteJson(root, archivePath, message);
  await unlink(file);
}

async function recoverClaims(root: string, config: BusConfig, summary: DispatchSummary): Promise<void> {
  const agentsDirectory = inside(root, 'registry', 'agents');
  const agents = (await listJsonFiles(agentsDirectory)).map((file) => path.basename(file, '.json'));
  for (const agentId of agents) {
    for (const file of await listJsonFiles(inside(root, 'claims', agentId))) {
      const delivery = await readJson<Delivery>(file);
      if (!delivery.leaseExpiresAt || new Date(delivery.leaseExpiresAt).getTime() > Date.now()) continue;
      if (delivery.attempt >= delivery.message.delivery.maxAttempts) {
        await archiveDelivery(root, file, delivery, 'failed');
        summary.deadLettered += 1;
        continue;
      }
      delivery.status = 'pending';
      delivery.updatedAt = new Date().toISOString();
      delivery.claimedAt = null;
      delivery.leaseOwner = null;
      delivery.leaseExpiresAt = null;
      const target = inside(root, 'inbox', agentId, 'pending', path.basename(file));
      await atomicWriteJson(root, target, delivery);
      await unlink(file);
      summary.recovered += 1;
      await audit(root, 'delivery.lease-recovered', 'dispatcher', { messageId: delivery.messageId, deliveryId: delivery.deliveryId });
    }
    for (const file of await listJsonFiles(inside(root, 'inbox', agentId, 'failed'))) {
      const delivery = await readJson<Delivery>(file);
      if (new Date(delivery.message.expiresAt).getTime() <= Date.now()) {
        await archiveDelivery(root, file, delivery, 'expired');
        summary.expired += 1;
      } else if (delivery.nextAttemptAt && new Date(delivery.nextAttemptAt).getTime() <= Date.now()) {
        delivery.status = 'pending';
        delivery.updatedAt = new Date().toISOString();
        delivery.nextAttemptAt = null;
        const target = inside(root, 'inbox', agentId, 'pending', path.basename(file));
        await atomicWriteJson(root, target, delivery);
        await unlink(file);
        summary.recovered += 1;
      }
    }
    for (const file of await listJsonFiles(inside(root, 'inbox', agentId, 'pending'))) {
      const delivery = await readJson<Delivery>(file);
      if (new Date(delivery.message.expiresAt).getTime() <= Date.now()) {
        await archiveDelivery(root, file, delivery, 'expired');
        summary.expired += 1;
      }
    }
  }
}

export async function dispatch(root: string): Promise<DispatchSummary> {
  const config = await readConfig(root);
  return withDispatcherLock(root, config.dispatcher.lockTimeoutMs, async () => {
    const summary: DispatchSummary = { routed: 0, recovered: 0, expired: 0, deadLettered: 0, errors: [] };
    await recoverClaims(root, config, summary);
    const senderDirs = await import('node:fs/promises').then(({ readdir }) => readdir(inside(root, 'outbox'), { withFileTypes: true }));
    for (const senderDir of senderDirs.filter((entry) => entry.isDirectory())) {
      for (const outboxFile of await listJsonFiles(inside(root, 'outbox', senderDir.name))) {
        const routingPath = inside(root, 'routing', `${senderDir.name}--${path.basename(outboxFile)}`);
        if (!(await pathExists(routingPath))) await move(outboxFile, routingPath);
      }
    }
    for (const routingFile of await listJsonFiles(inside(root, 'routing'))) {
      const expectedSender = path.basename(routingFile).split('--', 1)[0];
      if (!expectedSender) {
        await quarantineMessage(root, routingFile, 'INVALID_ROUTING_FILE', summary);
      } else {
        await routeFile(root, routingFile, expectedSender, config, summary);
      }
    }
    return summary;
  });
}

export async function markFailed(root: string, delivery: Delivery, file: string, error: SafeError, config: BusConfig): Promise<'retrying' | 'dead-lettered'> {
  delivery.lastError = error;
  delivery.updatedAt = new Date().toISOString();
  if (error.retryable && delivery.attempt < delivery.message.delivery.maxAttempts) {
    const delay = config.messages.retryDelaysMs[Math.min(delivery.attempt - 1, config.messages.retryDelaysMs.length - 1)] ?? 600_000;
    delivery.status = 'failed';
    delivery.nextAttemptAt = new Date(Date.now() + delay).toISOString();
    delivery.leaseOwner = null;
    delivery.leaseExpiresAt = null;
    const target = inside(root, 'inbox', delivery.recipientAgentId, 'failed', path.basename(file));
    await atomicWriteJson(root, target, delivery);
    await unlink(file);
    return 'retrying';
  }
  await archiveDelivery(root, file, delivery, 'failed');
  return 'dead-lettered';
}
