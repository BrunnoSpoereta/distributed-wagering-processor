import { lockConflicts } from '../../observability/metrics';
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

import type {
  InboxProcessingContext,
  WagerTransactionResponseDto,
} from '../../../application/dto/wager-transaction.dto';

import { InboxPayloadConflictError } from '../../../application/errors/messaging.error';

import { InboxMessage } from '../../../domain/entities/inbox-message';

import { WagerTransactionKind } from '../../../domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../../domain/enums/wager-transaction-status.enum';

import { WalletEntity } from '../entities/wallet.entity';

import { WagerTransactionEntity } from '../entities/wager-transaction.entity';

import { InboxMessageEntity } from '../entities/inbox-message.entity';

import { WalletMapper } from '../mappers/wallet.mapper';

import { WagerTransactionMapper } from '../mappers/wager-transaction.mapper';

import { WalletLedgerMapper } from '../mappers/wallet-ledger.mapper';

import { OutboxMessageMapper } from '../mappers/outbox-message.mapper';

import { InboxMessageMapper } from '../mappers/inbox-message.mapper';

interface PreparedInbox {
  entity: InboxMessageEntity;

  message: InboxMessage;

  duplicate: boolean;
}

@Injectable()
export class WagerTransactionRepository implements WagerTransactionRepositoryPort {
  constructor(
    @Inject(MikroORM)
    private readonly orm: MikroORM,
  ) {}

  async run<T>(
    walletId: string,

    operation: (session: WagerTransactionSession) => Promise<T>,

    inbox?: InboxProcessingContext,
  ): Promise<T> {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.executeTransaction(walletId, operation, inbox);
      } catch (error: unknown) {
        if (this.isLockConflict(error)) lockConflicts.inc();
        if (!this.isIdentityConflict(error) || attempt === maxAttempts) {
          throw error;
        }
      }
    }

    throw new Error('Transaction retry limit exceeded');
  }

  private async executeTransaction<T>(
    walletId: string,

    operation: (session: WagerTransactionSession) => Promise<T>,

    inboxContext?: InboxProcessingContext,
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

      const inbox = inboxContext
        ? await this.prepareInbox(em, inboxContext)
        : undefined;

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

        saveOutcome: (outcome) => {
          if (inbox?.duplicate) {
            throw new Error(
              'A processed inbox message cannot create new financial effects',
            );
          }

          return this.persistOutcome(em, walletId, walletEntity, outcome);
        },
      };

      const result = await operation(session);

      if (inbox && !inbox.duplicate) {
        inbox.message.markProcessed(new Date());

        inbox.entity.processedAt = inbox.message.processedAt;

        await em.flush();
      }

      return result;
    });
  }

  private async prepareInbox(
    em: EntityManager,

    context: InboxProcessingContext,
  ): Promise<PreparedInbox> {
    const existing = await em.findOne(
      InboxMessageEntity,
      {
        consumerName: context.consumerName,

        messageId: context.messageId,
      },
      {
        lockMode: LockMode.PESSIMISTIC_WRITE,
      },
    );

    if (existing) {
      const message = InboxMessageMapper.toDomain(existing);

      if (!message.matchesPayload(context.payloadHash)) {
        throw new InboxPayloadConflictError();
      }

      return {
        entity: existing,

        message,

        duplicate: message.isProcessed(),
      };
    }

    const message = InboxMessage.receive({
      messageId: context.messageId,

      consumerName: context.consumerName,

      payloadHash: context.payloadHash,

      receivedAt: new Date(),
    });

    const entity = InboxMessageMapper.toPersistence(message);

    await em.persistAndFlush(entity);

    return {
      entity,

      message,

      duplicate: false,
    };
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

    transactionEntity.nextAttemptAt = outcome.nextAttemptAt ?? null;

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

  private isLockConflict(error: unknown): boolean {
    const seen = new Set<object>();
    while (typeof error === 'object' && error !== null && !seen.has(error)) {
      seen.add(error);
      const value = error as {
        code?: unknown;
        sqlState?: unknown;
        cause?: unknown;
      };
      if (
        [value.code, value.sqlState].some(
          (code) =>
            typeof code === 'string' &&
            ['40001', '40P01', '55P03'].includes(code),
        )
      )
        return true;
      error = value.cause;
    }
    return false;
  }

  private isIdentityConflict(error: unknown): boolean {
    if (!(error instanceof UniqueConstraintViolationException)) {
      return false;
    }

    return (
      error.message.includes('uq_transaction_idempotency') ||
      error.message.includes('uq_transaction_provider_external') ||
      error.message.includes('pk_inbox_messages') ||
      error.message.includes('inbox_messages_pkey')
    );
  }
}
