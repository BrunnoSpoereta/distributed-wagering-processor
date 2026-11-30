import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { randomUUID } from 'node:crypto';

import { MikroORM } from '@mikro-orm/postgresql';

import mikroOrmConfig from '../../src/infrastructure/database/mikro-orm.config';

import { WalletRepository } from '../../src/infrastructure/database/repositories/wallet.repository';

import { WagerTransactionRepository } from '../../src/infrastructure/database/repositories/wager-transaction.repository';

import { CreateWalletUseCase } from '../../src/application/use-cases/create-wallet.use-case';

import { GetWalletUseCase } from '../../src/application/use-cases/get-wallet.use-case';

import { GetWalletLedgerUseCase } from '../../src/application/use-cases/get-wallet-ledger.use-case';

import { ProcessWagerTransactionUseCase } from '../../src/application/use-cases/process-wager-transaction.use-case';

import { ProcessWagerMessageUseCase } from '../../src/application/use-cases/process-wager-message.use-case';

import {
  WAGER_CONSUMER_NAME,
  WAGER_TRANSACTION_REQUESTED,
  type WagerTransactionMessageDto,
} from '../../src/application/dto/wager-message.dto';

import type { WalletResponseDto } from '../../src/application/dto/wallet.dto';

import type { WagerTransactionRepositoryPort } from '../../src/application/ports/wager-transaction.repository.port';

import { InboxHashService } from '../../src/application/services/inbox-hash.service';

import {
  InboxPayloadConflictError,
  InvalidMessageError,
} from '../../src/application/errors/messaging.error';

import { InboxMessageEntity } from '../../src/infrastructure/database/entities/inbox-message.entity';

import { WagerTransactionEntity } from '../../src/infrastructure/database/entities/wager-transaction.entity';

import { OutboxMessageEntity } from '../../src/infrastructure/database/entities/outbox-message.entity';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';

let orm: MikroORM;

let walletRepository: WalletRepository;

let wagerRepository: WagerTransactionRepository;

let processMessage: ProcessWagerMessageUseCase;

beforeAll(async () => {
  orm = await MikroORM.init(mikroOrmConfig);

  walletRepository = new WalletRepository(orm);

  wagerRepository = new WagerTransactionRepository(orm);

  processMessage = new ProcessWagerMessageUseCase(
    new ProcessWagerTransactionUseCase(wagerRepository),
  );
});

afterAll(async () => {
  if (orm) {
    await orm.close(true);
  }
});

function createWallet(amount = '100.00'): Promise<WalletResponseDto> {
  return new CreateWalletUseCase(walletRepository).execute({
    playerId: randomUUID(),

    initialBalance: {
      amount,

      currency: 'BRL',
    },
  });
}

function message(wallet: WalletResponseDto): WagerTransactionMessageDto {
  const id = randomUUID();

  return {
    messageId: randomUUID(),

    type: WAGER_TRANSACTION_REQUESTED,

    occurredAt: new Date().toISOString(),

    data: {
      providerId: 'provider-inbox-test',

      externalTransactionId: id,

      idempotencyKey: `provider-inbox-test:${id}`,

      playerId: wallet.playerId,

      walletId: wallet.id,

      roundId: 'round-inbox',

      gameId: 'game-inbox',

      kind: WagerTransactionKind.Bet,

      money: {
        amount: '25.00',

        currency: 'BRL',
      },
    },
  };
}

function submit(input: WagerTransactionMessageDto) {
  return processMessage.execute(JSON.stringify(input));
}

function findInbox(messageId: string): Promise<InboxMessageEntity | null> {
  return orm.em.fork().findOne(InboxMessageEntity, {
    consumerName: WAGER_CONSUMER_NAME,

    messageId,
  });
}

function getWallet(walletId: string): Promise<WalletResponseDto> {
  return new GetWalletUseCase(walletRepository).execute(walletId);
}

