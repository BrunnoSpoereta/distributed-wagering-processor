import 'reflect-metadata';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { randomUUID } from 'node:crypto';

import { NestFactory } from '@nestjs/core';

import type { INestApplication } from '@nestjs/common';

import { AppModule } from '../../src/app.module';

import type { WalletResponseDto } from '../../src/application/dto/wallet.dto';

import type {
  ProcessWagerTransactionDto,
  WagerTransactionResponseDto,
} from '../../src/application/dto/wager-transaction.dto';

import { WagerTransactionKind } from '../../src/domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../src/domain/enums/wager-transaction-status.enum';

import { FailureCode } from '../../src/domain/enums/failure-code.enum';

let app: INestApplication;

let baseUrl: string;

beforeAll(async () => {
  app = await NestFactory.create(AppModule, {
    logger: false,
  });

  await app.listen(0, '127.0.0.1');

  baseUrl = await app.getUrl();
}, 30000);

afterAll(async () => {
  if (app) {
    await app.close();
  }
});

async function createWallet(): Promise<WalletResponseDto> {
  const response = await fetch(`${baseUrl}/wallets`, {
    method: 'POST',

    headers: {
      'Content-Type': 'application/json',
    },

    body: JSON.stringify({
      playerId: randomUUID(),

      initialBalance: {
        amount: '100.00',

        currency: 'BRL',
      },
    }),
  });

  expect(response.status).toBe(201);

  return (await response.json()) as WalletResponseDto;
}

function request(wallet: WalletResponseDto): ProcessWagerTransactionDto {
  const id = randomUUID();

  return {
    providerId: 'provider-http-test',

    externalTransactionId: id,

    idempotencyKey: `provider-http-test:${id}`,

    playerId: wallet.playerId,

    walletId: wallet.id,

    roundId: 'round-http',

    gameId: 'game-http',

    kind: WagerTransactionKind.Bet,

    money: {
      amount: '25.00',

      currency: 'BRL',
    },
  };
}

function submit(
  input: ProcessWagerTransactionDto,

  includeKey = true,
): Promise<Response> {
  const {
    idempotencyKey,

    ...body
  } = input;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (includeKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  return fetch(`${baseUrl}/wagering/transactions`, {
    method: 'POST',

    headers,

    body: JSON.stringify(body),
  });
}

async function readResult(
  response: Response,
): Promise<WagerTransactionResponseDto> {
  return (await response.json()) as WagerTransactionResponseDto;
}

describe('Wagering HTTP API', () => {
  test('returns 201 for a successfully processed BET', async () => {
    const wallet = await createWallet();

    const response = await submit(request(wallet));

    expect(response.status).toBe(201);

    expect(response.headers.get('X-Correlation-Id')).not.toBeNull();

    const result = await readResult(response);

    expect(result.status).toBe(WagerTransactionStatus.Processed);

    expect(result.balance?.amount).toBe('75.00');
  });

  test('returns 200 for an idempotent replay', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const first = await readResult(await submit(input));

    const response = await submit(input);

    expect(response.status).toBe(200);

    const replay = await readResult(response);

    expect(replay.transactionId).toBe(first.transactionId);

    expect(replay.idempotentReplay).toBe(true);
  });

  test('returns 409 for an idempotency conflict', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const first = await submit(input);

    expect(first.status).toBe(201);

    await first.json();

    const response = await submit({
      ...input,

      money: {
        amount: '30.00',

        currency: 'BRL',
      },
    });

    expect(response.status).toBe(409);

    await response.json();
  });

  test('returns 400 when the idempotency header is missing', async () => {
    const wallet = await createWallet();

    const response = await submit(request(wallet), false);

    expect(response.status).toBe(400);

    await response.json();
  });

  test('returns 422 for insufficient funds', async () => {
    const wallet = await createWallet();

    const response = await submit({
      ...request(wallet),

      money: {
        amount: '200.00',

        currency: 'BRL',
      },
    });

    expect(response.status).toBe(422);

    const result = await readResult(response);

    expect(result.status).toBe(WagerTransactionStatus.Rejected);

    expect(result.failureCode).toBe(FailureCode.InsufficientFunds);
  });

  test('returns 202 for a pending reference', async () => {
    const wallet = await createWallet();

    const response = await submit({
      ...request(wallet),

      kind: WagerTransactionKind.Refund,

      referenceExternalTransactionId: randomUUID(),
    });

    expect(response.status).toBe(202);

    const result = await readResult(response);

    expect(result.status).toBe(WagerTransactionStatus.PendingReference);
  });

  test('retrieves a transaction by its internal and external identifiers', async () => {
    const wallet = await createWallet();

    const input = request(wallet);

    const created = await readResult(await submit(input));

    const byId = await fetch(
      `${baseUrl}/wagering/transactions/${created.transactionId}`,
    );

    expect(byId.status).toBe(200);

    const internalResult = await readResult(byId);

    expect(internalResult.transactionId).toBe(created.transactionId);

    const byExternalId = await fetch(
      `${baseUrl}/providers/${input.providerId}/wagering/transactions/${input.externalTransactionId}`,
    );

    expect(byExternalId.status).toBe(200);

    const externalResult = await readResult(byExternalId);

    expect(externalResult.transactionId).toBe(created.transactionId);
  });

  test('returns 404 for an unknown transaction', async () => {
    const response = await fetch(
      `${baseUrl}/wagering/transactions/${randomUUID()}`,
    );

    expect(response.status).toBe(404);

    await response.json();
  });

  test('returns 400 for an invalid internal identifier', async () => {
    const response = await fetch(`${baseUrl}/wagering/transactions/invalid-id`);

    expect(response.status).toBe(400);

    await response.json();
  });
  test('exposes reconciliation over HTTP and reports zero difference', async () => {
    const wallet = await createWallet();
    await readResult(await submit(request(wallet)));
    const response = await fetch(
      `${baseUrl}/wallets/${wallet.id}/reconciliation`,
      { method: 'POST' },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      consistent: boolean;
      difference: { amount: string };
      checkedEntries: number;
    };
    expect(body.consistent).toBe(true);
    expect(body.difference.amount).toBe('0.00');
    expect(body.checkedEntries).toBe(2);
  });

  test('exposes Prometheus metrics', async () => {
    const response = await fetch(`${baseUrl}/metrics`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('wager_transactions_total');
  });
});
