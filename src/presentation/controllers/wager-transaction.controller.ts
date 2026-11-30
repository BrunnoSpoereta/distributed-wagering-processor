import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Res,
} from '@nestjs/common';

import type { Response } from 'express';

import { ProcessWagerTransactionUseCase } from '../../application/use-cases/process-wager-transaction.use-case';

import { GetWagerTransactionUseCase } from '../../application/use-cases/get-wager-transaction.use-case';

import { WagerRequestValidatorService } from '../../application/services/wager-request-validator.service';

import type {
  WagerTransactionDetailsDto,
  WagerTransactionResponseDto,
} from '../../application/dto/wager-transaction.dto';

import { WagerTransactionStatus } from '../../domain/enums/wager-transaction-status.enum';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller()
export class WagerTransactionController {
  constructor(
    @Inject(ProcessWagerTransactionUseCase)
    private readonly processWager: ProcessWagerTransactionUseCase,

    @Inject(GetWagerTransactionUseCase)
    private readonly getWager: GetWagerTransactionUseCase,
  ) {}

  @Post('wagering/transactions')
  async process(
    @Body() body: unknown,

    @Headers('idempotency-key')
    idempotencyKey: unknown,

    @Headers('x-correlation-id')
    correlationId: unknown,

    @Res({ passthrough: true })
    response: Response,
  ): Promise<WagerTransactionResponseDto> {
    const input = WagerRequestValidatorService.validate(body, idempotencyKey);

    const resolvedCorrelationId =
      typeof correlationId === 'string' &&
      /^[A-Za-z0-9._:-]{1,128}$/.test(correlationId)
        ? correlationId
        : randomUUID();

    response.setHeader('X-Correlation-Id', resolvedCorrelationId);

    const result = await this.processWager.execute(input, {
      correlationId: resolvedCorrelationId,
    });

    response.status(this.resolveHttpStatus(result));

    return result;
  }

  @Get('wagering/transactions/:transactionId')
  findById(
    @Param('transactionId')
    transactionId: string,
  ): Promise<WagerTransactionDetailsDto> {
    if (!UUID_PATTERN.test(transactionId)) {
      throw new BadRequestException('Invalid transaction identifier');
    }

    return this.getWager.byId(transactionId.toLowerCase());
  }

  @Get('providers/:providerId/wagering/transactions/:externalTransactionId')
  findByExternalId(
    @Param('providerId')
    providerId: string,

    @Param('externalTransactionId')
    externalTransactionId: string,
  ): Promise<WagerTransactionDetailsDto> {
    this.validateIdentifier(providerId, 'providerId');

    this.validateIdentifier(externalTransactionId, 'externalTransactionId');

    return this.getWager.byExternalId(providerId, externalTransactionId);
  }

  private resolveHttpStatus(result: WagerTransactionResponseDto): number {
    switch (result.status) {
      case WagerTransactionStatus.Processed:
        return result.idempotentReplay ? 200 : 201;

      case WagerTransactionStatus.Pending:
      case WagerTransactionStatus.PendingReference:
        return 202;

      case WagerTransactionStatus.Rejected:
        return 422;

      case WagerTransactionStatus.Failed:
        return 500;

      default:
        return 500;
    }
  }

  private validateIdentifier(value: string, field: string): void {
    if (
      typeof value !== 'string' ||
      value.trim().length === 0 ||
      value !== value.trim() ||
      value.length > 255 ||
      value.includes('\0')
    ) {
      throw new BadRequestException(`Invalid ${field}`);
    }
  }
}
