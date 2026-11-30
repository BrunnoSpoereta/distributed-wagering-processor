import { describe, expect, test } from 'bun:test';

import type { Message } from '@aws-sdk/client-sqs';

import { SqsConsumerService } from '../../src/infrastructure/messaging/sqs-consumer.service';

import { loadSqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

import type { SqsConsumerTransport } from '../../src/infrastructure/messaging/sqs-consumer.transport';

import type { WagerTransactionResponseDto } from '../../src/application/dto/wager-transaction.dto';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

function message(): Message {
  return {
    MessageId: 'broker-shutdown-123',

    ReceiptHandle: 'receipt-shutdown-123',

    Body: '{"messageId":"msg-shutdown"}',

    Attributes: {
      ApproximateReceiveCount: '1',
    },
  };
}

function result(): WagerTransactionResponseDto {
  return {
    transactionId: 'transaction-shutdown-123',

    status: WagerTransactionStatus.Processed,

    balance: {
      amount: '75.00',

      currency: 'BRL',
    },

    idempotentReplay: false,
  };
}

class ShutdownTransport implements SqsConsumerTransport {
  receiveCalls = 0;

  abortedPolls = 0;

  acknowledgements: string[] = [];

  visibilityChanges: {
    receiptHandle: string;

    timeoutSeconds: number;
  }[] = [];

  deadLetters: Message[] = [];

  messages: Message[] = [];

  receive(signal?: AbortSignal): Promise<Message[]> {
    this.receiveCalls++;

    if (this.messages.length > 0) {
      return Promise.resolve(this.messages.splice(0));
    }

    return new Promise((resolve) => {
      if (signal?.aborted) {
        this.abortedPolls++;

        resolve([]);

        return;
      }

      if (!signal) {
        resolve([]);

        return;
      }

      signal.addEventListener(
        'abort',

        () => {
          this.abortedPolls++;

          resolve([]);
        },

        { once: true },
      );
    });
  }

  acknowledge(receiptHandle: string): Promise<void> {
    this.acknowledgements.push(receiptHandle);

    return Promise.resolve();
  }

  changeVisibility(
    receiptHandle: string,

    timeoutSeconds: number,
  ): Promise<void> {
    this.visibilityChanges.push({
      receiptHandle,

      timeoutSeconds,
    });

    return Promise.resolve();
  }

  sendToDlq(input: Message): Promise<void> {
    this.deadLetters.push(input);

    return Promise.resolve();
  }
}

function setup(
  execute: (body: unknown) => Promise<WagerTransactionResponseDto> = () =>
    Promise.resolve(result()),
) {
  const transport = new ShutdownTransport();

  const consumer = new SqsConsumerService(
    transport,

    { execute },

    loadSqsConsumerConfig({}),
  );

  return {
    consumer,

    transport,
  };
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;

  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error('Condition was not reached');
    }

    await Bun.sleep(5);
  }
}

