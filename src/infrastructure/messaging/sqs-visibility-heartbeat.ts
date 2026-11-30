import { Logger } from '@nestjs/common';

import { setTimeout as sleep } from 'node:timers/promises';

import type { SqsConsumerTransport } from './sqs-consumer.transport';

type VisibilityTransport = Pick<SqsConsumerTransport, 'changeVisibility'>;

export class SqsVisibilityHeartbeat {
  private readonly logger = new Logger(SqsVisibilityHeartbeat.name);

  private controller?: AbortController;

  private task?: Promise<void>;

  private readonly intervalMs: number;

  constructor(
    private readonly transport: VisibilityTransport,

    private readonly receiptHandle: string,

    private readonly visibilityTimeout: number,

    private readonly brokerMessageId?: string,

    intervalMs?: number,
  ) {
    this.intervalMs = intervalMs ?? Math.floor((visibilityTimeout * 1000) / 3);

    if (
      !Number.isFinite(this.intervalMs) ||
      this.intervalMs <= 0 ||
      this.intervalMs >= visibilityTimeout * 1000
    ) {
      throw new Error('Invalid visibility heartbeat interval');
    }
  }

  start(): void {
    if (this.task) {
      return;
    }

    this.controller = new AbortController();

    this.task = this.run(this.controller.signal);
  }

  async stop(): Promise<void> {
    const task = this.task;

    if (!task) {
      return;
    }

    this.controller?.abort();

    try {
      await task;
    } finally {
      this.task = undefined;

      this.controller = undefined;
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await sleep(this.intervalMs, undefined, { signal });
      } catch (error: unknown) {
        if (signal.aborted) {
          return;
        }

        throw error;
      }

      if (signal.aborted) {
        return;
      }

      try {
        await this.transport.changeVisibility(
          this.receiptHandle,

          this.visibilityTimeout,
        );

        this.logger.debug(
          JSON.stringify({
            event: 'sqs_visibility_extended',

            brokerMessageId: this.brokerMessageId,

            visibilityTimeout: this.visibilityTimeout,
          }),
        );
      } catch (error: unknown) {
        this.logger.warn(
          JSON.stringify({
            event: 'sqs_visibility_extension_failed',

            brokerMessageId: this.brokerMessageId,

            errorType: error instanceof Error ? error.name : 'UnknownError',
          }),
        );
      }
    }
  }
}
