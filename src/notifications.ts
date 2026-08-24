import path from 'node:path';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { v7 as uuidv7 } from 'uuid';
import { audit } from './audit.js';
import { DEFAULT_CONFIG } from './constants.js';
import { BusError } from './errors.js';
import { atomicWriteJson, pathExists, readJson } from './io.js';
import { withDispatcherLock } from './lock.js';
import { assertAgentId, inside } from './paths.js';
import { getAgent } from './registry.js';
import { listJsonFiles, readConfig } from './runtime.js';
import { validateNotification } from './validation.js';
import type { AgentRegistration, BusConfig, Delivery, Notification, NotificationStatus, SafeError } from './types.js';

const AREAS: NotificationStatus[] = ['pending', 'claimed', 'sent', 'failed', 'dead-letter'];

function settings(config: BusConfig) {
  return config.notifications ?? DEFAULT_CONFIG.notifications!;
}

function notificationFileName(messageId: string, recipientAgentId: string): string {
  return `${messageId}--${recipientAgentId}.json`;
}

function area(root: string, status: NotificationStatus): string {
  return inside(root, 'notifications', status);
}

async function move(file: string, target: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  await rename(file, target);
}

async function locate(root: string, notificationId: string, statuses: NotificationStatus[]): Promise<{ file: string; notification: Notification } | undefined> {
  for (const status of statuses) {
    for (const file of await listJsonFiles(area(root, status))) {
      const notification = await readJson<Notification>(file);
      if (notification.notificationId === notificationId) return { file, notification };
    }
  }
  return undefined;
}

export async function ensureNotification(root: string, delivery: Delivery, agent?: AgentRegistration): Promise<Notification | null> {
  const config = await readConfig(root);
  const policy = (agent ?? await getAgent(root, delivery.recipientAgentId)).wakePolicy;
  if (!settings(config).enabled || !policy?.enabled) return null;
  const fileName = notificationFileName(delivery.messageId, delivery.recipientAgentId);
  for (const status of AREAS) {
    const existing = inside(root, 'notifications', status, fileName);
    if (await pathExists(existing)) return readJson<Notification>(existing);
  }
  const now = new Date();
  const notification: Notification = {
    schemaVersion: '1.0',
    notificationId: uuidv7(),
    deliveryId: delivery.deliveryId,
    messageId: delivery.messageId,
    recipientAgentId: delivery.recipientAgentId,
    targetThreadUri: (agent ?? await getAgent(root, delivery.recipientAgentId)).codexThreadUri,
    messageType: delivery.message.type,
    senderAgentId: delivery.message.sender.agentId,
    status: 'pending',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: delivery.message.expiresAt,
    nextAttemptAt: new Date(now.getTime() + policy.debounceMs).toISOString(),
    attempts: 0,
    maxAttempts: policy.maxAttempts,
    leaseOwner: null,
    leaseExpiresAt: null,
    externalDeliveryId: null,
    lastError: null,
    dedupeKey: `${delivery.deliveryId}:wake`,
  };
  await validateNotification(notification);
  if (await atomicWriteJson(root, inside(root, 'notifications', 'pending', fileName), notification)) {
    await audit(root, 'notification.pending', 'dispatcher', { messageId: delivery.messageId, deliveryId: delivery.deliveryId }, { notificationId: notification.notificationId, recipient: delivery.recipientAgentId });
  }
  return notification;
}

async function finish(root: string, file: string, notification: Notification, status: 'failed' | 'dead-letter', error: SafeError): Promise<void> {
  notification.status = status;
  notification.updatedAt = new Date().toISOString();
  notification.lastError = error;
  notification.leaseOwner = null;
  notification.leaseExpiresAt = null;
  await atomicWriteJson(root, inside(root, 'notifications', status, path.basename(file)), notification);
  await unlink(file);
  await audit(root, `notification.${status}`, 'bridge', { messageId: notification.messageId, deliveryId: notification.deliveryId }, { notificationId: notification.notificationId, error });
}

async function reconcile(root: string, config: BusConfig): Promise<void> {
  const now = Date.now();
  for (const file of await listJsonFiles(area(root, 'claimed'))) {
    const notification = await readJson<Notification>(file);
    if (notification.leaseExpiresAt && new Date(notification.leaseExpiresAt).getTime() > now) continue;
    if (notification.attempts >= notification.maxAttempts) {
      await finish(root, file, notification, 'dead-letter', { code: 'NOTIFICATION_ATTEMPTS_EXHAUSTED', message: 'Notification attempts were exhausted.', retryable: false });
      continue;
    }
    notification.status = 'pending';
    notification.updatedAt = new Date().toISOString();
    notification.nextAttemptAt = new Date(now).toISOString();
    notification.leaseOwner = null;
    notification.leaseExpiresAt = null;
    await atomicWriteJson(root, inside(root, 'notifications', 'pending', path.basename(file)), notification);
    await unlink(file);
  }
  for (const file of await listJsonFiles(area(root, 'failed'))) {
    const notification = await readJson<Notification>(file);
    if (!notification.nextAttemptAt || new Date(notification.nextAttemptAt).getTime() > now) continue;
    notification.status = 'pending';
    notification.updatedAt = new Date().toISOString();
    notification.nextAttemptAt = new Date(now).toISOString();
    await atomicWriteJson(root, inside(root, 'notifications', 'pending', path.basename(file)), notification);
    await unlink(file);
  }
  void config;
}

