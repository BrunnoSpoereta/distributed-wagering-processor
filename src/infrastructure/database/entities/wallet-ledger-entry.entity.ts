import { Entity, PrimaryKey, Property } from '@mikro-orm/core';
import { LedgerDirection } from '../../../domain/enums/ledger-direction.enum';

@Entity({ tableName: 'wallet_ledger_entries' })
export class WalletLedgerEntryEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid', fieldName: 'wallet_id' })
  walletId!: string;

  @Property({ type: 'uuid', fieldName: 'transaction_id' })
  transactionId!: string;

  @Property({ type: 'string' })
  direction!: LedgerDirection;

  @Property({ type: 'decimal', precision: 20, scale: 2 })
  amount!: string;

  @Property({ type: 'string', length: 3 })
  currency!: string;

  @Property({
    type: 'decimal',
    precision: 20,
    scale: 2,
    fieldName: 'balance_before',
  })
  balanceBefore!: string;

  @Property({
    type: 'decimal',
    precision: 20,
    scale: 2,
    fieldName: 'balance_after',
  })
  balanceAfter!: string;

  @Property({ type: 'integer', fieldName: 'wallet_version' })
  walletVersion!: number;

  @Property({ type: 'datetime', fieldName: 'created_at' })
  createdAt!: Date;
}
