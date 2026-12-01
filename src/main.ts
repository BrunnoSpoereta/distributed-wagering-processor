import 'reflect-metadata';
import { markDraining } from './infrastructure/observability/lifecycle';

import { Logger } from '@nestjs/common';

import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';

import { BackgroundWorkersService } from './infrastructure/workers/background-workers.service';

import { SqsConsumerService } from './infrastructure/messaging/sqs-consumer.service';

const logger = new Logger('Bootstrap');

function getShutdownTimeout(): number {
  const timeout = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? '30000');

  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 300000) {
    throw new Error('Invalid SHUTDOWN_TIMEOUT_MS');
  }

  return timeout;
}

async function bootstrap(): Promise<void> {
  const shutdownTimeout = getShutdownTimeout();
  process.env.BACKGROUND_WORKERS_ENABLED ??=
    process.env.NODE_ENV === 'test' ? 'false' : 'true';
  process.env.SQS_CONSUMER_ENABLED ??=
    process.env.NODE_ENV === 'test' ? 'false' : 'true';

  const app = await NestFactory.create(AppModule);

  const consumer = app.get(SqsConsumerService);
  const workers = app.get(BackgroundWorkersService);

  let shuttingDown = false;

  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    markDraining();

    logger.log(
      JSON.stringify({
        event: 'shutdown_started',

        signal,

        timeoutMs: shutdownTimeout,
      }),
    );

    const deadline = setTimeout(() => {
      logger.error(
        JSON.stringify({
          event: 'shutdown_timeout',

          inFlight: consumer.getInFlightCount(),
        }),
      );

      // Unfinished messages remain
      // unacknowledged and can be redelivered.

      process.exit(1);
    }, shutdownTimeout);

    try {
      // Drain the consumer before
      // closing database and SQS clients.

      await Promise.all([consumer.stop(), workers.stop()]);

      await app.close();

      logger.log(
        JSON.stringify({
          event: 'shutdown_completed',
        }),
      );

      process.exitCode = 0;
    } catch (error: unknown) {
      logger.error(
        JSON.stringify({
          event: 'shutdown_failed',

          errorType: error instanceof Error ? error.name : 'UnknownError',
        }),
      );

      process.exitCode = 1;
    } finally {
      clearTimeout(deadline);
    }
  }

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  const port = Number(process.env.PORT ?? '3000');

  await app.listen(
    port,

    '0.0.0.0',
  );

  logger.log(
    JSON.stringify({
      event: 'application_started',

      port,
    }),
  );
}

void bootstrap().catch((error: unknown) => {
  logger.error(
    error instanceof Error ? error.stack : 'Application bootstrap failed',
  );

  process.exit(1);
});
