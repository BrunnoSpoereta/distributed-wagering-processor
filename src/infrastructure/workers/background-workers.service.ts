import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { setTimeout as sleep } from 'node:timers/promises';
import { ProcessWagerTransactionUseCase } from '../../application/use-cases/process-wager-transaction.use-case';
import { WagerTransactionEntity } from '../database/entities/wager-transaction.entity';
import { WagerTransactionMapper } from '../database/mappers/wager-transaction.mapper';
import { WagerTransactionStatus } from '../../domain/enums/wager-transaction-status.enum';
import { SqsService } from '../messaging/sqs.service';
import { OutboxRepository } from './outbox.repository';
import { SqsEventPublisher } from './event-publisher';
import { outboxLag, retries, transactions } from '../observability/metrics';

function interval(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 100 || value > 60000)
    throw new Error(`Invalid ${name}`);
  return value;
}

@Injectable()
export class BackgroundWorkersService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(BackgroundWorkersService.name);
  private readonly outbox: OutboxRepository;
  private readonly publisher: SqsEventPublisher;
  private controller?: AbortController;
  private tasks: Promise<void>[] = [];

  constructor(
    @Inject(MikroORM) private readonly orm: MikroORM,
    @Inject(SqsService) sqs: SqsService,
    @Inject(ProcessWagerTransactionUseCase)
    private readonly processor: ProcessWagerTransactionUseCase,
  ) {
    this.outbox = new OutboxRepository(orm);
    this.publisher = new SqsEventPublisher(sqs);
  }

  onApplicationBootstrap(): void {
    // Explicit opt-in keeps integration tests isolated.
    if (process.env.BACKGROUND_WORKERS_ENABLED !== 'true') return;
    const outboxInterval = interval('OUTBOX_POLL_INTERVAL_MS', 1000);
    const pendingInterval = interval(
      'PENDING_REFERENCE_POLL_INTERVAL_MS',
      5000,
    );
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.tasks = [
      this.loop('outbox', outboxInterval, signal, () =>
        this.publishBatch(signal),
      ),
      this.loop('pending_reference', pendingInterval, signal, () =>
        this.retryBatch(signal),
      ),
    ];
  }

  async publishBatch(signal?: AbortSignal): Promise<void> {
    for (let i = 0; i < 25 && !signal?.aborted; i++) {
      const result = await this.outbox.publishOne((message) =>
        this.publisher.publish(message),
      );
      if (result === 'empty') break;
      this.logger.log(JSON.stringify({ event: 'outbox_attempt', result }));
    }
    outboxLag.set(await this.outbox.lagSeconds());
  }

  async retryBatch(signal?: AbortSignal): Promise<void> {
    const candidates = await this.orm.em.fork().find(
      WagerTransactionEntity,
      {
        status: WagerTransactionStatus.PendingReference,
        $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: new Date() } }],
      },
      { limit: 50, orderBy: { nextAttemptAt: 'ASC', id: 'ASC' } },
    );
    for (const candidate of candidates) {
      if (signal?.aborted) break;
      try {
        const result = await this.processor.retryPending({
          transaction: WagerTransactionMapper.toDomain(candidate),
          referenceAttempts: candidate.referenceAttempts,
          nextAttemptAt: candidate.nextAttemptAt ?? undefined,
        });
        if (result) {
          retries.inc({ component: 'pending_reference' });
          transactions.inc({ status: result.status });
          this.logger.log(
            JSON.stringify({
              event: 'pending_reference_attempt',
              transactionId: candidate.id,
              walletId: candidate.walletId,
              providerId: candidate.providerId,
              correlationId: candidate.id,
              status: result.status,
            }),
          );
        }
      } catch (error: unknown) {
        this.logger.warn(
          JSON.stringify({
            event: 'pending_reference_error',
            transactionId: candidate.id,
            errorType: error instanceof Error ? error.name : 'UnknownError',
          }),
        );
      }
    }
  }

  private async loop(
    name: string,
    delay: number,
    signal: AbortSignal,
    action: () => Promise<void>,
  ): Promise<void> {
    while (!signal.aborted) {
      try {
        await action();
      } catch (error: unknown) {
        this.logger.warn(
          JSON.stringify({
            event: 'worker_error',
            worker: name,
            errorType: error instanceof Error ? error.name : 'UnknownError',
          }),
        );
      }
      try {
        await sleep(delay, undefined, { signal });
      } catch {
        break;
      }
    }
  }

  async stop(): Promise<void> {
    this.controller?.abort();
    await Promise.allSettled(this.tasks);
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }
}
