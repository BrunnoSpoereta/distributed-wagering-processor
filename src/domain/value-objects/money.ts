import Decimal from 'decimal.js';
import {
  CurrencyMismatchError,
  InvalidMoneyError,
} from '../errors/domain.error';

export interface MoneyProps {
  amount: string;
  currency: string;
}

const MoneyDecimal = Decimal.clone({
  precision: 50,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export class Money {
  private constructor(
    private readonly value: Decimal,
    public readonly currency: string,
  ) {}

  static from(props: MoneyProps): Money {
    if (
      typeof props.amount !== 'string' ||
      !/^\d+(?:\.\d{1,2})?$/.test(props.amount)
    ) {
      throw new InvalidMoneyError(
        'Amount must be a non-negative decimal string with up to two decimal places',
      );
    }

    if (
      typeof props.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(props.currency)
    ) {
      throw new InvalidMoneyError(
        'Currency must be a three-letter uppercase code',
      );
    }

    const value = new MoneyDecimal(props.amount);

    if (value.greaterThan('999999999999999999.99')) {
      throw new InvalidMoneyError(
        'Amount exceeds the supported monetary limit',
      );
    }

    return new Money(value, props.currency);
  }

  static zero(currency: string): Money {
    return Money.from({
      amount: '0.00',
      currency,
    });
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);

    return this.withValue(this.value.plus(other.value));
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);

    return this.withValue(this.value.minus(other.value));
  }

  negate(): Money {
    return this.withValue(this.value.negated());
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  isPositive(): boolean {
    return this.value.greaterThan(0);
  }

  isNegative(): boolean {
    return this.value.lessThan(0);
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);

    return this.value.lessThan(other.value);
  }

  equals(other: Money): boolean {
    this.assertSameCurrency(other);

    return this.value.equals(other.value);
  }

  toJSON(): MoneyProps {
    return {
      amount: this.value.toFixed(2),
      currency: this.currency,
    };
  }

  toString(): string {
    return this.value.toFixed(2);
  }

  private withValue(value: Decimal): Money {
    if (value.abs().greaterThan('999999999999999999.99')) {
      throw new InvalidMoneyError(
        'Amount exceeds the supported monetary limit',
      );
    }

    return new Money(value, this.currency);
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }
}
