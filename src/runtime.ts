import path from 'node:path';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { DEFAULT_CONFIG, RUNTIME_DIRS } from './constants.js';
import { atomicWriteJson, pathExists, readJson } from './io.js';
import { ensureSafeRoot, inside } from './paths.js';
import type { BusConfig } from './types.js';

export async function initialize(
  root: string,
  workspaceId = DEFAULT_CONFIG.workspaceId,
  options: { notificationsEnabled?: boolean } = {},
): Promise<BusConfig> {
  await ensureSafeRoot(root);
  for (const directory of RUNTIME_DIRS) {
    const directoryPath = inside(root, directory);
    await mkdir(directoryPath, { recursive: true });
    if ((await lstat(directoryPath)).isSymbolicLink()) throw new Error(`Unsafe runtime directory: ${directory}`);
  }
  const configPath = inside(root, 'config', 'bus.json');
  const existing = await pathExists(configPath) ? await readJson<Partial<BusConfig>>(configPath) : undefined;
  const config: BusConfig = {
    ...DEFAULT_CONFIG,
    ...existing,
    workspaceId: existing?.workspaceId ?? workspaceId,
    messages: { ...DEFAULT_CONFIG.messages, ...existing?.messages },
    dispatcher: { ...DEFAULT_CONFIG.dispatcher, ...existing?.dispatcher },
    notifications: {
      ...DEFAULT_CONFIG.notifications!,
      ...existing?.notifications,
      ...(options.notificationsEnabled === undefined ? {} : { enabled: options.notificationsEnabled }),
    },
    retention: { ...DEFAULT_CONFIG.retention, ...existing?.retention },
  };
  await atomicWriteJson(root, configPath, config, { overwrite: true });
  return readConfig(root);
}

export async function readConfig(root: string): Promise<BusConfig> {
  return readJson<BusConfig>(inside(root, 'config', 'bus.json'));
}

export async function listJsonFiles(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => path.join(directory, entry.name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function dayPath(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}
