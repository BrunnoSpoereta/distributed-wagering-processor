import { IntegrationEvent } from '../events/integration-event';
import { DomainError } from '../errors/domain.error';

export interface OutboxMessageState {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: Readonly<Record<string, unknown>>;
  occurredAt: Date;
  attempts: number;
  nextAttemptAt?: Date;
  publishedAt?: Date;
}

export class OutboxMessage {
  private readonly _payload: Readonly<Record<string, unknown>>;
  private readonly _occurredAt: Date;
  private _nextAttemptAt?: Date;
  private _publishedAt?: Date;

  private constructor(
    public readonly id: string,
    public readonly aggregateId: string,
    public readonly eventType: string,
    payload: Readonly<Record<string, unknown>>,
    occurredAt: Date,
    private _attempts: number,
    nextAttemptAt?: Date,
    publishedAt?: Date,
  ) {
    this._payload = structuredClone(payload);
    this._occurredAt = new Date(occurredAt.getTime());

    this._nextAttemptAt = nextAttemptAt
      ? new Date(nextAttemptAt.getTime())
      : undefined;

    this._publishedAt = publishedAt
      ? new Date(publishedAt.getTime())
      : undefined;
  }

  static enqueue<T>(event: IntegrationEvent<T>): OutboxMessage {
    return OutboxMessage.rehydrate({
      id: event.eventId,
      aggregateId: event.aggregateId,
      eventType: event.eventType,
      payload: { ...event.toJSON() },
      occurredAt: event.occurredAt,
      attempts: 0,
    });
  }

  static rehydrate(state: OutboxMessageState): OutboxMessage {
    return new OutboxMessage(
      state.id,
      state.aggregateId,
      state.eventType,
      state.payload,
      state.occurredAt,
      state.attempts,
      state.nextAttemptAt,
      state.publishedAt,
    );
  }

  get payload(): Readonly<Record<string, unknown>> {
    return structuredClone(this._payload);
  }

  get occurredAt(): Date {
    return new Date(this._occurredAt.getTime());
  }

  get attempts(): number {
    return this._attempts;
  }

  get nextAttemptAt(): Date | undefined {
    return this._nextAttemptAt
      ? new Date(this._nextAttemptAt.getTime())
      : undefined;
  }

  get publishedAt(): Date | undefined {
    return this._publishedAt
      ? new Date(this._publishedAt.getTime())
      : undefined;
  }

  isPending(): boolean {
    return this._publishedAt === undefined;
  }

  isDue(now: Date): boolean {
    return (
      this.isPending() &&
      (!this._nextAttemptAt || this._nextAttemptAt.getTime() <= now.getTime())
    );
  }

  markPublished(at: Date): void {
    if (!this.isPending()) {
      return;
    }

    this._publishedAt = new Date(at.getTime());
    this._nextAttemptAt = undefined;
  }

  scheduleRetry(now: Date): void {
    if (!this.isPending()) {
      throw new DomainError(
        'OUTBOX_ALREADY_PUBLISHED',
        'Cannot retry an already published event',
      );
    }

    this._attempts += 1;

    const delayMs = Math.min(
      1000 * 2 ** Math.min(this._attempts - 1, 20),
      300000,
    );

    this._nextAttemptAt = new Date(now.getTime() + delayMs);
  }
}
