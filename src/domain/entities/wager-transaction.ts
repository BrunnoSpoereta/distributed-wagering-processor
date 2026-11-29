import { Money } from '../value-objects/money';
import { LedgerDirection } from '../enums/ledger-direction.enum';
import { WagerTransactionKind } from '../enums/wager-transaction-kind.enum';
import { WagerTransactionStatus } from '../enums/wager-transaction-status.enum';
import { FailureCode } from '../enums/failure-code.enum';
import {
  InvalidReferenceError,
  InvalidTransactionStateError,
  InvalidWagerTransactionError,
} from '../errors/domain.error';

export interface CreateWagerTransactionProps {
  id: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  payloadHash: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: Money;
  referenceExternalTransactionId?: string;
  createdAt: Date;
}

export interface WagerTransactionState extends CreateWagerTransactionProps {
  status: WagerTransactionStatus;
  referenceTransactionId?: string;
  failureCode?: FailureCode;
  processedAt?: Date;
}

export class WagerTransaction {
  private readonly _createdAt: Date;

  private constructor(
    public readonly id: string,
    public readonly providerId: string,
    public readonly externalTransactionId: string,
    public readonly idempotencyKey: string,
    public readonly payloadHash: string,
    public readonly walletId: string,
    public readonly playerId: string,
    public readonly roundId: string,
    public readonly gameId: string,
    public readonly kind: WagerTransactionKind,
    public readonly money: Money,
    public readonly referenceExternalTransactionId: string | undefined,
    createdAt: Date,
    private _status: WagerTransactionStatus,
    private _referenceTransactionId?: string,
    private _failureCode?: FailureCode,
    private _processedAt?: Date,
  ) {
    this._createdAt = new Date(createdAt.getTime());

    this._processedAt = _processedAt
      ? new Date(_processedAt.getTime())
      : undefined;
  }

  static create(props: CreateWagerTransactionProps): WagerTransaction {
    const requiredFields = [
      props.id,
      props.providerId,
      props.externalTransactionId,
      props.idempotencyKey,
      props.payloadHash,
      props.walletId,
      props.playerId,
      props.roundId,
      props.gameId,
    ];

    if (
      requiredFields.some(
        (field) => typeof field !== 'string' || field.trim().length === 0,
      )
    ) {
      throw new InvalidWagerTransactionError(
        'Transaction identifiers are required',
      );
    }

    if (!Object.values(WagerTransactionKind).includes(props.kind)) {
      throw new InvalidWagerTransactionError('Invalid transaction kind');
    }

    if (props.money.isNegative()) {
      throw new InvalidWagerTransactionError(
        'Transaction amount cannot be negative',
      );
    }

    if (props.kind !== WagerTransactionKind.Loss && !props.money.isPositive()) {
      throw new InvalidWagerTransactionError(
        'Financial transaction amount must be positive',
      );
    }

    const requiresReference =
      props.kind === WagerTransactionKind.Refund ||
      props.kind === WagerTransactionKind.Rollback;

    if (requiresReference && !props.referenceExternalTransactionId?.trim()) {
      throw new InvalidWagerTransactionError(
        'Reference transaction is required',
      );
    }

    if (
      props.referenceExternalTransactionId !== undefined &&
      !props.referenceExternalTransactionId.trim()
    ) {
      throw new InvalidWagerTransactionError(
        'Reference transaction cannot be empty',
      );
    }

    if (props.referenceExternalTransactionId === props.externalTransactionId) {
      throw new InvalidWagerTransactionError(
        'Transaction cannot reference itself',
      );
    }

    if (
      props.referenceExternalTransactionId &&
      (props.kind === WagerTransactionKind.Bet ||
        props.kind === WagerTransactionKind.Opening)
    ) {
      throw new InvalidWagerTransactionError(
        'This transaction kind does not accept a reference',
      );
    }

    return WagerTransaction.rehydrate({
      ...props,
      status: WagerTransactionStatus.Pending,
    });
  }

  static rehydrate(state: WagerTransactionState): WagerTransaction {
    return new WagerTransaction(
      state.id,
      state.providerId,
      state.externalTransactionId,
      state.idempotencyKey,
      state.payloadHash,
      state.walletId,
      state.playerId,
      state.roundId,
      state.gameId,
      state.kind,
      state.money,
      state.referenceExternalTransactionId,
      state.createdAt,
      state.status,
      state.referenceTransactionId,
      state.failureCode,
      state.processedAt,
    );
  }

  get status(): WagerTransactionStatus {
    return this._status;
  }

  get createdAt(): Date {
    return new Date(this._createdAt.getTime());
  }

  get referenceTransactionId(): string | undefined {
    return this._referenceTransactionId;
  }

  get failureCode(): FailureCode | undefined {
    return this._failureCode;
  }

  get processedAt(): Date | undefined {
    return this._processedAt
      ? new Date(this._processedAt.getTime())
      : undefined;
  }

