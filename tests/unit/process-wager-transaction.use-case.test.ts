import { describe, expect, test } from 'bun:test';

import { randomUUID } from 'node:crypto';

import { ProcessWagerTransactionUseCase } from '../../src/application/use-cases/process-wager-transaction.use-case';

import { GetWagerTransactionUseCase } from '../../src/application/use-cases/get-wager-transaction.use-case';

import type { ProcessWagerTransactionDto } from '../../src/application/dto/wager-transaction.dto';

import type {
  StoredWagerTransaction,
  WagerTransactionOutcome,
  WagerTransactionRepositoryPort,
  WagerTransactionSession,
} from '../../src/application/ports/wager-transaction.repository.port';

import { Wallet } from '../../src/domain/entities/wallet';

import { Money } from '../../src/domain/value-objects/money';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

import {
  IdempotencyConflictError,
  ExternalTransactionConflictError,
  WagerTransactionNotFoundError,
} from '../../src/domain/errors/domain.error';

class FakeWagerRepository implements WagerTransactionRepositoryPort {
  readonly outcomes: WagerTransactionOutcome[] = [];

  constructor(readonly wallet: Wallet | null) {}

  run<T>(
    walletId: string,
    operation: (session: WagerTransactionSession) => Promise<T>,
  ): Promise<T> {
    return operation({
      wallet: this.wallet?.id === walletId ? this.wallet : null,

      findByIdempotencyKey: (key) =>
        Promise.resolve(
          this.findStored(
            (outcome) => outcome.transaction.idempotencyKey === key,
          ),
        ),

      findByExternalId: (providerId, externalTransactionId) =>
        this.findByExternalId(providerId, externalTransactionId),

      hasProcessedReversal: (referenceId) =>
        Promise.resolve(
          this.outcomes.some(
            ({ transaction }) =>
              transaction.referenceTransactionId === referenceId &&
              transaction.status === WagerTransactionStatus.Processed &&
              (transaction.kind === WagerTransactionKind.Refund ||
                transaction.kind === WagerTransactionKind.Rollback),
          ),
        ),

      saveOutcome: (outcome) => {
        this.outcomes.push(outcome);

        return Promise.resolve();
      },
    });
  }

  findById(transactionId: string): Promise<StoredWagerTransaction | null> {
    return Promise.resolve(
      this.findStored((outcome) => outcome.transaction.id === transactionId),
    );
  }

  findByExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<StoredWagerTransaction | null> {
    return Promise.resolve(
      this.findStored(
        ({ transaction }) =>
          transaction.providerId === providerId &&
          transaction.externalTransactionId === externalTransactionId,
      ),
    );
  }

  private findStored(
    predicate: (outcome: WagerTransactionOutcome) => boolean,
  ): StoredWagerTransaction | null {
    const outcome = this.outcomes.find(predicate);

    if (!outcome) {
      return null;
    }

    return {
      transaction: outcome.transaction,

      result: outcome.result,

      referenceAttempts: outcome.referenceAttempts ?? 0,

      nextAttemptAt: outcome.nextAttemptAt,
    };
  }
}

function setup(amount = '100.00') {
  const wallet = Wallet.open({
    id: randomUUID(),

    playerId: randomUUID(),

    initialBalance: Money.from({
      amount,

      currency: 'BRL',
    }),
  });

  const repository = new FakeWagerRepository(wallet);

  const useCase = new ProcessWagerTransactionUseCase(repository);

  return {
    wallet,

    repository,

    useCase,
  };
}

function request(
  wallet: Wallet,

  overrides: Partial<ProcessWagerTransactionDto> = {},
): ProcessWagerTransactionDto {
  const id = randomUUID();

  return {
    providerId: 'provider-test',

    externalTransactionId: id,

    idempotencyKey: `provider-test:${id}`,

    walletId: wallet.id,

    playerId: wallet.playerId,

    roundId: 'round-test',

    gameId: 'game-test',

    kind: WagerTransactionKind.Bet,

    money: {
      amount: '25.00',

      currency: 'BRL',
    },

    ...overrides,
  };
}

