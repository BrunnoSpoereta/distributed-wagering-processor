import { SendMessageCommand } from '@aws-sdk/client-sqs';
import type { OutboxMessage } from '../../domain/entities/outbox-message';
import { SqsService } from '../messaging/sqs.service';

export class SqsEventPublisher {
  constructor(
    private readonly sqs: SqsService,
    private readonly queueName = process.env.SQS_EVENT_QUEUE ??
      'wager-events.fifo',
  ) {}

  async publish(message: OutboxMessage): Promise<void> {
    const signal = AbortSignal.timeout(10000);
    const url = await this.sqs.getQueueUrl(this.queueName, signal);
    await this.sqs.getClient().send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageBody: JSON.stringify(message.payload),
        MessageGroupId: message.aggregateId,
        MessageDeduplicationId: message.id,
      }),
      { abortSignal: signal },
    );
  }
}
