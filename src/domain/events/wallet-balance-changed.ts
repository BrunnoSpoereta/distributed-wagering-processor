import {
  IntegrationEvent,
  type EventContext,
  type IntegrationEventProps,
} from './integration-event';
import { Wallet } from '../entities/wallet';
import { WalletLedgerEntry } from '../entities/wallet-ledger-entry';
import { LedgerDirection } from '../enums/ledger-direction.enum';
import type { MoneyProps } from '../value-objects/money';
import { InvalidLedgerEntryError } from '../errors/domain.error';

export interface WalletBalanceChangedData {
  walletId: string;
  transactionId: string;
  direction: LedgerDirection;
  money: MoneyProps;
  balanceBefore: MoneyProps;
  balanceAfter: MoneyProps;
  walletVersion: number;
}

export class WalletBalanceChanged extends IntegrationEvent<WalletBalanceChangedData> {
  readonly eventType = 'WalletBalanceChanged';
  readonly version = 1;

  private constructor(props: IntegrationEventProps<WalletBalanceChangedData>) {
    super(props);
  }

  static from(
    wallet: Wallet,
    entry: WalletLedgerEntry,
    ctx: EventContext,
  ): WalletBalanceChanged {
    if (
      wallet.id !== entry.walletId ||
      !wallet.balance.equals(entry.balanceAfter) ||
      !entry.isBalanced() ||
      entry.balanceBefore.equals(entry.balanceAfter)
    ) {
      throw new InvalidLedgerEntryError(
        'Ledger entry does not represent a valid wallet balance change',
      );
    }

    return new WalletBalanceChanged({
      eventId: crypto.randomUUID(),
      aggregateId: wallet.id,
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      occurredAt: entry.createdAt,
      data: {
        walletId: wallet.id,
        transactionId: entry.transactionId,
        direction: entry.direction,
        money: entry.money.toJSON(),
        balanceBefore: entry.balanceBefore.toJSON(),
        balanceAfter: entry.balanceAfter.toJSON(),
        walletVersion: wallet.version,
      },
    });
  }
}
