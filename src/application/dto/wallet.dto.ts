import type { MoneyProps } from '../../domain/value-objects/money';
import type { LedgerDirection } from '../../domain/enums/ledger-direction.enum';

export interface CreateWalletDto {
  playerId: string;
  initialBalance: MoneyProps;
}

export interface WalletResponseDto {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
}

export interface LedgerEntryResponseDto {
  id: string;
  walletId: string;
  transactionId: string;
  direction: LedgerDirection;
  money: MoneyProps;
  balanceBefore: MoneyProps;
  balanceAfter: MoneyProps;
  walletVersion: number;
  createdAt: string;
}

export interface WalletLedgerResponseDto {
  items: LedgerEntryResponseDto[];
  nextCursor: string | null;
}
