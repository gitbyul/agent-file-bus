import type { BusConfig } from './types.js';

export const VERSION = '1.2.0';
export const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

export const DEFAULT_CONFIG: BusConfig = {
  schemaVersion: '1.0',
  workspaceId: 'local-workspace',
  messages: {
    maxSizeBytes: 1_048_576,
    defaultTtlSeconds: 86_400,
    maxRecipients: 20,
    defaultMaxAttempts: 5,
    retryDelaysMs: [1_000, 5_000, 30_000, 120_000, 600_000],
  },
  dispatcher: {
    lockTimeoutMs: 30_000,
    claimLeaseMs: 300_000,
  },
  notifications: {
    enabled: false,
    claimLeaseMs: 60_000,
    maxAttempts: 5,
    retryDelaysMs: [5_000, 30_000, 120_000, 600_000, 1_800_000],
  },
  retention: {
    completedDays: 14,
    failedDays: 30,
    auditDays: 30,
  },
};

export const RUNTIME_DIRS = [
  'config',
  'registry/agents',
  'outbox',
  'routing',
  'inbox',
  'claims',
  'acknowledgements',
  'dead-letter/messages',
  'dead-letter/deliveries',
  'notifications/pending',
  'notifications/claimed',
  'notifications/sent',
  'notifications/failed',
  'notifications/dead-letter',
  'archive/messages',
  'archive/deliveries',
  'audit',
  'locks',
  'tmp',
] as const;
