import { describe, expect, test } from 'bun:test';

import { isTransientError } from '../../src/infrastructure/errors/transient-error';

describe('isTransientError', () => {
  test('recognizes PostgreSQL connection errors', () => {
    expect(
      isTransientError({
        code: '08006',
      }),
    ).toBe(true);
  });

  test('recognizes serialization failures', () => {
    expect(
      isTransientError({
        code: '40001',
      }),
    ).toBe(true);
  });

  test('recognizes PostgreSQL deadlocks', () => {
    expect(
      isTransientError({
        code: '40P01',
      }),
    ).toBe(true);
  });

  test('recognizes unavailable locks', () => {
    expect(
      isTransientError({
        code: '55P03',
      }),
    ).toBe(true);
  });

  test('recognizes connection refused errors', () => {
    expect(
      isTransientError({
        code: 'ECONNREFUSED',
      }),
    ).toBe(true);
  });

  test('recognizes errors inside a cause', () => {
    expect(
      isTransientError({
        cause: {
          code: 'ECONNRESET',
        },
      }),
    ).toBe(true);
  });

  test('does not classify unique constraint violations as transient', () => {
    expect(
      isTransientError({
        code: '23505',
      }),
    ).toBe(false);
  });

  test('does not classify check constraint violations as transient', () => {
    expect(
      isTransientError({
        code: '23514',
      }),
    ).toBe(false);
  });

  test('does not classify programming errors as transient', () => {
    expect(isTransientError(new TypeError('Unexpected value'))).toBe(false);
  });

  test('handles cyclic causes safely', () => {
    const error: {
      cause?: unknown;
    } = {};

    error.cause = error;

    expect(isTransientError(error)).toBe(false);
  });
});
