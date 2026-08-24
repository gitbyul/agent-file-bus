import path from 'node:path';
import os from 'node:os';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAndEnqueue,
  dispatch,
  initialize,
  listNotifications,
  markNotificationFailed,
  markNotificationSent,
  pollNotifications,
  registerAgent,
} from '../src/index.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'agent-file-bus-notifications-'));
  roots.push(base);
  const root = path.join(base, '.agent-bus');
  const backend = path.join(base, 'backend');
  const frontend = path.join(base, 'frontend');
  await Promise.all([mkdir(backend), mkdir(frontend)]);
  await initialize(root, 'notification-tests', { notificationsEnabled: true });
  await registerAgent(root, {
    agentId: 'backend-1', role: 'backend', codexThreadUri: 'codex://threads/019ff87d-6074-7c31-a2a1-cfdb61ecfe9a',
    workspaceRoot: backend, capabilities: ['backend.test'], enabled: true, maxConcurrentTasks: 1,
    wakePolicy: { enabled: true, mode: 'codex-thread', debounceMs: 0, maxAttempts: 3 },
  });
  await registerAgent(root, {
    agentId: 'frontend-1', role: 'frontend', codexThreadUri: 'codex://threads/01a01d7a-6a54-76d1-97fe-52721714e8d5',
    workspaceRoot: frontend, capabilities: ['frontend.test'], enabled: true, maxConcurrentTasks: 1,
    wakePolicy: { enabled: true, mode: 'codex-thread', debounceMs: 0, maxAttempts: 3 },
  });
  return { root, frontend };
}

describe('Codex wake notification bridge', () => {
  it('creates one durable notification and marks it sent', async () => {
    const { root } = await fixture();
    const message = await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: { taskId: 'wake-one' },
    });
    await dispatch(root);
    await dispatch(root);
    expect(await listNotifications(root, 'pending')).toHaveLength(1);

    const claimed = await pollNotifications(root, 'coordinator-a');
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({
      messageId: message.messageId,
      recipientAgentId: 'frontend-1',
      senderAgentId: 'backend-1',
      targetThreadUri: 'codex://threads/01a01d7a-6a54-76d1-97fe-52721714e8d5',
    });
    await markNotificationSent(root, claimed[0]!.notificationId, 'coordinator-a', 'thread-message-1');
    expect(await listNotifications(root, 'sent')).toHaveLength(1);
    expect(await listNotifications(root, 'pending')).toHaveLength(0);
  });

  it('allows only one bridge instance to claim a notification', async () => {
    const { root } = await fixture();
    await createAndEnqueue(root, { from: 'backend-1', to: ['frontend-1'], type: 'system.notice', payload: {} });
    await dispatch(root);
    const results = await Promise.allSettled([
      pollNotifications(root, 'coordinator-a'),
      pollNotifications(root, 'coordinator-b'),
    ]);
    const claimed = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
    expect(claimed).toHaveLength(1);
  });

  it('records retryable bridge failures without exposing message payloads', async () => {
    const { root } = await fixture();
    await createAndEnqueue(root, {
      from: 'backend-1', to: ['frontend-1'], type: 'task.request', payload: { secretLikeValue: 'must-not-enter-notification' },
    });
    await dispatch(root);
    const [notification] = await pollNotifications(root, 'coordinator-a');
    expect(notification).toBeDefined();
    expect(JSON.stringify(notification)).not.toContain('must-not-enter-notification');
    const result = await markNotificationFailed(root, notification!.notificationId, 'coordinator-a', {
      code: 'THREAD_BUSY', message: 'The target task is temporarily unavailable.', retryable: true,
    });
    expect(result.outcome).toBe('retrying');
    expect(await listNotifications(root, 'failed')).toHaveLength(1);
  });

  it('does not create notifications when the recipient wake policy is disabled', async () => {
    const { root, frontend } = await fixture();
    await registerAgent(root, {
      agentId: 'frontend-1', role: 'frontend', codexThreadUri: 'codex://threads/01a01d7a-6a54-76d1-97fe-52721714e8d5',
      workspaceRoot: frontend, capabilities: ['frontend.test'], enabled: true, maxConcurrentTasks: 1,
      wakePolicy: { enabled: false, mode: 'codex-thread', debounceMs: 0, maxAttempts: 3 },
    });
    await createAndEnqueue(root, { from: 'backend-1', to: ['frontend-1'], type: 'system.notice', payload: {} });
    await dispatch(root);
    expect(await listNotifications(root)).toHaveLength(0);
  });
});
