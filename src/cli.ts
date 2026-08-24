#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { cleanup } from './cleanup.js';
import { doctor } from './doctor.js';
import { dispatch } from './dispatcher.js';
import { BusError, safeError } from './errors.js';
import { createAndEnqueue, createDirectHandoffs } from './message.js';
import { listNotifications, markNotificationFailed, markNotificationSent, pollNotifications } from './notifications.js';
import { acknowledge, claim, inbox, listDeadLetters, retry } from './operations.js';
import { resolveBusRoot } from './paths.js';
import { registerAgent } from './registry.js';
import { initialize } from './runtime.js';
import { MESSAGE_TYPES, type AgentRegistration, type MessageType, type NotificationStatus, type Priority, type SafeError, type TerminalStatus } from './types.js';

interface ParsedArgs { command: string | undefined; subcommand: string | undefined; flags: Map<string, string[]>; pretty: boolean }

function parse(argv: string[]): ParsedArgs {
  const [command, ...tail] = argv;
  const rest = [...tail];
  const subcommand = rest[0] && !rest[0].startsWith('--') ? rest.shift() : undefined;
  const flags = new Map<string, string[]>();
  let pretty = false;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === '--pretty') { pretty = true; continue; }
    if (!token?.startsWith('--')) throw new BusError('INVALID_ARGUMENT', `Unexpected argument: ${token ?? ''}`);
    const key = token.slice(2);
    const value = rest[index + 1];
    if (!value || value.startsWith('--')) throw new BusError('MISSING_ARGUMENT_VALUE', `Missing value for --${key}.`);
    flags.set(key, [...(flags.get(key) ?? []), value]);
    index += 1;
  }
  return { command, subcommand, flags, pretty };
}

function optional(args: ParsedArgs, name: string): string | undefined {
  return args.flags.get(name)?.at(-1);
}

function required(args: ParsedArgs, name: string): string {
  const value = optional(args, name);
  if (!value) throw new BusError('MISSING_ARGUMENT', `--${name} is required.`);
  return value;
}

function integer(args: ParsedArgs, name: string): number | undefined {
  const value = optional(args, name);
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) throw new BusError('INVALID_ARGUMENT', `--${name} must be an integer.`);
  return parsed;
}

function boolean(args: ParsedArgs, name: string): boolean | undefined {
  const value = optional(args, name);
  if (value === undefined) return undefined;
  if (value !== 'true' && value !== 'false') throw new BusError('INVALID_ARGUMENT', `--${name} must be true or false.`);
  return value === 'true';
}

async function jsonFile(file: string): Promise<unknown> {
  try { return JSON.parse(await readFile(file, 'utf8')) as unknown; }
  catch { throw new BusError('INVALID_INPUT_FILE', `Cannot read valid JSON from ${file}.`); }
}

function print(value: unknown, pretty: boolean): void {
  process.stdout.write(`${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`);
}

const HELP = `agent-bus commands:
  init --root PATH [--workspace-id ID] [--notifications-enabled true|false]
  register --root PATH --file AGENT.json
  send --root PATH --from ID --to ID[,ID] --type TYPE --payload-file FILE
  inbox --root PATH --agent ID
  claim --root PATH --agent ID --instance ID [--message ID]
  ack --root PATH --agent ID --instance ID --message ID --status STATUS [--result-file FILE]
  retry --root PATH --agent ID --message ID
  dead-letter --root PATH
  dispatch --root PATH
  doctor --root PATH
  cleanup --root PATH
  notifications list --root PATH [--status STATUS] [--agent ID]
  bridge poll --root PATH --instance ID [--limit N] [--agent ID]
  bridge mark-sent --root PATH --instance ID --notification ID [--external-id ID]
  bridge mark-failed --root PATH --instance ID --notification ID --error-message TEXT [--retryable true|false]

All commands emit JSON. Add --pretty for formatted output. AGENT_BUS_ROOT can replace --root.`;

