import {
  IntegrationEvent,
  type EventContext,
  type IntegrationEventProps,
} from './integration-event';
import { WagerTransaction } from '../entities/wager-transaction';
import { WagerTransactionStatus } from '../enums/wager-transaction-status.enum';
import { InvalidTransactionStateError } from '../errors/domain.error';

export interface WagerTransactionPendingReferenceData {
  transactionId: string;
  externalTransactionId: string;
  providerId: string;
  walletId: string;
  referenceExternalTransactionId: string;
}

export class WagerTransactionPendingReference extends IntegrationEvent<WagerTransactionPendingReferenceData> {
  readonly eventType = 'WagerTransactionPendingReference';
  readonly version = 1;

  private constructor(
    props: IntegrationEventProps<WagerTransactionPendingReferenceData>,
  ) {
    super(props);
  }

  static from(
    transaction: WagerTransaction,
    ctx: EventContext,
  ): WagerTransactionPendingReference {
    if (
      transaction.status !== WagerTransactionStatus.PendingReference ||
      !transaction.referenceExternalTransactionId
    ) {
      throw new InvalidTransactionStateError(
        'Transaction must be waiting for a reference',
      );
    }

    return new WagerTransactionPendingReference({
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
        referenceExternalTransactionId:
          transaction.referenceExternalTransactionId,
      },
    });
  }
}
