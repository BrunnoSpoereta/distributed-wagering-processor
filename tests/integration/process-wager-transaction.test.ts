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

import type { WalletResponseDto } from '../../src/application/dto/wallet.dto';

import type { ProcessWagerTransactionDto } from '../../src/application/dto/wager-transaction.dto';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

import {
  IdempotencyConflictError,
  ExternalTransactionConflictError,
} from '../../src/domain/errors/domain.error';

import { WagerTransactionEntity } from '../../src/infrastructure/database/entities/wager-transaction.entity';

import { OutboxMessageEntity } from '../../src/infrastructure/database/entities/outbox-message.entity';

let orm: MikroORM;

let walletRepository: WalletRepository;

let wagerRepository: WagerTransactionRepository;

let processWager: ProcessWagerTransactionUseCase;

beforeAll(async () => {
  orm = await MikroORM.init(mikroOrmConfig);

  walletRepository = new WalletRepository(orm);

  wagerRepository = new WagerTransactionRepository(orm);

  processWager = new ProcessWagerTransactionUseCase(wagerRepository);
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

function request(
  wallet: WalletResponseDto,

  overrides: Partial<ProcessWagerTransactionDto> = {},
): ProcessWagerTransactionDto {
  const id = randomUUID();

  return {
    providerId: 'provider-integration',

    externalTransactionId: id,

    idempotencyKey: `provider-integration:${id}`,

    walletId: wallet.id,

    playerId: wallet.playerId,

    roundId: 'round-integration',

    gameId: 'game-integration',

    kind: WagerTransactionKind.Bet,

    money: {
      amount: '25.00',

      currency: 'BRL',
    },

    ...overrides,
  };
}

describe('Wager transaction processing', () => {
  test('processes and persists a BET', async () => {
    const wallet = await createWallet();

    const result = await processWager.execute(request(wallet));

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('75.00');

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('75.00');

    expect(updated.version).toBe(2);

    const stored = await wagerRepository.findById(result.transactionId);

    expect(stored?.result).toEqual(result);
  });

  test('processes 50 concurrent duplicates with exactly one debit', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const results = await Promise.all(
      Array.from(
        { length: 50 },

        () => processWager.execute(input),
      ),
    );

    const transactionIds = new Set(
      results.map((result) => result.transactionId),
    );

    expect(transactionIds.size).toBe(1);

    expect(results.filter((result) => !result.idempotentReplay)).toHaveLength(
      1,
    );

    expect(results.filter((result) => result.idempotentReplay)).toHaveLength(
      49,
    );

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('75.00');

    expect(updated.version).toBe(2);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    const debits = ledger.items.filter(
      (entry) => entry.direction === LedgerDirection.Debit,
    );

    expect(debits).toHaveLength(1);

    const em = orm.em.fork();

    expect(
      await em.count(WagerTransactionEntity, {
        walletId: wallet.id,

        kind: WagerTransactionKind.Bet,
      }),
    ).toBe(1);

    const events = await em.find(OutboxMessageEntity, {
      aggregateId: results[0].transactionId,
    });

    expect(
      events.filter((event) => event.eventType === 'WagerTransactionProcessed'),
    ).toHaveLength(1);
  }, 30000);

  test('rejects one of two concurrent BETs of 80 against a balance of 100', async () => {
    const wallet = await createWallet();

    const money = {
      amount: '80.00',

      currency: 'BRL',
    };

    const results = await Promise.all([
      processWager.execute(request(wallet, { money })),

      processWager.execute(request(wallet, { money })),
    ]);

    expect(
      results.filter(
        (result) => result.status === WagerTransactionStatus.Processed,
      ),
    ).toHaveLength(1);

    const rejected = results.filter(
      (result) => result.status === WagerTransactionStatus.Rejected,
    );

    expect(rejected).toHaveLength(1);

    expect(rejected[0].failureCode).toBe(FailureCode.InsufficientFunds);

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('20.00');

    expect(updated.version).toBe(2);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(
      ledger.items.filter((entry) => entry.direction === LedgerDirection.Debit),
    ).toHaveLength(1);
  });

  test('preserves the original idempotent response after a WIN', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const first = await processWager.execute(input);

    await processWager.execute(
      request(wallet, {
        kind: WagerTransactionKind.Win,

        money: {
          amount: '50.00',

          currency: 'BRL',
        },
      }),
    );

    const replay = await processWager.execute(input);

    expect(replay).toEqual({
      ...first,

      idempotentReplay: true,
    });

    expect(replay.balance?.amount).toBe('75.00');

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('125.00');
  });

  test('rejects conflicting payloads with the same idempotency key', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    await processWager.execute(input);

    const [result] = await Promise.allSettled([
      processWager.execute({
        ...input,

        money: {
          amount: '30.00',

          currency: 'BRL',
        },
      }),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected idempotency conflict');
    }

    expect(result.reason).toBeInstanceOf(IdempotencyConflictError);

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('75.00');
  });

  test('rejects duplicate external transaction IDs with different keys', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    await processWager.execute(input);

    const [result] = await Promise.allSettled([
      processWager.execute({
        ...input,

        idempotencyKey: randomUUID(),
      }),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected external transaction conflict');
    }

    expect(result.reason).toBeInstanceOf(ExternalTransactionConflictError);
  });

  test('allows only one concurrent REFUND for the same BET', async () => {
    const wallet = await createWallet();

    const bet = request(wallet);

    await processWager.execute(bet);

    const results = await Promise.all([
      processWager.execute(
        request(wallet, {
          kind: WagerTransactionKind.Refund,

          referenceExternalTransactionId: bet.externalTransactionId,
        }),
      ),

      processWager.execute(
        request(wallet, {
          kind: WagerTransactionKind.Refund,

          referenceExternalTransactionId: bet.externalTransactionId,
        }),
      ),
    ]);

    expect(
      results.filter(
        (result) => result.status === WagerTransactionStatus.Processed,
      ),
    ).toHaveLength(1);

    const rejected = results.filter(
      (result) => result.status === WagerTransactionStatus.Rejected,
    );

    expect(rejected).toHaveLength(1);

    expect(rejected[0].failureCode).toBe(FailureCode.ReferenceAlreadyReversed);

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('100.00');

    expect(updated.version).toBe(3);
  });

  test('persists pending references without a financial movement', async () => {
    const wallet = await createWallet();

    const result = await processWager.execute(
      request(wallet, {
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: randomUUID(),
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.PendingReference);

    const stored = await wagerRepository.findById(result.transactionId);

    expect(stored?.nextAttemptAt).toBeInstanceOf(Date);

    expect(stored?.referenceAttempts).toBe(0);

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('100.00');

    expect(updated.version).toBe(1);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(ledger.items).toHaveLength(1);
  });

  test('does not increment wallet version for LOSS', async () => {
    const wallet = await createWallet();

    const result = await processWager.execute(
      request(wallet, {
        kind: WagerTransactionKind.Loss,

        money: {
          amount: '0.00',

          currency: 'BRL',
        },
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('100.00');

    expect(updated.version).toBe(1);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(ledger.items).toHaveLength(1);
  });

  test('paginates ledger entries without duplicates', async () => {
    const wallet = await createWallet();

    await processWager.execute(request(wallet));

    await processWager.execute(
      request(wallet, {
        kind: WagerTransactionKind.Win,
      }),
    );

    const useCase = new GetWalletLedgerUseCase(walletRepository);

    const first = await useCase.execute(wallet.id, undefined, 2);

    expect(first.items).toHaveLength(2);

    expect(first.nextCursor).not.toBeNull();

    if (!first.nextCursor) {
      throw new Error('Expected pagination cursor');
    }

    const second = await useCase.execute(wallet.id, first.nextCursor, 2);

    expect(second.items).toHaveLength(1);

    expect(second.nextCursor).toBeNull();

    const entries = [...first.items, ...second.items];

    expect(new Set(entries.map((entry) => entry.id)).size).toBe(3);

    expect(entries.map((entry) => entry.walletVersion)).toEqual([1, 2, 3]);
  });
});
