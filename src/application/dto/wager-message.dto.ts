import type { ProcessWagerTransactionDto } from './wager-transaction.dto';

export const WAGER_TRANSACTION_REQUESTED = 'WagerTransactionRequested' as const;

export const WAGER_CONSUMER_NAME = 'wager-transaction-consumer';

export interface WagerTransactionMessageDto {
  messageId: string;

  type: typeof WAGER_TRANSACTION_REQUESTED;

  occurredAt: string;

  data: ProcessWagerTransactionDto;
}
