import path from 'node:path';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { BusError } from './errors.js';

export function resolveBusRoot(value?: string): string {
  return path.resolve(value ?? process.env.AGENT_BUS_ROOT ?? path.join(process.cwd(), '.agent-bus'));
}
export function assertAgentId(agentId: string): void {
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(agentId)) {
    throw new BusError('INVALID_AGENT_ID', `Invalid agent id: ${agentId}`);
  }
}

export function inside(root: string, ...parts: string[]): string {
  const target = path.resolve(root, ...parts);
  const relative = path.relative(path.resolve(root), target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new BusError('PATH_OUTSIDE_ROOT', 'Resolved path is outside the bus root.');
  }
  return target;
}

export async function ensureSafeRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
  const stat = await lstat(root);
  if (stat.isSymbolicLink()) {
    throw new BusError('UNSAFE_BUS_ROOT', 'The bus root must not be a symbolic link or junction.');
  }
  const resolved = await realpath(root);
  if (path.resolve(resolved) !== path.resolve(root)) {
    throw new BusError('UNSAFE_BUS_ROOT', 'The bus root resolves to a different path.');
  }
}