async function run(args: ParsedArgs): Promise<unknown> {
  if (!args.command || args.command === 'help') return { help: HELP };
  const root = resolveBusRoot(optional(args, 'root'));
  switch (args.command) {
    case 'init':
      return {
        root,
        config: await initialize(root, optional(args, 'workspace-id'), {
          ...(boolean(args, 'notifications-enabled') === undefined ? {} : { notificationsEnabled: boolean(args, 'notifications-enabled') }),
        }),
      };
    case 'register': {
      const value = await jsonFile(required(args, 'file')) as Partial<AgentRegistration>;
      const { agentId, role, codexThreadUri, workspaceRoot, capabilities, enabled, maxConcurrentTasks, wakePolicy } = value;
      if (!agentId || !role || !codexThreadUri || !workspaceRoot || !capabilities || enabled === undefined || !maxConcurrentTasks) {
        throw new BusError('INVALID_AGENT_FILE', 'Agent file is missing a required field.');
      }
      return registerAgent(root, { agentId, role, codexThreadUri, workspaceRoot, capabilities, enabled, maxConcurrentTasks, ...(wakePolicy ? { wakePolicy } : {}) });
    }
    case 'send': {
      const type = required(args, 'type') as MessageType;
      if (!MESSAGE_TYPES.includes(type)) throw new BusError('INVALID_MESSAGE_TYPE', `Unsupported message type: ${type}`);
      const to = args.flags.get('to')?.flatMap((item) => item.split(',')).filter(Boolean) ?? [];
      const message = await createAndEnqueue(root, {
        from: required(args, 'from'),
        ...(optional(args, 'instance') ? { instanceId: optional(args, 'instance') } : {}),
        to,
        type,
        payload: await jsonFile(required(args, 'payload-file')),
        ...(optional(args, 'conversation') ? { conversationId: optional(args, 'conversation') } : {}),
        ...(optional(args, 'correlation') ? { correlationId: optional(args, 'correlation') } : {}),
        ...(optional(args, 'causation') ? { causationId: optional(args, 'causation') } : {}),
        ...(integer(args, 'sequence') ? { sequence: integer(args, 'sequence') } : {}),
        ...(optional(args, 'priority') ? { priority: optional(args, 'priority') as Priority } : {}),
        ...(integer(args, 'ttl') ? { ttlSeconds: integer(args, 'ttl') } : {}),
        ...(integer(args, 'max-attempts') ? { maxAttempts: integer(args, 'max-attempts') } : {}),
      });
      return { message, dispatch: await dispatch(root), directHandoffs: await createDirectHandoffs(root, message) };
    }
    case 'inbox': return inbox(root, required(args, 'agent'));
    case 'claim': return claim(root, required(args, 'agent'), required(args, 'instance'), optional(args, 'message'));
    case 'ack': {
      const status = required(args, 'status') as TerminalStatus;
      if (!['completed', 'failed', 'rejected', 'cancelled'].includes(status)) throw new BusError('INVALID_ACK_STATUS', `Unsupported acknowledgement status: ${status}`);
      let error: SafeError | null | undefined;
      if (status === 'failed' || status === 'rejected') {
        error = {
          code: optional(args, 'error-code') ?? (status === 'failed' ? 'HANDLER_FAILED' : 'REQUEST_REJECTED'),
          message: optional(args, 'error-message') ?? (status === 'failed' ? 'The handler failed.' : 'The request was rejected.'),
          retryable: optional(args, 'retryable') === 'true',
        };
      }
      return acknowledge(root, {
        agentId: required(args, 'agent'),
        instanceId: required(args, 'instance'),
        messageId: required(args, 'message'),
        status,
        ...(optional(args, 'result-file') ? { result: await jsonFile(required(args, 'result-file')) } : {}),
        ...(error !== undefined ? { error } : {}),
      });
    }
    case 'retry': return retry(root, required(args, 'agent'), required(args, 'message'));
    case 'dead-letter': return listDeadLetters(root);
    case 'dispatch': return dispatch(root);
    case 'doctor': return doctor(root);
    case 'cleanup': return cleanup(root);
    case 'notifications': {
      if (args.subcommand !== 'list') throw new BusError('UNKNOWN_SUBCOMMAND', `Unknown notifications subcommand: ${args.subcommand ?? ''}`);
      return listNotifications(root, optional(args, 'status') as NotificationStatus | undefined, optional(args, 'agent'));
    }
    case 'bridge': {
      const instanceId = required(args, 'instance');
      if (args.subcommand === 'poll') return pollNotifications(root, instanceId, integer(args, 'limit') ?? 20, optional(args, 'agent'));
      if (args.subcommand === 'mark-sent') {
        return markNotificationSent(root, required(args, 'notification'), instanceId, optional(args, 'external-id'));
      }
      if (args.subcommand === 'mark-failed') {
        return markNotificationFailed(root, required(args, 'notification'), instanceId, {
          code: optional(args, 'error-code') ?? 'THREAD_NOTIFICATION_FAILED',
          message: required(args, 'error-message'),
          retryable: optional(args, 'retryable') === 'true',
        });
      }
      throw new BusError('UNKNOWN_SUBCOMMAND', `Unknown bridge subcommand: ${args.subcommand ?? ''}`);
    }
    default: throw new BusError('UNKNOWN_COMMAND', `Unknown command: ${args.command}`);
  }
}

async function main(): Promise<void> {
  let parsed: ParsedArgs = { command: undefined, subcommand: undefined, flags: new Map(), pretty: false };
  try {
    parsed = parse(process.argv.slice(2));
    const result = await run(parsed);
    print({ ok: true, result }, parsed.pretty);
  } catch (error: unknown) {
    const safe = safeError(error);
    const details = error instanceof BusError ? error.details : undefined;
    print({ ok: false, error: { ...safe, ...(details ? { details } : {}) } }, parsed.pretty);
    process.exitCode = 1;
  }
}

void main();
