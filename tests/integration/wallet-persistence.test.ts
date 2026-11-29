import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { MikroORM } from '@mikro-orm/postgresql';

import mikroOrmConfig from '../../src/infrastructure/database/mikro-orm.config';

import { WalletRepository } from '../../src/infrastructure/database/repositories/wallet.repository';

import { CreateWalletUseCase } from '../../src/application/use-cases/create-wallet.use-case';
import { GetWalletUseCase } from '../../src/application/use-cases/get-wallet.use-case';
import { GetWalletLedgerUseCase } from '../../src/application/use-cases/get-wallet-ledger.use-case';

import type { WalletRepositoryPort } from '../../src/application/ports/wallet.repository.port';

import { WalletEntity } from '../../src/infrastructure/database/entities/wallet.entity';
import { WagerTransactionEntity } from '../../src/infrastructure/database/entities/wager-transaction.entity';
import { WalletLedgerEntryEntity } from '../../src/infrastructure/database/entities/wallet-ledger-entry.entity';
import { OutboxMessageEntity } from '../../src/infrastructure/database/entities/outbox-message.entity';

import { WalletAlreadyExistsError } from '../../src/domain/errors/domain.error';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';
import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';
import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';

let orm: MikroORM;
let repository: WalletRepository;

beforeAll(async () => {
  orm = await MikroORM.init(mikroOrmConfig);
  repository = new WalletRepository(orm);
});

afterAll(async () => {
  if (orm) {
    await orm.close(true);
  }
});

function request(amount = '1000.00', playerId = randomUUID()) {
  return {
    playerId,
    initialBalance: {
      amount,
      currency: 'BRL',
    },
  };
}

describe('Wallet persistence', () => {
  test('persists wallet, opening, ledger and outbox atomically', async () => {
    const result = await new CreateWalletUseCase(repository).execute(request());

    const em = orm.em.fork();

    const wallet = await em.findOneOrFail(WalletEntity, {
      id: result.id,
    });

    const transaction = await em.findOneOrFail(WagerTransactionEntity, {
      walletId: result.id,
    });

    const ledger = await em.findOneOrFail(WalletLedgerEntryEntity, {
      walletId: result.id,
    });

    const events = await em.find(OutboxMessageEntity, {
      aggregateId: {
        $in: [result.id, transaction.id],
      },
    });

    expect(wallet.balance).toBe('1000.00');

    expect(wallet.version).toBe(1);

    expect(transaction.kind).toBe(WagerTransactionKind.Opening);

    expect(transaction.status).toBe(WagerTransactionStatus.Processed);

    expect(ledger.direction).toBe(LedgerDirection.Credit);

    expect(ledger.amount).toBe('1000.00');

    expect(ledger.balanceBefore).toBe('0.00');

    expect(ledger.balanceAfter).toBe(wallet.balance);

    expect(events).toHaveLength(2);
  });

  test('persists zero balance wallets without financial entries', async () => {
    const result = await new CreateWalletUseCase(repository).execute(
      request('0.00'),
    );

    const em = orm.em.fork();

    expect(
      await em.count(WagerTransactionEntity, {
        walletId: result.id,
      }),
    ).toBe(0);

    expect(
      await em.count(WalletLedgerEntryEntity, {
        walletId: result.id,
      }),
    ).toBe(0);

    expect(
      await em.count(OutboxMessageEntity, {
        aggregateId: result.id,
      }),
    ).toBe(0);

    expect(result.balance.amount).toBe('0.00');

    expect(result.version).toBe(1);
  });

  test('rejects duplicate player and currency wallets', async () => {
    const useCase = new CreateWalletUseCase(repository);

    const input = request();

    await useCase.execute(input);

    const [result] = await Promise.allSettled([useCase.execute(input)]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected duplicate wallet opening to be rejected');
    }

    expect(result.reason).toBeInstanceOf(WalletAlreadyExistsError);

    const em = orm.em.fork();

    expect(
      await em.count(WalletEntity, {
        playerId: input.playerId,
        currency: 'BRL',
      }),
    ).toBe(1);
  });

  test('retrieves persisted wallets and their ledger', async () => {
    const created = await new CreateWalletUseCase(repository).execute(
      request('250.50'),
    );

    const found = await new GetWalletUseCase(repository).execute(created.id);

    const ledger = await new GetWalletLedgerUseCase(repository).execute(
      created.id,
    );

    expect(found).toEqual(created);

    expect(ledger.items).toHaveLength(1);

    expect(ledger.items[0].balanceAfter.amount).toBe(found.balance.amount);
  });

  test('rolls back every insert when a ledger entry is missing', async () => {
    let attemptedWalletId = '';

    let attemptedTransactionId = '';

    const brokenRepository: WalletRepositoryPort = {
      saveOpening: (opening) => {
        attemptedWalletId = opening.wallet.id;

        attemptedTransactionId = opening.transaction?.id ?? '';

        return repository.saveOpening({
          ...opening,
          ledgerEntry: undefined,
        });
      },

      findById: (walletId) => repository.findById(walletId),

      findLedger: (walletId, version, limit) =>
        repository.findLedger(walletId, version, limit),
    };

    const [result] = await Promise.allSettled([
      new CreateWalletUseCase(brokenRepository).execute(request()),
    ]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected inconsistent wallet opening to be rejected');
    }

    expect(result.reason).toBeInstanceOf(Error);

    expect(attemptedWalletId).not.toBe('');

    expect(attemptedTransactionId).not.toBe('');

    const em = orm.em.fork();

    expect(
      await em.count(WalletEntity, {
        id: attemptedWalletId,
      }),
    ).toBe(0);

    expect(
      await em.count(WagerTransactionEntity, {
        walletId: attemptedWalletId,
      }),
    ).toBe(0);

    expect(
      await em.count(WalletLedgerEntryEntity, {
        walletId: attemptedWalletId,
      }),
    ).toBe(0);

    expect(
      await em.count(OutboxMessageEntity, {
        aggregateId: {
          $in: [attemptedWalletId, attemptedTransactionId],
        },
      }),
    ).toBe(0);
  });

  test('allows only one concurrent wallet opening per player and currency', async () => {
    const input = request();

    const useCase = new CreateWalletUseCase(repository);

    const results = await Promise.allSettled([
      useCase.execute(input),
      useCase.execute(input),
      useCase.execute(input),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');

    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);

    expect(rejected).toHaveLength(2);

    for (const result of rejected) {
      expect(result.reason).toBeInstanceOf(WalletAlreadyExistsError);
    }

    const em = orm.em.fork();

    expect(
      await em.count(WalletEntity, {
        playerId: input.playerId,
        currency: 'BRL',
      }),
    ).toBe(1);
  });
});
