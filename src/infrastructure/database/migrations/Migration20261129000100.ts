import { Migration } from '@mikro-orm/migrations';

export class Migration20261129000100 extends Migration {
  override up(): void {
    this.addSql(`
      CREATE TABLE wallets (
        id UUID PRIMARY KEY,
        player_id UUID NOT NULL,
        currency VARCHAR(3) NOT NULL,
        balance NUMERIC(20,2) NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

        CONSTRAINT uq_wallet_player_currency
          UNIQUE (player_id, currency),

        CONSTRAINT ck_wallet_balance
          CHECK (
            balance >= 0
            AND balance <= 999999999999999999.99
          ),

        CONSTRAINT ck_wallet_version
          CHECK (version >= 1),

        CONSTRAINT ck_wallet_currency
          CHECK (currency ~ '^[A-Z]{3}$')
      );
    `);

    this.addSql(`
      CREATE TABLE wager_transactions (
        id UUID PRIMARY KEY,
        provider_id VARCHAR(255) NOT NULL,
        external_transaction_id VARCHAR(255) NOT NULL,
        idempotency_key VARCHAR(255) NOT NULL,
        payload_hash VARCHAR(255) NOT NULL,
        wallet_id UUID NOT NULL,
        player_id UUID NOT NULL,
        round_id VARCHAR(255) NOT NULL,
        game_id VARCHAR(255) NOT NULL,
        kind VARCHAR(255) NOT NULL,
        status VARCHAR(255) NOT NULL DEFAULT 'PENDING',
        amount NUMERIC(20,2) NOT NULL,
        currency VARCHAR(3) NOT NULL,
        reference_external_transaction_id VARCHAR(255),
        reference_transaction_id UUID,
        failure_code VARCHAR(255),
        result JSONB,
        reference_attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        processed_at TIMESTAMPTZ,

        CONSTRAINT fk_transaction_wallet
          FOREIGN KEY (wallet_id)
          REFERENCES wallets(id)
          ON DELETE RESTRICT,

        CONSTRAINT fk_transaction_reference
          FOREIGN KEY (reference_transaction_id)
          REFERENCES wager_transactions(id)
          ON DELETE RESTRICT,

        CONSTRAINT uq_transaction_idempotency
          UNIQUE (idempotency_key),

        CONSTRAINT uq_transaction_provider_external
          UNIQUE (provider_id, external_transaction_id),

        CONSTRAINT ck_transaction_kind
          CHECK (kind IN (
            'OPENING', 'BET', 'WIN',
            'LOSS', 'REFUND', 'ROLLBACK'
          )),

        CONSTRAINT ck_transaction_status
          CHECK (status IN (
            'PENDING',
            'PENDING_REFERENCE',
            'PROCESSED',
            'REJECTED',
            'FAILED'
          )),

        CONSTRAINT ck_transaction_amount
          CHECK (
            amount >= 0
            AND amount <= 999999999999999999.99
            AND (kind = 'LOSS' OR amount > 0)
          ),

        CONSTRAINT ck_transaction_currency
          CHECK (currency ~ '^[A-Z]{3}$'),

        CONSTRAINT ck_transaction_reference_required
          CHECK (
            kind NOT IN ('REFUND', 'ROLLBACK')
            OR (
              reference_external_transaction_id IS NOT NULL
              AND BTRIM(reference_external_transaction_id) <> ''
            )
          ),

        CONSTRAINT ck_transaction_no_self_reference
          CHECK (
            reference_transaction_id IS DISTINCT FROM id
            AND reference_external_transaction_id
              IS DISTINCT FROM external_transaction_id
          ),

        CONSTRAINT ck_transaction_resolved_reference
          CHECK (
            status <> 'PROCESSED'
            OR reference_external_transaction_id IS NULL
            OR reference_transaction_id IS NOT NULL
          ),

        CONSTRAINT ck_transaction_failure_code
          CHECK (
            (
              status IN ('REJECTED', 'FAILED')
              AND failure_code IS NOT NULL
            )
            OR (
              status NOT IN ('REJECTED', 'FAILED')
              AND failure_code IS NULL
            )
          ),

        CONSTRAINT ck_transaction_processed_at
          CHECK (
            status <> 'PROCESSED'
            OR processed_at IS NOT NULL
          ),

        CONSTRAINT ck_transaction_reference_attempts
          CHECK (reference_attempts >= 0)
      );
    `);

    this.addSql(`
      CREATE TABLE wallet_ledger_entries (
        id UUID PRIMARY KEY,
        wallet_id UUID NOT NULL,
        transaction_id UUID NOT NULL,
        direction VARCHAR(255) NOT NULL,
        amount NUMERIC(20,2) NOT NULL,
        currency VARCHAR(3) NOT NULL,
        balance_before NUMERIC(20,2) NOT NULL,
        balance_after NUMERIC(20,2) NOT NULL,
        wallet_version INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

        CONSTRAINT fk_ledger_wallet
          FOREIGN KEY (wallet_id)
          REFERENCES wallets(id)
          ON DELETE RESTRICT,

        CONSTRAINT fk_ledger_transaction
          FOREIGN KEY (transaction_id)
          REFERENCES wager_transactions(id)
          ON DELETE RESTRICT,

        CONSTRAINT uq_ledger_transaction_wallet
          UNIQUE (transaction_id, wallet_id),

        CONSTRAINT uq_ledger_wallet_version
          UNIQUE (wallet_id, wallet_version),

        CONSTRAINT ck_ledger_version
          CHECK (wallet_version >= 1),

        CONSTRAINT ck_ledger_direction
          CHECK (direction IN ('DEBIT', 'CREDIT')),

        CONSTRAINT ck_ledger_amount
          CHECK (
            amount > 0
            AND amount <= 999999999999999999.99
          ),

        CONSTRAINT ck_ledger_balances
          CHECK (
            balance_before >= 0
            AND balance_after >= 0
            AND balance_before <= 999999999999999999.99
            AND balance_after <= 999999999999999999.99
          ),

        CONSTRAINT ck_ledger_currency
          CHECK (currency ~ '^[A-Z]{3}$'),

        CONSTRAINT ck_ledger_arithmetic
          CHECK (
            (
              direction = 'DEBIT'
              AND balance_after = balance_before - amount
            )
            OR (
              direction = 'CREDIT'
              AND balance_after = balance_before + amount
            )
          )
      );
    `);

    this.addSql(`
      CREATE TABLE inbox_messages (
        consumer_name VARCHAR(255) NOT NULL,
        message_id VARCHAR(255) NOT NULL,
        payload_hash VARCHAR(255) NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        processed_at TIMESTAMPTZ,

        CONSTRAINT pk_inbox_messages
          PRIMARY KEY (consumer_name, message_id)
      );
    `);

    this.addSql(`
      CREATE TABLE outbox_messages (
        id UUID PRIMARY KEY,
        aggregate_id UUID NOT NULL,
        event_type VARCHAR(255) NOT NULL,
        payload JSONB NOT NULL,
        occurred_at TIMESTAMPTZ NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMPTZ,
        published_at TIMESTAMPTZ,

        CONSTRAINT ck_outbox_attempts
          CHECK (attempts >= 0),

        CONSTRAINT ck_outbox_payload
          CHECK (jsonb_typeof(payload) = 'object')
      );
    `);

    this.addSql(`
      CREATE UNIQUE INDEX uq_processed_reversal
        ON wager_transactions (reference_transaction_id)
        WHERE status = 'PROCESSED'
          AND kind IN ('REFUND', 'ROLLBACK')
          AND reference_transaction_id IS NOT NULL;
    `);

    this.addSql(`
      CREATE UNIQUE INDEX uq_wallet_opening
        ON wager_transactions (wallet_id)
        WHERE kind = 'OPENING'
          AND status = 'PROCESSED';
    `);

    this.addSql(`
      CREATE INDEX idx_transactions_wallet_created
        ON wager_transactions (wallet_id, created_at, id);
    `);

    this.addSql(`
      CREATE INDEX idx_transactions_pending_reference
        ON wager_transactions (next_attempt_at, id)
        WHERE status = 'PENDING_REFERENCE';
    `);

    this.addSql(`
      CREATE INDEX idx_transactions_reference
        ON wager_transactions (reference_transaction_id);
    `);

    this.addSql(`
      CREATE INDEX idx_outbox_pending
        ON outbox_messages (
          next_attempt_at,
          occurred_at,
          id
        )
        WHERE published_at IS NULL;
    `);

    this.addSql(`
      CREATE FUNCTION prevent_ledger_mutation()
      RETURNS TRIGGER AS $$
      BEGIN
        RAISE EXCEPTION
          'Wallet ledger entries are immutable'
          USING ERRCODE = '23514';
      END;
      $$ LANGUAGE plpgsql;
    `);

    this.addSql(`
      CREATE TRIGGER trg_ledger_immutable
      BEFORE UPDATE OR DELETE
      ON wallet_ledger_entries
      FOR EACH ROW
      EXECUTE FUNCTION prevent_ledger_mutation();
    `);

    this.addSql(`
      CREATE TRIGGER trg_ledger_no_truncate
      BEFORE TRUNCATE
      ON wallet_ledger_entries
      FOR EACH STATEMENT
      EXECUTE FUNCTION prevent_ledger_mutation();
    `);

    this.addSql(`
      CREATE FUNCTION protect_terminal_transaction()
      RETURNS TRIGGER AS $$
      BEGIN
        IF OLD.status IN (
          'PROCESSED', 'REJECTED', 'FAILED'
        ) THEN
          RAISE EXCEPTION
            'Terminal transactions cannot be modified'
            USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    this.addSql(`
      CREATE TRIGGER trg_transaction_terminal
      BEFORE UPDATE
      ON wager_transactions
      FOR EACH ROW
      EXECUTE FUNCTION protect_terminal_transaction();
    `);

    this.addSql(`
      CREATE FUNCTION protect_wallet_version()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.id IS DISTINCT FROM OLD.id
          OR NEW.player_id IS DISTINCT FROM OLD.player_id
          OR NEW.currency IS DISTINCT FROM OLD.currency
        THEN
          RAISE EXCEPTION
            'Wallet identity cannot be modified'
            USING ERRCODE = '23514';
        END IF;

        IF NEW.balance IS DISTINCT FROM OLD.balance THEN
          IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION
              'Wallet balance changes require a version increment'
              USING ERRCODE = '23514';
          END IF;
        ELSIF NEW.version <> OLD.version THEN
          RAISE EXCEPTION
            'Wallet version cannot change without balance change'
            USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    this.addSql(`
      CREATE TRIGGER trg_wallet_version
      BEFORE UPDATE
      ON wallets
      FOR EACH ROW
      EXECUTE FUNCTION protect_wallet_version();
    `);

    this.addSql(`
      CREATE FUNCTION verify_wallet_ledger_consistency()
      RETURNS TRIGGER AS $$
      DECLARE
        target_wallet_id UUID;
        stored_balance NUMERIC;
        calculated_balance NUMERIC;
        stored_version INTEGER;
        ledger_version INTEGER;
      BEGIN
        IF TG_TABLE_NAME = 'wallets' THEN
          target_wallet_id := NEW.id;
        ELSE
          target_wallet_id := NEW.wallet_id;
        END IF;

        SELECT balance, version
          INTO stored_balance, stored_version
        FROM wallets
        WHERE id = target_wallet_id;

        SELECT
          COALESCE(SUM(
            CASE
              WHEN direction = 'CREDIT' THEN amount
              ELSE -amount
            END
          ), 0),
          COALESCE(MAX(wallet_version), 1)
          INTO calculated_balance, ledger_version
        FROM wallet_ledger_entries
        WHERE wallet_id = target_wallet_id;

        IF stored_balance IS DISTINCT FROM calculated_balance
          OR stored_version IS DISTINCT FROM ledger_version
        THEN
          RAISE EXCEPTION
            'Wallet and ledger are inconsistent'
            USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    this.addSql(`
      CREATE CONSTRAINT TRIGGER trg_wallet_consistency
      AFTER INSERT OR UPDATE
      ON wallets
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION verify_wallet_ledger_consistency();
    `);

    this.addSql(`
      CREATE CONSTRAINT TRIGGER trg_ledger_consistency
      AFTER INSERT
      ON wallet_ledger_entries
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION verify_wallet_ledger_consistency();
    `);

    this.addSql(`
      CREATE FUNCTION verify_transaction_ledger()
      RETURNS TRIGGER AS $$
      DECLARE
        tx wager_transactions%ROWTYPE;
        entry wallet_ledger_entries%ROWTYPE;
        reference_kind VARCHAR(255);
        expected_direction VARCHAR(255);
        target_transaction_id UUID;
      BEGIN
        IF TG_TABLE_NAME = 'wager_transactions' THEN
          target_transaction_id := NEW.id;
        ELSE
          target_transaction_id := NEW.transaction_id;
        END IF;

        SELECT * INTO tx
        FROM wager_transactions
        WHERE id = target_transaction_id;

        IF NOT FOUND THEN
          RAISE EXCEPTION
            'Ledger transaction does not exist'
            USING ERRCODE = '23514';
        END IF;

        SELECT * INTO entry
        FROM wallet_ledger_entries
        WHERE transaction_id = tx.id
        LIMIT 1;

        IF tx.status = 'PROCESSED'
          AND tx.kind <> 'LOSS'
        THEN
          IF NOT FOUND THEN
            RAISE EXCEPTION
              'Processed financial transaction requires a ledger entry'
              USING ERRCODE = '23514';
          END IF;

          IF tx.kind = 'BET' THEN
            expected_direction := 'DEBIT';
          ELSIF tx.kind = 'ROLLBACK' THEN
            SELECT kind INTO reference_kind
            FROM wager_transactions
            WHERE id = tx.reference_transaction_id;

            IF reference_kind = 'BET' THEN
              expected_direction := 'CREDIT';
            ELSIF reference_kind IN ('WIN', 'REFUND') THEN
              expected_direction := 'DEBIT';
            ELSE
              RAISE EXCEPTION
                'Invalid rollback reference'
                USING ERRCODE = '23514';
            END IF;
          ELSE
            expected_direction := 'CREDIT';
          END IF;

          IF entry.wallet_id <> tx.wallet_id
            OR entry.amount <> tx.amount
            OR entry.currency <> tx.currency
            OR entry.direction <> expected_direction
          THEN
            RAISE EXCEPTION
              'Ledger entry does not match transaction'
              USING ERRCODE = '23514';
          END IF;

          IF EXISTS (
            SELECT 1
            FROM wallet_ledger_entries
            WHERE transaction_id = tx.id
              AND wallet_id <> tx.wallet_id
          ) THEN
            RAISE EXCEPTION
              'Transaction cannot affect another wallet'
              USING ERRCODE = '23514';
          END IF;
        ELSE
          IF FOUND THEN
            RAISE EXCEPTION
              'This transaction cannot produce ledger entries'
              USING ERRCODE = '23514';
          END IF;
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    this.addSql(`
      CREATE CONSTRAINT TRIGGER trg_transaction_ledger
      AFTER INSERT OR UPDATE
      ON wager_transactions
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION verify_transaction_ledger();
    `);

    this.addSql(`
      CREATE CONSTRAINT TRIGGER trg_ledger_transaction
      AFTER INSERT
      ON wallet_ledger_entries
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION verify_transaction_ledger();
    `);
  }

  override down(): void {
    this.addSql('DROP TABLE IF EXISTS outbox_messages;');
    this.addSql('DROP TABLE IF EXISTS inbox_messages;');
    this.addSql('DROP TABLE IF EXISTS wallet_ledger_entries;');
    this.addSql('DROP TABLE IF EXISTS wager_transactions;');
    this.addSql('DROP TABLE IF EXISTS wallets;');

    this.addSql('DROP FUNCTION IF EXISTS verify_transaction_ledger();');

    this.addSql('DROP FUNCTION IF EXISTS verify_wallet_ledger_consistency();');

    this.addSql('DROP FUNCTION IF EXISTS protect_wallet_version();');

    this.addSql('DROP FUNCTION IF EXISTS protect_terminal_transaction();');

    this.addSql('DROP FUNCTION IF EXISTS prevent_ledger_mutation();');
  }
}
