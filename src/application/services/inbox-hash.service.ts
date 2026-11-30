import { createHash } from 'node:crypto';

import type { WagerTransactionMessageDto } from '../dto/wager-message.dto';

import { CanonicalHashService } from './canonical-hash.service';

export class InboxHashService {
  static canonicalize(message: WagerTransactionMessageDto): string {
    return JSON.stringify({
      businessPayloadHash: CanonicalHashService.hash(message.data),

      idempotencyKey: message.data.idempotencyKey,

      messageId: message.messageId,

      occurredAt: message.occurredAt,

      type: message.type,
    });
  }

  static hash(message: WagerTransactionMessageDto): string {
    return createHash('sha256')
      .update(this.canonicalize(message), 'utf8')
      .digest('hex');
  }
}
