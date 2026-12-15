// Expected failures of the replay domain and application layers. Pure: no Elysia, no Drizzle.
// The HTTP layer maps each code to a status and answers {detail, code} like the terminal module.

export type ReplayErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'STATE_TOO_LARGE'
  | 'OUT_OF_RANGE'
  | 'TOO_MANY_TRADES'
  | 'REWIND_NOT_ALLOWED'
  | 'SESSION_FINISHED';

export class ReplayError extends Error {
  /** Field-level messages for VALIDATION_ERROR, keyed by request path (e.g. "symbols.2"). */
  constructor(readonly code: ReplayErrorCode, message: string, readonly fields?: Record<string, string>) {
    super(message);
    this.name = 'ReplayError';
  }
}

export const notFound = () => new ReplayError('NOT_FOUND', 'Not found');
export const sessionFinished = () =>
  new ReplayError('SESSION_FINISHED', 'This session is finished: its trades and replay clock can no longer change.');
