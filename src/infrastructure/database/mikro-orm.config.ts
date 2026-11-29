import { defineConfig } from '@mikro-orm/postgresql';
import { Migrator } from '@mikro-orm/migrations';

export default defineConfig({
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? '5432'),
  dbName: process.env.DB_NAME ?? 'wagering',
  user: process.env.DB_USER ?? 'wagering_user',
  password: process.env.DB_PASSWORD ?? 'wagering_password',

  entities: [],

  discovery: {
    warnWhenNoEntities: false,
  },

  extensions: [Migrator],

  migrations: {
    path: './dist/infrastructure/database/migrations',
    pathTs: './src/infrastructure/database/migrations',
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
