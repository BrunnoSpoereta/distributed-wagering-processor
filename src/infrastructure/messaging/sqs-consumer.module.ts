import { Module } from '@nestjs/common';

import { MessagingModule } from './messaging.module';

import { WageringModule } from '../../wagering.module';

import { SqsService } from './sqs.service';

import { ProcessWagerMessageUseCase } from '../../application/use-cases/process-wager-message.use-case';

import { loadSqsConsumerConfig } from './sqs-consumer.config';

import type { SqsConsumerConfig } from './sqs-consumer.config';

import { AwsSqsConsumerTransport } from './sqs-consumer.transport';

import type { SqsConsumerTransport } from './sqs-consumer.transport';

import { SqsConsumerService } from './sqs-consumer.service';

const SQS_CONSUMER_CONFIG = Symbol('SQS_CONSUMER_CONFIG');

const SQS_CONSUMER_TRANSPORT = Symbol('SQS_CONSUMER_TRANSPORT');

@Module({
  imports: [MessagingModule, WageringModule],

  providers: [
    {
      provide: SQS_CONSUMER_CONFIG,

      useFactory: loadSqsConsumerConfig,
    },

    {
      provide: SQS_CONSUMER_TRANSPORT,

      inject: [SqsService, SQS_CONSUMER_CONFIG],

      useFactory: (
        sqs: SqsService,

        config: SqsConsumerConfig,
      ) => new AwsSqsConsumerTransport(sqs, config),
    },

    {
      provide: SqsConsumerService,

      inject: [
        SQS_CONSUMER_TRANSPORT,

        ProcessWagerMessageUseCase,

        SQS_CONSUMER_CONFIG,
      ],

      useFactory: (
        transport: SqsConsumerTransport,

        processor: ProcessWagerMessageUseCase,

        config: SqsConsumerConfig,
      ) =>
        new SqsConsumerService(
          transport,

          processor,

          config,
        ),
    },
  ],

  exports: [SqsConsumerService],
})
export class SqsConsumerModule {}
