export const MESSAGE_TYPES = [
  'task.request',
  'task.progress',
  'task.completed',
  'task.failed',
  'task.cancel.request',
  'query.request',
  'query.response',
  'system.notice',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type AgentRole = 'backend' | 'scheduler' | 'frontend' | 'routing';
export type TerminalStatus = 'completed' | 'failed' | 'rejected' | 'cancelled';
export type DeliveryStatus = 'pending' | 'claimed' | TerminalStatus | 'expired';
export type NotificationStatus = 'pending' | 'claimed' | 'sent' | 'failed' | 'dead-letter';

export interface WakePolicy {
  enabled: boolean;
  mode: 'codex-thread';
  debounceMs: number;
  maxAttempts: number;
}

export interface BusConfig {
  schemaVersion: '1.0';
  workspaceId: string;
  messages: {
    maxSizeBytes: number;
    defaultTtlSeconds: number;
    maxRecipients: number;
    defaultMaxAttempts: number;
    retryDelaysMs: number[];
  };
  dispatcher: {
    lockTimeoutMs: number;
    claimLeaseMs: number;
  };
  notifications?: {
    enabled: boolean;
    claimLeaseMs: number;
    maxAttempts: number;
    retryDelaysMs: number[];
  };
  retention: {
    completedDays: number;
    failedDays: number;
    auditDays: number;
  };
}
export interface AgentRegistration {
  schemaVersion: '1.0';
  agentId: string;
  role: AgentRole;
  codexThreadUri: string;
  workspaceRoot: string;
  capabilities: string[];
  enabled: boolean;
  maxConcurrentTasks: number;
  wakePolicy?: WakePolicy;
  createdAt: string;
  updatedAt: string;
}

export interface Notification {
  schemaVersion: '1.0';
  notificationId: string;
  deliveryId: string;
  messageId: string;
  recipientAgentId: string;
  targetThreadUri: string;
  messageType: MessageType;
  senderAgentId: string;
  status: NotificationStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  nextAttemptAt: string | null;
  attempts: number;
  maxAttempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  externalDeliveryId: string | null;
  lastError: SafeError | null;
  dedupeKey: string;
}

export interface DirectHandoff {
  recipientAgentId: string;
  targetThreadUri: string;
  messageId: string;
  senderAgentId: string;
  messageType: MessageType;
  prompt: string;
}

export interface AgentRef {
  agentId: string;
  instanceId?: string;
}

export interface MessageEnvelope<T = unknown> {
  schemaVersion: '1.0';
  messageId: string;
  type: MessageType;
  sender: AgentRef;
  recipients: AgentRef[];
  conversationId: string;
  correlationId: string;
  causationId: string | null;
  sequence: number;
  priority: Priority;
  createdAt: string;
  expiresAt: string;
  delivery: {
    mode: 'at-least-once';
    maxAttempts: number;
    ackRequired: true;
  };
  payload: T;
  metadata: {
    traceId: string;
    contentType: 'application/json';
    producerVersion: string;
  };
}

export interface Delivery<T = unknown> {
  schemaVersion: '1.0';
  deliveryId: string;
  messageId: string;
  recipientAgentId: string;
  status: DeliveryStatus;
  attempt: number;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
  claimedAt: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastError: SafeError | null;
  message: MessageEnvelope<T>;
}

export interface SafeError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface Acknowledgement {
  schemaVersion: '1.0';
  ackId: string;
  messageId: string;
  deliveryId: string;
  recipientAgentId: string;
  instanceId: string;
  status: TerminalStatus;
  receivedAt: string;
  completedAt: string;
  attempt: number;
  result: unknown;
  error: SafeError | null;
}

export interface AuditEvent {
  schemaVersion: '1.0';
  eventId: string;
  eventType: string;
  messageId: string | null;
  deliveryId: string | null;
  actor: string;
  occurredAt: string;
  details: Record<string, unknown>;
}
