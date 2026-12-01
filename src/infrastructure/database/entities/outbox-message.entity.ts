import { Entity, PrimaryKey, Property } from '@mikro-orm/core';

@Entity({ tableName: 'outbox_messages' })
export class OutboxMessageEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', fieldName: 'aggregate_id' })
  aggregateId!: string;

  @Property({ type: 'string', fieldName: 'event_type' })
  eventType!: string;

  @Property({ type: 'json' })
  payload!: Record<string, unknown>;

  @Property({ type: 'datetime', fieldName: 'occurred_at' })
  occurredAt!: Date;

  @Property({ type: 'integer', default: 0 })
  attempts: number = 0;

  @Property({
    type: 'datetime',
    fieldName: 'next_attempt_at',
    nullable: true,
  })
  nextAttemptAt?: Date | null;

  @Property({
    type: 'datetime',
    fieldName: 'published_at',
    nullable: true,
  })
  publishedAt?: Date | null;
}
