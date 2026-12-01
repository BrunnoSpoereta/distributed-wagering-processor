import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MikroORM } from '@mikro-orm/postgresql';
import mikroOrmConfig from '../../src/infrastructure/database/mikro-orm.config';
import { WalletRepository } from '../../src/infrastructure/database/repositories/wallet.repository';
import { WagerTransactionRepository } from '../../src/infrastructure/database/repositories/wager-transaction.repository';
import { ReconciliationRepository } from '../../src/infrastructure/database/repositories/reconciliation.repository';
import { CreateWalletUseCase } from '../../src/application/use-cases/create-wallet.use-case';
import { ProcessWagerTransactionUseCase } from '../../src/application/use-cases/process-wager-transaction.use-case';
import { ProcessWagerMessageUseCase } from '../../src/application/use-cases/process-wager-message.use-case';
import { OutboxRepository } from '../../src/infrastructure/workers/outbox.repository';
import { SqsEventPublisher } from '../../src/infrastructure/workers/event-publisher';
import { SqsService } from '../../src/infrastructure/messaging/sqs.service';
import { SqsConsumerService } from '../../src/infrastructure/messaging/sqs-consumer.service';
import { AwsSqsConsumerTransport } from '../../src/infrastructure/messaging/sqs-consumer.transport';
import { OutboxMessageEntity } from '../../src/infrastructure/database/entities/outbox-message.entity';
import { WagerTransactionEntity } from '../../src/infrastructure/database/entities/wager-transaction.entity';
import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';
import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';
import { FailureCode } from '../../src/domain/enums/failure-code.enum';
import type { WalletResponseDto } from '../../src/application/dto/wallet.dto';
import type { ProcessWagerTransactionDto } from '../../src/application/dto/wager-transaction.dto';
import {
  createTestQueues,
  deleteTestQueues,
  sendTestMessage,
  receiveTestMessage,
  waitUntil,
} from '../helpers/sqs-integration.helper';

let orm: MikroORM;
let sqs: SqsService;
let wagers: WagerTransactionRepository;
let processor: ProcessWagerTransactionUseCase;

beforeAll(async () => {
  orm = await MikroORM.init(mikroOrmConfig);
  sqs = new SqsService();
  wagers = new WagerTransactionRepository(orm);
  processor = new ProcessWagerTransactionUseCase(wagers);
}, 30000);

afterAll(async () => {
  sqs?.onModuleDestroy();
  if (orm) await orm.close(true);
});

function wallet(): Promise<WalletResponseDto> {
  return new CreateWalletUseCase(new WalletRepository(orm)).execute({
    playerId: randomUUID(),
    initialBalance: { amount: '100.00', currency: 'BRL' },
  });
}

function bet(w: WalletResponseDto): ProcessWagerTransactionDto {
  const externalTransactionId = randomUUID();
  return {
    providerId: 'final-integration',
    externalTransactionId,
    idempotencyKey: `final:${externalTransactionId}`,
    walletId: w.id,
    playerId: w.playerId,
    roundId: `round-${w.id}`,
    gameId: 'fortune-chimp',
    kind: WagerTransactionKind.Bet,
    money: { amount: '25.00', currency: 'BRL' },
  };
}

function refund(input: ProcessWagerTransactionDto): ProcessWagerTransactionDto {
  const id = randomUUID();
  return {
    ...input,
    externalTransactionId: id,
    idempotencyKey: `final:${id}`,
    kind: WagerTransactionKind.Refund,
    referenceExternalTransactionId: input.externalTransactionId,
  };
}

async function eventFor(transactionId: string): Promise<OutboxMessageEntity> {
  return orm.em.fork().findOneOrFail(OutboxMessageEntity, {
    aggregateId: transactionId,
    eventType: 'WagerTransactionProcessed',
  });
}

async function reconcile(
  walletId: string,
  amount: string,
  entries: number,
): Promise<void> {
  const result = await new ReconciliationRepository(orm).reconcile(walletId);
  expect(result.consistent).toBe(true);
  expect(result.storedBalance.amount).toBe(amount);
  expect(result.calculatedBalance.amount).toBe(amount);
  expect(result.checkedEntries).toBe(entries);
}

async function due(transactionId: string, attempts?: number): Promise<void> {
  await orm.em.fork().nativeUpdate(
    WagerTransactionEntity,
    { id: transactionId },
    {
      nextAttemptAt: new Date(Date.now() - 1000),
      ...(attempts === undefined ? {} : { referenceAttempts: attempts }),
    },
  );
}

