import type {
  StoredWagerTransaction,
  WagerTransactionRepositoryPort,
} from '../ports/wager-transaction.repository.port';

import type { WagerTransactionDetailsDto } from '../dto/wager-transaction.dto';

import { WagerTransactionNotFoundError } from '../../domain/errors/domain.error';

export class GetWagerTransactionUseCase {
  constructor(private readonly repository: WagerTransactionRepositoryPort) {}

  async byId(transactionId: string): Promise<WagerTransactionDetailsDto> {
    const stored = await this.repository.findById(transactionId);

    return this.toResponse(stored);
  }

  async byExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransactionDetailsDto> {
    const stored = await this.repository.findByExternalId(
      providerId,
      externalTransactionId,
    );

    return this.toResponse(stored);
  }

  private toResponse(
    stored: StoredWagerTransaction | null,
  ): WagerTransactionDetailsDto {
    if (!stored) {
      throw new WagerTransactionNotFoundError();
    }

    const transaction = stored.transaction;

    return {
      transactionId: transaction.id,

      providerId: transaction.providerId,

      externalTransactionId: transaction.externalTransactionId,

      playerId: transaction.playerId,

      walletId: transaction.walletId,

      roundId: transaction.roundId,

      gameId: transaction.gameId,

      kind: transaction.kind,

      status: transaction.status,

      money: transaction.money.toJSON(),

      balance: stored.result?.balance,

      failureCode: transaction.failureCode,

      referenceExternalTransactionId:
        transaction.referenceExternalTransactionId,

      referenceTransactionId: transaction.referenceTransactionId,

      createdAt: transaction.createdAt.toISOString(),

      processedAt: transaction.processedAt?.toISOString(),

      idempotentReplay: false,
    };
  }
}
