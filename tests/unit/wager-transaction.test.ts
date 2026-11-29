import { describe, expect, test } from 'bun:test';
import {
  WagerTransaction,
  type CreateWagerTransactionProps,
} from '../../src/domain/entities/wager-transaction';
import { Money } from '../../src/domain/value-objects/money';
import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';
import { WagerTransactionKind as Kind } from '../../src/domain/enums/wager-transaction-kind.enum';
import { WagerTransactionStatus as Status } from '../../src/domain/enums/wager-transaction-status.enum';
import { FailureCode } from '../../src/domain/enums/failure-code.enum';
import {
  InvalidReferenceError,
  InvalidTransactionStateError,
  InvalidWagerTransactionError,
} from '../../src/domain/errors/domain.error';

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function props(
  overrides: Partial<CreateWagerTransactionProps> = {},
): CreateWagerTransactionProps {
  return {
    id: crypto.randomUUID(),
    providerId: 'provider-a',
    externalTransactionId: 'transaction-1',
    idempotencyKey: 'provider-a:transaction-1',
    payloadHash: 'payload-hash-1',
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind: Kind.Bet,
    money: brl('25.00'),
    createdAt: new Date(),
    ...overrides,
  };
}

function processedReference(
  kind: Kind = Kind.Bet,
  overrides: Partial<CreateWagerTransactionProps> = {},
): WagerTransaction {
  const transaction = WagerTransaction.create(
    props({
      kind,
      ...(kind === Kind.Refund
        ? { referenceExternalTransactionId: 'original-bet' }
        : {}),
      ...overrides,
    }),
  );

  transaction.markProcessed(
    transaction.referenceExternalTransactionId
      ? 'resolved-reference-id'
      : undefined,
    new Date(),
  );

  return transaction;
}

function reversal(
  kind: Kind,
  overrides: Partial<CreateWagerTransactionProps> = {},
): WagerTransaction {
  return WagerTransaction.create(
    props({
      id: crypto.randomUUID(),
      externalTransactionId: 'reversal-1',
      idempotencyKey: 'provider-a:reversal-1',
      kind,
      referenceExternalTransactionId: 'transaction-1',
      ...overrides,
    }),
  );
}

