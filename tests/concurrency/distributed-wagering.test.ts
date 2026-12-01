import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { randomUUID } from 'node:crypto';

import type {
  WalletResponseDto,
  WalletLedgerResponseDto,
} from '../../src/application/dto/wallet.dto';

import type {
  ProcessWagerTransactionDto,
  WagerTransactionResponseDto,
} from '../../src/application/dto/wager-transaction.dto';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { LedgerDirection } from '../../src/domain/enums/ledger-direction.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

const PORTS = [3001, 3002, 3003];

const processes = new Map<number, ReturnType<typeof Bun.spawn>>();

interface HttpResult {
  httpStatus: number;
  body: WagerTransactionResponseDto;
}

function baseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

async function waitForReady(port: number): Promise<void> {
  const deadline = Date.now() + 30000;

  while (Date.now() < deadline) {
    const child = processes.get(port);

    if (!child || child.exitCode !== null) {
      throw new Error(`Application on port ${port} exited prematurely`);
    }

    try {
      const response = await fetch(`${baseUrl(port)}/health/ready`, {
        signal: AbortSignal.timeout(1500),
      });

      await response.text();

      if (response.ok) {
        return;
      }
    } catch {
      // Application is still starting.
    }

    await Bun.sleep(250);
  }

  throw new Error(`Application on port ${port} did not become ready`);
}

async function startInstance(port: number): Promise<void> {
  if (processes.has(port)) {
    throw new Error(`Application on port ${port} already exists`);
  }

  const child = Bun.spawn([process.execPath, 'dist/main.js'], {
    cwd: process.cwd(),

    env: {
      ...process.env,

      PORT: String(port),

      NODE_ENV: 'test',
      SQS_CONSUMER_ENABLED: 'false',
      BACKGROUND_WORKERS_ENABLED: 'false',
    },

    stdin: 'ignore',

    stdout: 'ignore',

    stderr: 'inherit',
  });

  processes.set(port, child);

  await waitForReady(port);
}

async function stopInstance(port: number): Promise<void> {
  const child = processes.get(port);

  if (!child) {
    return;
  }

  if (child.exitCode === null) {
    child.kill();
  }

  await child.exited;

  processes.delete(port);
}

async function stopAll(): Promise<void> {
  await Promise.all([...processes.keys()].map((port) => stopInstance(port)));
}

beforeAll(async () => {
  try {
    await Promise.all(PORTS.map((port) => startInstance(port)));
  } catch (error: unknown) {
    await stopAll();

    throw error;
  }
}, 60000);

afterAll(async () => {
  await stopAll();
}, 15000);

async function createWallet(
  amount = '100.00',
  port = PORTS[0],
): Promise<WalletResponseDto> {
  const response = await fetch(
    `${baseUrl(port)}/wallets`,

    {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',
      },

      body: JSON.stringify({
        playerId: randomUUID(),

        initialBalance: {
          amount,

          currency: 'BRL',
        },
      }),

      signal: AbortSignal.timeout(15000),
    },
  );

  expect(response.status).toBe(201);

  return (await response.json()) as WalletResponseDto;
}

async function getWallet(
  walletId: string,

  port = PORTS[0],
): Promise<WalletResponseDto> {
  const response = await fetch(
    `${baseUrl(port)}/wallets/${walletId}`,

    {
      signal: AbortSignal.timeout(15000),
    },
  );

  expect(response.status).toBe(200);

  return (await response.json()) as WalletResponseDto;
}

async function getLedger(
  walletId: string,

  port = PORTS[0],
): Promise<WalletLedgerResponseDto> {
  const response = await fetch(
    `${baseUrl(port)}/wallets/${walletId}/ledger?limit=100`,

    {
      signal: AbortSignal.timeout(15000),
    },
  );

  expect(response.status).toBe(200);

  return (await response.json()) as WalletLedgerResponseDto;
}

function request(
  wallet: WalletResponseDto,

  overrides: Partial<ProcessWagerTransactionDto> = {},
): ProcessWagerTransactionDto {
  const id = randomUUID();

  return {
    providerId: 'provider-distributed',

    externalTransactionId: id,

    idempotencyKey: `provider-distributed:${id}`,

    playerId: wallet.playerId,

    walletId: wallet.id,

    roundId: 'round-distributed',

    gameId: 'game-distributed',

    kind: WagerTransactionKind.Bet,

    money: {
      amount: '25.00',

      currency: 'BRL',
    },

    ...overrides,
  };
}

