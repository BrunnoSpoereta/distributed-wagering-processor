import { Entity, PrimaryKey, Property } from '@mikro-orm/core';
import { WagerTransactionKind } from '../../../domain/enums/wager-transaction-kind.enum';
import { WagerTransactionStatus } from '../../../domain/enums/wager-transaction-status.enum';
import { FailureCode } from '../../../domain/enums/failure-code.enum';

@Entity({ tableName: 'wager_transactions' })
export class WagerTransactionEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'string', fieldName: 'provider_id' })
  providerId!: string;

  @Property({
    type: 'string',
    fieldName: 'external_transaction_id',
  })
  externalTransactionId!: string;

  @Property({ type: 'string', fieldName: 'idempotency_key' })
  idempotencyKey!: string;

  @Property({ type: 'string', fieldName: 'payload_hash' })
  payloadHash!: string;

  @Property({ type: 'uuid', fieldName: 'wallet_id' })
  walletId!: string;

  @Property({ type: 'uuid', fieldName: 'player_id' })
  playerId!: string;

  @Property({ type: 'string', fieldName: 'round_id' })
  roundId!: string;

  @Property({ type: 'string', fieldName: 'game_id' })
  gameId!: string;

  @Property({ type: 'string' })
  kind!: WagerTransactionKind;

  @Property({ type: 'string' })
  status!: WagerTransactionStatus;

  @Property({ type: 'decimal', precision: 20, scale: 2 })
  amount!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({
    type: 'string',
    fieldName: 'reference_external_transaction_id',
    nullable: true,
  })
  referenceExternalTransactionId?: string;

  @Property({
    type: 'uuid',
    fieldName: 'reference_transaction_id',
    nullable: true,
  })
  referenceTransactionId?: string;

  @Property({
    type: 'string',
    fieldName: 'failure_code',
    nullable: true,
  })
  failureCode?: FailureCode;

  @Property({
    type: 'json',
    nullable: true,
  })
  result?: Record<string, unknown>;

  @Property({
    type: 'integer',
    fieldName: 'reference_attempts',
    default: 0,
  })
  referenceAttempts: number = 0;

  @Property({
    type: 'datetime',
    fieldName: 'next_attempt_at',
    nullable: true,
  })
  nextAttemptAt?: Date | null;

  @Property({ type: 'datetime', fieldName: 'created_at' })
  createdAt!: Date;

  @Property({
    type: 'datetime',
    fieldName: 'processed_at',
    nullable: true,
  })
  processedAt?: Date;
}
