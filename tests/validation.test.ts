import path from 'node:path';
import os from 'node:os';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { createAndEnqueue, initialize, registerAgent } from '../src/index.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe('validation and boundaries', () => {
  it('rejects invalid agent ids', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'agent-file-bus-validation-'));
    roots.push(base);
    const root = path.join(base, '.agent-bus');
    const workspace = path.join(base, 'workspace');
    await mkdir(workspace);
    await initialize(root);
    await expect(registerAgent(root, {
      agentId: '../escape', role: 'backend', codexThreadUri: 'codex://threads/019ff87d-6074-7c31-a2a1-cfdb61ecfe9a',
      workspaceRoot: workspace, capabilities: [], enabled: true, maxConcurrentTasks: 1,
    })).rejects.toMatchObject({ code: 'INVALID_AGENT_ID' });
  });

  it('rejects unregistered recipients', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'agent-file-bus-validation-'));
    roots.push(base);
    const root = path.join(base, '.agent-bus');
    const workspace = path.join(base, 'workspace');
    await mkdir(workspace);
    await initialize(root);
    await registerAgent(root, {
      agentId: 'backend-1', role: 'backend', codexThreadUri: 'codex://threads/019ff87d-6074-7c31-a2a1-cfdb61ecfe9a',
      workspaceRoot: workspace, capabilities: [], enabled: true, maxConcurrentTasks: 1,
    });
    await expect(createAndEnqueue(root, {
      from: 'backend-1', to: ['missing-agent'], type: 'task.request', payload: {},
    })).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
  });
});
