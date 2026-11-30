export class PermanentMessagingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);

    this.name = new.target.name;
  }
}

export class InvalidMessageError extends PermanentMessagingError {
  constructor(message: string) {
    super('INVALID_MESSAGE', message);
  }
}

export class UnsupportedMessageTypeError extends PermanentMessagingError {
  constructor() {
    super('UNSUPPORTED_MESSAGE_TYPE', 'Unsupported message type');
  }
}

export class InboxPayloadConflictError extends PermanentMessagingError {
  constructor() {
    super(
      'INBOX_PAYLOAD_CONFLICT',
      'Message identifier is already registered with a different payload',
    );
  }
}
