import path from 'node:path';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { v7 as uuidv7 } from 'uuid';
import { BusError } from './errors.js';
import { inside } from './paths.js';

interface LockInfo { owner: string; createdAt: string }

export async function withDispatcherLock<T>(root: string, timeoutMs: number, operation: () => Promise<T>): Promise<T> {
  const lockPath = inside(root, 'locks', 'dispatcher.lock');
  await mkdir(path.dirname(lockPath), { recursive: true });
  const owner = `${process.pid}-${uuidv7()}`;
  try {
    await mkdir(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const age = Date.now() - (await stat(lockPath)).mtimeMs;
    if (age <= timeoutMs) throw new BusError('DISPATCHER_BUSY', 'Another dispatcher currently owns the lock.');
    await rm(lockPath, { recursive: true });
    await mkdir(lockPath);
  }
  const info: LockInfo = { owner, createdAt: new Date().toISOString() };
  await writeFile(path.join(lockPath, 'owner.json'), JSON.stringify(info), 'utf8');
  try {
    return await operation();
  } finally {
    try {
      const current = JSON.parse(await readFile(path.join(lockPath, 'owner.json'), 'utf8')) as LockInfo;
      if (current.owner === owner) await rm(lockPath, { recursive: true });
    } catch {
      // A stale-lock recovery may already have removed it.
    }
  }
}
