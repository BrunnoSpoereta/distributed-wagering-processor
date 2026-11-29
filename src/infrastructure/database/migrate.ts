import 'reflect-metadata';
import { MikroORM } from '@mikro-orm/postgresql';
import mikroOrmConfig from './mikro-orm.config';

async function main(): Promise<void> {
  const command = process.argv[2];

  if (!['up', 'down', 'list', 'pending'].includes(command)) {
    throw new Error('Usage: migrate.ts [up|down|list|pending]');
  }

  const orm = await MikroORM.init(mikroOrmConfig);

  try {
    const migrator = orm.getMigrator();

    switch (command) {
      case 'up':
        await migrator.up();
        console.log('Migrations applied successfully.');
        break;

      case 'down':
        await migrator.down();
        console.log('Last migration reverted successfully.');
        break;

      case 'list':
        console.table(await migrator.getExecutedMigrations());
        break;

      case 'pending':
        console.table(await migrator.getPendingMigrations());
        break;
    }
  } finally {
    await orm.close(true);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