async function submit(
  input: ProcessWagerTransactionDto,

  port: number,
): Promise<HttpResult> {
  const {
    idempotencyKey,

    ...body
  } = input;

  const response = await fetch(
    `${baseUrl(port)}/wagering/transactions`,

    {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',

        'Idempotency-Key': idempotencyKey,
      },

      body: JSON.stringify(body),

      signal: AbortSignal.timeout(30000),
    },
  );

  return {
    httpStatus: response.status,

    body: (await response.json()) as WagerTransactionResponseDto,
  };
}

describe('Distributed wagering processor', () => {
  test('runs three independent application processes', async () => {
    expect(processes.size).toBe(3);

    const pids = new Set([...processes.values()].map((child) => child.pid));

    expect(pids.size).toBe(3);

    const responses = await Promise.all(
      PORTS.map((port) =>
        fetch(`${baseUrl(port)}/health/ready`, {
          signal: AbortSignal.timeout(5000),
        }),
      ),
    );

    for (const response of responses) {
      expect(response.status).toBe(200);

      await response.text();
    }
  });

  test('processes 50 duplicate requests across three independent instances exactly once', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const results = await Promise.all(
      Array.from(
        { length: 50 },

        (_, index) =>
          submit(
            input,

            PORTS[index % PORTS.length],
          ),
      ),
    );

    const originals = results.filter((result) => result.httpStatus === 201);

    const replays = results.filter((result) => result.httpStatus === 200);

    expect(originals).toHaveLength(1);

    expect(replays).toHaveLength(49);

    expect(originals[0].body.idempotentReplay).toBe(false);

    expect(replays.every((result) => result.body.idempotentReplay)).toBe(true);

    const transactionIds = new Set(
      results.map((result) => result.body.transactionId),
    );

    expect(transactionIds.size).toBe(1);

    for (const result of results) {
      expect(result.body.status).toBe(WagerTransactionStatus.Processed);

      expect(result.body.balance?.amount).toBe('75.00');
    }

    const updated = await getWallet(
      wallet.id,

      PORTS[2],
    );

    expect(updated.balance.amount).toBe('75.00');

    expect(updated.version).toBe(2);

    const ledger = await getLedger(
      wallet.id,

      PORTS[1],
    );

    const debits = ledger.items.filter(
      (entry) => entry.direction === LedgerDirection.Debit,
    );

    expect(debits).toHaveLength(1);

    expect(debits[0].money.amount).toBe('25.00');

    expect(ledger.items).toHaveLength(2);
  }, 60000);

  test('prevents concurrent overdraft across independent processes', async () => {
    const wallet = await createWallet('100.00');

    const first = request(wallet, {
      money: {
        amount: '80.00',

        currency: 'BRL',
      },
    });

    const second = request(wallet, {
      money: {
        amount: '80.00',

        currency: 'BRL',
      },
    });

    const results = await Promise.all([
      submit(first, PORTS[0]),

      submit(second, PORTS[1]),
    ]);

    const processed = results.filter(
      (result) =>
        result.httpStatus === 201 &&
        result.body.status === WagerTransactionStatus.Processed,
    );

    const rejected = results.filter(
      (result) =>
        result.httpStatus === 422 &&
        result.body.status === WagerTransactionStatus.Rejected,
    );

    expect(processed).toHaveLength(1);

    expect(rejected).toHaveLength(1);

    expect(rejected[0].body.failureCode).toBe(FailureCode.InsufficientFunds);

    const updated = await getWallet(
      wallet.id,

      PORTS[2],
    );

    expect(updated.balance.amount).toBe('20.00');

    expect(updated.version).toBe(2);

    const ledger = await getLedger(wallet.id);

    const debits = ledger.items.filter(
      (entry) => entry.direction === LedgerDirection.Debit,
    );

    expect(debits).toHaveLength(1);

    expect(debits[0].money.amount).toBe('80.00');
  }, 30000);

  test('processes independent wallets across all three instances', async () => {
    const wallets = await Promise.all(
      PORTS.map((port) => createWallet('100.00', port)),
    );

    const results = await Promise.all(
      wallets.map((wallet, index) =>
        submit(
          request(wallet),

          PORTS[index],
        ),
      ),
    );

    for (const result of results) {
      expect(result.httpStatus).toBe(201);

      expect(result.body.status).toBe(WagerTransactionStatus.Processed);

      expect(result.body.balance?.amount).toBe('75.00');
    }

    const updatedWallets = await Promise.all(
      wallets.map((wallet, index) =>
        getWallet(
          wallet.id,

          PORTS[index],
        ),
      ),
    );

    for (const wallet of updatedWallets) {
      expect(wallet.balance.amount).toBe('75.00');

      expect(wallet.version).toBe(2);
    }

    const ledgers = await Promise.all(
      wallets.map((wallet) => getLedger(wallet.id)),
    );

    for (const ledger of ledgers) {
      expect(
        ledger.items.filter(
          (entry) => entry.direction === LedgerDirection.Debit,
        ),
      ).toHaveLength(1);
    }
  }, 30000);

  test('protects global idempotency keys across different wallets', async () => {
    const firstWallet = await createWallet();

    const secondWallet = await createWallet();

    const sharedKey = `distributed-conflict:${randomUUID()}`;

    const first = request(firstWallet, {
      idempotencyKey: sharedKey,
    });

    const second = request(secondWallet, {
      idempotencyKey: sharedKey,
    });

    const results = await Promise.all([
      submit(first, PORTS[0]),

      submit(second, PORTS[1]),
    ]);

    expect(results.filter((result) => result.httpStatus === 201)).toHaveLength(
      1,
    );

    const conflicts = results.filter((result) => result.httpStatus === 409);

    expect(conflicts).toHaveLength(1);

    expect(conflicts[0].body.failureCode).toBe(FailureCode.IdempotencyConflict);

    const firstUpdated = await getWallet(firstWallet.id);

    const secondUpdated = await getWallet(secondWallet.id);

    const balances = [
      firstUpdated.balance.amount,

      secondUpdated.balance.amount,
    ].sort();

    expect(balances).toEqual(['100.00', '75.00']);

    const ledgers = await Promise.all([
      getLedger(firstWallet.id),

      getLedger(secondWallet.id),
    ]);

    const debits = ledgers
      .flatMap((ledger) => ledger.items)
      .filter((entry) => entry.direction === LedgerDirection.Debit);

    expect(debits).toHaveLength(1);
  }, 30000);

  test('allows only one REFUND across three independent instances', async () => {
    const wallet = await createWallet();

    const bet = request(wallet);

    const original = await submit(
      bet,

      PORTS[0],
    );

    expect(original.httpStatus).toBe(201);

    const results = await Promise.all(
      PORTS.map((port) =>
        submit(
          request(wallet, {
            kind: WagerTransactionKind.Refund,

            referenceExternalTransactionId: bet.externalTransactionId,
          }),

          port,
        ),
      ),
    );

    const processed = results.filter((result) => result.httpStatus === 201);

    const rejected = results.filter((result) => result.httpStatus === 422);

    expect(processed).toHaveLength(1);

    expect(rejected).toHaveLength(2);

    for (const result of rejected) {
      expect(result.body.failureCode).toBe(
        FailureCode.ReferenceAlreadyReversed,
      );
    }

    const updated = await getWallet(wallet.id);

    expect(updated.balance.amount).toBe('100.00');

    expect(updated.version).toBe(3);

    const ledger = await getLedger(wallet.id);

    expect(ledger.items).toHaveLength(3);

    expect(
      ledger.items.filter(
        (entry) => entry.direction === LedgerDirection.Credit,
      ),
    ).toHaveLength(2);

    expect(
      ledger.items.filter((entry) => entry.direction === LedgerDirection.Debit),
    ).toHaveLength(1);
  }, 30000);

  test('preserves idempotency after an application restart', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const original = await submit(
      input,

      PORTS[0],
    );

    expect(original.httpStatus).toBe(201);

    expect(original.body.balance?.amount).toBe('75.00');

    await stopInstance(PORTS[0]);

    await startInstance(PORTS[0]);

    const replay = await submit(
      input,

      PORTS[0],
    );

    expect(replay.httpStatus).toBe(200);

    expect(replay.body).toEqual({
      ...original.body,

      idempotentReplay: true,
    });

    const updated = await getWallet(
      wallet.id,

      PORTS[2],
    );

    expect(updated.balance.amount).toBe('75.00');

    expect(updated.version).toBe(2);

    const ledger = await getLedger(wallet.id);

    expect(
      ledger.items.filter((entry) => entry.direction === LedgerDirection.Debit),
    ).toHaveLength(1);
  }, 60000);
});
