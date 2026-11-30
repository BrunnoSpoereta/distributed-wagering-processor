import { Migration } from '@mikro-orm/migrations';

export class Migration20261130000100 extends Migration {
  override up(): void {
    this.addSql(`
      ALTER TABLE wager_transactions
      DROP CONSTRAINT fk_transaction_wallet;
    `);

    this.addSql(`
      ALTER TABLE wager_transactions
      ADD COLUMN existing_wallet_id UUID
      GENERATED ALWAYS AS (
        CASE
          WHEN status IN ('REJECTED', 'FAILED')
            THEN NULL
          ELSE wallet_id
        END
      ) STORED;
    `);

    this.addSql(`
      ALTER TABLE wager_transactions
      ADD CONSTRAINT fk_transaction_existing_wallet
      FOREIGN KEY (existing_wallet_id)
      REFERENCES wallets(id)
      ON DELETE RESTRICT;
    `);

    this.addSql(`
      CREATE INDEX idx_transaction_existing_wallet
      ON wager_transactions (existing_wallet_id);
    `);
  }

  override down(): void {
    this.addSql(`
      DROP INDEX IF EXISTS
        idx_transaction_existing_wallet;
    `);

    this.addSql(`
      ALTER TABLE wager_transactions
      DROP CONSTRAINT fk_transaction_existing_wallet;
    `);

    this.addSql(`
      ALTER TABLE wager_transactions
      DROP COLUMN existing_wallet_id;
    `);

    this.addSql(`
      ALTER TABLE wager_transactions
      ADD CONSTRAINT fk_transaction_wallet
      FOREIGN KEY (wallet_id)
      REFERENCES wallets(id)
      ON DELETE RESTRICT;
    `);
  }
}
