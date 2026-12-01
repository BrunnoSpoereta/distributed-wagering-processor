import { Counter, Gauge, Histogram, Registry } from 'prom-client';

export const registry = new Registry();
export const transactions = new Counter({
  name: 'wager_transactions_total',
  help: 'Committed processing outcomes including replays',
  labelNames: ['status'] as const,
  registers: [registry],
});
export const duplicates = new Counter({
  name: 'wager_duplicates_total',
  help: 'Detected idempotent replays',
  registers: [registry],
});
export const retries = new Counter({
  name: 'wager_retries_total',
  help: 'Scheduled retries',
  labelNames: ['component'] as const,
  registers: [registry],
});
export const deadLetters = new Counter({
  name: 'wager_dlq_total',
  help: 'Explicit DLQ sends confirmed',
  registers: [registry],
});
export const lockConflicts = new Counter({
  name: 'wager_lock_conflicts_total',
  help: 'Observed database lock or serialization conflicts',
  registers: [registry],
});
export const outboxLag = new Gauge({
  name: 'wager_outbox_lag_seconds',
  help: 'Age of oldest unpublished event',
  registers: [registry],
});
export const reconciliationFailures = new Counter({
  name: 'wager_reconciliation_failures_total',
  help: 'Detected reconciliation mismatches',
  registers: [registry],
});
export const latency = new Histogram({
  name: 'wager_processing_seconds',
  help: 'Processing duration in seconds',
  registers: [registry],
});
