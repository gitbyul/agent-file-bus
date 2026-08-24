import path from 'node:path';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { DEFAULT_CONFIG, RUNTIME_DIRS } from './constants.js';
import { atomicWriteJson, readJson } from './io.js';
import { ensureSafeRoot, inside } from './paths.js';
import type { BusConfig } from './types.js';

export async function initialize(root: string, workspaceId = DEFAULT_CONFIG.workspaceId): Promise<BusConfig> {
  await ensureSafeRoot(root);
  for (const directory of RUNTIME_DIRS) {
    const directoryPath = inside(root, directory);
    await mkdir(directoryPath, { recursive: true });
    if ((await lstat(directoryPath)).isSymbolicLink()) throw new Error(`Unsafe runtime directory: ${directory}`);
  }
  const config = { ...DEFAULT_CONFIG, workspaceId };
  const configPath = inside(root, 'config', 'bus.json');
  await atomicWriteJson(root, configPath, config);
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
