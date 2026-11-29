import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import { CreateWalletUseCase } from '../../src/application/use-cases/create-wallet.use-case';
import { GetWalletUseCase } from '../../src/application/use-cases/get-wallet.use-case';
import { GetWalletLedgerUseCase } from '../../src/application/use-cases/get-wallet-ledger.use-case';

import type {
  WalletOpening,
  WalletRepositoryPort,
  PersistedLedgerEntry,
} from '../../src/application/ports/wallet.repository.port';

import type { Wallet } from '../../src/domain/entities/wallet';

import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';
import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';
import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import {
  InvalidMoneyError,
  InvalidPaginationError,
  WalletNotFoundError,
  WalletAlreadyExistsError,
} from '../../src/domain/errors/domain.error';

class FakeWalletRepository implements WalletRepositoryPort {
  readonly openings: WalletOpening[] = [];

  saveOpening(opening: WalletOpening): Promise<void> {
    const exists = this.openings.some(
      ({ wallet }) =>
        wallet.playerId === opening.wallet.playerId &&
        wallet.currency === opening.wallet.currency,
    );

    if (exists) {
      return Promise.reject(new WalletAlreadyExistsError());
    }

    this.openings.push(opening);

    return Promise.resolve();
  }

  findById(walletId: string): Promise<Wallet | null> {
    return Promise.resolve(
      this.openings.find(({ wallet }) => wallet.id === walletId)?.wallet ??
        null,
    );
  }

  findLedger(
    walletId: string,
    afterVersion: number | undefined,
    limit: number,
  ): Promise<PersistedLedgerEntry[]> {
    const entries = this.openings
      .filter(({ wallet }) => wallet.id === walletId)
      .flatMap(({ wallet, ledgerEntry }) =>
        ledgerEntry
          ? [
              {
                entry: ledgerEntry,
                walletVersion: wallet.version,
              },
            ]
          : [],
      )
      .filter(
        ({ walletVersion }) =>
          afterVersion === undefined || walletVersion > afterVersion,
      )
      .slice(0, limit);

    return Promise.resolve(entries);
  }
}

function input(amount = '1000.00', playerId = randomUUID()) {
  return {
    playerId,
    initialBalance: {
      amount,
      currency: 'BRL',
    },
  };
}

describe('CreateWalletUseCase', () => {
  test('creates a wallet with version 1', async () => {
    const repository = new FakeWalletRepository();

    const result = await new CreateWalletUseCase(repository).execute(input());

    expect(result.balance.amount).toBe('1000.00');
    expect(result.version).toBe(1);
    expect(repository.openings).toHaveLength(1);
  });

  test('creates an internal processed OPENING', async () => {
    const repository = new FakeWalletRepository();

    await new CreateWalletUseCase(repository).execute(input());

    const transaction = repository.openings[0].transaction;

    expect(transaction?.kind).toBe(WagerTransactionKind.Opening);

    expect(transaction?.status).toBe(WagerTransactionStatus.Processed);

    expect(transaction?.money.toString()).toBe('1000.00');
  });

  test('creates a balanced credit ledger entry', async () => {
    const repository = new FakeWalletRepository();

    await new CreateWalletUseCase(repository).execute(input());

    const entry = repository.openings[0].ledgerEntry;

    expect(entry?.direction).toBe(LedgerDirection.Credit);
    expect(entry?.balanceBefore.toString()).toBe('0.00');
    expect(entry?.balanceAfter.toString()).toBe('1000.00');
    expect(entry?.isBalanced()).toBe(true);
  });

  test('enqueues two integration events', async () => {
    const repository = new FakeWalletRepository();

    await new CreateWalletUseCase(repository).execute(input());

    const events = repository.openings[0].outboxMessages;

    expect(events).toHaveLength(2);

    expect(events.map((event) => event.eventType)).toEqual([
      'WagerTransactionProcessed',
      'WalletBalanceChanged',
    ]);
  });

  test('does not create financial entries for zero balance', async () => {
    const repository = new FakeWalletRepository();

    const wallet = await new CreateWalletUseCase(repository).execute(
      input('0.00'),
    );

    const opening = repository.openings[0];

    expect(wallet.version).toBe(1);
    expect(wallet.balance.amount).toBe('0.00');
    expect(opening.transaction).toBeUndefined();
    expect(opening.ledgerEntry).toBeUndefined();
    expect(opening.outboxMessages).toHaveLength(0);
  });

  test('rejects invalid monetary input before persistence', async () => {
    const repository = new FakeWalletRepository();

    const [result] = await Promise.allSettled([
      new CreateWalletUseCase(repository).execute(input('-100.00')),
    ]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected invalid monetary input to be rejected');
    }

    expect(result.reason).toBeInstanceOf(InvalidMoneyError);

    expect(repository.openings).toHaveLength(0);
  });

  test('propagates duplicate wallet conflicts', async () => {
    const repository = new FakeWalletRepository();

    const useCase = new CreateWalletUseCase(repository);

    const request = input();

    await useCase.execute(request);

    const [result] = await Promise.allSettled([useCase.execute(request)]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected duplicate wallet to be rejected');
    }

    expect(result.reason).toBeInstanceOf(WalletAlreadyExistsError);

    expect(repository.openings).toHaveLength(1);
  });
});

describe('GetWalletUseCase', () => {
  test('returns a previously created wallet', async () => {
    const repository = new FakeWalletRepository();

    const created = await new CreateWalletUseCase(repository).execute(input());

    const found = await new GetWalletUseCase(repository).execute(created.id);

    expect(found).toEqual(created);
  });

  test('rejects a missing wallet', async () => {
    const repository = new FakeWalletRepository();

    const [result] = await Promise.allSettled([
      new GetWalletUseCase(repository).execute(randomUUID()),
    ]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected missing wallet to be rejected');
    }

    expect(result.reason).toBeInstanceOf(WalletNotFoundError);
  });
});

describe('GetWalletLedgerUseCase', () => {
  test('returns the opening ledger entry', async () => {
    const repository = new FakeWalletRepository();

    const wallet = await new CreateWalletUseCase(repository).execute(input());

    const result = await new GetWalletLedgerUseCase(repository).execute(
      wallet.id,
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].money.amount).toBe('1000.00');
    expect(result.nextCursor).toBeNull();
  });

  test('rejects invalid pagination limits', async () => {
    const repository = new FakeWalletRepository();

    const [result] = await Promise.allSettled([
      new GetWalletLedgerUseCase(repository).execute(
        randomUUID(),
        undefined,
        0,
      ),
    ]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected invalid pagination limit to be rejected');
    }

    expect(result.reason).toBeInstanceOf(InvalidPaginationError);
  });

  test('rejects malformed cursors', async () => {
    const repository = new FakeWalletRepository();

    const [result] = await Promise.allSettled([
      new GetWalletLedgerUseCase(repository).execute(
        randomUUID(),
        'invalid-cursor',
      ),
    ]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected malformed cursor to be rejected');
    }

    expect(result.reason).toBeInstanceOf(InvalidPaginationError);
  });
});
