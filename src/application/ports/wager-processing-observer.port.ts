import type {
  ProcessWagerTransactionDto,
  WagerProcessingContext,
  WagerTransactionResponseDto,
} from '../dto/wager-transaction.dto';

export interface WagerProcessingObserver {
  completed(
    request: ProcessWagerTransactionDto,
    context: WagerProcessingContext,
    result: WagerTransactionResponseDto,
    elapsedSeconds: number,
  ): void;
}