  markProcessed(referenceTransactionId: string | undefined, at: Date): void {
    this.assertNotTerminal();

    if (
      (this.requiresReference() ||
        this.referenceExternalTransactionId !== undefined) &&
      !referenceTransactionId
    ) {
      throw new InvalidTransactionStateError(
        'Processed transaction must have a resolved reference',
      );
    }

    this._status = WagerTransactionStatus.Processed;
    this._referenceTransactionId = referenceTransactionId;
    this._processedAt = new Date(at.getTime());
    this._failureCode = undefined;
  }

  markPendingReference(): void {
    this.assertNotTerminal();

    if (!this.referenceExternalTransactionId) {
      throw new InvalidTransactionStateError(
        'Transaction has no reference to wait for',
      );
    }

    this._status = WagerTransactionStatus.PendingReference;
  }

  reject(code: FailureCode): void {
    this.assertNotTerminal();

    this._status = WagerTransactionStatus.Rejected;
    this._failureCode = code;
  }

  fail(code: FailureCode): void {
    this.assertNotTerminal();

    this._status = WagerTransactionStatus.Failed;
    this._failureCode = code;
  }

  isTerminal(): boolean {
    return (
      this._status === WagerTransactionStatus.Processed ||
      this._status === WagerTransactionStatus.Rejected ||
      this._status === WagerTransactionStatus.Failed
    );
  }

  affectsBalance(): boolean {
    return this.kind !== WagerTransactionKind.Loss;
  }

  requiresReference(): boolean {
    return (
      this.kind === WagerTransactionKind.Refund ||
      this.kind === WagerTransactionKind.Rollback
    );
  }

  matchesPayload(payloadHash: string): boolean {
    return this.payloadHash === payloadHash;
  }

  validateReference(reference: WagerTransaction): void {
    if (
      reference.id === this.id ||
      reference.externalTransactionId !== this.referenceExternalTransactionId
    ) {
      throw new InvalidReferenceError(
        FailureCode.InvalidReference,
        'Invalid referenced transaction',
      );
    }

    if (
      reference.providerId !== this.providerId ||
      reference.playerId !== this.playerId ||
      reference.walletId !== this.walletId ||
      reference.roundId !== this.roundId ||
      reference.money.currency !== this.money.currency
    ) {
      throw new InvalidReferenceError(
        FailureCode.ReferenceMismatch,
        'Referenced transaction belongs to a different context',
      );
    }

    if (reference.status !== WagerTransactionStatus.Processed) {
      throw new InvalidReferenceError(
        FailureCode.ReferenceNotProcessed,
        'Referenced transaction has not been processed',
      );
    }

    if (
      this.kind === WagerTransactionKind.Refund ||
      this.kind === WagerTransactionKind.Win ||
      this.kind === WagerTransactionKind.Loss
    ) {
      if (reference.kind !== WagerTransactionKind.Bet) {
        throw new InvalidReferenceError(
          FailureCode.ReferenceKindMismatch,
          'Reference must be a BET transaction',
        );
      }
    } else if (this.kind === WagerTransactionKind.Rollback) {
      const allowedKinds = [
        WagerTransactionKind.Bet,
        WagerTransactionKind.Win,
        WagerTransactionKind.Refund,
      ];

      if (!allowedKinds.includes(reference.kind)) {
        throw new InvalidReferenceError(
          FailureCode.ReferenceKindMismatch,
          'Invalid rollback reference kind',
        );
      }
    } else {
      throw new InvalidReferenceError(
        FailureCode.InvalidReference,
        'This transaction kind does not accept a reference',
      );
    }

    if (this.requiresReference() && !this.money.equals(reference.money)) {
      throw new InvalidReferenceError(
        FailureCode.ReferenceAmountMismatch,
        'Reversal amount must match the reference amount',
      );
    }
  }

  ledgerDirectionFor(reference?: WagerTransaction): LedgerDirection {
    switch (this.kind) {
      case WagerTransactionKind.Bet:
        return LedgerDirection.Debit;

      case WagerTransactionKind.Opening:
      case WagerTransactionKind.Win:
      case WagerTransactionKind.Refund:
        return LedgerDirection.Credit;

      case WagerTransactionKind.Rollback:
        if (!reference) {
          throw new InvalidReferenceError(
            FailureCode.InvalidReference,
            'Rollback requires a resolved reference',
          );
        }

        this.validateReference(reference);

        return reference.kind === WagerTransactionKind.Bet
          ? LedgerDirection.Credit
          : LedgerDirection.Debit;

      case WagerTransactionKind.Loss:
        throw new InvalidWagerTransactionError(
          'LOSS does not produce a ledger entry',
        );
    }
  }

  private assertNotTerminal(): void {
    if (this.isTerminal()) {
      throw new InvalidTransactionStateError(
        `Cannot transition transaction from ${this._status}`,
      );
    }
  }
}
