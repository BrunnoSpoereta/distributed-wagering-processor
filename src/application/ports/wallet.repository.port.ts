import type { Wallet } from '../../domain/entities/wallet';
import type { WalletLedgerEntry } from '../../domain/entities/wallet-ledger-entry';
import type { WagerTransaction } from '../../domain/entities/wager-transaction';
import type { OutboxMessage } from '../../domain/entities/outbox-message';

export const WALLET_REPOSITORY = Symbol('WALLET_REPOSITORY');

export interface WalletOpening {
  wallet: Wallet;
  transaction?: WagerTransaction;
  ledgerEntry?: WalletLedgerEntry;
  outboxMessages: OutboxMessage[];
}

export interface PersistedLedgerEntry {
  entry: WalletLedgerEntry;
  walletVersion: number;
}

export interface WalletRepositoryPort {
  saveOpening(opening: WalletOpening): Promise<void>;

  findById(walletId: string): Promise<Wallet | null>;

  findLedger(
    walletId: string,
    afterVersion: number | undefined,
    limit: number,
  ): Promise<PersistedLedgerEntry[]>;
}