describe('SQS graceful shutdown', () => {
  test('starts the polling loop', async () => {
    const {
      consumer,

      transport,
    } = setup();

    consumer.start();

    try {
      expect(consumer.isRunning()).toBe(true);

      expect(transport.receiveCalls).toBe(1);
    } finally {
      await consumer.stop();
    }
  });

  test('aborts long polling on shutdown', async () => {
    const {
      consumer,

      transport,
    } = setup();

    consumer.start();

    await consumer.stop();

    expect(consumer.isRunning()).toBe(false);

    expect(transport.abortedPolls).toBe(1);
  });

  test('does not start duplicate polling loops', async () => {
    const {
      consumer,

      transport,
    } = setup();

    consumer.start();

    consumer.start();

    try {
      expect(transport.receiveCalls).toBe(1);
    } finally {
      await consumer.stop();
    }
  });

  test('waits for in-flight processing before stopping', async () => {
    const deferred = Promise.withResolvers<WagerTransactionResponseDto>();

    const {
      consumer,

      transport,
    } = setup(() => deferred.promise);

    const processing = consumer.processMessage(message());

    let stopped = false;

    const stopping = consumer.stop().then(() => {
      stopped = true;
    });

    try {
      await Bun.sleep(5);

      expect(stopped).toBe(false);

      expect(consumer.getInFlightCount()).toBe(1);

      expect(transport.acknowledgements).toHaveLength(0);
    } finally {
      deferred.resolve(result());

      await processing;

      await stopping;
    }

    expect(stopped).toBe(true);

    expect(transport.acknowledgements).toHaveLength(1);

    expect(consumer.getInFlightCount()).toBe(0);
  });

  test('drains a message received through the polling loop', async () => {
    const deferred = Promise.withResolvers<WagerTransactionResponseDto>();

    const {
      consumer,

      transport,
    } = setup(() => deferred.promise);

    transport.messages.push(message());

    consumer.start();

    try {
      await waitFor(() => consumer.getInFlightCount() === 1);

      const stopping = consumer.stop();

      expect(consumer.isRunning()).toBe(false);

      expect(transport.acknowledgements).toHaveLength(0);

      deferred.resolve(result());

      await stopping;

      expect(transport.acknowledgements).toHaveLength(1);

      expect(consumer.getInFlightCount()).toBe(0);
    } finally {
      deferred.resolve(result());

      await consumer.stop();
    }
  });

  test('releases messages received after shutdown begins', async () => {
    const received = Promise.withResolvers<Message[]>();

    let processingCalls = 0;

    const transport = new ShutdownTransport();

    transport.receive = () => received.promise;

    const consumer = new SqsConsumerService(
      transport,

      {
        execute: () => {
          processingCalls++;

          return Promise.resolve(result());
        },
      },

      loadSqsConsumerConfig({}),
    );

    consumer.start();

    const stopping = consumer.stop();

    received.resolve([message()]);

    await stopping;

    expect(processingCalls).toBe(0);

    expect(transport.acknowledgements).toHaveLength(0);

    expect(transport.visibilityChanges).toEqual([
      {
        receiptHandle: 'receipt-shutdown-123',

        timeoutSeconds: 0,
      },
    ]);
  });

  test('supports concurrent shutdown requests', async () => {
    const {
      consumer,

      transport,
    } = setup();

    consumer.start();

    await Promise.all([consumer.stop(), consumer.stop(), consumer.stop()]);

    expect(consumer.isRunning()).toBe(false);

    expect(transport.abortedPolls).toBe(1);
  });

  test('can restart after a completed shutdown', async () => {
    const {
      consumer,

      transport,
    } = setup();

    consumer.start();

    await consumer.stop();

    consumer.start();

    try {
      expect(consumer.isRunning()).toBe(true);

      expect(transport.receiveCalls).toBe(2);
    } finally {
      await consumer.stop();
    }
  });

  test('stops through the NestJS lifecycle hook', async () => {
    const {
      consumer,

      transport,
    } = setup();

    consumer.start();

    await consumer.onModuleDestroy();

    expect(consumer.isRunning()).toBe(false);

    expect(transport.abortedPolls).toBe(1);
  });

  test('cancels the polling error delay during shutdown', async () => {
    const transport = new ShutdownTransport();

    let attempts = 0;

    transport.receive = () => {
      attempts++;

      return Promise.reject(new Error('SQS unavailable'));
    };

    const consumer = new SqsConsumerService(
      transport,

      {
        execute: () => Promise.resolve(result()),
      },

      loadSqsConsumerConfig({
        SQS_POLL_ERROR_DELAY_MS: '60000',
      }),
    );

    consumer.start();

    try {
      await waitFor(() => attempts > 0);

      await Bun.sleep(10);

      await consumer.stop();

      expect(consumer.isRunning()).toBe(false);

      expect(attempts).toBe(1);
    } finally {
      await consumer.stop();
    }
  }, 2000);
});
