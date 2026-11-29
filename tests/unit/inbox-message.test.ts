import { describe, expect, test } from 'bun:test';
import { InboxMessage } from '../../src/domain/entities/inbox-message';

function props() {
  return {
    messageId: 'message-1',
    consumerName: 'wager-consumer',
    payloadHash: 'hash-1',
    receivedAt: new Date('2026-11-28T10:00:00Z'),
  };
}

describe('InboxMessage', () => {
  test('receives an unprocessed message', () => {
    const message = InboxMessage.receive(props());

    expect(message.isProcessed()).toBe(false);
    expect(message.processedAt).toBeUndefined();
  });

  test('marks a message as processed', () => {
    const message = InboxMessage.receive(props());
    const now = new Date('2026-11-28T10:01:00Z');

    message.markProcessed(now);

    expect(message.isProcessed()).toBe(true);
    expect(message.processedAt).toEqual(now);
  });

  test('preserves the original processing timestamp', () => {
    const message = InboxMessage.receive(props());
    const first = new Date('2026-11-28T10:01:00Z');

    message.markProcessed(first);
    message.markProcessed(new Date('2026-11-28T10:02:00Z'));

    expect(message.processedAt).toEqual(first);
  });

  test('identifies matching and divergent payloads', () => {
    const message = InboxMessage.receive(props());

    expect(message.matchesPayload('hash-1')).toBe(true);
    expect(message.matchesPayload('hash-2')).toBe(false);
  });

  test('rejects missing message identifiers', () => {
    expect(() =>
      InboxMessage.receive({
        ...props(),
        messageId: '',
      }),
    ).toThrow();
  });

  test('rehydrates a processed message', () => {
    const message = InboxMessage.rehydrate({
      ...props(),
      processedAt: new Date(),
    });

    expect(message.isProcessed()).toBe(true);
  });

  test('protects timestamps from external mutation', () => {
    const input = props();
    const message = InboxMessage.receive(input);

    const original = message.receivedAt.getTime();

    input.receivedAt.setFullYear(2000);
    message.receivedAt.setFullYear(2001);

    expect(message.receivedAt.getTime()).toBe(original);
  });
});
