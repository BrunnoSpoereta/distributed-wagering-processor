import { Money } from '../value-objects/money';
import { LedgerDirection } from '../enums/ledger-direction.enum';
import { WalletLedgerEntry } from './wallet-ledger-entry';
import {
  CurrencyMismatchError,
  InsufficientFundsError,
  InvalidWalletError,
  RollbackInsufficientFundsError,
} from '../errors/domain.error';

export interface OpenWalletProps {
  id: string;
  playerId: string;
  initialBalance: Money;
}

export interface WalletState {
  id: string;
  playerId: string;
  currency: string;
  balance: Money;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WalletMovementProps {
  ledgerEntryId: string;
  transactionId: string;
  money: Money;
  occurredAt: Date;
  isRollback?: boolean;
}

export class Wallet {
  private readonly _createdAt: Date;
  private _updatedAt: Date;

  private constructor(
    public readonly id: string,
    public readonly playerId: string,
    public readonly currency: string,
    private _balance: Money,
    private _version: number,
    createdAt: Date,
    updatedAt: Date,
  ) {
    this._createdAt = new Date(createdAt.getTime());
    this._updatedAt = new Date(updatedAt.getTime());
  }

  static open(props: OpenWalletProps): Wallet {
    if (!props.id || !props.playerId) {
      throw new InvalidWalletError('Wallet ID and player ID are required');
    }

    if (props.initialBalance.isNegative()) {
      throw new InvalidWalletError('Initial balance cannot be negative');
    }

    const now = new Date();

    return new Wallet(
      props.id,
      props.playerId,
      props.initialBalance.currency,
      props.initialBalance,
      1,
      now,
      now,
    );
  }

  static rehydrate(state: WalletState): Wallet {
    return new Wallet(
      state.id,
      state.playerId,
      state.currency,
      state.balance,
      state.version,
      state.createdAt,
      state.updatedAt,
    );
  }

  get balance(): Money {
    return this._balance;
  }

  get version(): number {
    return this._version;
  }

  get createdAt(): Date {
    return new Date(this._createdAt.getTime());
  }

  get updatedAt(): Date {
    return new Date(this._updatedAt.getTime());
  }

  debit(props: WalletMovementProps): WalletLedgerEntry {
    this.validateMovement(props.money);

    if (this._balance.isLessThan(props.money)) {
      if (props.isRollback) {
        throw new RollbackInsufficientFundsError();
      }

      throw new InsufficientFundsError();
    }

    const balanceAfter = this._balance.subtract(props.money);

    return this.applyMovement(props, LedgerDirection.Debit, balanceAfter);
  }

  credit(props: WalletMovementProps): WalletLedgerEntry {
    this.validateMovement(props.money);

    const balanceAfter = this._balance.add(props.money);

    return this.applyMovement(props, LedgerDirection.Credit, balanceAfter);
  }

  private applyMovement(
    props: WalletMovementProps,
    direction: LedgerDirection,
    balanceAfter: Money,
  ): WalletLedgerEntry {
    const entry = WalletLedgerEntry.create({
      id: props.ledgerEntryId,
      walletId: this.id,
      transactionId: props.transactionId,
      direction,
      money: props.money,
      balanceBefore: this._balance,
      balanceAfter,
      createdAt: props.occurredAt,
    });

    this._balance = balanceAfter;
    this._version += 1;
    this._updatedAt = new Date(props.occurredAt.getTime());

    return entry;
  }

  private validateMovement(money: Money): void {
    this.assertSameCurrency(money);

    if (!money.isPositive()) {
      throw new InvalidWalletError('Movement amount must be positive');
    }
  }

  private assertSameCurrency(money: Money): void {
    if (money.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, money.currency);
    }
  }
}