describe('Final integration: outbox, references and reconciliation', () => {
  test('two independent publishers contend for the same persisted event and only one sends', async () => {
    const w = await wallet();
    const result = await processor.execute(bet(w));
    const event = await eventFor(result.transactionId);
    const queues = await createTestQueues(sqs.getClient());
    const secondOrm = await MikroORM.init(mikroOrmConfig);
    try {
      const first = new OutboxRepository(orm);
      const second = new OutboxRepository(secondOrm);
      const publisher = new SqsEventPublisher(sqs, queues.sourceName);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const work = first.publishOne(async (message) => {
        entered.resolve(undefined);
        await release.promise;
        await publisher.publish(message);
      }, event.id);
      try {
        await Promise.race([
          entered.promise,
          work.then(() => {
            throw new Error('Publisher did not acquire event');
          }),
        ]);
        expect(
          await second.publishOne(
            (message) => publisher.publish(message),
            event.id,
          ),
        ).toBe('empty');
      } finally {
        release.resolve(undefined);
        await work;
      }
      expect(await work).toBe('published');
      const row = await orm.em
        .fork()
        .findOneOrFail(OutboxMessageEntity, event.id);
      expect(row.publishedAt).toBeInstanceOf(Date);
      const received = await receiveTestMessage(
        sqs.getClient(),
        queues.sourceUrl,
      );
      expect(JSON.parse(received?.Body ?? 'null') as unknown).toEqual(
        event.payload,
      );
      expect(
        await second.publishOne(
          (message) => publisher.publish(message),
          event.id,
        ),
      ).toBe('empty');
      await reconcile(w.id, '75.00', 2);
    } finally {
      await secondOrm.close(true);
      await deleteTestQueues(sqs.getClient(), queues);
    }
  }, 30000);

  test('failed publication is scheduled and a new repository publishes the same event ID', async () => {
    const w = await wallet();
    const result = await processor.execute(bet(w));
    const event = await eventFor(result.transactionId);
    const queues = await createTestQueues(sqs.getClient());
    try {
      const first = new OutboxRepository(orm);
      expect(
        await first.publishOne(
          () => Promise.reject(new Error('Injected transport error')),
          event.id,
        ),
      ).toBe('retry');
      const failed = await orm.em
        .fork()
        .findOneOrFail(OutboxMessageEntity, event.id);
      expect(failed.attempts).toBe(1);
      expect(failed.nextAttemptAt).toBeInstanceOf(Date);
      expect(failed.publishedAt == null).toBe(true);
      const restarted = new OutboxRepository(orm);
      const publisher = new SqsEventPublisher(sqs, queues.sourceName);
      await waitUntil(
        async () =>
          (await restarted.publishOne(
            (message) => publisher.publish(message),
            event.id,
          )) === 'published',
        10000,
      );
      const received = await receiveTestMessage(
        sqs.getClient(),
        queues.sourceUrl,
      );
      expect(JSON.parse(received?.Body ?? 'null') as unknown).toEqual(
        event.payload,
      );
      await reconcile(w.id, '75.00', 2);
    } finally {
      await deleteTestQueues(sqs.getClient(), queues);
    }
  }, 30000);

  test('recovers a real publisher process killed after send and before marking the event', async () => {
    const w = await wallet();
    const result = await processor.execute(bet(w));
    const event = await eventFor(result.transactionId);
    const queues = await createTestQueues(sqs.getClient());
    try {
      const directory = await mkdtemp(join(tmpdir(), 'outbox-crash-'));
      try {
        const marker = join(directory, 'published.json');
        const child = Bun.spawn(
          [process.execPath, resolve('tests/fixtures/outbox-crash-worker.ts')],
          {
            env: {
              ...process.env,
              TEST_CRASH_MARKER_PATH: marker,
              TEST_OUTBOX_EVENT_ID: event.id,
              TEST_OUTBOX_QUEUE: queues.sourceName,
            },
            stdout: 'inherit',
            stderr: 'inherit',
          },
        );
        try {
          await waitUntil(async () => {
            if (child.exitCode !== null)
              throw new Error(
                `Publisher exited prematurely: ${child.exitCode}`,
              );
            return Bun.file(marker).exists();
          }, 20000);
          const observed = JSON.parse(await Bun.file(marker).text()) as {
            eventId: string;
            pid: number;
          };
          expect(observed.eventId).toBe(event.id);
          expect(observed.pid).not.toBe(process.pid);
          const original = await receiveTestMessage(
            sqs.getClient(),
            queues.sourceUrl,
          );
          expect(JSON.parse(original?.Body ?? 'null') as unknown).toEqual(
            event.payload,
          );
          expect(
            (await orm.em.fork().findOneOrFail(OutboxMessageEntity, event.id))
              .publishedAt == null,
          ).toBe(true);
          child.kill(9);
          await child.exited;
          const publisher = new SqsEventPublisher(sqs, queues.sourceName);
          const restarted = new OutboxRepository(orm);
          await waitUntil(
            async () =>
              (await restarted.publishOne(
                (message) => publisher.publish(message),
                event.id,
              )) === 'published',
            15000,
          );
          const row = await orm.em
            .fork()
            .findOneOrFail(OutboxMessageEntity, event.id);
          expect(row.publishedAt).toBeInstanceOf(Date);
          expect(row.payload.eventId).toBe(event.id);
          await reconcile(w.id, '75.00', 2);
        } finally {
          if (child.exitCode === null) child.kill(9);
          await child.exited;
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      await deleteTestQueues(sqs.getClient(), queues);
    }
  }, 60000);

  test('REFUND delivered before BET via SQS resolves exactly once under concurrent retry', async () => {
    const w = await wallet();
    const original = bet(w);
    const reversal = refund(original);
    const queues = await createTestQueues(sqs.getClient());
    try {
      const consumer = new SqsConsumerService(
        new AwsSqsConsumerTransport(sqs, queues.config),
        new ProcessWagerMessageUseCase(processor),
        queues.config,
      );
      const send = async (data: ProcessWagerTransactionDto): Promise<void> => {
        await sendTestMessage(
          sqs.getClient(),
          queues.sourceUrl,
          JSON.stringify({
            messageId: randomUUID(),
            type: 'WagerTransactionRequested',
            occurredAt: new Date().toISOString(),
            data,
          }),
          w.id,
        );
        await waitUntil(async () => (await consumer.pollOnce()) === 1);
      };
      await send(reversal);
      const pending = await wagers.findByExternalId(
        reversal.providerId,
        reversal.externalTransactionId,
      );
      if (!pending) throw new Error('Missing pending reversal');
      expect(pending.transaction.status).toBe(
        WagerTransactionStatus.PendingReference,
      );
      await send(original);
      await due(pending.transaction.id);
      const second = new ProcessWagerTransactionUseCase(
        new WagerTransactionRepository(orm),
      );
      const results = await Promise.all([
        processor.retryPending(pending),
        second.retryPending(pending),
      ]);
      expect(
        results.filter((r) => r?.status === WagerTransactionStatus.Processed),
      ).toHaveLength(1);
      expect(
        (await wagers.findById(pending.transaction.id))?.transaction.status,
      ).toBe(WagerTransactionStatus.Processed);
      expect((await processor.execute(reversal)).idempotentReplay).toBe(true);
      await reconcile(w.id, '100.00', 3);
    } finally {
      await deleteTestQueues(sqs.getClient(), queues);
    }
  }, 30000);

  test('missing references back off and eventually reject without movement', async () => {
    const w = await wallet();
    const result = await processor.execute(refund(bet(w)));
    const pending = await wagers.findById(result.transactionId);
    if (!pending) throw new Error('Missing pending reversal');
    await due(result.transactionId);
    expect((await processor.retryPending(pending))?.status).toBe(
      WagerTransactionStatus.PendingReference,
    );
    const retry = await wagers.findById(result.transactionId);
    expect(retry?.referenceAttempts).toBe(1);
    expect(retry?.nextAttemptAt).toBeInstanceOf(Date);
    expect(
      await orm.em.fork().count(OutboxMessageEntity, {
        aggregateId: result.transactionId,
        eventType: 'WagerTransactionPendingReference',
      }),
    ).toBe(1);
    await due(result.transactionId, 11);
    const expired = await processor.retryPending(pending);
    expect(expired?.status).toBe(WagerTransactionStatus.Rejected);
    expect(expired?.failureCode).toBe(FailureCode.ReferenceNotFound);
    expect(
      await orm.em.fork().count(OutboxMessageEntity, {
        aggregateId: result.transactionId,
        eventType: 'WagerTransactionRejected',
      }),
    ).toBe(1);
    await reconcile(w.id, '100.00', 1);
  }, 30000);

  test('reconciliation returns exact zero difference for a wallet without movements', async () => {
    const w = await new CreateWalletUseCase(new WalletRepository(orm)).execute({
      playerId: randomUUID(),
      initialBalance: { amount: '0.00', currency: 'BRL' },
    });
    const result = await new ReconciliationRepository(orm).reconcile(w.id);
    expect(result.difference.amount).toBe('0.00');
    expect(result.checkedEntries).toBe(0);
    expect(result.consistent).toBe(true);
  });
});
