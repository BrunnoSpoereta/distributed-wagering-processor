import { describe, expect, test } from 'bun:test';
import { Wallet } from '../../src/domain/entities/wallet';
import { Money } from '../../src/domain/value-objects/money';
import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';
import {
  CurrencyMismatchError,
  InsufficientFundsError,
  InvalidWalletError,
  RollbackInsufficientFundsError,
} from '../../src/domain/errors/domain.error';

function createWallet(): Wallet {
  return Wallet.open({
    id: 'wallet-1',
    playerId: 'player-1',
    initialBalance: Money.from({
      amount: '100.00',
      currency: 'BRL',
    }),
  });
}

function movement(amount: string, currency = 'BRL') {
  return {
    ledgerEntryId: crypto.randomUUID(),
    transactionId: crypto.randomUUID(),
    money: Money.from({ amount, currency }),
    occurredAt: new Date(),
  };
}

describe('Wallet', () => {
  test('opens a wallet with version 1', () => {
    const wallet = createWallet();

    expect(wallet.balance.toString()).toBe('100.00');
    expect(wallet.version).toBe(1);
    expect(wallet.currency).toBe('BRL');
  });

  test('opens a wallet with zero balance', () => {
    const wallet = Wallet.open({
      id: 'wallet-2',
      playerId: 'player-2',
      initialBalance: Money.zero('BRL'),
    });

    expect(wallet.balance.isZero()).toBe(true);
    expect(wallet.version).toBe(1);
  });

  test('rejects negative initial balance', () => {
    expect(() =>
      Wallet.open({
        id: 'wallet-1',
        playerId: 'player-1',
        initialBalance: Money.from({
          amount: '10.00',
          currency: 'BRL',
        }).negate(),
      }),
    ).toThrow(InvalidWalletError);
  });

  test('debits the wallet and creates a ledger entry', () => {
    const wallet = createWallet();

    const entry = wallet.debit(movement('25.00'));

    expect(wallet.balance.toString()).toBe('75.00');
    expect(wallet.version).toBe(2);
    expect(entry.direction).toBe(LedgerDirection.Debit);
    expect(entry.balanceBefore.toString()).toBe('100.00');
    expect(entry.balanceAfter.toString()).toBe('75.00');
    expect(entry.isBalanced()).toBe(true);
  });

  test('credits the wallet and creates a ledger entry', () => {
    const wallet = createWallet();

    const entry = wallet.credit(movement('50.00'));

    expect(wallet.balance.toString()).toBe('150.00');
    expect(wallet.version).toBe(2);
    expect(entry.direction).toBe(LedgerDirection.Credit);
    expect(entry.isBalanced()).toBe(true);
  });

  test('rejects a debit with insufficient funds', () => {
    const wallet = createWallet();

    expect(() => wallet.debit(movement('150.00'))).toThrow(
      InsufficientFundsError,
    );

    expect(wallet.balance.toString()).toBe('100.00');
    expect(wallet.version).toBe(1);
  });

  test('allows debiting the entire balance', () => {
    const wallet = createWallet();

    wallet.debit(movement('100.00'));

    expect(wallet.balance.isZero()).toBe(true);
    expect(wallet.version).toBe(2);
  });

  test('rejects a second debit when funds are insufficient', () => {
    const wallet = createWallet();

    wallet.debit(movement('80.00'));

    expect(() => wallet.debit(movement('80.00'))).toThrow(
      InsufficientFundsError,
    );

    expect(wallet.balance.toString()).toBe('20.00');
    expect(wallet.version).toBe(2);
  });

  test('rejects currency mismatches', () => {
    const wallet = createWallet();

    expect(() => wallet.debit(movement('10.00', 'USD'))).toThrow(
      CurrencyMismatchError,
    );

    expect(() => wallet.credit(movement('10.00', 'EUR'))).toThrow(
      CurrencyMismatchError,
    );

    expect(wallet.version).toBe(1);
  });

  test('rejects zero value movements', () => {
    const wallet = createWallet();

    expect(() => wallet.credit(movement('0.00'))).toThrow(InvalidWalletError);

    expect(() => wallet.debit(movement('0.00'))).toThrow(InvalidWalletError);

    expect(wallet.version).toBe(1);
  });

  test('distinguishes rollback insufficient funds', () => {
    const wallet = createWallet();

    expect(() =>
      wallet.debit({
        ...movement('150.00'),
        isRollback: true,
      }),
    ).toThrow(RollbackInsufficientFundsError);

    expect(wallet.balance.toString()).toBe('100.00');
    expect(wallet.version).toBe(1);
  });

  test('rehydrates persisted wallet state', () => {
    const now = new Date();

    const wallet = Wallet.rehydrate({
      id: 'wallet-1',
      playerId: 'player-1',
      currency: 'BRL',
      balance: Money.from({
        amount: '200.00',
        currency: 'BRL',
      }),
      version: 8,
      createdAt: now,
      updatedAt: now,
    });

    expect(wallet.balance.toString()).toBe('200.00');
    expect(wallet.version).toBe(8);
  });

  test('maintains consistency across multiple movements', () => {
    const wallet = createWallet();

    const debit = wallet.debit(movement('25.00'));
    const credit = wallet.credit(movement('50.00'));

    const reconstructed = Money.from({
      amount: '100.00',
      currency: 'BRL',
    })
      .subtract(debit.money)
      .add(credit.money);

    expect(wallet.balance.equals(reconstructed)).toBe(true);
    expect(wallet.balance.toString()).toBe('125.00');
    expect(wallet.version).toBe(3);
  });

  test('does not change balance when ledger creation fails', () => {
    const wallet = createWallet();

    expect(() =>
      wallet.debit({
        ...movement('10.00'),
        ledgerEntryId: '',
      }),
    ).toThrow();

    expect(wallet.balance.toString()).toBe('100.00');
    expect(wallet.version).toBe(1);
  });
});
