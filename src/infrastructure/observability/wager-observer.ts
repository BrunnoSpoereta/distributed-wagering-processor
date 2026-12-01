import { Logger } from '@nestjs/common';
import type { WagerProcessingObserver } from '../../application/ports/wager-processing-observer.port';
import { duplicates, latency, transactions } from './metrics';

const logger = new Logger('WagerProcessing');
export const wagerObserver: WagerProcessingObserver = {
  completed(request, context, result, elapsedSeconds) {
    transactions.inc({ status: result.status });
    if (result.idempotentReplay) duplicates.inc();
    latency.observe(elapsedSeconds);
    logger.log(
      JSON.stringify({
        event: 'wager_completed',
        correlationId: context.correlationId,
        messageId: context.messageId,
        transactionId: result.transactionId,
        walletId: request.walletId,
        providerId: request.providerId,
        status: result.status,
        idempotentReplay: result.idempotentReplay,
      }),
    );
  },
};
