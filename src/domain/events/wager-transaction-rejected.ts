import {
  IntegrationEvent,
  type EventContext,
  type IntegrationEventProps,
} from './integration-event';
import { WagerTransaction } from '../entities/wager-transaction';
import { WagerTransactionStatus } from '../enums/wager-transaction-status.enum';
import { FailureCode } from '../enums/failure-code.enum';
import { InvalidTransactionStateError } from '../errors/domain.error';

export interface WagerTransactionRejectedData {
  transactionId: string;
  externalTransactionId: string;
  providerId: string;
  walletId: string;
  failureCode: FailureCode;
}

export class WagerTransactionRejected extends IntegrationEvent<WagerTransactionRejectedData> {
  readonly eventType = 'WagerTransactionRejected';
  readonly version = 1;

  private constructor(
    props: IntegrationEventProps<WagerTransactionRejectedData>,
  ) {
    super(props);
  }

  static from(
    transaction: WagerTransaction,
    ctx: EventContext,
  ): WagerTransactionRejected {
    if (
      transaction.status !== WagerTransactionStatus.Rejected ||
      !transaction.failureCode
    ) {
      throw new InvalidTransactionStateError(
        'Transaction must be rejected before creating this event',
      );
    }

    return new WagerTransactionRejected({
      eventId: crypto.randomUUID(),
      aggregateId: transaction.id,
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      occurredAt: new Date(),
      data: {
        transactionId: transaction.id,
        externalTransactionId: transaction.externalTransactionId,
        providerId: transaction.providerId,
        walletId: transaction.walletId,
        failureCode: transaction.failureCode,
      },
    });
  }
}
