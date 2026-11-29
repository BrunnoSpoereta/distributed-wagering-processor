import { describe, expect, test } from 'bun:test';
import { OutboxMessage } from '../../src/domain/entities/outbox-message';
import {
  IntegrationEvent,
  type IntegrationEventProps,
} from '../../src/domain/events/integration-event';

interface TestEventData {
  amount: string;
}

class TestEvent extends IntegrationEvent<TestEventData> {
  readonly eventType = 'TestEvent';
  readonly version = 1;

  private constructor(props: IntegrationEventProps<TestEventData>) {
    super(props);
  }

  static create(): TestEvent {
    return new TestEvent({
      eventId: 'event-1',
      aggregateId: 'wallet-1',
      correlationId: 'correlation-1',
      occurredAt: new Date('2026-11-28T10:00:00Z'),
      data: {
        amount: '25.00',
      },
    });
  }
}

function message(): OutboxMessage {
  return OutboxMessage.enqueue(TestEvent.create());
}

describe('OutboxMessage', () => {
  test('enqueues a pending event', () => {
    const outbox = message();

    expect(outbox.isPending()).toBe(true);
    expect(outbox.attempts).toBe(0);
    expect(outbox.publishedAt).toBeUndefined();
  });

  test('preserves the original event identifier', () => {
    const event = TestEvent.create();
    const outbox = OutboxMessage.enqueue(event);

    expect(outbox.id).toBe(event.eventId);
    expect(outbox.payload.eventId).toBe(event.eventId);
  });

  test('new messages are immediately due', () => {
    expect(message().isDue(new Date())).toBe(true);
  });

  test('marks an event as published', () => {
    const outbox = message();
    const now = new Date();

    outbox.markPublished(now);

    expect(outbox.isPending()).toBe(false);
    expect(outbox.publishedAt).toEqual(now);
    expect(outbox.isDue(now)).toBe(false);
  });

  test('schedules the first retry after one second', () => {
    const outbox = message();
    const now = new Date();

    outbox.scheduleRetry(now);

    expect(outbox.attempts).toBe(1);
    expect(outbox.nextAttemptAt?.getTime()).toBe(now.getTime() + 1000);
  });

  test('increases retry intervals exponentially', () => {
    const outbox = message();
    const now = new Date();

    outbox.scheduleRetry(now);
    outbox.scheduleRetry(now);
    outbox.scheduleRetry(now);

    expect(outbox.attempts).toBe(3);
    expect(outbox.nextAttemptAt?.getTime()).toBe(now.getTime() + 4000);
  });

  test('caps retry intervals at five minutes', () => {
    const outbox = message();
    const now = new Date();

    for (let i = 0; i < 20; i++) {
      outbox.scheduleRetry(now);
    }

    expect(outbox.nextAttemptAt?.getTime()).toBe(now.getTime() + 300000);
  });

  test('does not retry before the scheduled time', () => {
    const outbox = message();
    const now = new Date();

    outbox.scheduleRetry(now);

    expect(outbox.isDue(now)).toBe(false);

    expect(outbox.isDue(new Date(now.getTime() + 1000))).toBe(true);
  });

  test('rejects retries for published events', () => {
    const outbox = message();

    outbox.markPublished(new Date());

    expect(() => outbox.scheduleRetry(new Date())).toThrow();
  });

  test('clears retry scheduling after publication', () => {
    const outbox = message();

    outbox.scheduleRetry(new Date());
    outbox.markPublished(new Date());

    expect(outbox.nextAttemptAt).toBeUndefined();
    expect(outbox.isPending()).toBe(false);
  });

  test('rehydrates a scheduled outbox message', () => {
    const now = new Date();

    const outbox = OutboxMessage.rehydrate({
      id: 'event-1',
      aggregateId: 'wallet-1',
      eventType: 'TestEvent',
      payload: { eventId: 'event-1' },
      occurredAt: now,
      attempts: 3,
      nextAttemptAt: new Date(now.getTime() + 4000),
    });

    expect(outbox.attempts).toBe(3);
    expect(outbox.isPending()).toBe(true);
    expect(outbox.isDue(now)).toBe(false);
  });
});
