import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ValidateFunction } from 'ajv';
import { readJson } from './io.js';
import { BusError } from './errors.js';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(path.dirname(moduleDirectory)) === 'dist'
  ? path.resolve(moduleDirectory, '..', '..')
  : path.resolve(moduleDirectory, '..');
const require = createRequire(import.meta.url);
interface AjvLike { compile(schema: object): ValidateFunction }
type AjvConstructor = new (options?: Record<string, unknown>) => AjvLike;
const Ajv2020 = (require('ajv/dist/2020.js') as { default: AjvConstructor }).default;
const addFormats = (require('ajv-formats') as { default: (instance: AjvLike) => void }).default;
const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv);

let validators: Promise<{ message: ValidateFunction; agent: ValidateFunction; acknowledgement: ValidateFunction; notification: ValidateFunction }> | undefined;

async function loadValidators() {
  validators ??= Promise.all([
    readJson<object>(path.join(root, 'schemas', 'message.schema.json')),
    readJson<object>(path.join(root, 'schemas', 'agent.schema.json')),
    readJson<object>(path.join(root, 'schemas', 'acknowledgement.schema.json')),
    readJson<object>(path.join(root, 'schemas', 'notification.schema.json')),
  ]).then(([message, agent, acknowledgement, notification]) => ({
    message: ajv.compile(message),
    agent: ajv.compile(agent),
    acknowledgement: ajv.compile(acknowledgement),
    notification: ajv.compile(notification),
  }));
  return validators;
}

function assertValid(validate: ValidateFunction, value: unknown, kind: string): void {
  if (!validate(value)) {
    throw new BusError('SCHEMA_VALIDATION_FAILED', `${kind} does not match schema.`, {
      errors: validate.errors?.map((error) => ({ path: error.instancePath, keyword: error.keyword })),
    });
  }
}

export async function validateMessage(value: unknown): Promise<void> {
  assertValid((await loadValidators()).message, value, 'Message');
}

export async function validateAgent(value: unknown): Promise<void> {
  assertValid((await loadValidators()).agent, value, 'Agent registration');
}

export async function validateAcknowledgement(value: unknown): Promise<void> {
  assertValid((await loadValidators()).acknowledgement, value, 'Acknowledgement');
}

export async function validateNotification(value: unknown): Promise<void> {
  assertValid((await loadValidators()).notification, value, 'Notification');
}
