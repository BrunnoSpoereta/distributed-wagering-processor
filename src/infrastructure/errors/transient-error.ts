import { ConnectionException } from '@mikro-orm/core';

const RETRYABLE_CODES = new Set([
  '40001',
  '40P01',
  '55P03',
  '57P01',
  '57P02',
  '57P03',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
]);

export function isTransientError(error: unknown): boolean {
  let current: unknown = error;

  const visited = new Set<object>();

  while (typeof current === 'object' && current !== null) {
    if (visited.has(current)) {
      return false;
    }

    visited.add(current);

    if (current instanceof ConnectionException) {
      return true;
    }

    const record = current as {
      code?: unknown;

      sqlState?: unknown;

      cause?: unknown;
    };

    const codes = [record.code, record.sqlState];

    for (const code of codes) {
      if (typeof code !== 'string') {
        continue;
      }

      if (
        RETRYABLE_CODES.has(code) ||
        /^08[0-9A-Z]{3}$/.test(code) ||
        /^53[0-9A-Z]{3}$/.test(code)
      ) {
        return true;
      }
    }

    current = record.cause;
  }

  return false;
}
