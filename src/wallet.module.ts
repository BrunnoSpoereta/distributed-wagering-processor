import { ReconciliationRepository } from './infrastructure/database/repositories/reconciliation.repository';
import { ReconciliationController } from './presentation/controllers/reconciliation.controller';
import { Module } from '@nestjs/common';

import {
  WALLET_REPOSITORY,
  type WalletRepositoryPort,
} from './application/ports/wallet.repository.port';

import { CreateWalletUseCase } from './application/use-cases/create-wallet.use-case';

import { GetWalletUseCase } from './application/use-cases/get-wallet.use-case';

import { GetWalletLedgerUseCase } from './application/use-cases/get-wallet-ledger.use-case';

import { DatabaseModule } from './infrastructure/database/database.module';

import { WalletRepository } from './infrastructure/database/repositories/wallet.repository';

import { WalletController } from './presentation/controllers/wallet.controller';

@Module({
  imports: [DatabaseModule],

  controllers: [WalletController, ReconciliationController],

  providers: [
    ReconciliationRepository,
    {
      provide: WALLET_REPOSITORY,

      useClass: WalletRepository,
    },

    {
      provide: CreateWalletUseCase,

      inject: [WALLET_REPOSITORY],

      useFactory: (repository: WalletRepositoryPort) =>
        new CreateWalletUseCase(repository),
    },

    {
      provide: GetWalletUseCase,

      inject: [WALLET_REPOSITORY],

      useFactory: (repository: WalletRepositoryPort) =>
        new GetWalletUseCase(repository),
    },

    {
      provide: GetWalletLedgerUseCase,

      inject: [WALLET_REPOSITORY],

      useFactory: (repository: WalletRepositoryPort) =>
        new GetWalletLedgerUseCase(repository),
    },
  ],

  exports: [WALLET_REPOSITORY],
})
export class WalletModule {}
