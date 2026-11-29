import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { DomainError } from '../../domain/errors/domain.error';

@Catch(DomainError)
export class DomainExceptionFilter implements ExceptionFilter {
  catch(exception: DomainError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    const status = this.getStatus(exception.code);

    response.status(status).json({
      statusCode: status,
      failureCode: exception.code,
      message: exception.message,
    });
  }

  private getStatus(code: string): number {
    switch (code) {
      case 'INVALID_MONEY':
      case 'INVALID_WALLET':
      case 'INVALID_PAGINATION':
      case 'INVALID_WAGER_TRANSACTION':
        return 400;

      case 'WALLET_NOT_FOUND':
        return 404;

      case 'WALLET_ALREADY_EXISTS':
      case 'IDEMPOTENCY_CONFLICT':
      case 'EXTERNAL_TRANSACTION_CONFLICT':
        return 409;

      case 'INSUFFICIENT_FUNDS':
      case 'ROLLBACK_INSUFFICIENT_FUNDS':
      case 'CURRENCY_MISMATCH':
        return 422;

      default:
        return 500;
    }
  }
}
