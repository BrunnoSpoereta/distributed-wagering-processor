import { describe, expect, test } from 'bun:test';

import { CanonicalHashService } from '../../src/application/services/canonical-hash.service';

import { WagerRequestValidatorService } from '../../src/application/services/wager-request-validator.service';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import {
  InvalidMoneyError,
  InvalidWagerTransactionError,
} from '../../src/domain/errors/domain.error';

import type { WagerTransactionRequestDto } from '../../src/application/dto/wager-transaction.dto';

const WALLET_ID = '0192f291-27dd-7d3f-8071-5f8685deef37';

const PLAYER_ID = '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1';

const IDEMPOTENCY_KEY = 'provider-a:transaction-123';

function request(
  overrides: Partial<WagerTransactionRequestDto> = {},
): WagerTransactionRequestDto {
  return {
    providerId: 'provider-a',

    externalTransactionId: 'transaction-123',

    playerId: PLAYER_ID,

    walletId: WALLET_ID,

    roundId: 'round-987',

    gameId: 'fortune-chimp',

    kind: WagerTransactionKind.Bet,

    money: {
      amount: '25.00',
      currency: 'BRL',
    },

    ...overrides,
  };
}

describe('CanonicalHashService', () => {
  test('generates a SHA-256 hexadecimal hash', () => {
    const hash = CanonicalHashService.hash(request());

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  test('generates the same hash for identical requests', () => {
    const first = CanonicalHashService.hash(request());

    const second = CanonicalHashService.hash(request());

    expect(first).toBe(second);
  });

  test('ignores property ordering', () => {
    const original = request();

    const reordered: WagerTransactionRequestDto = {
      money: {
        currency: 'BRL',
        amount: '25.00',
      },

      kind: original.kind,

      gameId: original.gameId,

      roundId: original.roundId,

      walletId: original.walletId,

      playerId: original.playerId,

      externalTransactionId: original.externalTransactionId,

      providerId: original.providerId,
    };

    expect(CanonicalHashService.hash(original)).toBe(
      CanonicalHashService.hash(reordered),
    );
  });

  test('normalizes equivalent monetary amounts', () => {
    const first = request({
      money: {
        amount: '25',
        currency: 'BRL',
      },
    });

    const second = request({
      money: {
        amount: '25.00',
        currency: 'BRL',
      },
    });

    expect(CanonicalHashService.hash(first)).toBe(
      CanonicalHashService.hash(second),
    );
  });

  test('normalizes UUID casing', () => {
    const first = request();

    const second = request({
      playerId: PLAYER_ID.toUpperCase(),

      walletId: WALLET_ID.toUpperCase(),
    });

    expect(CanonicalHashService.hash(first)).toBe(
      CanonicalHashService.hash(second),
    );
  });

  test('generates different hashes for different amounts', () => {
    const first = request();

    const second = request({
      money: {
        amount: '26.00',
        currency: 'BRL',
      },
    });

    expect(CanonicalHashService.hash(first)).not.toBe(
      CanonicalHashService.hash(second),
    );
  });

  test('generates different hashes for different kinds', () => {
    const first = request();

    const second = request({
      kind: WagerTransactionKind.Win,
    });

    expect(CanonicalHashService.hash(first)).not.toBe(
      CanonicalHashService.hash(second),
    );
  });

  test('generates different hashes for different references', () => {
    const first = request({
      kind: WagerTransactionKind.Refund,

      referenceExternalTransactionId: 'original-bet-1',
    });

    const second = request({
      kind: WagerTransactionKind.Refund,

      referenceExternalTransactionId: 'original-bet-2',
    });

    expect(CanonicalHashService.hash(first)).not.toBe(
      CanonicalHashService.hash(second),
    );
  });

  test('excludes idempotency keys and transport metadata', () => {
    const first = {
      ...request(),

      idempotencyKey: 'key-1',

      correlationId: 'correlation-1',

      messageId: 'message-1',
    };

    const second = {
      ...request(),

      idempotencyKey: 'key-2',

      correlationId: 'correlation-2',

      messageId: 'message-2',
    };

    expect(CanonicalHashService.hash(first)).toBe(
      CanonicalHashService.hash(second),
    );
  });

  test('serializes fields in canonical order', () => {
    const canonical = CanonicalHashService.canonicalize(request());

    expect(canonical).toBe(
      '{"externalTransactionId":"transaction-123",' +
        '"gameId":"fortune-chimp",' +
        '"kind":"BET",' +
        '"money":{"amount":"25.00","currency":"BRL"},' +
        `"playerId":"${PLAYER_ID}",` +
        '"providerId":"provider-a",' +
        '"referenceExternalTransactionId":null,' +
        '"roundId":"round-987",' +
        `"walletId":"${WALLET_ID}"}`,
    );
  });
});

describe('WagerRequestValidatorService', () => {
  test('accepts a valid BET', () => {
    const result = WagerRequestValidatorService.validate(
      request(),
      IDEMPOTENCY_KEY,
    );

    expect(result.kind).toBe(WagerTransactionKind.Bet);

    expect(result.money.amount).toBe('25.00');

    expect(result.idempotencyKey).toBe(IDEMPOTENCY_KEY);
  });

  test('rejects a missing idempotency key', () => {
    expect(() =>
      WagerRequestValidatorService.validate(request(), undefined),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects an invalid wallet UUID', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          walletId: 'invalid-wallet-id',
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects external OPENING requests', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          kind: WagerTransactionKind.Opening,
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects the reserved internal provider', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          providerId: '__internal__',
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects numeric monetary amounts', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        {
          ...request(),

          money: {
            amount: 25,
            currency: 'BRL',
          },
        },
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects negative monetary amounts', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          money: {
            amount: '-25.00',
            currency: 'BRL',
          },
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidMoneyError);
  });

  test('rejects unsupported currency', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          money: {
            amount: '25.00',
            currency: 'USD',
          },
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects zero value BET requests', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          money: {
            amount: '0.00',
            currency: 'BRL',
          },
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('accepts a zero value LOSS', () => {
    const result = WagerRequestValidatorService.validate(
      request({
        kind: WagerTransactionKind.Loss,

        money: {
          amount: '0.00',
          currency: 'BRL',
        },
      }),
      IDEMPOTENCY_KEY,
    );

    expect(result.kind).toBe(WagerTransactionKind.Loss);

    expect(result.money.amount).toBe('0.00');
  });

  test('rejects REFUND without a reference', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          kind: WagerTransactionKind.Refund,
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects ROLLBACK without a reference', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          kind: WagerTransactionKind.Rollback,
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects BET containing a reference', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          referenceExternalTransactionId: 'original-bet',
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('rejects self-referencing transactions', () => {
    expect(() =>
      WagerRequestValidatorService.validate(
        request({
          kind: WagerTransactionKind.Refund,

          referenceExternalTransactionId: 'transaction-123',
        }),
        IDEMPOTENCY_KEY,
      ),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('accepts REFUND with a reference', () => {
    const result = WagerRequestValidatorService.validate(
      request({
        kind: WagerTransactionKind.Refund,

        referenceExternalTransactionId: 'original-bet',
      }),
      IDEMPOTENCY_KEY,
    );

    expect(result.kind).toBe(WagerTransactionKind.Refund);

    expect(result.referenceExternalTransactionId).toBe('original-bet');
  });
});
