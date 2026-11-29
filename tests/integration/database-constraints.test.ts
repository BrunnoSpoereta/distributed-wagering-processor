import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

async function executeSql(sql: string) {
  const process = Bun.spawn(
    [
      'docker',
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'wagering_user',
      '-d',
      'wagering',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      sql,
    ],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);

  return { stdout, stderr, exitCode };
}

function walletSql(id: string, playerId: string, balance = '0.00'): string {
  return `
    INSERT INTO wallets (
      id, player_id, currency, balance, version
    ) VALUES (
      '${id}', '${playerId}', 'BRL', ${balance}, 1
    );
  `;
}

function openingFixture() {
  const walletId = randomUUID();
  const playerId = randomUUID();
  const transactionId = randomUUID();
  const ledgerId = randomUUID();

  const sql = `
    ${walletSql(walletId, playerId, '100.00')}

    INSERT INTO wager_transactions (
      id, provider_id, external_transaction_id,
      idempotency_key, payload_hash,
      wallet_id, player_id, round_id,
      game_id, kind, status, amount,
      currency, processed_at
    ) VALUES (
      '${transactionId}', 'internal',
      '${transactionId}',
      'opening:${transactionId}', 'test-hash',
      '${walletId}', '${playerId}',
      'opening', 'opening',
      'OPENING', 'PROCESSED',
      100.00, 'BRL', NOW()
    );

    INSERT INTO wallet_ledger_entries (
      id, wallet_id, transaction_id,
      direction, amount, currency,
      balance_before, balance_after,
      wallet_version
    ) VALUES (
      '${ledgerId}', '${walletId}',
      '${transactionId}',
      'CREDIT', 100.00, 'BRL',
      0.00, 100.00, 1
    );

    SET CONSTRAINTS ALL IMMEDIATE;
  `;

  return {
    sql,
    walletId,
    playerId,
    transactionId,
    ledgerId,
  };
}

describe('PostgreSQL database constraints', () => {
  test('accepts a consistent wallet opening', async () => {
    const fixture = openingFixture();

    const result = await executeSql(`
      BEGIN;
      ${fixture.sql}
      SELECT balance FROM wallets
        WHERE id = '${fixture.walletId}';
      ROLLBACK;
    `);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('100.00');
  });

  test('rejects negative wallet balances', async () => {
    const result = await executeSql(`
      BEGIN;
      ${walletSql(randomUUID(), randomUUID(), '-10.00')}
      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('ck_wallet_balance');
  });

  test('rejects duplicate player and currency wallets', async () => {
    const playerId = randomUUID();

    const result = await executeSql(`
      BEGIN;
      ${walletSql(randomUUID(), playerId)}
      ${walletSql(randomUUID(), playerId)}
      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain('uq_wallet_player_currency');
  });

  test('rejects duplicate inbox messages', async () => {
    const messageId = randomUUID();

    const insert = `
      INSERT INTO inbox_messages (
        consumer_name, message_id, payload_hash
      ) VALUES (
        'test-consumer',
        '${messageId}',
        'hash-1'
      );
    `;

    const result = await executeSql(`
      BEGIN;
      ${insert}
      ${insert}
      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('pk_inbox_messages');
  });

  test('prevents wallet balance changes without ledger entries', async () => {
    const walletId = randomUUID();

    const result = await executeSql(`
      BEGIN;
      ${walletSql(walletId, randomUUID())}

      UPDATE wallets
      SET balance = 50.00, version = 2
      WHERE id = '${walletId}';

      SET CONSTRAINTS ALL IMMEDIATE;
      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain('Wallet and ledger are inconsistent');
  });

  test('prevents wallet version changes without balance changes', async () => {
    const walletId = randomUUID();

    const result = await executeSql(`
      BEGIN;
      ${walletSql(walletId, randomUUID())}

      UPDATE wallets
      SET version = 2
      WHERE id = '${walletId}';

      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain(
      'Wallet version cannot change without balance change',
    );
  });

  test('prevents updates to ledger entries', async () => {
    const fixture = openingFixture();

    const result = await executeSql(`
      BEGIN;
      ${fixture.sql}

      UPDATE wallet_ledger_entries
      SET amount = 999.00
      WHERE id = '${fixture.ledgerId}';

      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain('Wallet ledger entries are immutable');
  });

  test('prevents deletion of ledger entries', async () => {
    const fixture = openingFixture();

    const result = await executeSql(`
      BEGIN;
      ${fixture.sql}

      DELETE FROM wallet_ledger_entries
      WHERE id = '${fixture.ledgerId}';

      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain('Wallet ledger entries are immutable');
  });

  test('prevents terminal transaction state changes', async () => {
    const fixture = openingFixture();

    const result = await executeSql(`
      BEGIN;
      ${fixture.sql}

      UPDATE wager_transactions
      SET status = 'PENDING'
      WHERE id = '${fixture.transactionId}';

      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain('Terminal transactions cannot be modified');
  });

  test('prevents processed financial transactions without ledger', async () => {
    const walletId = randomUUID();
    const playerId = randomUUID();
    const transactionId = randomUUID();

    const result = await executeSql(`
      BEGIN;
      ${walletSql(walletId, playerId)}

      INSERT INTO wager_transactions (
        id, provider_id, external_transaction_id,
        idempotency_key, payload_hash,
        wallet_id, player_id, round_id,
        game_id, kind, status, amount,
        currency, processed_at
      ) VALUES (
        '${transactionId}', 'provider-test',
        '${transactionId}',
        'test:${transactionId}', 'hash-test',
        '${walletId}', '${playerId}',
        'round-test', 'game-test',
        'WIN', 'PROCESSED',
        25.00, 'BRL', NOW()
      );

      SET CONSTRAINTS ALL IMMEDIATE;
      ROLLBACK;
    `);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain(
      'Processed financial transaction requires a ledger entry',
    );
  });
});
