import { describe, expect, test } from 'bun:test';

import { SqsRetryPolicy } from '../../src/infrastructure/messaging/sqs-retry-policy';

import { loadSqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

import {
  InvalidMessageError,
  UnsupportedMessageTypeError,
  InboxPayloadConflictError,
} from '../../src/application/errors/messaging.error';

import {
  IdempotencyConflictError,
  ExternalTransactionConflictError,
} from '../../src/domain/errors/domain.error';

function setup() {
  return new SqsRetryPolicy(loadSqsConsumerConfig({}));
}

describe('SqsRetryPolicy', () => {
  test('defaults missing receive count to one', () => {
    expect(setup().getReceiveCount(undefined)).toBe(1);
  });

  test('reads valid receive counts', () => {
    expect(setup().getReceiveCount('3')).toBe(3);
  });

  test('handles invalid receive counts safely', () => {
    const policy = setup();

    expect(policy.getReceiveCount('invalid')).toBe(1);

    expect(policy.getReceiveCount('0')).toBe(1);

    expect(policy.getReceiveCount('-1')).toBe(1);

    expect(policy.getReceiveCount('1.5')).toBe(1);
  });

  test('uses the configured initial retry delay', () => {
    expect(setup().calculateDelay(1)).toBe(5);
  });

  test('increases retry delays exponentially', () => {
    const policy = setup();

    expect(policy.calculateDelay(2)).toBe(10);

    expect(policy.calculateDelay(3)).toBe(20);

    expect(policy.calculateDelay(4)).toBe(40);
  });

  test('caps retry delays at the configured maximum', () => {
    expect(setup().calculateDelay(100)).toBe(300);
  });

  test('supports custom retry delays', () => {
    const policy = new SqsRetryPolicy(
      loadSqsConsumerConfig({
        SQS_RETRY_BASE_DELAY_SECONDS: '10',

        SQS_RETRY_MAX_DELAY_SECONDS: '60',
      }),
    );

    expect(policy.calculateDelay(1)).toBe(10);

    expect(policy.calculateDelay(2)).toBe(20);

    expect(policy.calculateDelay(10)).toBe(60);
  });

  test('classifies invalid messages as permanent', () => {
    expect(setup().classify(new InvalidMessageError('Invalid JSON'))).toBe(
      'PERMANENT',
    );
  });

  test('classifies unsupported message types as permanent', () => {
    expect(setup().classify(new UnsupportedMessageTypeError())).toBe(
      'PERMANENT',
    );
  });

  test('classifies inbox payload conflicts as permanent', () => {
    expect(setup().classify(new InboxPayloadConflictError())).toBe('PERMANENT');
  });

  test('classifies idempotency conflicts as permanent', () => {
    expect(setup().classify(new IdempotencyConflictError())).toBe('PERMANENT');
  });

  test('classifies external transaction conflicts as permanent', () => {
    expect(setup().classify(new ExternalTransactionConflictError())).toBe(
      'PERMANENT',
    );
  });

  test('classifies database connection errors as transient', () => {
    const error = Object.assign(
      new Error('Database unavailable'),

      {
        code: '08006',
      },
    );

    expect(setup().classify(error)).toBe('TRANSIENT');
  });

  test('classifies unexpected errors as unknown', () => {
    expect(setup().classify(new TypeError('Unexpected error'))).toBe('UNKNOWN');
  });

  test('routes permanent errors immediately to DLQ', () => {
    const decision = setup().decide(
      new InvalidMessageError('Invalid JSON'),

      1,
    );

    expect(decision).toEqual({
      action: 'DLQ',

      category: 'PERMANENT',

      reason: 'INVALID_MESSAGE',
    });
  });

  test('schedules transient failures for retry', () => {
    const decision = setup().decide(
      {
        code: '08006',
      },

      2,
    );

    expect(decision).toEqual({
      action: 'RETRY',

      category: 'TRANSIENT',

      reason: 'TRANSIENT_INFRASTRUCTURE_ERROR',

      delaySeconds: 10,
    });
  });

  test('routes exhausted transient failures to DLQ', () => {
    const decision = setup().decide(
      {
        code: '08006',
      },

      5,
    );

    expect(decision).toEqual({
      action: 'DLQ',

      category: 'TRANSIENT',

      reason: 'MAX_ATTEMPTS_EXCEEDED',
    });
  });

  test('retries unknown errors with a bounded policy', () => {
    const policy = setup();

    const error = new Error('Unexpected failure');

    expect(policy.decide(error, 1).action).toBe('RETRY');

    expect(policy.decide(error, 5).action).toBe('DLQ');
  });
});
