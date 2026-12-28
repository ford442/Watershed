/** errors.ts — a refusal with a stable code (`LeagueErrorReply`). */
export class LeagueError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly retryAfterSec: number | undefined;
  constructor(statusCode: number, code: string, retryAfterSec?: number) {
    super(code);
    this.name = 'LeagueError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
