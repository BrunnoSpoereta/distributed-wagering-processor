import type { MoneyProps } from '../../domain/value-objects/money';

import type { WagerTransactionKind } from '../../domain/enums/wager-transaction-kind.enum';

import type { WagerTransactionStatus } from '../../domain/enums/wager-transaction-status.enum';

import type { FailureCode } from '../../domain/enums/failure-code.enum';

export interface WagerTransactionRequestDto {
  providerId: string;

  externalTransactionId: string;

  playerId: string;

  walletId: string;

  roundId: string;

  gameId: string;

  kind: WagerTransactionKind;

  money: MoneyProps;

  referenceExternalTransactionId?: string;
}

export interface ProcessWagerTransactionDto extends WagerTransactionRequestDto {
  idempotencyKey: string;
}

export interface WagerTransactionResponseDto {
  transactionId: string;

  status: WagerTransactionStatus;

  balance?: MoneyProps;

  failureCode?: FailureCode;

  idempotentReplay: boolean;
}

export interface WagerTransactionDetailsDto extends WagerTransactionResponseDto {
  providerId: string;

  externalTransactionId: string;

  playerId: string;

  walletId: string;

  roundId: string;

  gameId: string;

  kind: WagerTransactionKind;

  money: MoneyProps;

  referenceExternalTransactionId?: string;

  referenceTransactionId?: string;

  createdAt: string;

  processedAt?: string;
}

export interface InboxProcessingContext {
  messageId: string;

  consumerName: string;

  payloadHash: string;
}

export interface WagerProcessingContext {
  correlationId: string;

  messageId?: string;

  consumerName?: string;

  inbox?: InboxProcessingContext;
}
