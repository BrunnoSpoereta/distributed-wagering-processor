import type { Wallet } from '../../domain/entities/wallet';

import type { WagerTransaction } from '../../domain/entities/wager-transaction';

import type { WalletLedgerEntry } from '../../domain/entities/wallet-ledger-entry';

import type { OutboxMessage } from '../../domain/entities/outbox-message';

import type {
  InboxProcessingContext,
  WagerTransactionResponseDto,
} from '../dto/wager-transaction.dto';

export const WAGER_TRANSACTION_REPOSITORY = Symbol(
  'WAGER_TRANSACTION_REPOSITORY',
);

export interface StoredWagerTransaction {
  transaction: WagerTransaction;

  result?: WagerTransactionResponseDto;

  referenceAttempts: number;

  nextAttemptAt?: Date;
}

export interface WagerTransactionOutcome {
  transaction: WagerTransaction;

  result: WagerTransactionResponseDto;

  wallet?: Wallet;

  ledgerEntry?: WalletLedgerEntry;

  outboxMessages: OutboxMessage[];

  referenceAttempts?: number;

  nextAttemptAt?: Date;
}

export interface WagerTransactionSession {
  readonly wallet: Wallet | null;

  findByIdempotencyKey(key: string): Promise<StoredWagerTransaction | null>;

  findByExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<StoredWagerTransaction | null>;

  hasProcessedReversal(referenceTransactionId: string): Promise<boolean>;

  saveOutcome(outcome: WagerTransactionOutcome): Promise<void>;
}

export interface WagerTransactionRepositoryPort {
  run<T>(
    walletId: string,

    operation: (session: WagerTransactionSession) => Promise<T>,

    inbox?: InboxProcessingContext,
  ): Promise<T>;

  findById(transactionId: string): Promise<StoredWagerTransaction | null>;

  findByExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<StoredWagerTransaction | null>;
}
