import { describe, expect, test } from 'bun:test';
import { Money } from '../../src/domain/value-objects/money';
import { Wallet } from '../../src/domain/entities/wallet';
import { WagerTransaction } from '../../src/domain/entities/wager-transaction';
import { WagerTransactionKind as Kind } from '../../src/domain/enums/wager-transaction-kind.enum';
import { FailureCode } from '../../src/domain/enums/failure-code.enum';
import { WagerTransactionProcessed } from '../../src/domain/events/wager-transaction-processed';
import { WagerTransactionRejected } from '../../src/domain/events/wager-transaction-rejected';
import { WagerTransactionPendingReference } from '../../src/domain/events/wager-transaction-pending-reference';
import { WalletBalanceChanged } from '../../src/domain/events/wallet-balance-changed';

const context = {
  correlationId: 'correlation-1',
  causationId: 'message-1',
};

function brl(amount: string): Money {
  return Money.from({ amount, currency: 'BRL' });
}

function transaction(kind = Kind.Bet): WagerTransaction {
  return WagerTransaction.create({
    id: 'transaction-1',
    providerId: 'provider-a',
    externalTransactionId: 'external-1',
    idempotencyKey: 'provider-a:external-1',
    payloadHash: 'hash-1',
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'game-1',
    kind,
    money: brl('25.00'),
    referenceExternalTransactionId:
      kind === Kind.Refund ? 'original-bet' : undefined,
    createdAt: new Date(),
  });
}

describe('IntegrationEvent', () => {
  test('creates a versioned processed event', () => {
    const tx = transaction();

    tx.markProcessed(undefined, new Date());

    const event = WagerTransactionProcessed.from(tx, brl('75.00'), context);

    expect(event.eventType).toBe('WagerTransactionProcessed');
    expect(event.version).toBe(1);
    expect(event.aggregateId).toBe(tx.id);
    expect(event.correlationId).toBe(context.correlationId);
  });

  test('serializes money as decimal strings', () => {
    const tx = transaction();

    tx.markProcessed(undefined, new Date());

    const event = WagerTransactionProcessed.from(tx, brl('75.00'), context);

    expect(event.toJSON().data.money).toEqual({
      amount: '25.00',
      currency: 'BRL',
    });

    expect(event.toJSON().data.balance.amount).toBe('75.00');
  });

  test('creates a rejection event with failure code', () => {
    const tx = transaction();

    tx.reject(FailureCode.InsufficientFunds);

    const event = WagerTransactionRejected.from(tx, context);

    expect(event.eventType).toBe('WagerTransactionRejected');
    expect(event.data.failureCode).toBe(FailureCode.InsufficientFunds);
  });

  test('creates a pending reference event', () => {
    const tx = transaction(Kind.Refund);

    tx.markPendingReference();

    const event = WagerTransactionPendingReference.from(tx, context);

    expect(event.eventType).toBe('WagerTransactionPendingReference');

    expect(event.data.referenceExternalTransactionId).toBe('original-bet');
  });

  test('creates a wallet balance changed event', () => {
    const wallet = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: brl('100.00'),
    });

    const entry = wallet.debit({
      ledgerEntryId: 'ledger-1',
      transactionId: 'transaction-1',
      money: brl('25.00'),
      occurredAt: new Date(),
    });

    const event = WalletBalanceChanged.from(wallet, entry, context);

    expect(event.eventType).toBe('WalletBalanceChanged');
    expect(event.data.balanceBefore.amount).toBe('100.00');
    expect(event.data.balanceAfter.amount).toBe('75.00');
    expect(event.data.walletVersion).toBe(2);
  });

  test('rejects a processed event for a pending transaction', () => {
    expect(() =>
      WagerTransactionProcessed.from(transaction(), brl('100.00'), context),
    ).toThrow();
  });

  test('preserves event identity during serialization', () => {
    const tx = transaction();

    tx.markProcessed(undefined, new Date());

    const event = WagerTransactionProcessed.from(tx, brl('75.00'), context);

    expect(event.toJSON()).toEqual(event.toJSON());
    expect(event.toJSON().eventId).toBe(event.eventId);
  });

  test('protects event data from external mutation', () => {
    const tx = transaction();

    tx.markProcessed(undefined, new Date());

    const event = WagerTransactionProcessed.from(tx, brl('75.00'), context);

    const payload = event.toJSON();
    payload.data.money.amount = '999.00';

    expect(event.data.money.amount).toBe('25.00');
  });
});
