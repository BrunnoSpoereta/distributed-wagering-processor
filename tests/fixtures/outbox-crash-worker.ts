import 'reflect-metadata';
import { rename, writeFile } from 'node:fs/promises';
import { MikroORM } from '@mikro-orm/postgresql';
import mikroOrmConfig from '../../src/infrastructure/database/mikro-orm.config';
import { OutboxRepository } from '../../src/infrastructure/workers/outbox.repository';
import { SqsEventPublisher } from '../../src/infrastructure/workers/event-publisher';
import { SqsService } from '../../src/infrastructure/messaging/sqs.service';

async function main(): Promise<void> {
  const marker = process.env.TEST_CRASH_MARKER_PATH;
  const eventId = process.env.TEST_OUTBOX_EVENT_ID;
  const queue = process.env.TEST_OUTBOX_QUEUE;
  if (!marker || !eventId || !queue)
    throw new Error('Missing crash fixture configuration');
  const orm = await MikroORM.init(mikroOrmConfig);
  const sqs = new SqsService();
  try {
    const publisher = new SqsEventPublisher(sqs, queue);
    await new OutboxRepository(orm).publishOne(async (message) => {
      await publisher.publish(message);
      await writeFile(
        `${marker}.tmp`,
        JSON.stringify({ eventId: message.id, pid: process.pid }),
        'utf8',
      );
      await rename(`${marker}.tmp`, marker);
      // The parent kills this process before publishOne can persist publishedAt.
      await Bun.sleep(120000);
      throw new Error('Fixture was not terminated');
    }, eventId);
    throw new Error('Fixture unexpectedly completed');
  } finally {
    sqs.onModuleDestroy();
    await orm.close(true);
  }
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
