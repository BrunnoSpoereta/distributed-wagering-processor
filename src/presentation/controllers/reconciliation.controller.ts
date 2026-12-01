import {
  Controller,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ReconciliationRepository } from '../../infrastructure/database/repositories/reconciliation.repository';

@Controller('wallets')
export class ReconciliationController {
  constructor(
    @Inject(ReconciliationRepository)
    private readonly repository: ReconciliationRepository,
  ) {}

  @Post(':walletId/reconciliation')
  @HttpCode(200)
  reconcile(@Param('walletId', ParseUUIDPipe) walletId: string) {
    return this.repository.reconcile(walletId.toLowerCase());
  }
}
