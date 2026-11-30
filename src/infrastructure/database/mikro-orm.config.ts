import { defineConfig } from '@mikro-orm/postgresql';
import { Migrator } from '@mikro-orm/migrations';

import { WalletEntity } from './entities/wallet.entity';
import { WagerTransactionEntity } from './entities/wager-transaction.entity';
import { WalletLedgerEntryEntity } from './entities/wallet-ledger-entry.entity';
import { InboxMessageEntity } from './entities/inbox-message.entity';
import { OutboxMessageEntity } from './entities/outbox-message.entity';

import { Migration20261129000100 } from './migrations/Migration20261129000100';
import { Migration20261130000100 } from './migrations/Migration20261130000100';

export default defineConfig({
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? '5432'),
  dbName: process.env.DB_NAME ?? 'wagering',
  user: process.env.DB_USER ?? 'wagering_user',
  password: process.env.DB_PASSWORD ?? 'wagering_password',

  entities: [
    WalletEntity,
    WagerTransactionEntity,
    WalletLedgerEntryEntity,
    InboxMessageEntity,
    OutboxMessageEntity,
  ],

  extensions: [Migrator],

  migrations: {
    tableName: 'mikro_orm_migrations',

    path: './dist/infrastructure/database/migrations',

    pathTs: './src/infrastructure/database/migrations',

    migrationsList: [Migration20261129000100, Migration20261130000100],

    transactional: true,

    allOrNothing: true,

    disableForeignKeys: false,
  },

  pool: {
    min: 0,
    max: 10,
  },

  debug: false,

  allowGlobalContext: false,
});
