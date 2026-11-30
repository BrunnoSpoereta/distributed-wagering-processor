import 'reflect-metadata';

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MikroORM } from '@mikro-orm/core';

import type { SQSClient } from '@aws-sdk/client-sqs';

import { AppModule } from '../../src/app.module';

import { SqsService } from '../../src/infrastructure/messaging/sqs.service';

import { SqsConsumerService } from '../../src/infrastructure/messaging/sqs-consumer.service';

import { AwsSqsConsumerTransport } from '../../src/infrastructure/messaging/sqs-consumer.transport';

import { ProcessWagerMessageUseCase } from '../../src/application/use-cases/process-wager-message.use-case';

import type { WagerTransactionResponseDto } from '../../src/application/dto/wager-transaction.dto';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import {
  createTestQueues,
  deleteTestQueues,
  sendTestMessage,
  receiveTestMessage,
  getQueueDepth,
  waitUntil,
} from '../helpers/sqs-integration.helper';

import type { TestQueues } from '../helpers/sqs-integration.helper';

interface TestWallet {
  id: string;
  playerId: string;
}

interface MessageOptions {
  kind?: 'BET' | 'REFUND';
  amount?: string;
  referenceExternalTransactionId?: string;
}

type MessageProcessor = Pick<ProcessWagerMessageUseCase, 'execute'>;

const PROVIDER_ID = 'provider-sqs-integration';

