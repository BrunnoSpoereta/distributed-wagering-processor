import { PermanentMessagingError } from '../../application/errors/messaging.error';

import { DomainError } from '../../domain/errors/domain.error';

import { isTransientError } from '../errors/transient-error';

import type { SqsConsumerConfig } from './sqs-consumer.config';

export type SqsFailureCategory = 'PERMANENT' | 'TRANSIENT' | 'UNKNOWN';

export type SqsFailureDecision =
  | {
      action: 'DLQ';

      category: SqsFailureCategory;

      reason: string;
    }
  | {
      action: 'RETRY';

      category: SqsFailureCategory;

      reason: string;

      delaySeconds: number;
    };

const PERMANENT_DOMAIN_CODES = new Set([
  'IDEMPOTENCY_CONFLICT',
  'EXTERNAL_TRANSACTION_CONFLICT',
  'INVALID_MONEY',
  'INVALID_WAGER_TRANSACTION',
]);

export class SqsRetryPolicy {
  constructor(private readonly config: SqsConsumerConfig) {}

  getReceiveCount(value: string | undefined): number {
    const count = Number(value ?? '1');

    if (!Number.isSafeInteger(count) || count < 1) {
      return 1;
    }

    return count;
  }

  calculateDelay(receiveCount: number): number {
    const safeCount =
      Number.isSafeInteger(receiveCount) && receiveCount >= 1
        ? receiveCount
        : 1;

    const exponent = Math.min(safeCount - 1, 30);

    const delay = this.config.retryBaseDelaySeconds * 2 ** exponent;

    return Math.min(
      delay,

      this.config.retryMaxDelaySeconds,
    );
  }

  classify(error: unknown): SqsFailureCategory {
    if (error instanceof PermanentMessagingError) {
      return 'PERMANENT';
    }

    if (
      error instanceof DomainError &&
      PERMANENT_DOMAIN_CODES.has(error.code)
    ) {
      return 'PERMANENT';
    }

    if (isTransientError(error)) {
      return 'TRANSIENT';
    }

    return 'UNKNOWN';
  }

  decide(
    error: unknown,

    receiveCount: number,
  ): SqsFailureDecision {
    const category = this.classify(error);

    if (category === 'PERMANENT') {
      return {
        action: 'DLQ',

        category,

        reason: this.failureReason(error),
      };
    }

    if (receiveCount >= this.config.maxAttempts) {
      return {
        action: 'DLQ',

        category,

        reason: 'MAX_ATTEMPTS_EXCEEDED',
      };
    }

    return {
      action: 'RETRY',

      category,

      reason: this.failureReason(error),

      delaySeconds: this.calculateDelay(receiveCount),
    };
  }

  private failureReason(error: unknown): string {
    if (
      error instanceof PermanentMessagingError ||
      error instanceof DomainError
    ) {
      return error.code;
    }

    if (isTransientError(error)) {
      return 'TRANSIENT_INFRASTRUCTURE_ERROR';
    }

    return 'UNKNOWN_PROCESSING_ERROR';
  }
}
