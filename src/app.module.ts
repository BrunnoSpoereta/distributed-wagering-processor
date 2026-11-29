import { Module } from '@nestjs/common';
import { DatabaseModule } from './infrastructure/database/database.module';
import { MessagingModule } from './infrastructure/messaging/messaging.module';
import { HealthController } from './presentation/controllers/health.controller';
import { WalletModule } from './wallet.module';

@Module({
  imports: [DatabaseModule, MessagingModule, WalletModule],

  controllers: [HealthController],
})
export class AppModule {}
