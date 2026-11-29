import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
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
import { DomainExceptionFilter } from './presentation/filters/domain-exception.filter';

@Module({
  imports: [DatabaseModule],

  controllers: [WalletController],

  providers: [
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
    {
      provide: APP_FILTER,
      useClass: DomainExceptionFilter,
    },
  ],

  exports: [WALLET_REPOSITORY],
})
export class WalletModule {}
