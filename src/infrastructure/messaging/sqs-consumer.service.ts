import { deadLetters, retries } from '../observability/metrics';
import { Logger } from '@nestjs/common';

import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

import { setTimeout as sleep } from 'node:timers/promises';

import type { Message } from '@aws-sdk/client-sqs';

import type { ProcessWagerMessageUseCase } from '../../application/use-cases/process-wager-message.use-case';

import type { WagerTransactionResponseDto } from '../../application/dto/wager-transaction.dto';

import type { SqsConsumerConfig } from './sqs-consumer.config';

import type { SqsConsumerTransport } from './sqs-consumer.transport';

import { SqsRetryPolicy } from './sqs-retry-policy';

import { SqsVisibilityHeartbeat } from './sqs-visibility-heartbeat';

type MessageProcessor = Pick<ProcessWagerMessageUseCase, 'execute'>;

export class SqsConsumerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SqsConsumerService.name);

  private readonly retryPolicy: SqsRetryPolicy;

  private running = false;

  private pollingController?: AbortController;

  private pollingTask?: Promise<void>;

  private stoppingTask?: Promise<void>;

  private readonly inFlight = new Set<Promise<boolean>>();

  constructor(
    private readonly transport: SqsConsumerTransport,

    private readonly processor: MessageProcessor,

    private readonly config: SqsConsumerConfig,
  ) {
    this.retryPolicy = new SqsRetryPolicy(config);
  }

  onApplicationBootstrap(): void {
    if (!this.config.enabled) {
      this.logger.log(
        JSON.stringify({
          event: 'sqs_consumer_disabled',
        }),
      );

      return;
    }

    this.start();
  }

  start(): void {
    if (this.pollingTask || this.stoppingTask) {
      return;
    }

    this.running = true;

    this.pollingController = new AbortController();

    this.logger.log(
      JSON.stringify({
        event: 'sqs_consumer_started',

        queueName: this.config.queueName,
      }),
    );

    this.pollingTask = this.pollLoop(this.pollingController.signal);
  }

  stop(): Promise<void> {
    if (this.stoppingTask) {
      return this.stoppingTask;
    }

    this.running = false;

    this.pollingController?.abort();

    this.stoppingTask = this.drain().finally(() => {
      this.stoppingTask = undefined;

      this.pollingTask = undefined;

      this.pollingController = undefined;
    });

    return this.stoppingTask;
  }

  private async drain(): Promise<void> {
    this.logger.log(
      JSON.stringify({
        event: 'sqs_consumer_draining',

        inFlight: this.inFlight.size,
      }),
    );

    try {
      if (this.pollingTask) {
        await this.pollingTask;
      }
    } finally {
      await Promise.allSettled([...this.inFlight]);
    }

    this.logger.log(
      JSON.stringify({
        event: 'sqs_consumer_stopped',
      }),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  isRunning(): boolean {
    return this.running;
  }

  getInFlightCount(): number {
    return this.inFlight.size;
  }

  private async pollLoop(signal: AbortSignal): Promise<void> {
    while (this.running && !signal.aborted) {
      try {
        await this.pollOnce(signal);
      } catch (error: unknown) {
        if (!this.running || signal.aborted) {
          break;
        }

        this.logger.warn(
          JSON.stringify({
            event: 'sqs_poll_failed',

            errorType: this.errorType(error),
          }),
        );

        try {
          await sleep(
            this.config.pollErrorDelayMs,

            undefined,

            { signal },
          );
        } catch (sleepError: unknown) {
          if (signal.aborted) {
            break;
          }

          throw sleepError;
        }
      }
    }
  }

  async pollOnce(signal?: AbortSignal): Promise<number> {
    if (signal?.aborted || this.stoppingTask) {
      return 0;
    }

    const messages = await this.transport.receive(signal);

    for (const message of messages) {
      if (signal?.aborted || this.stoppingTask) {
        await this.releaseMessage(message);

        continue;
      }

      await this.processMessage(message);
    }

    return messages.length;
  }

  processMessage(message: Message): Promise<boolean> {
    if (this.stoppingTask) {
      return this.releaseMessage(message).then(() => false);
    }

    const task = this.handleMessage(message);

    this.inFlight.add(task);

    return task.finally(() => {
      this.inFlight.delete(task);
    });
  }

  private async handleMessage(message: Message): Promise<boolean> {
    const receiptHandle = message.ReceiptHandle;

    const brokerMessageId = message.MessageId;

    const receiveCount = this.retryPolicy.getReceiveCount(
      message.Attributes?.ApproximateReceiveCount,
    );

    if (!receiptHandle) {
      this.logger.warn(
        JSON.stringify({
          event: 'sqs_missing_receipt_handle',

          brokerMessageId,
        }),
      );

      return false;
    }

    const heartbeat = new SqsVisibilityHeartbeat(
      this.transport,

      receiptHandle,

      this.config.visibilityTimeout,

      brokerMessageId,
    );

    let result: WagerTransactionResponseDto;

    heartbeat.start();

    try {
      try {
        result = await this.processor.execute(message.Body);
      } finally {
        // Stop renewals before ACK,
        // retry scheduling or DLQ.

        await heartbeat.stop();
      }
    } catch (error: unknown) {
      return this.handleProcessingFailure(
        message,

        receiptHandle,

        receiveCount,

        error,
      );
    }

    try {
      await this.transport.acknowledge(receiptHandle);
    } catch (error: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: 'sqs_ack_failed',

          brokerMessageId,

          transactionId: result.transactionId,

          receiveCount,

          errorType: this.errorType(error),
        }),
      );

      return false;
    }

    this.logger.log(
      JSON.stringify({
        event: 'sqs_message_acknowledged',

        brokerMessageId,

        transactionId: result.transactionId,

        status: result.status,

        idempotentReplay: result.idempotentReplay,

        receiveCount,
      }),
    );

    return true;
  }

  private async releaseMessage(message: Message): Promise<void> {
    if (!message.ReceiptHandle) {
      return;
    }

    try {
      await this.transport.changeVisibility(
        message.ReceiptHandle,

        0,
      );

      this.logger.log(
        JSON.stringify({
          event: 'sqs_message_released_on_shutdown',

          brokerMessageId: message.MessageId,
        }),
      );
    } catch (error: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: 'sqs_message_release_failed',

          brokerMessageId: message.MessageId,

          errorType: this.errorType(error),
        }),
      );
    }
  }

  private async handleProcessingFailure(
    message: Message,

    receiptHandle: string,

    receiveCount: number,

    error: unknown,
  ): Promise<boolean> {
    const decision = this.retryPolicy.decide(
      error,

      receiveCount,
    );

    this.logger.warn(
      JSON.stringify({
        event: 'sqs_processing_failed',

        brokerMessageId: message.MessageId,

        receiveCount,

        category: decision.category,

        reason: decision.reason,

        action: decision.action,
      }),
    );

    if (decision.action === 'DLQ') {
      return this.forwardToDlq(
        message,

        receiptHandle,

        decision.reason,
      );
    }

    await this.scheduleRetry(
      message,

      receiptHandle,

      decision.delaySeconds,

      receiveCount,
    );

    return false;
  }

  private async scheduleRetry(
    message: Message,

    receiptHandle: string,

    delaySeconds: number,

    receiveCount: number,
  ): Promise<void> {
    try {
      await this.transport.changeVisibility(
        receiptHandle,

        delaySeconds,
      );

      retries.inc({ component: 'sqs' });
      this.logger.warn(
        JSON.stringify({
          event: 'sqs_retry_scheduled',

          brokerMessageId: message.MessageId,

          receiveCount,

          delaySeconds,
        }),
      );
    } catch (error: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: 'sqs_retry_schedule_failed',

          brokerMessageId: message.MessageId,

          errorType: this.errorType(error),
        }),
      );
    }
  }

  private async forwardToDlq(
    message: Message,

    receiptHandle: string,

    reason: string,
  ): Promise<boolean> {
    try {
      await this.transport.sendToDlq(
        message,

        reason,
      );
      deadLetters.inc();
    } catch (error: unknown) {
      this.logger.error(
        JSON.stringify({
          event: 'sqs_dlq_forward_failed',

          brokerMessageId: message.MessageId,

          reason,

          errorType: this.errorType(error),
        }),
      );

      return false;
    }

    try {
      await this.transport.acknowledge(receiptHandle);
    } catch (error: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: 'sqs_dlq_ack_failed',

          brokerMessageId: message.MessageId,

          reason,

          errorType: this.errorType(error),
        }),
      );

      return false;
    }

    this.logger.warn(
      JSON.stringify({
        event: 'sqs_message_sent_to_dlq',

        brokerMessageId: message.MessageId,

        reason,
      }),
    );

    return true;
  }

  private errorType(error: unknown): string {
    return error instanceof Error ? error.name : 'UnknownError';
  }
}
