import { Module } from '@nestjs/common';

import { APP_FILTER } from '@nestjs/core';

import { DatabaseModule } from './infrastructure/database/database.module';

import { MessagingModule } from './infrastructure/messaging/messaging.module';

import { SqsConsumerModule } from './infrastructure/messaging/sqs-consumer.module';

import { HealthController } from './presentation/controllers/health.controller';

import { DomainExceptionFilter } from './presentation/filters/domain-exception.filter';

import { InfrastructureExceptionFilter } from './presentation/filters/infrastructure-exception.filter';

import { WalletModule } from './wallet.module';

import { WageringModule } from './wagering.module';

@Module({
  imports: [
    DatabaseModule,

    MessagingModule,

    WalletModule,

    WageringModule,

    SqsConsumerModule,
  ],

  controllers: [HealthController],

  providers: [
    {
      provide: APP_FILTER,

      useClass: InfrastructureExceptionFilter,
    },

    {
      provide: APP_FILTER,

      useClass: DomainExceptionFilter,
    },
  ],
})
export class AppModule {}