describe('SQS LocalStack integration', () => {
  let app: INestApplication;
  let orm: MikroORM;
  let sqs: SqsService;
  let client: SQSClient;
  let processor: ProcessWagerMessageUseCase;
  let queues: TestQueues | undefined;
  let baseUrl: string;

  const previousConsumerEnabled = process.env.SQS_CONSUMER_ENABLED;

  beforeAll(async () => {
    process.env.SQS_CONSUMER_ENABLED = 'false';

    app = await NestFactory.create(AppModule, {
      logger: false,
    });

    await app.listen(0, '127.0.0.1');

    baseUrl = await app.getUrl();

    orm = app.get(MikroORM);

    sqs = app.get(SqsService);

    client = sqs.getClient();

    processor = app.get(ProcessWagerMessageUseCase);
  }, 30000);

  beforeEach(async () => {
    queues = await createTestQueues(client);
  }, 15000);

  afterEach(async () => {
    if (queues) {
      const current = queues;

      queues = undefined;

      await deleteTestQueues(client, current);
    }
  }, 15000);

  afterAll(async () => {
    try {
      if (app) {
        await app.close();
      }
    } finally {
      if (previousConsumerEnabled === undefined) {
        delete process.env.SQS_CONSUMER_ENABLED;
      } else {
        process.env.SQS_CONSUMER_ENABLED = previousConsumerEnabled;
      }
    }
  }, 15000);

  function getQueues(): TestQueues {
    if (!queues) {
      throw new Error('Test queues were not initialized');
    }

    return queues;
  }

  function createConsumer(
    messageProcessor: MessageProcessor = processor,
  ): SqsConsumerService {
    const current = getQueues();

    return new SqsConsumerService(
      new AwsSqsConsumerTransport(sqs, current.config),

      messageProcessor,

      current.config,
    );
  }

  async function createWallet(): Promise<TestWallet> {
    const response = await fetch(`${baseUrl}/wallets`, {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',
      },

      body: JSON.stringify({
        playerId: randomUUID(),

        initialBalance: {
          amount: '100.00',
          currency: 'BRL',
        },
      }),
    });

    if (!response.ok) {
      throw new Error(
        `Wallet creation failed: ${response.status} ${await response.text()}`,
      );
    }

    return (await response.json()) as TestWallet;
  }

  function createMessage(wallet: TestWallet, options: MessageOptions = {}) {
    const externalId = randomUUID();

    return {
      messageId: randomUUID(),

      type: 'WagerTransactionRequested',

      occurredAt: new Date().toISOString(),

      data: {
        providerId: PROVIDER_ID,

        externalTransactionId: externalId,

        idempotencyKey: `sqs-test:${externalId}`,

        playerId: wallet.playerId,

        walletId: wallet.id,

        roundId: `round-${wallet.id}`,

        gameId: 'fortune-chimp',

        kind: options.kind ?? 'BET',

        money: {
          amount: options.amount ?? '25.00',
          currency: 'BRL',
        },

        referenceExternalTransactionId: options.referenceExternalTransactionId,
      },
    };
  }

  function send(body: string, groupId: string): Promise<string> {
    return sendTestMessage(client, getQueues().sourceUrl, body, groupId);
  }

  async function pollOne(consumer: SqsConsumerService): Promise<void> {
    await waitUntil(async () => (await consumer.pollOnce()) === 1, 15000);
  }

  async function assertSourceEmpty(): Promise<void> {
    await waitUntil(
      async () => (await getQueueDepth(client, getQueues().sourceUrl)) === 0,
      10000,
    );
  }

  async function getWallet(walletId: string): Promise<{
    balance: string;
    version: number;
  }> {
    const rows = (await orm.em.getConnection().execute(
      `
        SELECT
            balance::text AS balance,
            version
        FROM wallets
        WHERE id = ?
        `,
      [walletId],
    )) as {
      balance: string;
      version: number;
    }[];

    if (rows.length !== 1) {
      throw new Error('Wallet was not found');
    }

    return rows[0];
  }

  async function getTransaction(externalId: string): Promise<{
    id: string;
    status: string;
    failure_code: string | null;
  }> {
    const rows = (await orm.em.getConnection().execute(
      `
        SELECT
            id,
            status,
            failure_code
        FROM wager_transactions
        WHERE
            provider_id = ?
            AND external_transaction_id = ?
        `,
      [PROVIDER_ID, externalId],
    )) as {
      id: string;
      status: string;
      failure_code: string | null;
    }[];

    if (rows.length !== 1) {
      throw new Error(`Expected one transaction, found ${rows.length}`);
    }

    return rows[0];
  }

  async function count(sql: string, params: string[]): Promise<number> {
    const rows = (await orm.em.getConnection().execute(sql, params)) as {
      total: number;
    }[];

    if (rows.length !== 1) {
      throw new Error('Expected exactly one count result');
    }

    return Number(rows[0].total);
  }

  function countInbox(messageId: string): Promise<number> {
    return count(
      `
      SELECT COUNT(*)::int AS total
      FROM inbox_messages
      WHERE
        consumer_name = ?
        AND message_id = ?
        AND processed_at IS NOT NULL
      `,
      ['wager-transaction-consumer', messageId],
    );
  }

  function countTransactions(walletId: string): Promise<number> {
    return count(
      `
      SELECT COUNT(*)::int AS total
      FROM wager_transactions
      WHERE
        wallet_id = ?
        AND kind <> 'OPENING'
      `,
      [walletId],
    );
  }

  function countLedger(walletId: string): Promise<number> {
    return count(
      `
      SELECT COUNT(*)::int AS total
      FROM wallet_ledger_entries
      WHERE wallet_id = ?
      `,
      [walletId],
    );
  }

  function countDebits(walletId: string): Promise<number> {
    return count(
      `
      SELECT COUNT(*)::int AS total
      FROM wallet_ledger_entries
      WHERE
        wallet_id = ?
        AND direction = 'DEBIT'
      `,
      [walletId],
    );
  }

  function countOutbox(
    aggregateId: string,
    eventType: string,
  ): Promise<number> {
    return count(
      `
      SELECT COUNT(*)::int AS total
      FROM outbox_messages
      WHERE
        aggregate_id = ?
        AND event_type = ?
      `,
      [aggregateId, eventType],
    );
  }

  async function assertSingleBet(wallet: TestWallet): Promise<void> {
    expect(await getWallet(wallet.id)).toEqual({
      balance: '75.00',
      version: 2,
    });

    expect(await countTransactions(wallet.id)).toBe(1);

    expect(await countLedger(wallet.id)).toBe(2);

    expect(await countDebits(wallet.id)).toBe(1);
  }

  async function assertReconciled(walletId: string): Promise<void> {
    const rows = (await orm.em.getConnection().execute(
      `
        SELECT
            w.balance = COALESCE(
            (
                SELECT SUM(
                CASE
                    WHEN l.direction = 'CREDIT'
                    THEN l.amount
                    ELSE -l.amount
                END
                )
                FROM wallet_ledger_entries l
                WHERE l.wallet_id = w.id
            ),
            0
            ) AS consistent
        FROM wallets w
        WHERE w.id = ?
        `,
      [walletId],
    )) as {
      consistent: boolean;
    }[];

    expect(rows).toHaveLength(1);

    expect(rows[0].consistent).toBe(true);
  }

  // --------------------------------------------------
  // 01 - Successful SQS transaction
  // --------------------------------------------------

  test('processes a real SQS BET and persists financial effects', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet);

    await send(JSON.stringify(message), wallet.id);

    await pollOne(createConsumer());

    const transaction = await getTransaction(
      message.data.externalTransactionId,
    );

    expect(transaction.status).toBe('PROCESSED');

    await assertSingleBet(wallet);

    expect(await countInbox(message.messageId)).toBe(1);

    expect(await countOutbox(transaction.id, 'WagerTransactionProcessed')).toBe(
      1,
    );

    expect(await countOutbox(wallet.id, 'WalletBalanceChanged')).toBe(2);

    await assertReconciled(wallet.id);

    await assertSourceEmpty();
  }, 30000);

  // --------------------------------------------------
  // 02 - Duplicate inbox message
  // --------------------------------------------------

  test('deduplicates repeated envelopes through the persistent inbox', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet);

    const body = JSON.stringify(message);

    const consumer = createConsumer();

    await send(body, wallet.id);

    await pollOne(consumer);

    // Different broker deduplication ID.
    await send(body, wallet.id);

    await pollOne(consumer);

    await assertSingleBet(wallet);

    expect(await countInbox(message.messageId)).toBe(1);

    await assertReconciled(wallet.id);

    await assertSourceEmpty();
  }, 30000);

  // --------------------------------------------------
  // 03 - Same financial idempotency key
  // --------------------------------------------------

  test('deduplicates distinct messages with the same idempotency key', async () => {
    const wallet = await createWallet();

    const first = createMessage(wallet);

    const second = {
      ...first,

      messageId: randomUUID(),
    };

    const consumer = createConsumer();

    await send(JSON.stringify(first), wallet.id);

    await pollOne(consumer);

    await send(JSON.stringify(second), wallet.id);

    await pollOne(consumer);

    await assertSingleBet(wallet);

    expect(await countInbox(first.messageId)).toBe(1);

    expect(await countInbox(second.messageId)).toBe(1);

    await assertReconciled(wallet.id);

    await assertSourceEmpty();
  }, 30000);

  // --------------------------------------------------
  // 04 - Insufficient funds
  // --------------------------------------------------

  test('acknowledges insufficient funds without changing the wallet', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet, {
      amount: '150.00',
    });

    await send(JSON.stringify(message), wallet.id);

    await pollOne(createConsumer());

    const transaction = await getTransaction(
      message.data.externalTransactionId,
    );

    expect(transaction.status).toBe('REJECTED');

    expect(transaction.failure_code).toBe('INSUFFICIENT_FUNDS');

    expect(await getWallet(wallet.id)).toEqual({
      balance: '100.00',
      version: 1,
    });

    expect(await countLedger(wallet.id)).toBe(1);

    expect(await countDebits(wallet.id)).toBe(0);

    expect(await countInbox(message.messageId)).toBe(1);

    expect(await countOutbox(transaction.id, 'WagerTransactionRejected')).toBe(
      1,
    );

    await assertReconciled(wallet.id);

    await assertSourceEmpty();

    expect(await getQueueDepth(client, getQueues().dlqUrl)).toBe(0);
  }, 30000);

  // --------------------------------------------------
  // 05 - Missing reference
  // --------------------------------------------------

  test('persists pending references and acknowledges the SQS message', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet, {
      kind: 'REFUND',

      referenceExternalTransactionId: randomUUID(),
    });

    await send(JSON.stringify(message), wallet.id);

    await pollOne(createConsumer());

    const transaction = await getTransaction(
      message.data.externalTransactionId,
    );

    expect(transaction.status).toBe('PENDING_REFERENCE');

    expect(await getWallet(wallet.id)).toEqual({
      balance: '100.00',
      version: 1,
    });

    expect(await countLedger(wallet.id)).toBe(1);

    expect(await countInbox(message.messageId)).toBe(1);

    expect(
      await countOutbox(transaction.id, 'WagerTransactionPendingReference'),
    ).toBe(1);

    await assertReconciled(wallet.id);

    await assertSourceEmpty();
  }, 30000);

  // --------------------------------------------------
  // 06 - Permanent message error
  // --------------------------------------------------

  test('forwards malformed JSON to the real DLQ', async () => {
    const body = '{"invalid":';

    const brokerId = await send(body, randomUUID());

    await pollOne(createConsumer());

    const deadLetter = await receiveTestMessage(client, getQueues().dlqUrl);

    expect(deadLetter).toBeDefined();

    expect(deadLetter?.Body).toBe(body);

    expect(deadLetter?.MessageAttributes?.FailureReason?.StringValue).toBe(
      'INVALID_MESSAGE',
    );

    expect(deadLetter?.MessageAttributes?.OriginalMessageId?.StringValue).toBe(
      brokerId,
    );

    expect(deadLetter?.MessageAttributes?.OriginalQueue?.StringValue).toBe(
      getQueues().sourceName,
    );

    await assertSourceEmpty();
  }, 30000);

  // --------------------------------------------------
  // 07 - Transient failure followed by recovery
  // --------------------------------------------------

  test('redelivers a transient failure and processes it after recovery', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet);

    let attempts = 0;

    const consumer = createConsumer({
      execute: (body: unknown): Promise<WagerTransactionResponseDto> => {
        attempts++;

        if (attempts === 1) {
          return Promise.reject(
            Object.assign(new Error('Injected temporary database failure'), {
              code: '08006',
            }),
          );
        }

        return processor.execute(body);
      },
    });

    await send(JSON.stringify(message), wallet.id);

    await pollOne(consumer);

    expect(attempts).toBe(1);

    expect(await getWallet(wallet.id)).toEqual({
      balance: '100.00',
      version: 1,
    });

    expect(await countInbox(message.messageId)).toBe(0);

    await pollOne(consumer);

    expect(attempts).toBe(2);

    await assertSingleBet(wallet);

    expect(await countInbox(message.messageId)).toBe(1);

    await assertReconciled(wallet.id);

    await assertSourceEmpty();
  }, 30000);

  // --------------------------------------------------
  // 08 - Exhausted retries
  // --------------------------------------------------

  test('forwards exhausted transient failures to the real DLQ', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet);

    const body = JSON.stringify(message);

    let attempts = 0;

    const consumer = createConsumer({
      execute: () => {
        attempts++;

        return Promise.reject(
          Object.assign(new Error('Injected persistent database failure'), {
            code: '08006',
          }),
        );
      },
    });

    await send(body, wallet.id);

    for (let attempt = 0; attempt < 3; attempt++) {
      await pollOne(consumer);
    }

    expect(attempts).toBe(3);

    const deadLetter = await receiveTestMessage(client, getQueues().dlqUrl);

    expect(deadLetter?.Body).toBe(body);

    expect(deadLetter?.MessageAttributes?.FailureReason?.StringValue).toBe(
      'MAX_ATTEMPTS_EXCEEDED',
    );

    expect(deadLetter?.MessageAttributes?.ReceiveCount?.StringValue).toBe('3');

    expect(await getWallet(wallet.id)).toEqual({
      balance: '100.00',
      version: 1,
    });

    expect(await countTransactions(wallet.id)).toBe(0);

    expect(await countInbox(message.messageId)).toBe(0);

    await assertReconciled(wallet.id);

    await assertSourceEmpty();
  }, 45000);

  // --------------------------------------------------
  // 09 - Crash after commit and before ACK
  // --------------------------------------------------

  test('recovers after a worker crashes between commit and ACK', async () => {
    const wallet = await createWallet();

    const message = createMessage(wallet);

    const current = getQueues();

    const directory = await mkdtemp(join(tmpdir(), 'wager-crash-'));

    const markerPath = join(directory, 'committed.json');

    const workerPath = resolve(
      process.cwd(),
      'tests/fixtures/sqs-crash-worker.ts',
    );

    try {
      await send(JSON.stringify(message), wallet.id);

      const child = Bun.spawn([process.execPath, workerPath], {
        env: {
          ...process.env,

          SQS_CONSUMER_ENABLED: 'false',

          SQS_TRANSACTION_QUEUE_NAME: current.sourceName,

          SQS_DLQ_NAME: current.dlqName,

          SQS_WAIT_TIME_SECONDS: '1',

          SQS_VISIBILITY_TIMEOUT: '5',

          SQS_MAX_ATTEMPTS: '3',

          TEST_CRASH_MARKER_PATH: markerPath,
        },

        stdout: 'inherit',

        stderr: 'inherit',
      });

      try {
        await waitUntil(async () => {
          if (child.exitCode !== null) {
            throw new Error(
              `Crash worker exited prematurely: ${child.exitCode}`,
            );
          }

          return Bun.file(markerPath).exists();
        }, 20000);

        const marker = JSON.parse(await Bun.file(markerPath).text()) as {
          event: string;
          pid: number;
        };

        expect(marker.event).toBe('COMMITTED_BEFORE_ACK');

        expect(marker.pid).not.toBe(process.pid);

        // Verify the committed transaction before
        // terminating the original worker.

        await assertSingleBet(wallet);

        expect(await countInbox(message.messageId)).toBe(1);

        const originalTransaction = await getTransaction(
          message.data.externalTransactionId,
        );

        // Force termination without ACK.

        child.kill(9);

        await child.exited;

        let replay: WagerTransactionResponseDto | undefined;

        const recoveredConsumer = createConsumer({
          execute: async (body) => {
            replay = await processor.execute(body);

            return replay;
          },
        });

        // Wait for SQS redelivery.

        await pollOne(recoveredConsumer);

        expect(replay?.idempotentReplay).toBe(true);

        expect(replay?.transactionId).toBe(originalTransaction.id);

        // Correct enum comparison.

        expect(replay?.status).toBe(WagerTransactionStatus.Processed);

        await assertSingleBet(wallet);

        expect(await countInbox(message.messageId)).toBe(1);

        expect(
          await countOutbox(
            originalTransaction.id,
            'WagerTransactionProcessed',
          ),
        ).toBe(1);

        expect(await countOutbox(wallet.id, 'WalletBalanceChanged')).toBe(2);

        await assertReconciled(wallet.id);

        await assertSourceEmpty();
      } finally {
        if (child.exitCode === null) {
          child.kill(9);
        }

        await child.exited;
      }
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      });
    }
  }, 60000);
});