describe('WagerTransaction', () => {
  test('creates a transaction in PENDING status', () => {
    const transaction = WagerTransaction.create(props());

    expect(transaction.status).toBe(Status.Pending);
    expect(transaction.isTerminal()).toBe(false);
  });

  test('BET produces a debit', () => {
    const transaction = WagerTransaction.create(props());

    expect(transaction.ledgerDirectionFor()).toBe(LedgerDirection.Debit);
  });

  test('WIN produces a credit', () => {
    const transaction = WagerTransaction.create(props({ kind: Kind.Win }));

    expect(transaction.ledgerDirectionFor()).toBe(LedgerDirection.Credit);
  });

  test('OPENING produces a credit', () => {
    const transaction = WagerTransaction.create(props({ kind: Kind.Opening }));

    expect(transaction.ledgerDirectionFor()).toBe(LedgerDirection.Credit);
  });

  test('LOSS does not affect the balance', () => {
    const transaction = WagerTransaction.create(
      props({
        kind: Kind.Loss,
        money: brl('0.00'),
      }),
    );

    expect(transaction.affectsBalance()).toBe(false);

    expect(() => transaction.ledgerDirectionFor()).toThrow(
      InvalidWagerTransactionError,
    );
  });

  test('rejects zero value financial transactions', () => {
    expect(() =>
      WagerTransaction.create(props({ money: brl('0.00') })),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects negative transaction amounts', () => {
    expect(() =>
      WagerTransaction.create(props({ money: brl('25.00').negate() })),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('REFUND requires a reference', () => {
    expect(() => WagerTransaction.create(props({ kind: Kind.Refund }))).toThrow(
      InvalidWagerTransactionError,
    );
  });

  test('ROLLBACK requires a reference', () => {
    expect(() =>
      WagerTransaction.create(props({ kind: Kind.Rollback })),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects self-referencing transactions', () => {
    expect(() =>
      WagerTransaction.create(
        props({
          kind: Kind.Rollback,
          referenceExternalTransactionId: 'transaction-1',
        }),
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('marks a transaction as processed', () => {
    const transaction = WagerTransaction.create(props());

    transaction.markProcessed(undefined, new Date());

    expect(transaction.status).toBe(Status.Processed);
    expect(transaction.isTerminal()).toBe(true);
    expect(transaction.processedAt).toBeDefined();
  });

  test('marks a transaction as pending reference', () => {
    const transaction = reversal(Kind.Refund);

    transaction.markPendingReference();

    expect(transaction.status).toBe(Status.PendingReference);

    expect(transaction.isTerminal()).toBe(false);
  });

  test('processes a previously pending reference', () => {
    const transaction = reversal(Kind.Refund);
    const reference = processedReference();

    transaction.markPendingReference();
    transaction.validateReference(reference);
    transaction.markProcessed(reference.id, new Date());

    expect(transaction.status).toBe(Status.Processed);

    expect(transaction.referenceTransactionId).toBe(reference.id);
  });

  test('rejects processing without a required reference', () => {
    const transaction = reversal(Kind.Rollback);

    expect(() => transaction.markProcessed(undefined, new Date())).toThrow(
      InvalidTransactionStateError,
    );
  });

  test('rejects a transaction with a failure code', () => {
    const transaction = WagerTransaction.create(props());

    transaction.reject(FailureCode.InsufficientFunds);

    expect(transaction.status).toBe(Status.Rejected);

    expect(transaction.failureCode).toBe(FailureCode.InsufficientFunds);

    expect(transaction.isTerminal()).toBe(true);
  });

  test('marks permanent infrastructure failures', () => {
    const transaction = WagerTransaction.create(props());

    transaction.fail(FailureCode.PermanentInfrastructureError);

    expect(transaction.status).toBe(Status.Failed);
    expect(transaction.isTerminal()).toBe(true);
  });

  test('prevents transitions from processed status', () => {
    const transaction = processedReference();

    expect(() => transaction.reject(FailureCode.InsufficientFunds)).toThrow(
      InvalidTransactionStateError,
    );
  });

  test('prevents transitions from rejected status', () => {
    const transaction = WagerTransaction.create(props());

    transaction.reject(FailureCode.InsufficientFunds);

    expect(() => transaction.markProcessed(undefined, new Date())).toThrow(
      InvalidTransactionStateError,
    );
  });

  test('prevents transitions from failed status', () => {
    const transaction = WagerTransaction.create(props());

    transaction.fail(FailureCode.PermanentInfrastructureError);

    expect(() => transaction.markProcessed(undefined, new Date())).toThrow(
      InvalidTransactionStateError,
    );
  });

  test('detects matching and divergent payload hashes', () => {
    const transaction = WagerTransaction.create(props());

    expect(transaction.matchesPayload('payload-hash-1')).toBe(true);

    expect(transaction.matchesPayload('different-hash')).toBe(false);
  });

  test('REFUND accepts a processed BET', () => {
    const reference = processedReference();
    const refund = reversal(Kind.Refund);

    refund.validateReference(reference);

    expect(refund.ledgerDirectionFor(reference)).toBe(LedgerDirection.Credit);
  });

  test('REFUND rejects a WIN reference', () => {
    const reference = processedReference(Kind.Win);
    const refund = reversal(Kind.Refund);

    expect(() => refund.validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('ROLLBACK of BET produces a credit', () => {
    const reference = processedReference(Kind.Bet);
    const rollback = reversal(Kind.Rollback);

    expect(rollback.ledgerDirectionFor(reference)).toBe(LedgerDirection.Credit);
  });

  test('ROLLBACK of WIN produces a debit', () => {
    const reference = processedReference(Kind.Win);
    const rollback = reversal(Kind.Rollback);

    expect(rollback.ledgerDirectionFor(reference)).toBe(LedgerDirection.Debit);
  });

  test('ROLLBACK of REFUND produces a debit', () => {
    const reference = processedReference(Kind.Refund);
    const rollback = reversal(Kind.Rollback);

    expect(rollback.ledgerDirectionFor(reference)).toBe(LedgerDirection.Debit);
  });

  test('ROLLBACK rejects a LOSS reference', () => {
    const reference = processedReference(Kind.Loss);
    const rollback = reversal(Kind.Rollback);

    expect(() => rollback.validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects partial reversals', () => {
    const reference = processedReference();
    const refund = reversal(Kind.Refund, {
      money: brl('10.00'),
    });

    expect(() => refund.validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects references that are not processed', () => {
    const reference = WagerTransaction.create(props());
    const refund = reversal(Kind.Refund);

    expect(() => refund.validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects references from a different provider', () => {
    const reference = processedReference(Kind.Bet, {
      providerId: 'provider-b',
    });

    const refund = reversal(Kind.Refund);

    expect(() => refund.validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects references from a different wallet', () => {
    const reference = processedReference(Kind.Bet, {
      walletId: 'wallet-2',
    });

    expect(() => reversal(Kind.Refund).validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects references from a different player', () => {
    const reference = processedReference(Kind.Bet, {
      playerId: 'player-2',
    });

    expect(() => reversal(Kind.Refund).validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects references from a different round', () => {
    const reference = processedReference(Kind.Bet, {
      roundId: 'round-2',
    });

    expect(() => reversal(Kind.Refund).validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rejects references with a different currency', () => {
    const reference = processedReference(Kind.Bet, {
      money: Money.from({
        amount: '25.00',
        currency: 'USD',
      }),
    });

    expect(() => reversal(Kind.Refund).validateReference(reference)).toThrow(
      InvalidReferenceError,
    );
  });

  test('rehydrates a processed transaction', () => {
    const transaction = WagerTransaction.rehydrate({
      ...props(),
      status: Status.Processed,
      processedAt: new Date(),
    });

    expect(transaction.status).toBe(Status.Processed);
    expect(transaction.isTerminal()).toBe(true);
  });

  test('allows WIN to reference a BET with a different amount', () => {
    const reference = processedReference();

    const win = reversal(Kind.Win, {
      money: brl('100.00'),
    });

    win.validateReference(reference);

    expect(win.ledgerDirectionFor(reference)).toBe(LedgerDirection.Credit);
  });
});
