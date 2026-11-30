import { describe, expect, test } from 'bun:test';

import type { Message } from '@aws-sdk/client-sqs';

import { SqsConsumerService } from '../../src/infrastructure/messaging/sqs-consumer.service';

import { loadSqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

import type { SqsConsumerTransport } from '../../src/infrastructure/messaging/sqs-consumer.transport';

import type { WagerTransactionResponseDto } from '../../src/application/dto/wager-transaction.dto';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

import { InvalidMessageError } from '../../src/application/errors/messaging.error';

import { IdempotencyConflictError } from '../../src/domain/errors/domain.error';

class FakeTransport implements SqsConsumerTransport {
  messages: Message[] = [];

  acknowledgements: string[] = [];

  visibilityChanges: {
    receiptHandle: string;

    timeoutSeconds: number;
  }[] = [];

  deadLetters: {
    message: Message;

    reason: string;
  }[] = [];

  actions: string[] = [];

  receiveCalls = 0;

  acknowledgementError?: Error;

  visibilityError?: Error;

  dlqError?: Error;

  receive(signal?: AbortSignal): Promise<Message[]> {
    this.receiveCalls++;

    if (signal?.aborted) {
      return Promise.resolve([]);
    }

    return Promise.resolve(this.messages.splice(0));
  }

  acknowledge(receiptHandle: string): Promise<void> {
    if (this.acknowledgementError) {
      return Promise.reject(this.acknowledgementError);
    }

    this.actions.push('ACK');

    this.acknowledgements.push(receiptHandle);

    return Promise.resolve();
  }

  changeVisibility(
    receiptHandle: string,

    timeoutSeconds: number,
  ): Promise<void> {
    if (this.visibilityError) {
      return Promise.reject(this.visibilityError);
    }

    this.actions.push('RETRY');

    this.visibilityChanges.push({
      receiptHandle,

      timeoutSeconds,
    });

    return Promise.resolve();
  }

  sendToDlq(
    message: Message,

    reason: string,
  ): Promise<void> {
    if (this.dlqError) {
      return Promise.reject(this.dlqError);
    }

    this.actions.push('DLQ');

    this.deadLetters.push({
      message,

      reason,
    });

    return Promise.resolve();
  }
}

function message(receiveCount = 1): Message {
  return {
    MessageId: 'broker-message-123',

    ReceiptHandle: 'receipt-handle-123',

    Body: '{"messageId":"msg-123"}',

    Attributes: {
      ApproximateReceiveCount: String(receiveCount),
    },
  };
}

function result(
  overrides: Partial<WagerTransactionResponseDto> = {},
): WagerTransactionResponseDto {
  return {
    transactionId: 'transaction-123',

    status: WagerTransactionStatus.Processed,

    balance: {
      amount: '75.00',

      currency: 'BRL',
    },

    idempotentReplay: false,

    ...overrides,
  };
}

function setup(
  execute: (body: unknown) => Promise<WagerTransactionResponseDto> = () =>
    Promise.resolve(result()),
) {
  const transport = new FakeTransport();

  const consumer = new SqsConsumerService(
    transport,

    {
      execute,
    },

    loadSqsConsumerConfig({}),
  );

  return {
    transport,

    consumer,
  };
}

function transientError(): Error {
  return Object.assign(
    new Error('Database unavailable'),

    {
      code: '08006',
    },
  );
}

describe('SqsConsumerService', () => {
  test('acknowledges a successfully processed message', async () => {
    const { consumer, transport } = setup();

    expect(await consumer.processMessage(message())).toBe(true);

    expect(transport.acknowledgements).toEqual(['receipt-handle-123']);
  });

  test('passes the message body to the shared use case', async () => {
    let receivedBody: unknown;

    const { consumer } = setup((body) => {
      receivedBody = body;

      return Promise.resolve(result());
    });

    const input = message();

    await consumer.processMessage(input);

    expect(receivedBody).toBe(input.Body);
  });

  test('does not acknowledge before processing finishes', async () => {
    const deferred = Promise.withResolvers<WagerTransactionResponseDto>();

    const { consumer, transport } = setup(() => deferred.promise);

    const processing = consumer.processMessage(message());

    expect(transport.acknowledgements).toHaveLength(0);

    deferred.resolve(result());

    expect(await processing).toBe(true);

    expect(transport.acknowledgements).toHaveLength(1);
  });

  test('acknowledges persisted business rejections', async () => {
    const { consumer, transport } = setup(() =>
      Promise.resolve(
        result({
          status: WagerTransactionStatus.Rejected,

          failureCode: FailureCode.InsufficientFunds,
        }),
      ),
    );

    expect(await consumer.processMessage(message())).toBe(true);

    expect(transport.acknowledgements).toHaveLength(1);

    expect(transport.deadLetters).toHaveLength(0);
  });

  test('acknowledges persisted pending references', async () => {
    const { consumer, transport } = setup(() =>
      Promise.resolve(
        result({
          status: WagerTransactionStatus.PendingReference,
        }),
      ),
    );

    expect(await consumer.processMessage(message())).toBe(true);

    expect(transport.acknowledgements).toHaveLength(1);
  });

  test('acknowledges idempotent replays', async () => {
    const { consumer, transport } = setup(() =>
      Promise.resolve(
        result({
          idempotentReplay: true,
        }),
      ),
    );

    expect(await consumer.processMessage(message())).toBe(true);

    expect(transport.acknowledgements).toHaveLength(1);
  });

  test('forwards permanent message errors to DLQ before ACK', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new InvalidMessageError('Invalid JSON')),
    );

    expect(await consumer.processMessage(message())).toBe(true);

    expect(transport.deadLetters).toHaveLength(1);

    expect(transport.deadLetters[0].reason).toBe('INVALID_MESSAGE');

    expect(transport.actions).toEqual(['DLQ', 'ACK']);
  });

  test('schedules infrastructure failures without ACK', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(transientError()),
    );

    expect(await consumer.processMessage(message())).toBe(false);

    expect(transport.acknowledgements).toHaveLength(0);

    expect(transport.visibilityChanges).toEqual([
      {
        receiptHandle: 'receipt-handle-123',

        timeoutSeconds: 5,
      },
    ]);
  });

  test('does not report success when acknowledgement fails', async () => {
    const { consumer, transport } = setup();

    transport.acknowledgementError = new Error('SQS unavailable');

    expect(await consumer.processMessage(message())).toBe(false);

    expect(transport.acknowledgements).toHaveLength(0);

    expect(transport.deadLetters).toHaveLength(0);
  });

  test('does not process messages without a receipt handle', async () => {
    let processingCalls = 0;

    const { consumer, transport } = setup(() => {
      processingCalls++;

      return Promise.resolve(result());
    });

    const input = message();

    delete input.ReceiptHandle;

    expect(await consumer.processMessage(input)).toBe(false);

    expect(processingCalls).toBe(0);

    expect(transport.actions).toHaveLength(0);
  });

  test('handles empty polling responses', async () => {
    const { consumer, transport } = setup();

    expect(await consumer.pollOnce()).toBe(0);

    expect(transport.receiveCalls).toBe(1);

    expect(transport.actions).toHaveLength(0);
  });

  test('receives and processes messages during polling', async () => {
    const { consumer, transport } = setup();

    transport.messages.push(message());

    expect(await consumer.pollOnce()).toBe(1);

    expect(transport.acknowledgements).toHaveLength(1);
  });

  test('does not start automatically when disabled', async () => {
    const { consumer, transport } = setup();

    consumer.onApplicationBootstrap();

    expect(transport.receiveCalls).toBe(0);

    await consumer.stop();
  });

  test('uses exponential backoff on later deliveries', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(transientError()),
    );

    await consumer.processMessage(message(3));

    expect(transport.visibilityChanges[0].timeoutSeconds).toBe(20);

    expect(transport.acknowledgements).toHaveLength(0);
  });

  test('forwards exhausted transient failures to DLQ', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(transientError()),
    );

    expect(await consumer.processMessage(message(5))).toBe(true);

    expect(transport.deadLetters[0].reason).toBe('MAX_ATTEMPTS_EXCEEDED');

    expect(transport.actions).toEqual(['DLQ', 'ACK']);

    expect(transport.visibilityChanges).toHaveLength(0);
  });

  test('does not acknowledge when forwarding to DLQ fails', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new InvalidMessageError('Invalid JSON')),
    );

    transport.dlqError = new Error('DLQ unavailable');

    expect(await consumer.processMessage(message())).toBe(false);

    expect(transport.acknowledgements).toHaveLength(0);
  });

  test('preserves the source message when visibility changes fail', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(transientError()),
    );

    transport.visibilityError = new Error('Visibility change failed');

    expect(await consumer.processMessage(message())).toBe(false);

    expect(transport.acknowledgements).toHaveLength(0);

    expect(transport.deadLetters).toHaveLength(0);
  });

  test('does not report success when DLQ ACK fails', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new InvalidMessageError('Invalid JSON')),
    );

    transport.acknowledgementError = new Error('ACK failed');

    expect(await consumer.processMessage(message())).toBe(false);

    expect(transport.deadLetters).toHaveLength(1);

    expect(transport.acknowledgements).toHaveLength(0);
  });

  test('forwards financial identity conflicts to DLQ', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new IdempotencyConflictError()),
    );

    expect(await consumer.processMessage(message())).toBe(true);

    expect(transport.deadLetters[0].reason).toBe('IDEMPOTENCY_CONFLICT');
  });

  test('retries unexpected processing errors', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new Error('Unexpected failure')),
    );

    expect(await consumer.processMessage(message())).toBe(false);

    expect(transport.visibilityChanges).toHaveLength(1);

    expect(transport.acknowledgements).toHaveLength(0);
  });

  test('forwards unexpected failures after exhausting retries', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new Error('Unexpected failure')),
    );

    expect(await consumer.processMessage(message(5))).toBe(true);

    expect(transport.deadLetters[0].reason).toBe('MAX_ATTEMPTS_EXCEEDED');
  });

  test('does not explicitly send committed transactions to DLQ when ACK fails on the final attempt', async () => {
    const { consumer, transport } = setup();

    transport.acknowledgementError = new Error('ACK failed');

    expect(await consumer.processMessage(message(5))).toBe(false);

    expect(transport.deadLetters).toHaveLength(0);

    expect(transport.visibilityChanges).toHaveLength(0);
  });

  test('preserves the original message body when forwarding to DLQ', async () => {
    const { consumer, transport } = setup(() =>
      Promise.reject(new InvalidMessageError('Invalid payload')),
    );

    const input = message();

    await consumer.processMessage(input);

    expect(transport.deadLetters[0].message.Body).toBe(input.Body);
  });
});
