import { describe, expect, test } from 'bun:test';

import {
  WAGER_TRANSACTION_REQUESTED,
  WAGER_CONSUMER_NAME,
  type WagerTransactionMessageDto,
} from '../../src/application/dto/wager-message.dto';

import { WagerMessageParserService } from '../../src/application/services/wager-message-parser.service';

import { InboxHashService } from '../../src/application/services/inbox-hash.service';

import { CanonicalHashService } from '../../src/application/services/canonical-hash.service';

import {
  InvalidMessageError,
  UnsupportedMessageTypeError,
  PermanentMessagingError,
  InboxPayloadConflictError,
} from '../../src/application/errors/messaging.error';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

const PLAYER_ID = '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1';

const WALLET_ID = '0192f291-27dd-7d3f-8071-5f8685deef37';

function message(): WagerTransactionMessageDto {
  return {
    messageId: 'msg-123',

    type: WAGER_TRANSACTION_REQUESTED,

    occurredAt: '2026-11-30T12:00:00.000Z',

    data: {
      providerId: 'provider-a',

      externalTransactionId: 'transaction-123',

      idempotencyKey: 'provider-a:transaction-123',

      playerId: PLAYER_ID,

      walletId: WALLET_ID,

      roundId: 'round-987',

      gameId: 'fortune-chimp',

      kind: WagerTransactionKind.Bet,

      money: {
        amount: '25.00',

        currency: 'BRL',
      },
    },
  };
}

function parse(input: unknown): WagerTransactionMessageDto {
  return WagerMessageParserService.parse(JSON.stringify(input));
}

describe('WagerMessageParserService', () => {
  test('parses a valid wager message', () => {
    const input = message();

    expect(parse(input)).toEqual(input);
  });

  test('rejects a missing message body', () => {
    expect(() => WagerMessageParserService.parse(undefined)).toThrow(
      InvalidMessageError,
    );
  });

  test('rejects an empty message body', () => {
    expect(() => WagerMessageParserService.parse('   ')).toThrow(
      InvalidMessageError,
    );
  });

  test('rejects malformed JSON', () => {
    expect(() => WagerMessageParserService.parse('{"messageId":')).toThrow(
      InvalidMessageError,
    );
  });

  test('rejects non-object envelopes', () => {
    expect(() => parse(null)).toThrow(InvalidMessageError);

    expect(() => parse([])).toThrow(InvalidMessageError);
  });

  test('rejects a missing message identifier', () => {
    const { messageId: omittedMessageId, ...input } = message();

    expect(omittedMessageId).toBe('msg-123');

    expect(() => parse(input)).toThrow(InvalidMessageError);
  });

  test('rejects invalid message identifiers', () => {
    expect(() =>
      parse({
        ...message(),

        messageId: '   ',
      }),
    ).toThrow(InvalidMessageError);

    expect(() =>
      parse({
        ...message(),

        messageId: 'x'.repeat(256),
      }),
    ).toThrow(InvalidMessageError);
  });

  test('rejects unsupported message types', () => {
    expect(() =>
      parse({
        ...message(),

        type: 'UnknownEvent',
      }),
    ).toThrow(UnsupportedMessageTypeError);
  });

  test('rejects invalid timestamps', () => {
    expect(() =>
      parse({
        ...message(),

        occurredAt: 'invalid-date',
      }),
    ).toThrow(InvalidMessageError);
  });

  test('rejects impossible calendar dates', () => {
    expect(() =>
      parse({
        ...message(),

        occurredAt: '2026-02-30T12:00:00.000Z',
      }),
    ).toThrow(InvalidMessageError);
  });

  test('normalizes timestamps without milliseconds', () => {
    const parsed = parse({
      ...message(),

      occurredAt: '2026-11-30T12:00:00Z',
    });

    expect(parsed.occurredAt).toBe('2026-11-30T12:00:00.000Z');
  });

  test('rejects missing message data', () => {
    expect(() =>
      parse({
        ...message(),

        data: undefined,
      }),
    ).toThrow(InvalidMessageError);
  });

  test('rejects missing financial idempotency keys', () => {
    const input = message();

    expect(() =>
      parse({
        ...input,

        data: {
          ...input.data,

          idempotencyKey: undefined,
        },
      }),
    ).toThrow(InvalidMessageError);
  });

  test('rejects external OPENING transactions', () => {
    const input = message();

    input.data.kind = WagerTransactionKind.Opening;

    expect(() => parse(input)).toThrow(InvalidMessageError);
  });

  test('rejects invalid financial amounts', () => {
    const input = message();

    input.data.money.amount = '-25.00';

    expect(() => parse(input)).toThrow(InvalidMessageError);
  });

  test('normalizes monetary amounts', () => {
    const input = message();

    input.data.money.amount = '25';

    const parsed = parse(input);

    expect(parsed.data.money.amount).toBe('25.00');
  });

  test('rejects REFUND without a reference', () => {
    const input = message();

    input.data.kind = WagerTransactionKind.Refund;

    expect(() => parse(input)).toThrow(InvalidMessageError);
  });

  test('accepts REFUND containing a valid reference identifier', () => {
    const input = message();

    input.data.kind = WagerTransactionKind.Refund;

    input.data.referenceExternalTransactionId = 'original-bet';

    const parsed = parse(input);

    expect(parsed.data.referenceExternalTransactionId).toBe('original-bet');
  });
});

describe('InboxHashService', () => {
  test('generates a SHA-256 hexadecimal hash', () => {
    const hash = InboxHashService.hash(message());

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  test('generates identical hashes for redelivered messages', () => {
    const first = parse(message());

    const second = parse(message());

    expect(InboxHashService.hash(first)).toBe(InboxHashService.hash(second));
  });

  test('generates different hashes for modified financial payloads', () => {
    const first = message();

    const second = message();

    second.data.money.amount = '30.00';

    expect(InboxHashService.hash(first)).not.toBe(
      InboxHashService.hash(second),
    );
  });

  test('detects changes to the idempotency key', () => {
    const first = message();

    const second = message();

    second.data.idempotencyKey = 'different-key';

    expect(InboxHashService.hash(first)).not.toBe(
      InboxHashService.hash(second),
    );

    expect(CanonicalHashService.hash(first.data)).toBe(
      CanonicalHashService.hash(second.data),
    );
  });

  test('distinguishes new messages for the same financial operation', () => {
    const first = message();

    const second = message();

    second.messageId = 'msg-456';

    expect(InboxHashService.hash(first)).not.toBe(
      InboxHashService.hash(second),
    );

    expect(CanonicalHashService.hash(first.data)).toBe(
      CanonicalHashService.hash(second.data),
    );
  });
});

describe('Messaging contracts', () => {
  test('classifies invalid and conflicting messages as permanent errors', () => {
    const errors = [
      new InvalidMessageError('Invalid payload'),

      new UnsupportedMessageTypeError(),

      new InboxPayloadConflictError(),
    ];

    for (const error of errors) {
      expect(error).toBeInstanceOf(PermanentMessagingError);
    }

    expect(errors[0].code).toBe('INVALID_MESSAGE');

    expect(errors[1].code).toBe('UNSUPPORTED_MESSAGE_TYPE');

    expect(errors[2].code).toBe('INBOX_PAYLOAD_CONFLICT');
  });

  test('uses a stable logical consumer name', () => {
    expect(WAGER_CONSUMER_NAME).toBe('wager-transaction-consumer');
  });
});