describe('Transactional Inbox', () => {
  test('persists inbox and financial effects together', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    const result = await submit(input);

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('75.00');

    const inbox = await findInbox(input.messageId);

    expect(inbox).not.toBeNull();

    expect(inbox?.processedAt).toBeInstanceOf(Date);

    expect(inbox?.payloadHash).toBe(InboxHashService.hash(input));

    const stored = await wagerRepository.findById(result.transactionId);

    expect(stored?.transaction.status).toBe(WagerTransactionStatus.Processed);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(ledger.items).toHaveLength(2);

    const events = await orm.em.fork().find(OutboxMessageEntity, {
      aggregateId: result.transactionId,
    });

    expect(
      events.filter((event) => event.eventType === 'WagerTransactionProcessed'),
    ).toHaveLength(1);
  });

  test('handles message redelivery without duplicate financial effects', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    const first = await submit(input);

    const originalInbox = await findInbox(input.messageId);

    const replay = await submit(input);

    expect(replay.transactionId).toBe(first.transactionId);

    expect(replay.idempotentReplay).toBe(true);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('75.00');

    expect(updated.version).toBe(2);

    const storedInbox = await findInbox(input.messageId);

    expect(storedInbox?.processedAt).toEqual(originalInbox?.processedAt);

    expect(
      await orm.em.fork().count(InboxMessageEntity, {
        consumerName: WAGER_CONSUMER_NAME,

        messageId: input.messageId,
      }),
    ).toBe(1);
  });

  test('rejects a message identifier with a different payload', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    await submit(input);

    const [result] = await Promise.allSettled([
      submit({
        ...input,

        data: {
          ...input.data,

          money: {
            amount: '50.00',

            currency: 'BRL',
          },
        },
      }),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected inbox payload conflict');
    }

    expect(result.reason).toBeInstanceOf(InboxPayloadConflictError);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('75.00');
  });

  test('rejects a reused message identifier with a different idempotency key', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    await submit(input);

    const [result] = await Promise.allSettled([
      submit({
        ...input,

        data: {
          ...input.data,

          idempotencyKey: randomUUID(),
        },
      }),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected inbox payload conflict');
    }

    expect(result.reason).toBeInstanceOf(InboxPayloadConflictError);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('75.00');
  });

  test('accepts different message identifiers for the same financial operation', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    const first = await submit(input);

    const secondMessage = {
      ...input,

      messageId: randomUUID(),
    };

    const replay = await submit(secondMessage);

    expect(replay.transactionId).toBe(first.transactionId);

    expect(replay.idempotentReplay).toBe(true);

    const firstInbox = await findInbox(input.messageId);

    const secondInbox = await findInbox(secondMessage.messageId);

    expect(firstInbox?.processedAt).toBeInstanceOf(Date);

    expect(secondInbox?.processedAt).toBeInstanceOf(Date);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('75.00');
  });

  test('marks business rejections as processed inbox messages', async () => {
    const wallet = await createWallet('10.00');

    const input = message(wallet);

    const result = await submit(input);

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.InsufficientFunds);

    const inbox = await findInbox(input.messageId);

    expect(inbox?.processedAt).toBeInstanceOf(Date);

    const replay = await submit(input);

    expect(replay.idempotentReplay).toBe(true);

    expect(replay.status).toBe(WagerTransactionStatus.Rejected);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('10.00');
  });

  test('marks pending references as processed inbox messages', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    input.data.kind = WagerTransactionKind.Refund;

    input.data.referenceExternalTransactionId = randomUUID();

    const result = await submit(input);

    expect(result.status).toBe(WagerTransactionStatus.PendingReference);

    const inbox = await findInbox(input.messageId);

    expect(inbox?.processedAt).toBeInstanceOf(Date);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('100.00');
  });

  test('processes concurrent deliveries exactly once', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    const results = await Promise.all(
      Array.from(
        { length: 20 },

        () => submit(input),
      ),
    );

    expect(new Set(results.map((result) => result.transactionId)).size).toBe(1);

    expect(results.filter((result) => !result.idempotentReplay)).toHaveLength(
      1,
    );

    expect(results.filter((result) => result.idempotentReplay)).toHaveLength(
      19,
    );

    expect(
      await orm.em.fork().count(InboxMessageEntity, {
        consumerName: WAGER_CONSUMER_NAME,

        messageId: input.messageId,
      }),
    ).toBe(1);

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('75.00');

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(
      ledger.items.filter((entry) => entry.direction === LedgerDirection.Debit),
    ).toHaveLength(1);
  }, 30000);

  test('rolls back inbox wallet ledger transaction and outbox together', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    let transactionId: string | undefined;

    const failingRepository: WagerTransactionRepositoryPort = {
      run: (walletId, operation, inbox) =>
        wagerRepository.run(
          walletId,

          async (session) => {
            await operation({
              ...session,

              saveOutcome: async (outcome) => {
                transactionId = outcome.transaction.id;

                await session.saveOutcome(outcome);

                throw new Error('Simulated failure before commit');
              },
            });

            throw new Error('Expected simulated failure');
          },

          inbox,
        ),

      findById: (id) => wagerRepository.findById(id),

      findByExternalId: (providerId, externalTransactionId) =>
        wagerRepository.findByExternalId(
          providerId,

          externalTransactionId,
        ),
    };

    const failingUseCase = new ProcessWagerMessageUseCase(
      new ProcessWagerTransactionUseCase(failingRepository),
    );

    const [result] = await Promise.allSettled([
      failingUseCase.execute(JSON.stringify(input)),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected transaction rollback');
    }

    expect(result.reason).toBeInstanceOf(Error);

    expect(await findInbox(input.messageId)).toBeNull();

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('100.00');

    expect(updated.version).toBe(1);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(ledger.items).toHaveLength(1);

    const em = orm.em.fork();

    expect(
      await em.count(WagerTransactionEntity, {
        providerId: input.data.providerId,

        externalTransactionId: input.data.externalTransactionId,
      }),
    ).toBe(0);

    if (!transactionId) {
      throw new Error('Expected captured transaction identifier');
    }

    expect(
      await em.count(OutboxMessageEntity, {
        aggregateId: transactionId,
      }),
    ).toBe(0);

    const recovered = await submit(input);

    expect(recovered.status).toBe(WagerTransactionStatus.Processed);

    expect(recovered.balance?.amount).toBe('75.00');
  });

  test('does not persist invalid messages in the inbox', async () => {
    const wallet = await createWallet();

    const input = message(wallet);

    input.data.money.amount = '-25.00';

    const [result] = await Promise.allSettled([
      Promise.resolve().then(() => submit(input)),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected invalid message rejection');
    }

    expect(result.reason).toBeInstanceOf(InvalidMessageError);

    expect(await findInbox(input.messageId)).toBeNull();

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('100.00');
  });
});
