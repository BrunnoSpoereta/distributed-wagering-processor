import 'reflect-metadata';

import { rename, writeFile } from 'node:fs/promises';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../../src/app.module';

import { SqsService } from '../../src/infrastructure/messaging/sqs.service';

import { SqsConsumerService } from '../../src/infrastructure/messaging/sqs-consumer.service';

import { AwsSqsConsumerTransport } from '../../src/infrastructure/messaging/sqs-consumer.transport';

import type { SqsConsumerTransport } from '../../src/infrastructure/messaging/sqs-consumer.transport';

import { loadSqsConsumerConfig } from '../../src/infrastructure/messaging/sqs-consumer.config';

import { ProcessWagerMessageUseCase } from '../../src/application/use-cases/process-wager-message.use-case';

async function main(): Promise<void> {
  const markerPath = process.env.TEST_CRASH_MARKER_PATH;

  if (!markerPath) {
    throw new Error('Missing TEST_CRASH_MARKER_PATH');
  }

  process.env.SQS_CONSUMER_ENABLED = 'false';
  process.env.BACKGROUND_WORKERS_ENABLED = 'false';

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const config = loadSqsConsumerConfig();

    const sqs = app.get(SqsService);

    const processor = app.get(ProcessWagerMessageUseCase);

    const realTransport = new AwsSqsConsumerTransport(sqs, config);

    const transport: SqsConsumerTransport = {
      receive: (signal) => realTransport.receive(signal),

      changeVisibility: (receiptHandle, timeoutSeconds) =>
        realTransport.changeVisibility(receiptHandle, timeoutSeconds),

      sendToDlq: (message, reason) => realTransport.sendToDlq(message, reason),

      acknowledge: async (receiptHandle): Promise<void> => {
        // Financial transaction already committed.
        // Do not acknowledge the SQS message.

        const temporaryMarker = `${markerPath}.tmp`;

        await writeFile(
          temporaryMarker,
          JSON.stringify({
            event: 'COMMITTED_BEFORE_ACK',
            receiptHandle,
            pid: process.pid,
          }),
          'utf8',
        );

        await rename(temporaryMarker, markerPath);

        // Wait for forced process termination.

        await Bun.sleep(120000);

        throw new Error('Crash worker was not terminated');
      },
    };

    const consumer = new SqsConsumerService(transport, processor, config);

    const received = await consumer.pollOnce();

    if (received !== 1) {
      throw new Error('Crash worker did not receive a message');
    }

    throw new Error('Crash worker reached an unexpected state');
  } finally {
    await app.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);

  process.exit(1);
});
