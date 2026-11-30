import {
  WAGER_TRANSACTION_REQUESTED,
  type WagerTransactionMessageDto,
} from '../dto/wager-message.dto';

import {
  InvalidMessageError,
  UnsupportedMessageTypeError,
} from '../errors/messaging.error';

import { WagerRequestValidatorService } from './wager-request-validator.service';

import {
  InvalidMoneyError,
  InvalidWagerTransactionError,
} from '../../domain/errors/domain.error';

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export class WagerMessageParserService {
  static parse(body: unknown): WagerTransactionMessageDto {
    if (typeof body !== 'string' || body.trim().length === 0) {
      throw new InvalidMessageError(
        'Message body must be a non-empty JSON string',
      );
    }

    let envelope: unknown;

    try {
      envelope = JSON.parse(body) as unknown;
    } catch {
      throw new InvalidMessageError('Message body contains invalid JSON');
    }

    if (!this.isRecord(envelope)) {
      throw new InvalidMessageError('Message envelope must be an object');
    }

    const messageId = this.validateMessageId(envelope.messageId);

    if (envelope.type !== WAGER_TRANSACTION_REQUESTED) {
      throw new UnsupportedMessageTypeError();
    }

    const occurredAt = this.validateTimestamp(envelope.occurredAt);

    if (!this.isRecord(envelope.data)) {
      throw new InvalidMessageError('Message data must be an object');
    }

    try {
      const data = WagerRequestValidatorService.validate(
        envelope.data,
        envelope.data.idempotencyKey,
      );

      return {
        messageId,

        type: WAGER_TRANSACTION_REQUESTED,

        occurredAt,

        data,
      };
    } catch (error: unknown) {
      if (
        error instanceof InvalidMoneyError ||
        error instanceof InvalidWagerTransactionError
      ) {
        throw new InvalidMessageError(error.message);
      }

      throw error;
    }
  }

  private static validateMessageId(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value !== value.trim() ||
      value.length > 255 ||
      Array.from(value).some((character) => {
        const code = character.charCodeAt(0);

        return code <= 31 || code === 127;
      })
    ) {
      throw new InvalidMessageError(
        'messageId must be a valid non-empty identifier with at most 255 characters',
      );
    }

    return value;
  }

  private static validateTimestamp(value: unknown): string {
    if (typeof value !== 'string' || !ISO_TIMESTAMP_PATTERN.test(value)) {
      throw new InvalidMessageError(
        'occurredAt must be an ISO-8601 UTC timestamp',
      );
    }

    const timestamp = new Date(value);

    if (Number.isNaN(timestamp.getTime())) {
      throw new InvalidMessageError('occurredAt contains an invalid date');
    }

    const normalized = timestamp.toISOString();

    const normalizedInput = value.replace(
      /(?:\.(\d{1,3}))?Z$/,
      (_match: string, fraction?: string) =>
        `.${(fraction ?? '').padEnd(3, '0')}Z`,
    );

    if (normalized !== normalizedInput) {
      throw new InvalidMessageError(
        'occurredAt contains an invalid calendar date',
      );
    }

    return normalized;
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
