import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CreateWalletUseCase } from '../../application/use-cases/create-wallet.use-case';
import { GetWalletUseCase } from '../../application/use-cases/get-wallet.use-case';
import { GetWalletLedgerUseCase } from '../../application/use-cases/get-wallet-ledger.use-case';
import type {
  CreateWalletDto,
  WalletResponseDto,
  WalletLedgerResponseDto,
} from '../../application/dto/wallet.dto';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('wallets')
export class WalletController {
  constructor(
    @Inject(CreateWalletUseCase)
    private readonly createWallet: CreateWalletUseCase,

    @Inject(GetWalletUseCase)
    private readonly getWallet: GetWalletUseCase,

    @Inject(GetWalletLedgerUseCase)
    private readonly getWalletLedger: GetWalletLedgerUseCase,
  ) {}

  @Post()
  create(@Body() body: unknown): Promise<WalletResponseDto> {
    return this.createWallet.execute(this.validateCreateWallet(body));
  }

  @Get(':walletId')
  findById(@Param('walletId') walletId: string): Promise<WalletResponseDto> {
    this.validateUuid(walletId);

    return this.getWallet.execute(walletId.toLowerCase());
  }

  @Get(':walletId/ledger')
  findLedger(
    @Param('walletId') walletId: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<WalletLedgerResponseDto> {
    this.validateUuid(walletId);

    if (
      limit !== undefined &&
      (typeof limit !== 'string' || !/^\d+$/.test(limit))
    ) {
      throw new BadRequestException('Limit must be an integer');
    }

    if (cursor !== undefined && typeof cursor !== 'string') {
      throw new BadRequestException('Invalid cursor');
    }

    return this.getWalletLedger.execute(
      walletId.toLowerCase(),
      cursor,
      limit === undefined ? 50 : Number(limit),
    );
  }

  private validateCreateWallet(body: unknown): CreateWalletDto {
    if (!this.isRecord(body)) {
      throw new BadRequestException('Request body must be an object');
    }

    const playerId = body.playerId;
    const initialBalance = body.initialBalance;

    if (typeof playerId !== 'string' || !UUID_PATTERN.test(playerId)) {
      throw new BadRequestException('playerId must be a valid UUID');
    }

    if (!this.isRecord(initialBalance)) {
      throw new BadRequestException('initialBalance is required');
    }

    const amount = initialBalance.amount;
    const currency = initialBalance.currency;

    if (typeof amount !== 'string') {
      throw new BadRequestException('Amount must be a decimal string');
    }

    if (currency !== 'BRL') {
      throw new BadRequestException('Only BRL is supported');
    }

    return {
      playerId: playerId.toLowerCase(),
      initialBalance: {
        amount,
        currency,
      },
    };
  }

  private validateUuid(value: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new BadRequestException('Invalid wallet identifier');
    }
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
