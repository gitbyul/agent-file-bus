import path from 'node:path';
import os from 'node:os';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acknowledge,
  claim,
  createAndEnqueue,
  createDirectHandoffs,
  dispatch,
  doctor,
  inbox,
  initialize,
  listDeadLetters,
  registerAgent,
} from '../src/index.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'agent-file-bus-'));
  roots.push(base);
  const root = path.join(base, '.agent-bus');
  const backend = path.join(base, 'backend');
  const frontend = path.join(base, 'frontend');
  await Promise.all([mkdir(backend), mkdir(frontend)]);
  await initialize(root, 'test-workspace');
  await registerAgent(root, {
    agentId: 'backend-1', role: 'backend', codexThreadUri: 'codex://threads/019ff87d-6074-7c31-a2a1-cfdb61ecfe9a',
    workspaceRoot: backend, capabilities: ['backend.test'], enabled: true, maxConcurrentTasks: 1,
  });
  await registerAgent(root, {
    agentId: 'frontend-1', role: 'frontend', codexThreadUri: 'codex://threads/01a01d7a-6a54-76d1-97fe-52721714e8d5',
    workspaceRoot: frontend, capabilities: ['frontend.test'], enabled: true, maxConcurrentTasks: 1,
  });
  return { base, root };
}

describe('durable delivery', () => {
  it('builds payload-free direct handoff prompts from the registry', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'query.request', payload: { secretLikeValue: 'json-only-value' },
    });
    const handoffs = await createDirectHandoffs(root, message);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({
      messageId: message.messageId,
      recipientAgentId: 'frontend-1',
      targetThreadUri: 'codex://threads/01a01d7a-6a54-76d1-97fe-52721714e8d5',
    });
    expect(handoffs[0]!.prompt).toContain(message.messageId);
    expect(JSON.stringify(handoffs)).not.toContain('json-only-value');
  });

  it('routes, claims, and completes a message', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: { taskId: 'one' },
    });
    const routed = await dispatch(root);
    expect(routed.routed).toBe(1);
    const received = await inbox(root, 'frontend-1');
    expect(received.pending).toHaveLength(1);
    const claimed = await claim(root, 'frontend-1', 'frontend-session', message.messageId);
    expect(claimed.attempt).toBe(1);
    const result = await acknowledge(root, {
      agentId: 'frontend-1', instanceId: 'frontend-session', messageId: message.messageId, status: 'completed', result: { ok: true },
    });
    expect(result.outcome).toBe('completed');
    expect((await inbox(root, 'frontend-1')).claims).toHaveLength(0);
  });

  it('fans out idempotently to unique recipients', async () => {
    const { root } = await fixture();
    await createAndEnqueue(root, {
      from: 'backend-1', to: ['backend-1', 'frontend-1', 'frontend-1'], type: 'system.notice', payload: {},
    });
    expect((await dispatch(root)).routed).toBe(2);
    expect((await dispatch(root)).routed).toBe(0);
    expect((await inbox(root, 'backend-1')).pending).toHaveLength(1);
    expect((await inbox(root, 'frontend-1')).pending).toHaveLength(1);
  });

  it('allows only one concurrent claimant', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: {},
    });
    await dispatch(root);
    const results = await Promise.allSettled([
      claim(root, 'frontend-1', 'instance-a', message.messageId),
      claim(root, 'frontend-1', 'instance-b', message.messageId),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('records retryable failures in the failed queue', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: {},
    });
    await dispatch(root);
    await claim(root, 'frontend-1', 'instance-a', message.messageId);
    const result = await acknowledge(root, {
      agentId: 'frontend-1', instanceId: 'instance-a', messageId: message.messageId, status: 'failed',
      error: { code: 'TEMPORARY_FAILURE', message: 'Temporary failure.', retryable: true },
    });
    expect(result.outcome).toBe('retrying');
    const failed = await import('node:fs/promises').then(({ readdir }) => readdir(path.join(root, 'inbox', 'frontend-1', 'failed')));
    expect(failed).toHaveLength(1);
  });

  it('recovers a stale claim without losing the delivery', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: {},
    });
    await dispatch(root);
    await claim(root, 'frontend-1', 'stale-instance', message.messageId);
    const claimDirectory = path.join(root, 'claims', 'frontend-1');
    const file = path.join(claimDirectory, (await readdir(claimDirectory))[0]!);
    const delivery = JSON.parse(await readFile(file, 'utf8')) as { leaseExpiresAt: string };
    delivery.leaseExpiresAt = new Date(0).toISOString();
    await writeFile(file, JSON.stringify(delivery), 'utf8');
    const summary = await dispatch(root);
    expect(summary.recovered).toBe(1);
    expect((await inbox(root, 'frontend-1')).pending).toHaveLength(1);
  });

  it('dead-letters a retryable failure at its attempt limit', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: {}, maxAttempts: 1,
    });
    await dispatch(root);
    await claim(root, 'frontend-1', 'instance-a', message.messageId);
    const result = await acknowledge(root, {
      agentId: 'frontend-1', instanceId: 'instance-a', messageId: message.messageId, status: 'failed',
      error: { code: 'TEMPORARY_FAILURE', message: 'Temporary failure.', retryable: true },
    });
    expect(result.outcome).toBe('dead-lettered');
    expect((await listDeadLetters(root)).deliveries).toHaveLength(1);
  });

  it('rejects sender spoofing from another outbox', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: {},
    });
    const original = path.join(root, 'outbox', 'backend-1', `${message.messageId}.json`);
    const spoofedDirectory = path.join(root, 'outbox', 'frontend-1');
    await mkdir(spoofedDirectory, { recursive: true });
    await import('node:fs/promises').then(({ rename }) => rename(original, path.join(spoofedDirectory, `${message.messageId}.json`)));
    const summary = await dispatch(root);
    expect(summary.errors.some((error) => error.code === 'SENDER_MISMATCH')).toBe(true);
  });

  it('quarantines malformed outbox JSON without losing it', async () => {
    const { root } = await fixture();
    const senderDir = path.join(root, 'outbox', 'backend-1');
    await mkdir(senderDir, { recursive: true });
    await writeFile(path.join(senderDir, 'broken.json'), '{broken', 'utf8');
    const summary = await dispatch(root);
    expect(summary.deadLettered).toBe(1);
    expect((await listDeadLetters(root)).messages).toHaveLength(1);
  });

  it('reports a healthy initialized bus', async () => {
    const { root } = await fixture();
    const result = await doctor(root);
    expect(result.ok).toBe(true);
    expect(result.agents).toBe(2);
  });
});
