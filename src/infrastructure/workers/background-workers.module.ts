import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MessagingModule } from '../messaging/messaging.module';
import { WageringModule } from '../../wagering.module';
import { BackgroundWorkersService } from './background-workers.service';

@Module({
  imports: [DatabaseModule, MessagingModule, WageringModule],
  providers: [BackgroundWorkersService],
  exports: [BackgroundWorkersService],
})
export class BackgroundWorkersModule {}
