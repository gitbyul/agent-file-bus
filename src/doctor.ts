import path from 'node:path';
import { lstat } from 'node:fs/promises';
import { RUNTIME_DIRS } from './constants.js';
import { readJson } from './io.js';
import { inside } from './paths.js';
import { listAgents } from './registry.js';
import { listJsonFiles, readConfig } from './runtime.js';
import { dispatch } from './dispatcher.js';

export async function doctor(root: string) {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  let dispatchResult: Awaited<ReturnType<typeof dispatch>> | null = null;
  try {
    await readConfig(root);
    checks.push({ name: 'config', ok: true, detail: 'Configuration is readable.' });
  } catch {
    checks.push({ name: 'config', ok: false, detail: 'Configuration is missing or invalid.' });
  }
  try {
    dispatchResult = await dispatch(root);
    checks.push({ name: 'reconciliation', ok: true, detail: 'Durable queues reconciled.' });
  } catch (error) {
    checks.push({ name: 'reconciliation', ok: false, detail: error instanceof Error ? error.message : 'Reconciliation failed.' });
  }
  for (const directory of RUNTIME_DIRS) {
    try {
      const stat = await lstat(inside(root, directory));
      checks.push({ name: `directory:${directory}`, ok: stat.isDirectory() && !stat.isSymbolicLink(), detail: 'Directory is safe.' });
    } catch {
      checks.push({ name: `directory:${directory}`, ok: false, detail: 'Directory is missing or unsafe.' });
    }
  }
  let agents = 0;
  try {
    agents = (await listAgents(root)).length;
    checks.push({ name: 'registry', ok: true, detail: `${agents} agent(s) registered.` });
  } catch {
    checks.push({ name: 'registry', ok: false, detail: 'An agent registration is malformed.' });
  }
  let malformedFiles = 0;
  for (const area of ['routing', 'notifications/pending', 'notifications/claimed', 'notifications/failed']) {
    for (const file of await listJsonFiles(inside(root, area))) {
      try { await readJson(file); } catch { malformedFiles += 1; }
    }
  }
  checks.push({ name: 'json-scan', ok: malformedFiles === 0, detail: `${malformedFiles} malformed active JSON file(s).` });
  return { ok: checks.every((check) => check.ok), root: path.resolve(root), agents, dispatch: dispatchResult, checks };
}
