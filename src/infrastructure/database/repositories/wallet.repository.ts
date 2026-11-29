import { Inject, Injectable } from '@nestjs/common';
import { MikroORM, UniqueConstraintViolationException } from '@mikro-orm/core';
import type {
  PersistedLedgerEntry,
  WalletOpening,
  WalletRepositoryPort,
} from '../../../application/ports/wallet.repository.port';
import type { Wallet } from '../../../domain/entities/wallet';
import { WalletAlreadyExistsError } from '../../../domain/errors/domain.error';
import { WalletEntity } from '../entities/wallet.entity';
import { WalletLedgerEntryEntity } from '../entities/wallet-ledger-entry.entity';
import { WalletMapper } from '../mappers/wallet.mapper';
import { WalletLedgerMapper } from '../mappers/wallet-ledger.mapper';
import { WagerTransactionMapper } from '../mappers/wager-transaction.mapper';
import { OutboxMessageMapper } from '../mappers/outbox-message.mapper';

@Injectable()
export class WalletRepository implements WalletRepositoryPort {
  constructor(
    @Inject(MikroORM)
    private readonly orm: MikroORM,
  ) {}

  async saveOpening(opening: WalletOpening): Promise<void> {
    try {
      await this.orm.em.fork().transactional(async (em) => {
        const walletEntity = WalletMapper.toPersistence(opening.wallet);

        await em.persistAndFlush(walletEntity);

        if (opening.transaction) {
          const transactionEntity = WagerTransactionMapper.toPersistence(
            opening.transaction,
          );

          transactionEntity.result = {
            transactionId: opening.transaction.id,
            status: opening.transaction.status,
            balance: opening.wallet.balance.toJSON(),
            idempotentReplay: false,
          };

          await em.persistAndFlush(transactionEntity);
        }

        if (opening.ledgerEntry) {
          const ledgerEntity = WalletLedgerMapper.toPersistence(
            opening.ledgerEntry,
            opening.wallet.version,
          );

          await em.persistAndFlush(ledgerEntity);
        }

        if (opening.outboxMessages.length > 0) {
          const messages = opening.outboxMessages.map((message) =>
            OutboxMessageMapper.toPersistence(message),
          );

          await em.persistAndFlush(messages);
        }
      });
    } catch (error: unknown) {
      if (
        error instanceof UniqueConstraintViolationException &&
        error.message.includes('uq_wallet_player_currency')
      ) {
        throw new WalletAlreadyExistsError();
      }

      throw error;
    }
  }

  async findById(walletId: string): Promise<Wallet | null> {
    const em = this.orm.em.fork();

    const entity = await em.findOne(WalletEntity, {
      id: walletId,
    });

    return entity ? WalletMapper.toDomain(entity) : null;
  }

  async findLedger(
    walletId: string,
    afterVersion: number | undefined,
    limit: number,
  ): Promise<PersistedLedgerEntry[]> {
    const em = this.orm.em.fork();

    const entities = await em.find(
      WalletLedgerEntryEntity,
      {
        walletId,
        ...(afterVersion !== undefined
          ? {
              walletVersion: {
                $gt: afterVersion,
              },
            }
          : {}),
      },
      {
        orderBy: {
          walletVersion: 'ASC',
        },
        limit,
      },
    );

    return entities.map((entity) => ({
      entry: WalletLedgerMapper.toDomain(entity),
      walletVersion: entity.walletVersion,
    }));
  }
}
