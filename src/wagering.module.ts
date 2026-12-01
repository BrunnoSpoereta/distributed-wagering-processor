import { wagerObserver } from './infrastructure/observability/wager-observer';
import { Module } from '@nestjs/common';

import {
  WAGER_TRANSACTION_REPOSITORY,
  type WagerTransactionRepositoryPort,
} from './application/ports/wager-transaction.repository.port';

import { ProcessWagerTransactionUseCase } from './application/use-cases/process-wager-transaction.use-case';

import { GetWagerTransactionUseCase } from './application/use-cases/get-wager-transaction.use-case';

import { ProcessWagerMessageUseCase } from './application/use-cases/process-wager-message.use-case';

import { DatabaseModule } from './infrastructure/database/database.module';

import { WagerTransactionRepository } from './infrastructure/database/repositories/wager-transaction.repository';

import { WagerTransactionController } from './presentation/controllers/wager-transaction.controller';

@Module({
  imports: [DatabaseModule],

  controllers: [WagerTransactionController],

  providers: [
    {
      provide: WAGER_TRANSACTION_REPOSITORY,

      useClass: WagerTransactionRepository,
    },

    {
      provide: ProcessWagerTransactionUseCase,

      inject: [WAGER_TRANSACTION_REPOSITORY],

      useFactory: (repository: WagerTransactionRepositoryPort) =>
        new ProcessWagerTransactionUseCase(repository, wagerObserver),
    },

    {
      provide: GetWagerTransactionUseCase,

      inject: [WAGER_TRANSACTION_REPOSITORY],

      useFactory: (repository: WagerTransactionRepositoryPort) =>
        new GetWagerTransactionUseCase(repository),
    },

    {
      provide: ProcessWagerMessageUseCase,

      inject: [ProcessWagerTransactionUseCase],

      useFactory: (processWager: ProcessWagerTransactionUseCase) =>
        new ProcessWagerMessageUseCase(processWager),
    },
  ],

  exports: [
    WAGER_TRANSACTION_REPOSITORY,

    ProcessWagerTransactionUseCase,

    GetWagerTransactionUseCase,

    ProcessWagerMessageUseCase,
  ],
})
export class WageringModule {}
