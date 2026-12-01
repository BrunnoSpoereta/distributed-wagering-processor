import { LockMode, MikroORM } from '@mikro-orm/core';
import { OutboxMessageEntity } from '../database/entities/outbox-message.entity';
import { OutboxMessageMapper } from '../database/mappers/outbox-message.mapper';
import type { OutboxMessage } from '../../domain/entities/outbox-message';
import { retries } from '../observability/metrics';

export type EventPublisher = (message: OutboxMessage) => Promise<void>;

export class OutboxRepository {
  constructor(private readonly orm: MikroORM) {}

  async publishOne(
    publish: EventPublisher,
    eventId?: string,
  ): Promise<'empty' | 'published' | 'retry'> {
    const outcome = await this.orm.em.fork().transactional(async (em) => {
      const now = new Date();
      const entity = await em.findOne(
        OutboxMessageEntity,
        {
          ...(eventId ? { id: eventId } : {}),
          publishedAt: null,
          $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }],
        },
        {
          lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE,
          orderBy: { occurredAt: 'ASC', id: 'ASC' },
        },
      );
      if (!entity) return 'empty' as const;
      const message = OutboxMessageMapper.toDomain(entity);
      try {
        await publish(message);
      } catch {
        message.scheduleRetry(new Date());
        entity.attempts = message.attempts;
        entity.nextAttemptAt = message.nextAttemptAt;
        await em.flush();
        return 'retry' as const;
      }
      message.markPublished(new Date());
      entity.publishedAt = message.publishedAt;
      entity.nextAttemptAt = null;
      await em.flush();
      return 'published' as const;
    });
    if (outcome === 'retry') retries.inc({ component: 'outbox' });
    return outcome;
  }

  async lagSeconds(): Promise<number> {
    const oldest = await this.orm.em
      .fork()
      .findOne(
        OutboxMessageEntity,
        { publishedAt: null },
        { orderBy: { occurredAt: 'ASC' } },
      );
    return oldest
      ? Math.max(0, (Date.now() - oldest.occurredAt.getTime()) / 1000)
      : 0;
  }
}
