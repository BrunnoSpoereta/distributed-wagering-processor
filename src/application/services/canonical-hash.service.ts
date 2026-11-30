import { createHash } from 'node:crypto';

import type { WagerTransactionRequestDto } from '../dto/wager-transaction.dto';

import { Money } from '../../domain/value-objects/money';

type CanonicalValue =
  | string
  | boolean
  | null
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

export class CanonicalHashService {
  static canonicalize(input: WagerTransactionRequestDto): string {
    const money = Money.from(input.money);

    const businessPayload: CanonicalValue = {
      providerId: input.providerId,
      externalTransactionId: input.externalTransactionId,

      playerId: input.playerId.toLowerCase(),
      walletId: input.walletId.toLowerCase(),

      roundId: input.roundId,
      gameId: input.gameId,
      kind: input.kind,

      money: {
        amount: money.toJSON().amount,
        currency: money.currency,
      },

      referenceExternalTransactionId:
        input.referenceExternalTransactionId ?? null,
    };

    return this.serialize(businessPayload);
  }

  static hash(input: WagerTransactionRequestDto): string {
    const canonicalPayload = this.canonicalize(input);

    return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
  }

  private static serialize(value: CanonicalValue): string {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.serialize(item)).join(',')}]`;
    }

    const sortedKeys = Object.keys(value).sort();

    const properties = sortedKeys.map(
      (key) => `${JSON.stringify(key)}:${this.serialize(value[key])}`,
    );

    return `{${properties.join(',')}}`;
  }
}
