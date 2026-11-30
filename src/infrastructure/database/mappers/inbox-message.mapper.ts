import { InboxMessage } from '../../../domain/entities/inbox-message';

import { InboxMessageEntity } from '../entities/inbox-message.entity';

export class InboxMessageMapper {
  static toPersistence(message: InboxMessage): InboxMessageEntity {
    const entity = new InboxMessageEntity();

    entity.messageId = message.messageId;

    entity.consumerName = message.consumerName;

    entity.payloadHash = message.payloadHash;

    entity.receivedAt = message.receivedAt;

    entity.processedAt = message.processedAt;

    return entity;
  }

  static toDomain(entity: InboxMessageEntity): InboxMessage {
    return InboxMessage.rehydrate({
      messageId: entity.messageId,

      consumerName: entity.consumerName,

      payloadHash: entity.payloadHash,

      receivedAt: entity.receivedAt,

      processedAt: entity.processedAt ?? undefined,
    });
  }
}
