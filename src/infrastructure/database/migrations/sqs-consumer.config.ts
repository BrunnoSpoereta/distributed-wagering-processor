export interface SqsConsumerConfig {
  enabled: boolean;

  queueName: string;

  waitTimeSeconds: number;

  visibilityTimeout: number;

  pollErrorDelayMs: number;
}

function readInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  field: string,
): number {
  const resolved = value === undefined ? fallback : Number(value);

  if (
    !Number.isInteger(resolved) ||
    resolved < min ||
    resolved > max ||
    value?.trim() === ''
  ) {
    throw new Error(`Invalid configuration: ${field}`);
  }

  return resolved;
}

export function loadSqsConsumerConfig(
  env: NodeJS.ProcessEnv = process.env,
): SqsConsumerConfig {
  const enabled = env.SQS_CONSUMER_ENABLED ?? 'false';

  if (enabled !== 'true' && enabled !== 'false') {
    throw new Error('SQS_CONSUMER_ENABLED must be true or false');
  }

  const queueName = env.SQS_TRANSACTION_QUEUE_NAME ?? 'wager-transactions.fifo';

  if (queueName.trim().length === 0 || !queueName.endsWith('.fifo')) {
    throw new Error('Invalid SQS transaction queue name');
  }

  return {
    enabled: enabled === 'true',

    queueName,

    waitTimeSeconds: readInteger(
      env.SQS_WAIT_TIME_SECONDS,
      20,
      1,
      20,
      'SQS_WAIT_TIME_SECONDS',
    ),

    visibilityTimeout: readInteger(
      env.SQS_VISIBILITY_TIMEOUT,
      60,
      1,
      43200,
      'SQS_VISIBILITY_TIMEOUT',
    ),

    pollErrorDelayMs: readInteger(
      env.SQS_POLL_ERROR_DELAY_MS,
      1000,
      100,
      60000,
      'SQS_POLL_ERROR_DELAY_MS',
    ),
  };
}
