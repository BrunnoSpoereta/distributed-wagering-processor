import { isDraining } from '../../infrastructure/observability/lifecycle';
import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { SqsService } from '../../infrastructure/messaging/sqs.service';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(MikroORM)
    private readonly orm: MikroORM,

    @Inject(SqsService)
    private readonly sqsService: SqsService,
  ) {}

  @Get('live')
  live() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  async ready() {
    if (isDraining())
      throw new ServiceUnavailableException({ status: 'draining' });
    const [database, sqs] = await Promise.all([
      this.checkDatabase(),
      this.sqsService.checkConnection(),
    ]);

    const response = {
      status: database && sqs ? 'ok' : 'unavailable',
      services: {
        database: database ? 'up' : 'down',
        sqs: sqs ? 'up' : 'down',
      },
      timestamp: new Date().toISOString(),
    };

    if (!database || !sqs) {
      throw new ServiceUnavailableException(response);
    }

    return response;
  }

  private async checkDatabase(): Promise<boolean> {
    try {
      await this.orm.em.getConnection().execute('SELECT 1');

      return true;
    } catch {
      return false;
    }
  }
}
