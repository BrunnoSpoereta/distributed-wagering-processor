import type { WalletRepositoryPort } from '../ports/wallet.repository.port';
import type { WalletLedgerResponseDto } from '../dto/wallet.dto';
import {
  InvalidPaginationError,
  WalletNotFoundError,
} from '../../domain/errors/domain.error';

export class GetWalletLedgerUseCase {
  constructor(private readonly repository: WalletRepositoryPort) {}

  async execute(
    walletId: string,
    cursor?: string,
    limit = 50,
  ): Promise<WalletLedgerResponseDto> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new InvalidPaginationError(
        'Limit must be an integer between 1 and 100',
      );
    }

    const afterVersion =
      cursor !== undefined ? this.decodeCursor(cursor, walletId) : undefined;

    const wallet = await this.repository.findById(walletId);

    if (!wallet) {
      throw new WalletNotFoundError();
    }

    const entries = await this.repository.findLedger(
      walletId,
      afterVersion,
      limit + 1,
    );

    const hasMore = entries.length > limit;
    const page = entries.slice(0, limit);
    const last = page[page.length - 1];

    return {
      items: page.map(({ entry, walletVersion }) => ({
        id: entry.id,
        walletId: entry.walletId,
        transactionId: entry.transactionId,
        direction: entry.direction,
        money: entry.money.toJSON(),
        balanceBefore: entry.balanceBefore.toJSON(),
        balanceAfter: entry.balanceAfter.toJSON(),
        walletVersion,
        createdAt: entry.createdAt.toISOString(),
      })),

      nextCursor:
        hasMore && last
          ? this.encodeCursor(walletId, last.walletVersion)
          : null,
    };
  }

  private encodeCursor(walletId: string, version: number): string {
    return Buffer.from(`${walletId}:${version}`, 'utf8').toString('base64url');
  }

  private decodeCursor(cursor: string, walletId: string): number {
    if (cursor.length > 128 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
      throw new InvalidPaginationError('Invalid cursor');
    }

    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');

    const parts = decoded.split(':');

    if (
      parts.length !== 2 ||
      parts[0] !== walletId ||
      !/^[1-9]\d*$/.test(parts[1])
    ) {
      throw new InvalidPaginationError('Invalid cursor');
    }

    const version = Number(parts[1]);

    if (
      !Number.isSafeInteger(version) ||
      version > 2147483647 ||
      this.encodeCursor(walletId, version) !== cursor
    ) {
      throw new InvalidPaginationError('Invalid cursor');
    }

    return version;
  }
}
