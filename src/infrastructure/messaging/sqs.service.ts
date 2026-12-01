import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  SQSClient,
  GetQueueUrlCommand,
  GetQueueAttributesCommand,
} from '@aws-sdk/client-sqs';

@Injectable()
export class SqsService implements OnModuleDestroy {
  private readonly client: SQSClient;

  constructor() {
    this.client = new SQSClient({
      region: process.env.AWS_REGION ?? 'us-east-1',
      endpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'test',
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
      },
      maxAttempts: 2,
    });
  }

  getClient(): SQSClient {
    return this.client;
  }

  async getQueueUrl(queueName: string, signal?: AbortSignal): Promise<string> {
    const response = await this.client.send(
      new GetQueueUrlCommand({
        QueueName: queueName,
      }),
      { abortSignal: signal },
    );

    if (!response.QueueUrl) {
      throw new Error(`Queue URL not found: ${queueName}`);
    }

    return response.QueueUrl;
  }

  async checkConnection(): Promise<boolean> {
    const queues = [
      process.env.SQS_TRANSACTION_QUEUE_NAME ??
        process.env.SQS_TRANSACTION_QUEUE ??
        'wager-transactions.fifo',
      process.env.SQS_DLQ_NAME ??
        process.env.SQS_DLQ ??
        'wager-transactions-dlq.fifo',
      process.env.SQS_EVENT_QUEUE ?? 'wager-events.fifo',
    ];

    const signal = AbortSignal.timeout(3000);

    try {
      await Promise.all(
        queues.map(async (queueName) => {
          const queueUrl = await this.getQueueUrl(queueName, signal);

          await this.client.send(
            new GetQueueAttributesCommand({
              QueueUrl: queueUrl,
              AttributeNames: ['QueueArn'],
            }),
            { abortSignal: signal },
          );
        }),
      );

      return true;
    } catch {
      return false;
    }
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }
}
