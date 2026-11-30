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

import type { WalletResponseDto } from '../../src/application/dto/wallet.dto';

import { WagerTransaction } from '../../src/domain/entities/wager-transaction';

import { Money } from '../../src/domain/value-objects/money';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

import { OutboxMessage } from '../../src/domain/entities/outbox-message';

import { WagerTransactionProcessed } from '../../src/domain/events/wager-transaction-processed';

import { WagerTransactionRejected } from '../../src/domain/events/wager-transaction-rejected';

import { WalletBalanceChanged } from '../../src/domain/events/wallet-balance-changed';

import { CanonicalHashService } from '../../src/application/services/canonical-hash.service';

let orm: MikroORM;

let walletRepository: WalletRepository;

let wagerRepository: WagerTransactionRepository;

beforeAll(async () => {
  orm = await MikroORM.init(mikroOrmConfig);

  walletRepository = new WalletRepository(orm);

  wagerRepository = new WagerTransactionRepository(orm);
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

function createBet(
  walletId: string,
  playerId: string,
  amount: string,
): WagerTransaction {
  const id = randomUUID();

  const request = {
    providerId: 'provider-test',

    externalTransactionId: id,

    walletId,

    playerId,

    roundId: 'round-test',

    gameId: 'game-test',

    kind: WagerTransactionKind.Bet,

    money: {
      amount,
      currency: 'BRL',
    },
  };

  return WagerTransaction.create({
    ...request,

    id,

    idempotencyKey: `provider-test:${id}`,

    payloadHash: CanonicalHashService.hash(request),

    money: Money.from(request.money),

    createdAt: new Date(),
  });
}

function processBet(
  transaction: WagerTransaction,
): Promise<WagerTransactionStatus> {
  return wagerRepository.run(
    transaction.walletId,

    async (session) => {
      const wallet = session.wallet;

      const context = {
        correlationId: randomUUID(),
      };

      if (!wallet) {
        transaction.reject(FailureCode.WalletNotFound);

        await session.saveOutcome({
          transaction,

          result: {
            transactionId: transaction.id,

            status: transaction.status,

            failureCode: transaction.failureCode,

            idempotentReplay: false,
          },

          outboxMessages: [
            OutboxMessage.enqueue(
              WagerTransactionRejected.from(transaction, context),
            ),
          ],
        });

        return transaction.status;
      }

      if (wallet.balance.isLessThan(transaction.money)) {
        transaction.reject(FailureCode.InsufficientFunds);

        await session.saveOutcome({
          transaction,

          result: {
            transactionId: transaction.id,

            status: transaction.status,

            balance: wallet.balance.toJSON(),

            failureCode: transaction.failureCode,

            idempotentReplay: false,
          },

          outboxMessages: [
            OutboxMessage.enqueue(
              WagerTransactionRejected.from(transaction, context),
            ),
          ],
        });

        return transaction.status;
      }

      const now = new Date();

      const ledgerEntry = wallet.debit({
        ledgerEntryId: randomUUID(),

        transactionId: transaction.id,

        money: transaction.money,

        occurredAt: now,
      });

      transaction.markProcessed(undefined, now);

      await session.saveOutcome({
        transaction,

        wallet,

        ledgerEntry,

        result: {
          transactionId: transaction.id,

          status: transaction.status,

          balance: wallet.balance.toJSON(),

          idempotentReplay: false,
        },

        outboxMessages: [
          OutboxMessage.enqueue(
            WagerTransactionProcessed.from(
              transaction,
              wallet.balance,
              context,
            ),
          ),

          OutboxMessage.enqueue(
            WalletBalanceChanged.from(wallet, ledgerEntry, context),
          ),
        ],
      });

      return transaction.status;
    },
  );
}

describe('Wager transaction repository', () => {
  test('retrieves transactions by their internal and external identifiers', async () => {
    const wallet = await createWallet();

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    const transactionId = ledger.items[0].transactionId;

    const stored = await wagerRepository.findById(transactionId);

    expect(stored).not.toBeNull();

    expect(stored?.transaction.kind).toBe(WagerTransactionKind.Opening);

    expect(stored?.result?.balance?.amount).toBe('100.00');

    const external = await wagerRepository.findByExternalId(
      '__internal__',
      transactionId,
    );

    expect(external?.transaction.id).toBe(transactionId);

    const byKey = await wagerRepository.run(
      wallet.id,

      (session) => session.findByIdempotencyKey(`opening:${transactionId}`),
    );

    expect(byKey?.transaction.id).toBe(transactionId);
  });

  test('persists rejected transactions for missing wallets', async () => {
    const transaction = createBet(randomUUID(), randomUUID(), '25.00');

    const status = await processBet(transaction);

    expect(status).toBe(WagerTransactionStatus.Rejected);

    const stored = await wagerRepository.findById(transaction.id);

    expect(stored?.transaction.status).toBe(WagerTransactionStatus.Rejected);

    expect(stored?.transaction.failureCode).toBe(FailureCode.WalletNotFound);
  });

  test('serializes concurrent bets against the same wallet', async () => {
    const wallet = await createWallet('100.00');

    const first = createBet(wallet.id, wallet.playerId, '80.00');

    const second = createBet(wallet.id, wallet.playerId, '80.00');

    const results = await Promise.all([processBet(first), processBet(second)]);

    expect(
      results.filter((status) => status === WagerTransactionStatus.Processed),
    ).toHaveLength(1);

    expect(
      results.filter((status) => status === WagerTransactionStatus.Rejected),
    ).toHaveLength(1);

    const updated = await new GetWalletUseCase(walletRepository).execute(
      wallet.id,
    );

    expect(updated.balance.amount).toBe('20.00');

    expect(updated.version).toBe(2);

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      wallet.id,
    );

    const debits = ledger.items.filter(
      (entry) => entry.direction === LedgerDirection.Debit,
    );

    expect(debits).toHaveLength(1);

    expect(debits[0].money.amount).toBe('80.00');

    const rejectedTransaction =
      first.status === WagerTransactionStatus.Rejected ? first : second;

    const stored = await wagerRepository.findById(rejectedTransaction.id);

    expect(stored?.transaction.failureCode).toBe(FailureCode.InsufficientFunds);
  });

  test('rolls back financial changes when the transaction callback fails', async () => {
    const created = await createWallet('100.00');

    const transaction = createBet(created.id, created.playerId, '25.00');

    const [result] = await Promise.allSettled([
      wagerRepository.run(
        created.id,

        async (session) => {
          const wallet = session.wallet;

          if (!wallet) {
            throw new Error('Expected wallet to exist');
          }

          const now = new Date();

          const entry = wallet.debit({
            ledgerEntryId: randomUUID(),

            transactionId: transaction.id,

            money: transaction.money,

            occurredAt: now,
          });

          transaction.markProcessed(undefined, now);

          const context = {
            correlationId: randomUUID(),
          };

          await session.saveOutcome({
            transaction,

            wallet,

            ledgerEntry: entry,

            result: {
              transactionId: transaction.id,

              status: transaction.status,

              balance: wallet.balance.toJSON(),

              idempotentReplay: false,
            },

            outboxMessages: [
              OutboxMessage.enqueue(
                WagerTransactionProcessed.from(
                  transaction,
                  wallet.balance,
                  context,
                ),
              ),

              OutboxMessage.enqueue(
                WalletBalanceChanged.from(wallet, entry, context),
              ),
            ],
          });

          throw new Error('Simulated failure before commit');
        },
      ),
    ]);

    expect(result.status).toBe('rejected');

    if (result.status !== 'rejected') {
      throw new Error('Expected transaction rollback');
    }

    expect(result.reason).toBeInstanceOf(Error);

    if (result.reason instanceof Error) {
      expect(result.reason.message).toBe('Simulated failure before commit');
    }

    const wallet = await new GetWalletUseCase(walletRepository).execute(
      created.id,
    );

    expect(wallet.balance.amount).toBe('100.00');

    expect(wallet.version).toBe(1);

    const stored = await wagerRepository.findById(transaction.id);

    expect(stored).toBeNull();

    const ledger = await new GetWalletLedgerUseCase(walletRepository).execute(
      created.id,
    );

    expect(ledger.items).toHaveLength(1);

    expect(ledger.items[0].direction).toBe(LedgerDirection.Credit);
  });
});
