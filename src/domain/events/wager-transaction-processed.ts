import {
  IntegrationEvent,
  type EventContext,
  type IntegrationEventProps,
} from './integration-event';
import { WagerTransaction } from '../entities/wager-transaction';
import { WagerTransactionKind } from '../enums/wager-transaction-kind.enum';
import { WagerTransactionStatus } from '../enums/wager-transaction-status.enum';
import { Money, type MoneyProps } from '../value-objects/money';
import { InvalidTransactionStateError } from '../errors/domain.error';

export interface WagerTransactionProcessedData {
  transactionId: string;
  externalTransactionId: string;
  providerId: string;
  walletId: string;
  playerId: string;
  roundId: string;
  kind: WagerTransactionKind;
  money: MoneyProps;
  balance: MoneyProps;
  referenceTransactionId?: string;
}

export class WagerTransactionProcessed extends IntegrationEvent<WagerTransactionProcessedData> {
  readonly eventType = 'WagerTransactionProcessed';
  readonly version = 1;

  private constructor(
    props: IntegrationEventProps<WagerTransactionProcessedData>,
  ) {
    super(props);
  }

  static from(
    transaction: WagerTransaction,
    balance: Money,
    ctx: EventContext,
  ): WagerTransactionProcessed {
    if (transaction.status !== WagerTransactionStatus.Processed) {
      throw new InvalidTransactionStateError(
        'Transaction must be processed before creating this event',
      );
    }

    return new WagerTransactionProcessed({
      eventId: crypto.randomUUID(),
      aggregateId: transaction.id,
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      occurredAt: transaction.processedAt ?? new Date(),
      data: {
        transactionId: transaction.id,
        externalTransactionId: transaction.externalTransactionId,
        providerId: transaction.providerId,
        walletId: transaction.walletId,
        playerId: transaction.playerId,
        roundId: transaction.roundId,
        kind: transaction.kind,
        money: transaction.money.toJSON(),
        balance: balance.toJSON(),
        referenceTransactionId: transaction.referenceTransactionId,
      },
    });
  }
}
