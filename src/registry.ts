import { stat } from 'node:fs/promises';
import { atomicWriteJson, pathExists, readJson } from './io.js';
import { assertAgentId, inside } from './paths.js';
import { listJsonFiles } from './runtime.js';
import { validateAgent } from './validation.js';
import { BusError } from './errors.js';
import type { AgentRegistration } from './types.js';

export async function registerAgent(root: string, input: Omit<AgentRegistration, 'schemaVersion' | 'createdAt' | 'updatedAt'>): Promise<AgentRegistration> {
  assertAgentId(input.agentId);
  const registrationPath = inside(root, 'registry', 'agents', `${input.agentId}.json`);
  const now = new Date().toISOString();
  let createdAt = now;
  if (await pathExists(registrationPath)) {
    createdAt = (await readJson<AgentRegistration>(registrationPath)).createdAt;
  }
  const registration: AgentRegistration = { schemaVersion: '1.0', ...input, createdAt, updatedAt: now };
  await validateAgent(registration);
  await stat(input.workspaceRoot).catch(() => {
    throw new BusError('WORKSPACE_NOT_FOUND', `Workspace does not exist for ${input.agentId}.`);
  });
  await atomicWriteJson(root, registrationPath, registration, { overwrite: true });
  return registration;
}
export async function getAgent(root: string, agentId: string): Promise<AgentRegistration> {
  assertAgentId(agentId);
  const registrationPath = inside(root, 'registry', 'agents', `${agentId}.json`);
  if (!(await pathExists(registrationPath))) throw new BusError('AGENT_NOT_FOUND', `Agent is not registered: ${agentId}`);
  const agent = await readJson<AgentRegistration>(registrationPath);
  await validateAgent(agent);
  if (!agent.enabled) throw new BusError('AGENT_DISABLED', `Agent is disabled: ${agentId}`);
  return agent;
}

export async function listAgents(root: string): Promise<AgentRegistration[]> {
  const files = await listJsonFiles(inside(root, 'registry', 'agents'));
  return Promise.all(files.map((file) => readJson<AgentRegistration>(file)));
}
