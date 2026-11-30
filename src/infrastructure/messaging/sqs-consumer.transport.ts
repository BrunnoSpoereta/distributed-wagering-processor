import { createHash } from 'node:crypto';

import {
  ReceiveMessageCommand,
  DeleteMessageCommand,
  ChangeMessageVisibilityCommand,
  SendMessageCommand,
} from '@aws-sdk/client-sqs';

import type { Message } from '@aws-sdk/client-sqs';

import type { SqsConsumerConfig } from './sqs-consumer.config';

import { SqsService } from './sqs.service';

export interface SqsConsumerTransport {
  receive(signal?: AbortSignal): Promise<Message[]>;

  acknowledge(receiptHandle: string): Promise<void>;

  changeVisibility(
    receiptHandle: string,

    timeoutSeconds: number,
  ): Promise<void>;

  sendToDlq(
    message: Message,

    reason: string,
  ): Promise<void>;
}

export class AwsSqsConsumerTransport implements SqsConsumerTransport {
  private queueUrl?: string;

  private dlqUrl?: string;

  constructor(
    private readonly sqs: SqsService,

    private readonly config: SqsConsumerConfig,
  ) {}

  async receive(signal?: AbortSignal): Promise<Message[]> {
    const queueUrl = await this.resolveQueueUrl(signal);

    const response = await this.sqs.getClient().send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,

        MaxNumberOfMessages: 1,

        WaitTimeSeconds: this.config.waitTimeSeconds,

        VisibilityTimeout: this.config.visibilityTimeout,

        MessageSystemAttributeNames: [
          'ApproximateReceiveCount',
          'MessageGroupId',
          'MessageDeduplicationId',
        ],
      }),

      {
        abortSignal: signal,
      },
    );

    return response.Messages ?? [];
  }

  async acknowledge(receiptHandle: string): Promise<void> {
    const signal = AbortSignal.timeout(10000);

    const queueUrl = await this.resolveQueueUrl(signal);

    await this.sqs.getClient().send(
      new DeleteMessageCommand({
        QueueUrl: queueUrl,

        ReceiptHandle: receiptHandle,
      }),

      {
        abortSignal: signal,
      },
    );
  }

  async changeVisibility(
    receiptHandle: string,

    timeoutSeconds: number,
  ): Promise<void> {
    const signal = AbortSignal.timeout(10000);

    const queueUrl = await this.resolveQueueUrl(signal);

    await this.sqs.getClient().send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: queueUrl,

        ReceiptHandle: receiptHandle,

        VisibilityTimeout: timeoutSeconds,
      }),

      {
        abortSignal: signal,
      },
    );
  }

  async sendToDlq(
    message: Message,

    reason: string,
  ): Promise<void> {
    if (typeof message.Body !== 'string' || message.Body.length === 0) {
      throw new Error('Cannot forward a missing message body');
    }

    if (!message.MessageId) {
      throw new Error('Cannot forward a message without broker identifier');
    }

    const signal = AbortSignal.timeout(10000);

    const dlqUrl = await this.resolveDlqUrl(signal);

    const deduplicationId = createHash('sha256')
      .update(`${this.config.queueName}:${message.MessageId}`, 'utf8')
      .digest('hex');

    const groupId =
      message.Attributes?.MessageGroupId ?? 'failed-wager-transactions';

    await this.sqs.getClient().send(
      new SendMessageCommand({
        QueueUrl: dlqUrl,

        MessageBody: message.Body,

        MessageGroupId: groupId,

        MessageDeduplicationId: deduplicationId,

        MessageAttributes: {
          FailureReason: {
            DataType: 'String',

            StringValue: reason,
          },

          OriginalMessageId: {
            DataType: 'String',

            StringValue: message.MessageId,
          },

          OriginalQueue: {
            DataType: 'String',

            StringValue: this.config.queueName,
          },

          ReceiveCount: {
            DataType: 'String',

            StringValue: message.Attributes?.ApproximateReceiveCount ?? '1',
          },
        },
      }),

      {
        abortSignal: signal,
      },
    );
  }

  private async resolveQueueUrl(signal?: AbortSignal): Promise<string> {
    if (!this.queueUrl) {
      this.queueUrl = await this.sqs.getQueueUrl(
        this.config.queueName,

        signal,
      );
    }

    return this.queueUrl;
  }

  private async resolveDlqUrl(signal?: AbortSignal): Promise<string> {
    if (!this.dlqUrl) {
      this.dlqUrl = await this.sqs.getQueueUrl(
        this.config.dlqName,

        signal,
      );
    }

    return this.dlqUrl;
  }
}
