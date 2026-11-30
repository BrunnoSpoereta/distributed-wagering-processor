import { Inject, Injectable } from '@nestjs/common';

import {
  EntityManager,
  LockMode,
  MikroORM,
  UniqueConstraintViolationException,
} from '@mikro-orm/core';

import type {
  StoredWagerTransaction,
  WagerTransactionOutcome,
  WagerTransactionRepositoryPort,
  WagerTransactionSession,
} from '../../../application/ports/wager-transaction.repository.port';

import type { WagerTransactionResponseDto } from '../../../application/dto/wager-transaction.dto';

import { WagerTransactionKind } from '../../../domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../../domain/enums/wager-transaction-status.enum';

import { WalletEntity } from '../entities/wallet.entity';

import { WagerTransactionEntity } from '../entities/wager-transaction.entity';

import { WalletMapper } from '../mappers/wallet.mapper';

import { WagerTransactionMapper } from '../mappers/wager-transaction.mapper';

import { WalletLedgerMapper } from '../mappers/wallet-ledger.mapper';

import { OutboxMessageMapper } from '../mappers/outbox-message.mapper';

@Injectable()
export class WagerTransactionRepository implements WagerTransactionRepositoryPort {
  constructor(
    @Inject(MikroORM)
    private readonly orm: MikroORM,
  ) {}

  async run<T>(
    walletId: string,
    operation: (session: WagerTransactionSession) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.executeTransaction(walletId, operation);
    } catch (error: unknown) {
      if (!this.isIdentityConflict(error)) {
        throw error;
      }

      // A primeira transação já sofreu rollback.
      // Reexecutamos em um novo contexto para
      // consultar a identidade que venceu a disputa.

      return this.executeTransaction(walletId, operation);
    }
  }

  private async executeTransaction<T>(
    walletId: string,
    operation: (session: WagerTransactionSession) => Promise<T>,
  ): Promise<T> {
    return this.orm.em.fork().transactional(async (em) => {
      const walletEntity = await em.findOne(
        WalletEntity,
        {
          id: walletId,
        },
        {
          lockMode: LockMode.PESSIMISTIC_WRITE,
        },
      );

      const wallet = walletEntity ? WalletMapper.toDomain(walletEntity) : null;

      const session: WagerTransactionSession = {
        wallet,

        findByIdempotencyKey: (key) => this.findByKeyUsingManager(em, key),

        findByExternalId: (providerId, externalTransactionId) =>
          this.findByExternalUsingManager(
            em,
            providerId,
            externalTransactionId,
          ),

        hasProcessedReversal: async (referenceTransactionId) => {
          const count = await em.count(WagerTransactionEntity, {
            referenceTransactionId,

            status: WagerTransactionStatus.Processed,

            kind: {
              $in: [WagerTransactionKind.Refund, WagerTransactionKind.Rollback],
            },
          });

          return count > 0;
        },

        saveOutcome: (outcome) =>
          this.persistOutcome(em, walletId, walletEntity, outcome),
      };

      return operation(session);
    });
  }

  private async persistOutcome(
    em: EntityManager,
    lockedWalletId: string,
    walletEntity: WalletEntity | null,
    outcome: WagerTransactionOutcome,
  ): Promise<void> {
    const transaction = outcome.transaction;

    if (transaction.walletId !== lockedWalletId) {
      throw new Error('Transaction does not belong to the locked wallet');
    }

    if (outcome.wallet || outcome.ledgerEntry) {
      if (!walletEntity || !outcome.wallet || !outcome.ledgerEntry) {
        throw new Error('Wallet and ledger must be persisted together');
      }

      if (
        outcome.wallet.id !== lockedWalletId ||
        outcome.ledgerEntry.walletId !== lockedWalletId ||
        outcome.ledgerEntry.transactionId !== transaction.id
      ) {
        throw new Error('Invalid wallet or ledger ownership');
      }

      walletEntity.balance = outcome.wallet.balance.toString();

      walletEntity.version = outcome.wallet.version;

      walletEntity.updatedAt = outcome.wallet.updatedAt;

      await em.flush();
    }

    const existing = await em.findOne(WagerTransactionEntity, {
      id: transaction.id,
    });

    let transactionEntity: WagerTransactionEntity;

    if (existing) {
      transactionEntity = existing;

      transactionEntity.status = transaction.status;

      transactionEntity.referenceTransactionId =
        transaction.referenceTransactionId;

      transactionEntity.failureCode = transaction.failureCode;

      transactionEntity.processedAt = transaction.processedAt;
    } else {
      transactionEntity = WagerTransactionMapper.toPersistence(transaction);
    }

    transactionEntity.result = {
      ...outcome.result,
      idempotentReplay: false,
    };

    transactionEntity.referenceAttempts =
      outcome.referenceAttempts ?? existing?.referenceAttempts ?? 0;

    transactionEntity.nextAttemptAt = outcome.nextAttemptAt;

    await em.persistAndFlush(transactionEntity);

    if (outcome.ledgerEntry && outcome.wallet) {
      const ledgerEntity = WalletLedgerMapper.toPersistence(
        outcome.ledgerEntry,
        outcome.wallet.version,
      );

      await em.persistAndFlush(ledgerEntity);
    }

    if (outcome.outboxMessages.length > 0) {
      const events = outcome.outboxMessages.map((message) =>
        OutboxMessageMapper.toPersistence(message),
      );

      await em.persistAndFlush(events);
    }
  }

  async findById(
    transactionId: string,
  ): Promise<StoredWagerTransaction | null> {
    const em = this.orm.em.fork();

    const entity = await em.findOne(WagerTransactionEntity, {
      id: transactionId,
    });

    return entity ? this.toStoredTransaction(entity) : null;
  }

  async findByExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<StoredWagerTransaction | null> {
    const em = this.orm.em.fork();

    return this.findByExternalUsingManager(
      em,
      providerId,
      externalTransactionId,
    );
  }

  private async findByKeyUsingManager(
    em: EntityManager,
    key: string,
  ): Promise<StoredWagerTransaction | null> {
    const entity = await em.findOne(WagerTransactionEntity, {
      idempotencyKey: key,
    });

    return entity ? this.toStoredTransaction(entity) : null;
  }

  private async findByExternalUsingManager(
    em: EntityManager,
    providerId: string,
    externalTransactionId: string,
  ): Promise<StoredWagerTransaction | null> {
    const entity = await em.findOne(WagerTransactionEntity, {
      providerId,
      externalTransactionId,
    });

    return entity ? this.toStoredTransaction(entity) : null;
  }

  private toStoredTransaction(
    entity: WagerTransactionEntity,
  ): StoredWagerTransaction {
    const result = entity.result
      ? (structuredClone(
          entity.result,
        ) as unknown as WagerTransactionResponseDto)
      : undefined;

    return {
      transaction: WagerTransactionMapper.toDomain(entity),

      result,

      referenceAttempts: entity.referenceAttempts,

      nextAttemptAt: entity.nextAttemptAt ?? undefined,
    };
  }

  private isIdentityConflict(error: unknown): boolean {
    if (!(error instanceof UniqueConstraintViolationException)) {
      return false;
    }

    return (
      error.message.includes('uq_transaction_idempotency') ||
      error.message.includes('uq_transaction_provider_external')
    );
  }
}
