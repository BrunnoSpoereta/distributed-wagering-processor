import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';

import { BaseExceptionFilter } from '@nestjs/core';

import type { Response } from 'express';

import { isTransientError } from '../../infrastructure/errors/transient-error';

@Catch()
export class InfrastructureExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(InfrastructureExceptionFilter.name);

  override catch(
    exception: unknown,

    host: ArgumentsHost,
  ): void {
    if (exception instanceof HttpException) {
      super.catch(exception, host);

      return;
    }

    if (!isTransientError(exception)) {
      super.catch(exception, host);

      return;
    }

    const response = host.switchToHttp().getResponse<Response>();

    this.logger.warn(
      JSON.stringify({
        event: 'transient_infrastructure_failure',

        correlationId: response.getHeader('X-Correlation-Id'),

        failureCode: 'TRANSIENT_INFRASTRUCTURE_ERROR',
      }),
    );

    response.setHeader('Retry-After', '1');

    response.status(503).json({
      statusCode: 503,

      failureCode: 'TRANSIENT_INFRASTRUCTURE_ERROR',

      message:
        'Temporary infrastructure failure. Retry using the same idempotency key.',

      retryable: true,
    });
  }
}
