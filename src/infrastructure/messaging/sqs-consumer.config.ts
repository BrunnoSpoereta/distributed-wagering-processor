export interface SqsConsumerConfig {
  enabled: boolean;

  queueName: string;

  dlqName: string;

  waitTimeSeconds: number;

  visibilityTimeout: number;

  pollErrorDelayMs: number;

  maxAttempts: number;

  retryBaseDelaySeconds: number;

  retryMaxDelaySeconds: number;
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

function validateQueueName(value: string, field: string): string {
  if (value.length > 80 || !/^[A-Za-z0-9_-]+\.fifo$/.test(value)) {
    throw new Error(`Invalid configuration: ${field}`);
  }

  return value;
}

export function loadSqsConsumerConfig(
  env: NodeJS.ProcessEnv = process.env,
): SqsConsumerConfig {
  const enabled = env.SQS_CONSUMER_ENABLED ?? 'false';

  if (enabled !== 'true' && enabled !== 'false') {
    throw new Error('SQS_CONSUMER_ENABLED must be true or false');
  }

  const queueName = validateQueueName(
    env.SQS_TRANSACTION_QUEUE_NAME ??
      env.SQS_TRANSACTION_QUEUE ??
      'wager-transactions.fifo',
    'SQS_TRANSACTION_QUEUE_NAME',
  );

  const dlqName = validateQueueName(
    env.SQS_DLQ_NAME ?? env.SQS_DLQ ?? 'wager-transactions-dlq.fifo',
    'SQS_DLQ_NAME',
  );

  if (queueName === dlqName) {
    throw new Error('Transaction queue and DLQ must be different');
  }

  const retryBaseDelaySeconds = readInteger(
    env.SQS_RETRY_BASE_DELAY_SECONDS,
    5,
    1,
    43200,
    'SQS_RETRY_BASE_DELAY_SECONDS',
  );

  const retryMaxDelaySeconds = readInteger(
    env.SQS_RETRY_MAX_DELAY_SECONDS,
    300,
    1,
    43200,
    'SQS_RETRY_MAX_DELAY_SECONDS',
  );

  if (retryBaseDelaySeconds > retryMaxDelaySeconds) {
    throw new Error('Retry base delay cannot exceed maximum retry delay');
  }

  return {
    enabled: enabled === 'true',

    queueName,

    dlqName,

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

    maxAttempts: readInteger(
      env.SQS_MAX_ATTEMPTS,
      5,
      1,
      1000,
      'SQS_MAX_ATTEMPTS',
    ),

    retryBaseDelaySeconds,

    retryMaxDelaySeconds,
  };
}
