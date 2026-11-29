import { createHash, randomUUID } from 'node:crypto';
import { Wallet } from '../../domain/entities/wallet';
import { Money } from '../../domain/value-objects/money';
import { WagerTransaction } from '../../domain/entities/wager-transaction';
import { WalletLedgerEntry } from '../../domain/entities/wallet-ledger-entry';
import { OutboxMessage } from '../../domain/entities/outbox-message';
import { LedgerDirection } from '../../domain/enums/ledger-direction.enum';
import { WagerTransactionKind } from '../../domain/enums/wager-transaction-kind.enum';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed';
import { WalletBalanceChanged } from '../../domain/events/wallet-balance-changed';
import type { CreateWalletDto, WalletResponseDto } from '../dto/wallet.dto';
import type {
  WalletOpening,
  WalletRepositoryPort,
} from '../ports/wallet.repository.port';

export class CreateWalletUseCase {
  constructor(private readonly repository: WalletRepositoryPort) {}

  async execute(
    input: CreateWalletDto,
    correlationId = randomUUID(),
  ): Promise<WalletResponseDto> {
    const initialBalance = Money.from(input.initialBalance);

    const wallet = Wallet.open({
      id: randomUUID(),
      playerId: input.playerId,
      initialBalance,
    });

    const opening: WalletOpening = {
      wallet,
      outboxMessages: [],
    };

    if (initialBalance.isPositive()) {
      const transactionId = randomUUID();

      const payloadHash = createHash('sha256')
        .update(
          JSON.stringify({
            kind: WagerTransactionKind.Opening,
            money: initialBalance.toJSON(),
            playerId: wallet.playerId,
            walletId: wallet.id,
          }),
        )
        .digest('hex');

      const transaction = WagerTransaction.create({
        id: transactionId,
        providerId: '__internal__',
        externalTransactionId: transactionId,
        idempotencyKey: `opening:${transactionId}`,
        payloadHash,
        walletId: wallet.id,
        playerId: wallet.playerId,
        roundId: `opening:${wallet.id}`,
        gameId: 'internal-opening',
        kind: WagerTransactionKind.Opening,
        money: initialBalance,
        createdAt: wallet.createdAt,
      });

      transaction.markProcessed(undefined, wallet.createdAt);

      const ledgerEntry = WalletLedgerEntry.create({
        id: randomUUID(),
        walletId: wallet.id,
        transactionId: transaction.id,
        direction: LedgerDirection.Credit,
        money: initialBalance,
        balanceBefore: Money.zero(wallet.currency),
        balanceAfter: initialBalance,
        createdAt: wallet.createdAt,
      });

      const context = { correlationId };

      opening.transaction = transaction;
      opening.ledgerEntry = ledgerEntry;

      opening.outboxMessages = [
        OutboxMessage.enqueue(
          WagerTransactionProcessed.from(transaction, wallet.balance, context),
        ),
        OutboxMessage.enqueue(
          WalletBalanceChanged.from(wallet, ledgerEntry, context),
        ),
      ];
    }

    await this.repository.saveOpening(opening);

    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
    };
  }
}
