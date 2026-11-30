export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidMoneyError extends DomainError {
  constructor(message: string) {
    super('INVALID_MONEY', message);
  }
}

export class CurrencyMismatchError extends DomainError {
  constructor(expected: string, received: string) {
    super(
      'CURRENCY_MISMATCH',
      `Expected currency ${expected}, received ${received}`,
    );
  }
}

export class InsufficientFundsError extends DomainError {
  constructor() {
    super('INSUFFICIENT_FUNDS', 'Wallet has insufficient funds');
  }
}

export class InvalidTransactionStateError extends DomainError {
  constructor(message: string) {
    super('INVALID_TRANSACTION_STATE', message);
  }
}

export class InvalidWalletError extends DomainError {
  constructor(message: string) {
    super('INVALID_WALLET', message);
  }
}

export class InvalidLedgerEntryError extends DomainError {
  constructor(message: string) {
    super('INVALID_LEDGER_ENTRY', message);
  }
}

export class RollbackInsufficientFundsError extends DomainError {
  constructor() {
    super(
      'ROLLBACK_INSUFFICIENT_FUNDS',
      'Reversal would result in a negative wallet balance',
    );
  }
}

export class InvalidWagerTransactionError extends DomainError {
  constructor(message: string) {
    super('INVALID_WAGER_TRANSACTION', message);
  }
}

export class InvalidReferenceError extends DomainError {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

export class IdempotencyConflictError extends DomainError {
  constructor() {
    super(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency key has already been used with a different payload',
    );
  }
}

export class WalletAlreadyExistsError extends DomainError {
  constructor() {
    super(
      'WALLET_ALREADY_EXISTS',
      'A wallet already exists for this player and currency',
    );
  }
}

export class WalletNotFoundError extends DomainError {
  constructor() {
    super('WALLET_NOT_FOUND', 'Wallet was not found');
  }
}

export class InvalidPaginationError extends DomainError {
  constructor(message: string) {
    super('INVALID_PAGINATION', message);
  }
}

export class ExternalTransactionConflictError extends DomainError {
  constructor() {
    super(
      'EXTERNAL_TRANSACTION_CONFLICT',
      'External transaction identifier is already registered',
    );
  }
}

export class WagerTransactionNotFoundError extends DomainError {
  constructor() {
    super('WAGER_TRANSACTION_NOT_FOUND', 'Wager transaction was not found');
  }
}
