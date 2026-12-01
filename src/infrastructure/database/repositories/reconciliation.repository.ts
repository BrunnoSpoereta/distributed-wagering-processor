import { Inject, Injectable, Logger } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import Decimal from 'decimal.js';
import { WalletNotFoundError } from '../../../domain/errors/domain.error';
import { reconciliationFailures } from '../../observability/metrics';

interface ReconciliationRow {
  currency: string;
  stored: string;
  calculated: string;
  entries: string;
}
const ExactDecimal = Decimal.clone({ precision: 50 });

@Injectable()
export class ReconciliationRepository {
  private readonly logger = new Logger(ReconciliationRepository.name);
  constructor(@Inject(MikroORM) private readonly orm: MikroORM) {}

  async reconcile(walletId: string) {
    // One SQL statement gives a consistent MVCC snapshot of both tables.
    const rows = (await this.orm.em.getConnection().execute(
      `
      SELECT w.currency, w.balance::text AS stored,
        COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END), 0)::text AS calculated,
        COUNT(l.id)::text AS entries
      FROM wallets w LEFT JOIN wallet_ledger_entries l ON l.wallet_id = w.id
      WHERE w.id = ? GROUP BY w.id, w.currency, w.balance`,
      [walletId],
    )) as ReconciliationRow[];
    const row = rows[0];
    if (!row) throw new WalletNotFoundError();
    const stored = new ExactDecimal(row.stored);
    const calculated = new ExactDecimal(row.calculated);
    const difference = stored.minus(calculated);
    const money = (value: Decimal) => ({
      amount: value.toFixed(2),
      currency: row.currency,
    });
    const consistent = difference.isZero();
    if (!consistent) {
      reconciliationFailures.inc();
      this.logger.error(
        JSON.stringify({ event: 'reconciliation_mismatch', walletId }),
      );
    }
    return {
      walletId,
      storedBalance: money(stored),
      calculatedBalance: money(calculated),
      difference: money(difference),
      consistent,
      checkedEntries: Number(row.entries),
    };
  }
}
