import { WAGER_CONSUMER_NAME } from '../dto/wager-message.dto';

import type { WagerTransactionResponseDto } from '../dto/wager-transaction.dto';

import { WagerMessageParserService } from '../services/wager-message-parser.service';

import { InboxHashService } from '../services/inbox-hash.service';

import { ProcessWagerTransactionUseCase } from './process-wager-transaction.use-case';

export class ProcessWagerMessageUseCase {
  constructor(private readonly processWager: ProcessWagerTransactionUseCase) {}

  execute(body: unknown): Promise<WagerTransactionResponseDto> {
    const message = WagerMessageParserService.parse(body);

    const payloadHash = InboxHashService.hash(message);

    return this.processWager.execute(message.data, {
      correlationId: message.messageId,

      messageId: message.messageId,

      consumerName: WAGER_CONSUMER_NAME,

      inbox: {
        messageId: message.messageId,

        consumerName: WAGER_CONSUMER_NAME,

        payloadHash,
      },
    });
  }
}
