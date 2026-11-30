import { Money } from '../../domain/value-objects/money';

import { WagerTransactionKind } from '../../domain/enums/wager-transaction-kind.enum';

import { InvalidWagerTransactionError } from '../../domain/errors/domain.error';

import type { ProcessWagerTransactionDto } from '../dto/wager-transaction.dto';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class WagerRequestValidatorService {
  static validate(
    body: unknown,
    idempotencyKey: unknown,
  ): ProcessWagerTransactionDto {
    if (!this.isRecord(body)) {
      throw new InvalidWagerTransactionError('Request body must be an object');
    }

    const key = this.requireString(idempotencyKey, 'idempotencyKey');

    const providerId = this.requireString(body.providerId, 'providerId');

    if (providerId === '__internal__') {
      throw new InvalidWagerTransactionError('Internal provider is reserved');
    }

    if (key.startsWith('opening:')) {
      throw new InvalidWagerTransactionError(
        'Opening idempotency keys are reserved',
      );
    }

    const externalTransactionId = this.requireString(
      body.externalTransactionId,
      'externalTransactionId',
    );

    const playerId = this.requireUuid(body.playerId, 'playerId');

    const walletId = this.requireUuid(body.walletId, 'walletId');

    const roundId = this.requireString(body.roundId, 'roundId');

    const gameId = this.requireString(body.gameId, 'gameId');

    const kind = this.requireKind(body.kind);

    if (!this.isRecord(body.money)) {
      throw new InvalidWagerTransactionError('money must be an object');
    }

    const amount = body.money.amount;

    const currency = body.money.currency;

    if (typeof amount !== 'string') {
      throw new InvalidWagerTransactionError(
        'money.amount must be a decimal string',
      );
    }

    if (currency !== 'BRL') {
      throw new InvalidWagerTransactionError('Only BRL is supported');
    }

    const money = Money.from({
      amount,
      currency,
    });

    if (kind !== WagerTransactionKind.Loss && !money.isPositive()) {
      throw new InvalidWagerTransactionError(
        'Financial transactions require a positive amount',
      );
    }

    const referenceExternalTransactionId =
      body.referenceExternalTransactionId === undefined
        ? undefined
        : this.requireString(
            body.referenceExternalTransactionId,
            'referenceExternalTransactionId',
          );

    if (
      (kind === WagerTransactionKind.Refund ||
        kind === WagerTransactionKind.Rollback) &&
      referenceExternalTransactionId === undefined
    ) {
      throw new InvalidWagerTransactionError(
        'This transaction requires a reference',
      );
    }

    if (
      kind === WagerTransactionKind.Bet &&
      referenceExternalTransactionId !== undefined
    ) {
      throw new InvalidWagerTransactionError('BET cannot contain a reference');
    }

    if (referenceExternalTransactionId === externalTransactionId) {
      throw new InvalidWagerTransactionError(
        'Transaction cannot reference itself',
      );
    }

    return {
      providerId,
      externalTransactionId,
      playerId,
      walletId,
      roundId,
      gameId,
      kind,
      money: money.toJSON(),
      referenceExternalTransactionId,
      idempotencyKey: key,
    };
  }

  private static requireString(value: unknown, field: string): string {
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value !== value.trim() ||
      value.length > 255 ||
      value.includes('\0')
    ) {
      throw new InvalidWagerTransactionError(
        `${field} must be a non-empty string with at most 255 characters and no surrounding whitespace`,
      );
    }

    return value;
  }

  private static requireUuid(value: unknown, field: string): string {
    const result = this.requireString(value, field);

    if (!UUID_PATTERN.test(result)) {
      throw new InvalidWagerTransactionError(`${field} must be a valid UUID`);
    }

    return result.toLowerCase();
  }

  private static requireKind(value: unknown): WagerTransactionKind {
    switch (value) {
      case WagerTransactionKind.Bet:
        return WagerTransactionKind.Bet;

      case WagerTransactionKind.Win:
        return WagerTransactionKind.Win;

      case WagerTransactionKind.Loss:
        return WagerTransactionKind.Loss;

      case WagerTransactionKind.Refund:
        return WagerTransactionKind.Refund;

      case WagerTransactionKind.Rollback:
        return WagerTransactionKind.Rollback;

      default:
        throw new InvalidWagerTransactionError(
          'Invalid or unsupported transaction kind',
        );
    }
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
