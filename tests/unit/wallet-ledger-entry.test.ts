import { describe, expect, test } from 'bun:test';
import { WalletLedgerEntry } from '../../src/domain/entities/wallet-ledger-entry';
import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';
import { Money } from '../../src/domain/value-objects/money';
import { InvalidLedgerEntryError } from '../../src/domain/errors/domain.error';

function brl(amount: string): Money {
  return Money.from({
    amount,
    currency: 'BRL',
  });
}

function entryProps() {
  return {
    id: 'ledger-1',
    walletId: 'wallet-1',
    transactionId: 'transaction-1',
    direction: LedgerDirection.Debit,
    money: brl('25.00'),
    balanceBefore: brl('100.00'),
    balanceAfter: brl('75.00'),
    createdAt: new Date(),
  };
}

describe('WalletLedgerEntry', () => {
  test('creates a balanced debit entry', () => {
    const entry = WalletLedgerEntry.create(entryProps());

    expect(entry.isBalanced()).toBe(true);
  });

  test('creates a balanced credit entry', () => {
    const entry = WalletLedgerEntry.create({
      ...entryProps(),
      direction: LedgerDirection.Credit,
      balanceAfter: brl('125.00'),
    });

    expect(entry.isBalanced()).toBe(true);
  });

  test('rejects inconsistent ledger arithmetic', () => {
    expect(() =>
      WalletLedgerEntry.create({
        ...entryProps(),
        balanceAfter: brl('90.00'),
      }),
    ).toThrow(InvalidLedgerEntryError);
  });

  test('rejects zero ledger amount', () => {
    expect(() =>
      WalletLedgerEntry.create({
        ...entryProps(),
        money: brl('0.00'),
      }),
    ).toThrow(InvalidLedgerEntryError);
  });

  test('rejects negative resulting balances', () => {
    expect(() =>
      WalletLedgerEntry.create({
        ...entryProps(),
        balanceAfter: brl('10.00').negate(),
      }),
    ).toThrow(InvalidLedgerEntryError);
  });

  test('protects the creation date from external mutation', () => {
    const props = entryProps();

    const entry = WalletLedgerEntry.create(props);

    const originalTimestamp = entry.createdAt.getTime();

    props.createdAt.setFullYear(2000);
    entry.createdAt.setFullYear(2001);

    expect(entry.createdAt.getTime()).toBe(originalTimestamp);
  });

  test('rehydrates persisted ledger entries', () => {
    const entry = WalletLedgerEntry.rehydrate(entryProps());

    expect(entry.id).toBe('ledger-1');
    expect(entry.isBalanced()).toBe(true);
  });
});
