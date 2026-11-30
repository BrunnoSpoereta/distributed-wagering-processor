import { describe, expect, test } from 'bun:test';

import { SqsVisibilityHeartbeat } from '../../src/infrastructure/messaging/sqs-visibility-heartbeat';

interface VisibilityCall {
  receiptHandle: string;

  timeoutSeconds: number;
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;

  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error('Condition was not reached');
    }

    await Bun.sleep(5);
  }
}

function setup() {
  const calls: VisibilityCall[] = [];

  const transport = {
    changeVisibility: (
      receiptHandle: string,

      timeoutSeconds: number,
    ): Promise<void> => {
      calls.push({
        receiptHandle,

        timeoutSeconds,
      });

      return Promise.resolve();
    },
  };

  const heartbeat = new SqsVisibilityHeartbeat(
    transport,

    'receipt-123',

    60,

    'broker-123',

    10,
  );

  return {
    heartbeat,

    calls,
  };
}

describe('SqsVisibilityHeartbeat', () => {
  test('extends message visibility while running', async () => {
    const { heartbeat, calls } = setup();

    heartbeat.start();

    try {
      await waitFor(() => calls.length >= 1);

      expect(calls[0]).toEqual({
        receiptHandle: 'receipt-123',

        timeoutSeconds: 60,
      });
    } finally {
      await heartbeat.stop();
    }
  });

  test('renews visibility repeatedly', async () => {
    const { heartbeat, calls } = setup();

    heartbeat.start();

    try {
      await waitFor(() => calls.length >= 3);

      expect(calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      await heartbeat.stop();
    }
  });

  test('does not renew visibility after stopping', async () => {
    const { heartbeat, calls } = setup();

    heartbeat.start();

    try {
      await waitFor(() => calls.length >= 1);
    } finally {
      await heartbeat.stop();
    }

    const previousCount = calls.length;

    await Bun.sleep(40);

    expect(calls.length).toBe(previousCount);
  });

  test('can stop before the first renewal', async () => {
    const { heartbeat, calls } = setup();

    heartbeat.start();

    await heartbeat.stop();

    expect(calls).toHaveLength(0);
  });

  test('supports repeated stop calls', async () => {
    const { heartbeat } = setup();

    heartbeat.start();

    await heartbeat.stop();

    await heartbeat.stop();

    expect(true).toBe(true);
  });

  test('continues after a visibility renewal failure', async () => {
    let attempts = 0;

    const heartbeat = new SqsVisibilityHeartbeat(
      {
        changeVisibility: (): Promise<void> => {
          attempts++;

          if (attempts === 1) {
            return Promise.reject(new Error('Temporary SQS failure'));
          }

          return Promise.resolve();
        },
      },

      'receipt-123',

      60,

      'broker-123',

      10,
    );

    heartbeat.start();

    try {
      await waitFor(() => attempts >= 2);

      expect(attempts).toBeGreaterThanOrEqual(2);
    } finally {
      await heartbeat.stop();
    }
  });

  test('waits for an active renewal before stopping', async () => {
    const deferred = Promise.withResolvers<void>();

    let renewalStarted = false;

    let stopped = false;

    const heartbeat = new SqsVisibilityHeartbeat(
      {
        changeVisibility: (): Promise<void> => {
          renewalStarted = true;

          return deferred.promise;
        },
      },

      'receipt-123',

      60,

      'broker-123',

      10,
    );

    heartbeat.start();

    try {
      await waitFor(() => renewalStarted);

      const stopping = heartbeat.stop().then(() => {
        stopped = true;
      });

      await Bun.sleep(5);

      expect(stopped).toBe(false);

      deferred.resolve(undefined);

      await stopping;

      expect(stopped).toBe(true);
    } finally {
      deferred.resolve(undefined);

      await heartbeat.stop();
    }
  });

  test('rejects invalid heartbeat intervals', () => {
    const transport = {
      changeVisibility: () => Promise.resolve(),
    };

    expect(
      () =>
        new SqsVisibilityHeartbeat(
          transport,

          'receipt-123',

          60,

          'broker-123',

          0,
        ),
    ).toThrow();

    expect(
      () =>
        new SqsVisibilityHeartbeat(
          transport,

          'receipt-123',

          60,

          'broker-123',

          60000,
        ),
    ).toThrow();
  });
});
