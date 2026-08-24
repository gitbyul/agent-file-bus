import path from 'node:path';
import { lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { v7 as uuidv7 } from 'uuid';
import { BusError } from './errors.js';

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function readJson<T>(filePath: string, maxBytes = 1_048_576): Promise<T> {
  const linkInfo = await lstat(filePath);
  if (linkInfo.isSymbolicLink()) throw new BusError('UNSAFE_JSON_PATH', 'JSON files must not be symbolic links or junctions.');
  const info = await stat(filePath);
  if (info.size > maxBytes) throw new BusError('MESSAGE_TOO_LARGE', 'JSON file exceeds the configured size limit.');
  const raw = await readFile(filePath, 'utf8');
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new BusError('INVALID_JSON', 'The JSON file is malformed.');
  }
}

export async function atomicWriteJson(
  root: string,
  targetPath: string,
  value: unknown,
  options: { overwrite?: boolean } = {},
): Promise<boolean> {
  const relative = path.relative(path.resolve(root), path.resolve(targetPath));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new BusError('PATH_OUTSIDE_ROOT', 'Write target is outside the bus root.');
  let cursor = path.resolve(root);
  for (const part of path.dirname(relative).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      if ((await lstat(cursor)).isSymbolicLink()) throw new BusError('UNSAFE_JSON_PATH', 'Write path contains a symbolic link or junction.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tempDir = path.join(root, 'tmp');
  await mkdir(tempDir, { recursive: true });
  if (!options.overwrite && (await pathExists(targetPath))) return false;
  const tempPath = path.join(tempDir, `${uuidv7()}.json.tmp`);
  const handle = await open(tempPath, 'wx');
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    if (options.overwrite && (await pathExists(targetPath))) await unlink(targetPath);
    await rename(tempPath, targetPath);
    return true;
  } catch (error) {
    if (await pathExists(tempPath)) await unlink(tempPath);
    if (!options.overwrite && (error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}
