import path from 'node:path';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { v7 as uuidv7 } from 'uuid';
import { audit } from './audit.js';
import { BusError } from './errors.js';
import { dispatch, markFailed } from './dispatcher.js';
import { atomicWriteJson, pathExists, readJson } from './io.js';
import { assertAgentId, inside } from './paths.js';
import { getAgent } from './registry.js';
import { dayPath, listJsonFiles, readConfig } from './runtime.js';
import { validateAcknowledgement } from './validation.js';
import type { Acknowledgement, Delivery, SafeError, TerminalStatus } from './types.js';

export async function inbox(root: string, agentId: string) {
  assertAgentId(agentId);
  await getAgent(root, agentId);
  const dispatchResult = await dispatch(root);
  const pending = await Promise.all((await listJsonFiles(inside(root, 'inbox', agentId, 'pending'))).map((file) => readJson<Delivery>(file)));
  const claims = await Promise.all((await listJsonFiles(inside(root, 'claims', agentId))).map((file) => readJson<Delivery>(file)));
  return { agentId, pending, claims, dispatch: dispatchResult };
}
export async function claim(root: string, agentId: string, instanceId: string, messageId?: string): Promise<Delivery> {
  assertAgentId(agentId);
  await getAgent(root, agentId);
  await dispatch(root);
  const files = await listJsonFiles(inside(root, 'inbox', agentId, 'pending'));
  const candidates = messageId ? files.filter((file) => path.basename(file).startsWith(`${messageId}--`)) : files;
  const source = candidates[0];
  if (!source) throw new BusError('NO_PENDING_MESSAGE', 'No matching pending message exists.');
  const target = inside(root, 'claims', agentId, path.basename(source));
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await rename(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new BusError('CLAIM_CONFLICT', 'Another instance claimed the message.');
    throw error;
  }
  const delivery = await readJson<Delivery>(target);
  const config = await readConfig(root);
  delivery.status = 'claimed';
  delivery.attempt += 1;
  delivery.updatedAt = new Date().toISOString();
  delivery.claimedAt = delivery.updatedAt;
  delivery.leaseOwner = instanceId;
  delivery.leaseExpiresAt = new Date(Date.now() + config.dispatcher.claimLeaseMs).toISOString();
  await atomicWriteJson(root, target, delivery, { overwrite: true });
  await audit(root, 'delivery.claimed', agentId, { messageId: delivery.messageId, deliveryId: delivery.deliveryId }, { instanceId, attempt: delivery.attempt });
  return delivery;
}

export interface AckInput {
  agentId: string;
  instanceId: string;
  messageId: string;
  status: TerminalStatus;
  result?: unknown;
  error?: SafeError | null;
}

export async function acknowledge(root: string, input: AckInput) {
  assertAgentId(input.agentId);
  const claims = await listJsonFiles(inside(root, 'claims', input.agentId));
  const claimFile = claims.find((file) => path.basename(file).startsWith(`${input.messageId}--`));
  if (!claimFile) throw new BusError('CLAIM_NOT_FOUND', 'No claimed delivery matches the message.');
  const delivery = await readJson<Delivery>(claimFile);
  if (delivery.leaseOwner !== input.instanceId) throw new BusError('LEASE_OWNER_MISMATCH', 'Only the lease owner may acknowledge the delivery.');
  const ack: Acknowledgement = {
    schemaVersion: '1.0',
    ackId: uuidv7(),
    messageId: delivery.messageId,
    deliveryId: delivery.deliveryId,
    recipientAgentId: input.agentId,
    instanceId: input.instanceId,
    status: input.status,
    receivedAt: delivery.claimedAt ?? delivery.updatedAt,
    completedAt: new Date().toISOString(),
    attempt: delivery.attempt,
    result: input.result ?? null,
    error: input.error ?? null,
  };
  await validateAcknowledgement(ack);
  await atomicWriteJson(root, inside(root, 'acknowledgements', input.agentId, `${delivery.messageId}--${delivery.attempt}.json`), ack);
  let outcome: string = input.status;
  if (input.status === 'failed') {
    const error = input.error ?? { code: 'HANDLER_FAILED', message: 'The handler failed.', retryable: false };
    outcome = await markFailed(root, delivery, claimFile, error, await readConfig(root));
  } else {
    delivery.status = input.status;
    delivery.updatedAt = ack.completedAt;
    delivery.lastError = input.error ?? null;
    await atomicWriteJson(root, inside(root, 'archive', 'deliveries', dayPath(), path.basename(claimFile)), delivery);
    await unlink(claimFile);
  }
  await audit(root, `delivery.${input.status}`, input.agentId, { messageId: delivery.messageId, deliveryId: delivery.deliveryId }, { attempt: delivery.attempt, outcome });
  return { acknowledgement: ack, outcome };
}

export async function retry(root: string, agentId: string, messageId: string): Promise<Delivery> {
  assertAgentId(agentId);
  const locations = [inside(root, 'inbox', agentId, 'failed'), inside(root, 'dead-letter', 'deliveries')];
  for (const location of locations) {
    const file = (await listJsonFiles(location)).find((candidate) => path.basename(candidate).startsWith(`${messageId}--${agentId}`));
    if (!file) continue;
    const delivery = await readJson<Delivery>(file);
    delivery.status = 'pending';
    delivery.updatedAt = new Date().toISOString();
    delivery.nextAttemptAt = null;
    delivery.claimedAt = null;
    delivery.leaseOwner = null;
    delivery.leaseExpiresAt = null;
    const target = inside(root, 'inbox', agentId, 'pending', path.basename(file));
    if (await pathExists(target)) throw new BusError('DELIVERY_ALREADY_PENDING', 'The delivery is already pending.');
    await atomicWriteJson(root, target, delivery);
    await unlink(file);
    await audit(root, 'delivery.manual-retry', agentId, { messageId, deliveryId: delivery.deliveryId });
    return delivery;
  }
  throw new BusError('DELIVERY_NOT_FOUND', 'No retryable delivery was found.');
}

export async function listDeadLetters(root: string) {
  const messageFiles = await listJsonFiles(inside(root, 'dead-letter', 'messages'));
  const deliveryFiles = await listJsonFiles(inside(root, 'dead-letter', 'deliveries'));
  return {
    messages: messageFiles.map((file) => path.basename(file)),
    deliveries: await Promise.all(deliveryFiles.map((file) => readJson<Delivery>(file))),
  };
}
