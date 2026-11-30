import { randomUUID } from 'node:crypto';

import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
} from '@aws-sdk/client-sqs';

import type { Message, SQSClient } from '@aws-sdk/client-sqs';

import type { SqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

import { loadSqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

export interface TestQueues {
  sourceName: string;
  sourceUrl: string;
  dlqName: string;
  dlqUrl: string;
  config: SqsConsumerConfig;
}

export async function createTestQueues(client: SQSClient): Promise<TestQueues> {
  const suffix = randomUUID();

  const sourceName = `test-wager-${suffix}.fifo`;

  const dlqName = `test-dlq-${suffix}.fifo`;

  const dlq = await client.send(
    new CreateQueueCommand({
      QueueName: dlqName,

      Attributes: {
        FifoQueue: 'true',
        ContentBasedDeduplication: 'false',
        VisibilityTimeout: '5',
        ReceiveMessageWaitTimeSeconds: '1',
      },
    }),
  );

  if (!dlq.QueueUrl) {
    throw new Error('Test DLQ URL was not returned');
  }

  const dlqUrl = dlq.QueueUrl;

  try {
    const attributes = await client.send(
      new GetQueueAttributesCommand({
        QueueUrl: dlqUrl,

        AttributeNames: ['QueueArn'],
      }),
    );

    const dlqArn = attributes.Attributes?.QueueArn;

    if (!dlqArn) {
      throw new Error('Test DLQ ARN was not returned');
    }

    const source = await client.send(
      new CreateQueueCommand({
        QueueName: sourceName,

        Attributes: {
          FifoQueue: 'true',

          ContentBasedDeduplication: 'false',

          VisibilityTimeout: '5',

          ReceiveMessageWaitTimeSeconds: '1',

          RedrivePolicy: JSON.stringify({
            deadLetterTargetArn: dlqArn,

            maxReceiveCount: '5',
          }),
        },
      }),
    );

    if (!source.QueueUrl) {
      throw new Error('Test source queue URL was not returned');
    }

    const config = loadSqsConsumerConfig({
      SQS_CONSUMER_ENABLED: 'false',

      SQS_TRANSACTION_QUEUE_NAME: sourceName,

      SQS_DLQ_NAME: dlqName,

      SQS_WAIT_TIME_SECONDS: '1',

      SQS_VISIBILITY_TIMEOUT: '5',

      SQS_POLL_ERROR_DELAY_MS: '100',

      SQS_MAX_ATTEMPTS: '3',

      SQS_RETRY_BASE_DELAY_SECONDS: '1',

      SQS_RETRY_MAX_DELAY_SECONDS: '1',
    });

    return {
      sourceName,

      sourceUrl: source.QueueUrl,

      dlqName,

      dlqUrl,

      config,
    };
  } catch (error: unknown) {
    await client.send(
      new DeleteQueueCommand({
        QueueUrl: dlqUrl,
      }),
    );

    throw error;
  }
}

export async function deleteTestQueues(
  client: SQSClient,

  queues: TestQueues,
): Promise<void> {
  try {
    await client.send(
      new DeleteQueueCommand({
        QueueUrl: queues.sourceUrl,
      }),
    );
  } finally {
    await client.send(
      new DeleteQueueCommand({
        QueueUrl: queues.dlqUrl,
      }),
    );
  }
}

export async function sendTestMessage(
  client: SQSClient,
  queueUrl: string,
  body: string,
  groupId: string = randomUUID(),
): Promise<string> {
  const response = await client.send(
    new SendMessageCommand({
      QueueUrl: queueUrl,

      MessageBody: body,

      MessageGroupId: groupId,

      // Different broker deduplication IDs
      // allow testing application idempotency.

      MessageDeduplicationId: randomUUID(),
    }),
  );

  if (!response.MessageId) {
    throw new Error('SQS did not return a message ID');
  }

  return response.MessageId;
}

export async function receiveTestMessage(
  client: SQSClient,

  queueUrl: string,
): Promise<Message | undefined> {
  const response = await client.send(
    new ReceiveMessageCommand({
      QueueUrl: queueUrl,

      MaxNumberOfMessages: 1,

      WaitTimeSeconds: 1,

      VisibilityTimeout: 5,

      MessageAttributeNames: ['All'],

      MessageSystemAttributeNames: [
        'ApproximateReceiveCount',
        'MessageGroupId',
      ],
    }),
  );

  return response.Messages?.[0];
}

export async function getQueueDepth(
  client: SQSClient,

  queueUrl: string,
): Promise<number> {
  const response = await client.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,

      AttributeNames: [
        'ApproximateNumberOfMessages',

        'ApproximateNumberOfMessagesNotVisible',

        'ApproximateNumberOfMessagesDelayed',
      ],
    }),
  );

  const attributes = response.Attributes ?? {};

  return (
    Number(attributes.ApproximateNumberOfMessages ?? '0') +
    Number(attributes.ApproximateNumberOfMessagesNotVisible ?? '0') +
    Number(attributes.ApproximateNumberOfMessagesDelayed ?? '0')
  );
}

export async function waitUntil(
  condition: () => boolean | Promise<boolean>,

  timeoutMs = 15000,

  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await condition()) {
      return;
    }

    await Bun.sleep(intervalMs);
  }

  throw new Error(`Condition not reached within ${timeoutMs}ms`);
}