describe('ProcessWagerTransactionUseCase', () => {
  test('processes a valid BET', async () => {
    const { wallet, repository, useCase } = setup();

    const result = await useCase.execute(request(wallet));

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('75.00');

    expect(wallet.version).toBe(2);

    expect(repository.outcomes[0].ledgerEntry).toBeDefined();

    expect(repository.outcomes[0].outboxMessages).toHaveLength(2);
  });

  test('processes a valid WIN', async () => {
    const { wallet, useCase } = setup();

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Win,
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('125.00');
  });

  test('processes LOSS without changing balance or version', async () => {
    const { wallet, repository, useCase } = setup();

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Loss,

        money: {
          amount: '0.00',

          currency: 'BRL',
        },
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('100.00');

    expect(wallet.version).toBe(1);

    expect(repository.outcomes[0].ledgerEntry).toBeUndefined();

    expect(repository.outcomes[0].outboxMessages).toHaveLength(1);
  });

  test('rejects BET when funds are insufficient', async () => {
    const { wallet, repository, useCase } = setup('10.00');

    const result = await useCase.execute(request(wallet));

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.InsufficientFunds);

    expect(wallet.balance.toString()).toBe('10.00');

    expect(wallet.version).toBe(1);

    expect(repository.outcomes[0].ledgerEntry).toBeUndefined();
  });

  test('rejects transactions for missing wallets', async () => {
    const { wallet, useCase } = setup();

    const result = await useCase.execute(
      request(wallet, {
        walletId: randomUUID(),
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.WalletNotFound);

    expect(result.balance).toBeUndefined();
  });

  test('rejects transactions for a different player', async () => {
    const { wallet, useCase } = setup();

    const result = await useCase.execute(
      request(wallet, {
        playerId: randomUUID(),
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.WalletPlayerMismatch);
  });

  test('replays the original result without another debit', async () => {
    const { wallet, repository, useCase } = setup();

    const input = request(wallet);

    const first = await useCase.execute(input);

    const replay = await useCase.execute(input);

    expect(replay.transactionId).toBe(first.transactionId);

    expect(replay.idempotentReplay).toBe(true);

    expect(wallet.balance.toString()).toBe('75.00');

    expect(repository.outcomes).toHaveLength(1);
  });

  test('replays the original balance after later transactions', async () => {
    const { wallet, useCase } = setup();

    const input = request(wallet);

    await useCase.execute(input);

    await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Win,

        money: {
          amount: '50.00',

          currency: 'BRL',
        },
      }),
    );

    const replay = await useCase.execute(input);

    expect(replay.balance?.amount).toBe('75.00');

    expect(wallet.balance.toString()).toBe('125.00');
  });

  test('rejects the same key with a different payload', async () => {
    const { wallet, useCase } = setup();

    const input = request(wallet);

    await useCase.execute(input);

    const [result] = await Promise.allSettled([
      useCase.execute({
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

    expect(wallet.balance.toString()).toBe('75.00');
  });

  test('rejects the same external identifier with a different key', async () => {
    const { wallet, useCase } = setup();

    const input = request(wallet);

    await useCase.execute(input);

    const [result] = await Promise.allSettled([
      useCase.execute({
        ...input,

        idempotencyKey: randomUUID(),
      }),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected external transaction conflict');
    }

    expect(result.reason).toBeInstanceOf(ExternalTransactionConflictError);
  });

  test('processes a valid REFUND', async () => {
    const { wallet, useCase } = setup();

    const bet = request(wallet);

    await useCase.execute(bet);

    const refund = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: bet.externalTransactionId,
      }),
    );

    expect(refund.status).toBe(WagerTransactionStatus.Processed);

    expect(refund.balance?.amount).toBe('100.00');
  });

  test('rejects a repeated reversal', async () => {
    const { wallet, useCase } = setup();

    const bet = request(wallet);

    await useCase.execute(bet);

    const reference = bet.externalTransactionId;

    await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: reference,
      }),
    );

    const second = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: reference,
      }),
    );

    expect(second.status).toBe(WagerTransactionStatus.Rejected);

    expect(second.failureCode).toBe(FailureCode.ReferenceAlreadyReversed);

    expect(wallet.balance.toString()).toBe('100.00');
  });

  test('processes ROLLBACK of BET as a credit', async () => {
    const { wallet, useCase } = setup();

    const bet = request(wallet);

    await useCase.execute(bet);

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Rollback,

        referenceExternalTransactionId: bet.externalTransactionId,
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('100.00');
  });

  test('processes ROLLBACK of WIN as a debit', async () => {
    const { wallet, useCase } = setup();

    const win = request(wallet, {
      kind: WagerTransactionKind.Win,
    });

    await useCase.execute(win);

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Rollback,

        referenceExternalTransactionId: win.externalTransactionId,
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('100.00');
  });

  test('rejects ROLLBACK when the balance is insufficient', async () => {
    const { wallet, useCase } = setup('0.00');

    const win = request(wallet, {
      kind: WagerTransactionKind.Win,
    });

    await useCase.execute(win);

    await useCase.execute(request(wallet));

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Rollback,

        referenceExternalTransactionId: win.externalTransactionId,
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.RollbackInsufficientFunds);

    expect(wallet.balance.toString()).toBe('0.00');
  });

  test('persists a pending reference without changing balance', async () => {
    const { wallet, repository, useCase } = setup();

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: 'missing-bet',
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.PendingReference);

    expect(wallet.balance.toString()).toBe('100.00');

    expect(repository.outcomes[0].nextAttemptAt).toBeInstanceOf(Date);

    expect(repository.outcomes[0].ledgerEntry).toBeUndefined();

    expect(repository.outcomes[0].outboxMessages).toHaveLength(1);
  });

  test('rejects partial refunds', async () => {
    const { wallet, useCase } = setup();

    const bet = request(wallet);

    await useCase.execute(bet);

    const result = await useCase.execute(
      request(wallet, {
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: bet.externalTransactionId,

        money: {
          amount: '10.00',

          currency: 'BRL',
        },
      }),
    );

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.ReferenceAmountMismatch);

    expect(wallet.balance.toString()).toBe('75.00');
  });
});

describe('GetWagerTransactionUseCase', () => {
  test('retrieves a transaction by internal ID', async () => {
    const { wallet, repository, useCase } = setup();

    const result = await useCase.execute(request(wallet));

    const found = await new GetWagerTransactionUseCase(repository).byId(
      result.transactionId,
    );

    expect(found.transactionId).toBe(result.transactionId);

    expect(found.balance?.amount).toBe('75.00');
  });

  test('retrieves a transaction by provider and external ID', async () => {
    const { wallet, repository, useCase } = setup();

    const input = request(wallet);

    const result = await useCase.execute(input);

    const found = await new GetWagerTransactionUseCase(repository).byExternalId(
      input.providerId,

      input.externalTransactionId,
    );

    expect(found.transactionId).toBe(result.transactionId);
  });

  test('rejects queries for missing transactions', async () => {
    const { repository } = setup();

    const [result] = await Promise.allSettled([
      new GetWagerTransactionUseCase(repository).byId(randomUUID()),
    ]);

    if (result.status !== 'rejected') {
      throw new Error('Expected transaction not found');
    }

    expect(result.reason).toBeInstanceOf(WagerTransactionNotFoundError);
  });
});