export async function pollNotifications(root: string, instanceId: string, limit = 20, recipientAgentId?: string): Promise<Notification[]> {
  if (!instanceId) throw new BusError('INVALID_INSTANCE_ID', 'Bridge instance id is required.');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new BusError('INVALID_LIMIT', 'Bridge limit must be between 1 and 100.');
  if (recipientAgentId) assertAgentId(recipientAgentId);
  const config = await readConfig(root);
  if (!settings(config).enabled) return [];
  return withDispatcherLock(root, config.dispatcher.lockTimeoutMs, async () => {
    await reconcile(root, config);
    const claimed: Notification[] = [];
    for (const file of await listJsonFiles(area(root, 'pending'))) {
      if (claimed.length >= limit) break;
      let notification: Notification;
      try {
        notification = await readJson<Notification>(file);
        await validateNotification(notification);
      } catch {
        await move(file, inside(root, 'notifications', 'dead-letter', `${uuidv7()}--${path.basename(file)}`));
        continue;
      }
      if (recipientAgentId && notification.recipientAgentId !== recipientAgentId) continue;
      const now = Date.now();
      if (new Date(notification.expiresAt).getTime() <= now) {
        await finish(root, file, notification, 'dead-letter', { code: 'MESSAGE_EXPIRED', message: 'The related delivery expired before notification.', retryable: false });
        continue;
      }
      if (notification.nextAttemptAt && new Date(notification.nextAttemptAt).getTime() > now) continue;
      const target = inside(root, 'notifications', 'claimed', path.basename(file));
      try { await move(file, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      notification.status = 'claimed';
      notification.updatedAt = new Date().toISOString();
      notification.attempts += 1;
      notification.leaseOwner = instanceId;
      notification.leaseExpiresAt = new Date(now + settings(config).claimLeaseMs).toISOString();
      notification.nextAttemptAt = null;
      await atomicWriteJson(root, target, notification, { overwrite: true });
      await audit(root, 'notification.claimed', instanceId, { messageId: notification.messageId, deliveryId: notification.deliveryId }, { notificationId: notification.notificationId, attempt: notification.attempts });
      claimed.push(notification);
    }
    return claimed;
  });
}

export async function markNotificationSent(root: string, notificationId: string, instanceId: string, externalDeliveryId?: string): Promise<Notification> {
  const located = await locate(root, notificationId, ['claimed']);
  if (!located) throw new BusError('NOTIFICATION_NOT_CLAIMED', 'No claimed notification matches the id.');
  const { file, notification } = located;
  if (notification.leaseOwner !== instanceId) throw new BusError('LEASE_OWNER_MISMATCH', 'Only the bridge lease owner may complete the notification.');
  notification.status = 'sent';
  notification.updatedAt = new Date().toISOString();
  notification.leaseOwner = null;
  notification.leaseExpiresAt = null;
  notification.externalDeliveryId = externalDeliveryId ?? null;
  await validateNotification(notification);
  await atomicWriteJson(root, inside(root, 'notifications', 'sent', path.basename(file)), notification);
  await unlink(file);
  await audit(root, 'notification.sent', instanceId, { messageId: notification.messageId, deliveryId: notification.deliveryId }, { notificationId, externalDeliveryId: notification.externalDeliveryId });
  return notification;
}

export async function markNotificationFailed(root: string, notificationId: string, instanceId: string, error: SafeError): Promise<{ notification: Notification; outcome: 'retrying' | 'dead-lettered' }> {
  const located = await locate(root, notificationId, ['claimed']);
  if (!located) throw new BusError('NOTIFICATION_NOT_CLAIMED', 'No claimed notification matches the id.');
  const { file, notification } = located;
  if (notification.leaseOwner !== instanceId) throw new BusError('LEASE_OWNER_MISMATCH', 'Only the bridge lease owner may fail the notification.');
  const config = await readConfig(root);
  if (error.retryable && notification.attempts < notification.maxAttempts) {
    const delays = settings(config).retryDelaysMs;
    const delay = delays[Math.min(notification.attempts - 1, delays.length - 1)] ?? 1_800_000;
    notification.nextAttemptAt = new Date(Date.now() + delay).toISOString();
    await finish(root, file, notification, 'failed', error);
    return { notification, outcome: 'retrying' };
  }
  await finish(root, file, notification, 'dead-letter', { ...error, retryable: false });
  return { notification, outcome: 'dead-lettered' };
}

export async function listNotifications(root: string, status?: NotificationStatus, recipientAgentId?: string): Promise<Notification[]> {
  if (status && !AREAS.includes(status)) throw new BusError('INVALID_NOTIFICATION_STATUS', `Unsupported notification status: ${status}`);
  if (recipientAgentId) assertAgentId(recipientAgentId);
  const statuses = status ? [status] : AREAS;
  const result: Notification[] = [];
  for (const item of statuses) {
    for (const file of await listJsonFiles(area(root, item))) {
      try {
        const notification = await readJson<Notification>(file);
        if (!recipientAgentId || notification.recipientAgentId === recipientAgentId) result.push(notification);
      } catch {
        // Malformed records remain visible to doctor and are quarantined by bridge poll.
      }
    }
  }
  return result.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}
