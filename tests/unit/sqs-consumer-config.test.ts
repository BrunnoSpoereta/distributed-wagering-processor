import { describe, expect, test } from 'bun:test';

import { loadSqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

describe('SQS consumer configuration', () => {
  test('loads safe default configuration', () => {
    const config = loadSqsConsumerConfig({});

    expect(config.enabled).toBe(false);

    expect(config.queueName).toBe('wager-transactions.fifo');

    expect(config.dlqName).toBe('wager-transactions-dlq.fifo');

    expect(config.waitTimeSeconds).toBe(20);

    expect(config.visibilityTimeout).toBe(60);

    expect(config.pollErrorDelayMs).toBe(1000);

    expect(config.maxAttempts).toBe(5);

    expect(config.retryBaseDelaySeconds).toBe(5);

    expect(config.retryMaxDelaySeconds).toBe(300);
  });

  test('enables the consumer explicitly', () => {
    const config = loadSqsConsumerConfig({
      SQS_CONSUMER_ENABLED: 'true',
    });

    expect(config.enabled).toBe(true);
  });

  test('loads custom consumer configuration', () => {
    const config = loadSqsConsumerConfig({
      SQS_TRANSACTION_QUEUE_NAME: 'custom-transactions.fifo',

      SQS_DLQ_NAME: 'custom-dlq.fifo',

      SQS_WAIT_TIME_SECONDS: '10',

      SQS_VISIBILITY_TIMEOUT: '120',

      SQS_POLL_ERROR_DELAY_MS: '2000',

      SQS_MAX_ATTEMPTS: '7',

      SQS_RETRY_BASE_DELAY_SECONDS: '10',

      SQS_RETRY_MAX_DELAY_SECONDS: '120',
    });

    expect(config.queueName).toBe('custom-transactions.fifo');

    expect(config.dlqName).toBe('custom-dlq.fifo');

    expect(config.waitTimeSeconds).toBe(10);

    expect(config.visibilityTimeout).toBe(120);

    expect(config.pollErrorDelayMs).toBe(2000);

    expect(config.maxAttempts).toBe(7);

    expect(config.retryBaseDelaySeconds).toBe(10);

    expect(config.retryMaxDelaySeconds).toBe(120);
  });

  test('rejects invalid enabled values', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_CONSUMER_ENABLED: 'invalid',
      }),
    ).toThrow();
  });

  test('rejects invalid long polling intervals', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_WAIT_TIME_SECONDS: '21',
      }),
    ).toThrow();

    expect(() =>
      loadSqsConsumerConfig({
        SQS_WAIT_TIME_SECONDS: '-1',
      }),
    ).toThrow();
  });

  test('rejects invalid visibility timeouts', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_VISIBILITY_TIMEOUT: '43201',
      }),
    ).toThrow();
  });

  test('rejects invalid polling error delays', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_POLL_ERROR_DELAY_MS: '0',
      }),
    ).toThrow();
  });

  test('rejects non-FIFO queue names', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_TRANSACTION_QUEUE_NAME: 'standard-queue',
      }),
    ).toThrow();
  });

  test('rejects invalid DLQ names', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_DLQ_NAME: 'invalid-dlq',
      }),
    ).toThrow();
  });

  test('rejects identical source and DLQ names', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_TRANSACTION_QUEUE_NAME: 'same.fifo',

        SQS_DLQ_NAME: 'same.fifo',
      }),
    ).toThrow();
  });

  test('rejects invalid maximum attempts', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_MAX_ATTEMPTS: '0',
      }),
    ).toThrow();
  });

  test('rejects a retry base delay above the maximum', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_RETRY_BASE_DELAY_SECONDS: '60',

        SQS_RETRY_MAX_DELAY_SECONDS: '30',
      }),
    ).toThrow();
  });

  test('rejects retry delays exceeding SQS visibility limits', () => {
    expect(() =>
      loadSqsConsumerConfig({
        SQS_RETRY_MAX_DELAY_SECONDS: '43201',
      }),
    ).toThrow();
  });
});
