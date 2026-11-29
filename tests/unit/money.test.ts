import { describe, expect, test } from 'bun:test';
import { Money } from '../../src/domain/value-objects/money';
import {
  CurrencyMismatchError,
  InvalidMoneyError,
} from '../../src/domain/errors/domain.error';

describe('Money', () => {
  test('creates money from a decimal string', () => {
    const money = Money.from({
      amount: '25.00',
      currency: 'BRL',
    });

    expect(money.toString()).toBe('25.00');
    expect(money.currency).toBe('BRL');
  });

  test('preserves monetary precision', () => {
    const a = Money.from({
      amount: '0.10',
      currency: 'BRL',
    });

    const b = Money.from({
      amount: '0.20',
      currency: 'BRL',
    });

    expect(a.add(b).toString()).toBe('0.30');
  });

  test('subtracts money correctly', () => {
    const a = Money.from({
      amount: '100.00',
      currency: 'BRL',
    });

    const b = Money.from({
      amount: '25.00',
      currency: 'BRL',
    });

    expect(a.subtract(b).toString()).toBe('75.00');
  });

  test('preserves the original value after an operation', () => {
    const original = Money.from({
      amount: '100.00',
      currency: 'BRL',
    });

    const result = original.add(
      Money.from({
        amount: '20.00',
        currency: 'BRL',
      }),
    );

    expect(original.toString()).toBe('100.00');
    expect(result.toString()).toBe('120.00');
  });

  test('creates zero money', () => {
    const money = Money.zero('BRL');

    expect(money.isZero()).toBe(true);
    expect(money.toString()).toBe('0.00');
  });

  test('detects positive values', () => {
    const money = Money.from({
      amount: '10.00',
      currency: 'BRL',
    });

    expect(money.isPositive()).toBe(true);
  });

  test('supports internal negative values', () => {
    const money = Money.from({
      amount: '10.00',
      currency: 'BRL',
    }).negate();

    expect(money.isNegative()).toBe(true);
    expect(money.toString()).toBe('-10.00');
  });

  test('compares monetary values', () => {
    const a = Money.from({
      amount: '10.00',
      currency: 'BRL',
    });

    const b = Money.from({
      amount: '20.00',
      currency: 'BRL',
    });

    expect(a.isLessThan(b)).toBe(true);
    expect(a.equals(b)).toBe(false);
    expect(a.equals(a)).toBe(true);
  });

  test('serializes with two decimal places', () => {
    const money = Money.from({
      amount: '25',
      currency: 'BRL',
    });

    expect(money.toJSON()).toEqual({
      amount: '25.00',
      currency: 'BRL',
    });
  });

  test('rejects operations between different currencies', () => {
    const brl = Money.from({
      amount: '10.00',
      currency: 'BRL',
    });

    const usd = Money.from({
      amount: '10.00',
      currency: 'USD',
    });

    expect(() => brl.add(usd)).toThrow(CurrencyMismatchError);

    expect(() => brl.subtract(usd)).toThrow(CurrencyMismatchError);

    expect(() => brl.equals(usd)).toThrow(CurrencyMismatchError);
  });

  test.each([
    '',
    'NaN',
    'Infinity',
    '-10.00',
    '10.001',
    '1e3',
    'abc',
    '10,50',
    '1000000000000000000.00',
  ])('rejects invalid amount: %s', (amount) => {
    expect(() =>
      Money.from({
        amount,
        currency: 'BRL',
      }),
    ).toThrow(InvalidMoneyError);
  });

  test('rejects invalid currency format', () => {
    expect(() =>
      Money.from({
        amount: '10.00',
        currency: 'br',
      }),
    ).toThrow(InvalidMoneyError);
  });
});
