export class BusError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BusError';
  }
}
export function safeError(error: unknown): { code: string; message: string } {
  if (error instanceof BusError) return { code: error.code, message: error.message };
  return { code: 'INTERNAL_ERROR', message: 'The operation failed safely.' };
}
