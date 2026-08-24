import path from 'node:path';
import { readdir, stat, unlink } from 'node:fs/promises';
import { inside } from './paths.js';
import { readConfig } from './runtime.js';

async function removeOldFiles(directory: string, cutoff: number): Promise<number> {
  let removed = 0;
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) removed += await removeOldFiles(target, cutoff);
    else if (entry.isFile() && (await stat(target)).mtimeMs < cutoff) { await unlink(target); removed += 1; }
  }
  return removed;
}
export async function cleanup(root: string) {
  const config = await readConfig(root);
  const day = 86_400_000;
  const completed = await removeOldFiles(inside(root, 'archive'), Date.now() - config.retention.completedDays * day);
  const failed = await removeOldFiles(inside(root, 'dead-letter'), Date.now() - config.retention.failedDays * day);
  const audit = await removeOldFiles(inside(root, 'audit'), Date.now() - config.retention.auditDays * day);
  const sentNotifications = await removeOldFiles(inside(root, 'notifications', 'sent'), Date.now() - config.retention.completedDays * day);
  const failedNotifications = await removeOldFiles(inside(root, 'notifications', 'dead-letter'), Date.now() - config.retention.failedDays * day);
  return { completed, failed, audit, sentNotifications, failedNotifications };
}
