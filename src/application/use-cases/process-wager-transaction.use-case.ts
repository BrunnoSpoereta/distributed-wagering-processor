import type { WagerProcessingObserver } from '../ports/wager-processing-observer.port';
import { randomUUID } from 'node:crypto';

import type {
  ProcessWagerTransactionDto,
  WagerProcessingContext,
  WagerTransactionResponseDto,
} from '../dto/wager-transaction.dto';

import type {
  StoredWagerTransaction,
  WagerTransactionRepositoryPort,
  WagerTransactionSession,
} from '../ports/wager-transaction.repository.port';

import { CanonicalHashService } from '../services/canonical-hash.service';

import { WagerRequestValidatorService } from '../services/wager-request-validator.service';

import { WagerTransaction } from '../../domain/entities/wager-transaction';

import type { Wallet } from '../../domain/entities/wallet';

import type { WalletLedgerEntry } from '../../domain/entities/wallet-ledger-entry';

import { OutboxMessage } from '../../domain/entities/outbox-message';

import { Money } from '../../domain/value-objects/money';

import { WagerTransactionKind } from '../../domain/enums/wager-transaction-kind.enum';

import { WagerTransactionStatus } from '../../domain/enums/wager-transaction-status.enum';

import { LedgerDirection } from '../../domain/enums/ledger-direction.enum';

import { FailureCode } from '../../domain/enums/failure-code.enum';

import {
  DomainError,
  IdempotencyConflictError,
  ExternalTransactionConflictError,
} from '../../domain/errors/domain.error';

import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed';

import { WagerTransactionRejected } from '../../domain/events/wager-transaction-rejected';

import { WagerTransactionPendingReference } from '../../domain/events/wager-transaction-pending-reference';

import { WalletBalanceChanged } from '../../domain/events/wallet-balance-changed';

const BUSINESS_FAILURE_CODES = new Set<string>([
  FailureCode.InsufficientFunds,
  FailureCode.RollbackInsufficientFunds,
  FailureCode.CurrencyMismatch,
  FailureCode.InvalidReference,
  FailureCode.ReferenceNotFound,
  FailureCode.ReferenceNotProcessed,
  FailureCode.ReferenceMismatch,
  FailureCode.ReferenceKindMismatch,
  FailureCode.ReferenceAmountMismatch,
  FailureCode.ReferenceAlreadyReversed,
  FailureCode.InvalidAmount,
]);

export class ProcessWagerTransactionUseCase {
  constructor(
    private readonly repository: WagerTransactionRepositoryPort,
    private readonly observer?: WagerProcessingObserver,
  ) {}

  async execute(
    input: ProcessWagerTransactionDto,
    context: WagerProcessingContext = {
      correlationId: randomUUID(),
    },
  ): Promise<WagerTransactionResponseDto> {
    const request = WagerRequestValidatorService.validate(
      input,
      input.idempotencyKey,
    );

    const payloadHash = CanonicalHashService.hash(request);

    const started = performance.now();
    const result = await this.repository.run(
      request.walletId,

      async (session) => {
        const existingByKey = await session.findByIdempotencyKey(
          request.idempotencyKey,
        );

        if (existingByKey) {
          return this.replay(existingByKey, payloadHash);
        }

        const existingByExternalId = await session.findByExternalId(
          request.providerId,
          request.externalTransactionId,
        );

        if (existingByExternalId) {
          throw new ExternalTransactionConflictError();
        }

        // Criada dentro do callback, pois o
        // repositório pode repetir a transação
        // após um conflito de identidade.

        const transaction = WagerTransaction.create({
          id: randomUUID(),

          providerId: request.providerId,

          externalTransactionId: request.externalTransactionId,

          idempotencyKey: request.idempotencyKey,

          payloadHash,

          walletId: request.walletId,

          playerId: request.playerId,

          roundId: request.roundId,

          gameId: request.gameId,

          kind: request.kind,

          money: Money.from(request.money),

          referenceExternalTransactionId:
            request.referenceExternalTransactionId,

          createdAt: new Date(),
        });

        return this.process(session, transaction, context);
      },

      context.inbox,
    );
    // Observability must not turn a committed operation into a failed response.
    try {
      this.observer?.completed(
        request,
        context,
        result,
        (performance.now() - started) / 1000,
      );
    } catch {
      /* The financial commit has already succeeded. */
    }
    return result;
  }

  async retryPending(
    candidate: StoredWagerTransaction,
  ): Promise<WagerTransactionResponseDto | undefined> {
    return this.repository.run(
      candidate.transaction.walletId,
      async (session) => {
        const stored = await session.findByIdempotencyKey(
          candidate.transaction.idempotencyKey,
        );
        if (
          !stored ||
          stored.transaction.status !==
            WagerTransactionStatus.PendingReference ||
          (stored.nextAttemptAt && stored.nextAttemptAt.getTime() > Date.now())
        )
          return undefined;
        return this.process(
          session,
          stored.transaction,
          { correlationId: stored.transaction.id },
          stored,
        );
      },
    );
  }

  private replay(
    stored: StoredWagerTransaction,
    payloadHash: string,
  ): WagerTransactionResponseDto {
    if (!stored.transaction.matchesPayload(payloadHash)) {
      throw new IdempotencyConflictError();
    }

    if (!stored.result) {
      throw new Error('Stored transaction is missing its result');
    }

    return {
      ...stored.result,

      idempotentReplay: true,
    };
  }

  private async process(
    session: WagerTransactionSession,
    transaction: WagerTransaction,
    context: WagerProcessingContext,
    retry?: StoredWagerTransaction,
  ): Promise<WagerTransactionResponseDto> {
    const wallet = session.wallet;

    if (!wallet) {
      return this.reject(
        session,
        transaction,
        FailureCode.WalletNotFound,
        context,
      );
    }

    if (wallet.playerId !== transaction.playerId) {
      return this.reject(
        session,
        transaction,
        FailureCode.WalletPlayerMismatch,
        context,
      );
    }

    if (wallet.currency !== transaction.money.currency) {
      return this.reject(
        session,
        transaction,
        FailureCode.CurrencyMismatch,
        context,
      );
    }

    let reference: WagerTransaction | undefined;

    if (transaction.referenceExternalTransactionId) {
      const storedReference = await session.findByExternalId(
        transaction.providerId,

        transaction.referenceExternalTransactionId,
      );

      if (!storedReference) {
        return this.pendingReference(
          session,
          transaction,
          wallet,
          context,
          retry,
        );
      }

      reference = storedReference.transaction;

      if (!reference.isTerminal()) {
        return this.pendingReference(
          session,
          transaction,
          wallet,
          context,
          retry,
        );
      }

      try {
        transaction.validateReference(reference);
      } catch (error: unknown) {
        const failureCode = this.getBusinessFailureCode(error);

        if (!failureCode) {
          throw error;
        }

        return this.reject(session, transaction, failureCode, context, wallet);
      }

      if (this.isReversal(transaction.kind)) {
        const alreadyReversed = await session.hasProcessedReversal(
          reference.id,
        );

        if (alreadyReversed) {
          return this.reject(
            session,
            transaction,
            FailureCode.ReferenceAlreadyReversed,
            context,
            wallet,
          );
        }
      }
    }

    const now = new Date();

    let ledgerEntry: WalletLedgerEntry | undefined;

    if (transaction.affectsBalance()) {
      try {
        const direction = transaction.ledgerDirectionFor(reference);

        const movement = {
          ledgerEntryId: randomUUID(),

          transactionId: transaction.id,

          money: transaction.money,

          occurredAt: now,

          isRollback: transaction.kind === WagerTransactionKind.Rollback,
        };

        if (direction === LedgerDirection.Debit) {
          ledgerEntry = wallet.debit(movement);
        } else {
          ledgerEntry = wallet.credit(movement);
        }
      } catch (error: unknown) {
        const failureCode = this.getBusinessFailureCode(error);

        if (!failureCode) {
          throw error;
        }

        return this.reject(session, transaction, failureCode, context, wallet);
      }
    }

    transaction.markProcessed(reference?.id, now);

    const result: WagerTransactionResponseDto = {
      transactionId: transaction.id,

      status: transaction.status,

      balance: wallet.balance.toJSON(),

      idempotentReplay: false,
    };

    const eventContext = {
      correlationId: context.correlationId,

      causationId: context.messageId,
    };

    const outboxMessages = [
      OutboxMessage.enqueue(
        WagerTransactionProcessed.from(
          transaction,
          wallet.balance,
          eventContext,
        ),
      ),
    ];

    if (ledgerEntry) {
      outboxMessages.push(
        OutboxMessage.enqueue(
          WalletBalanceChanged.from(wallet, ledgerEntry, eventContext),
        ),
      );
    }

    await session.saveOutcome({
      transaction,

      result,

      wallet: ledgerEntry ? wallet : undefined,

      ledgerEntry,

      outboxMessages,
    });

    return result;
  }

  private async reject(
    session: WagerTransactionSession,
    transaction: WagerTransaction,
    failureCode: FailureCode,
    context: WagerProcessingContext,
    wallet?: Wallet,
  ): Promise<WagerTransactionResponseDto> {
    transaction.reject(failureCode);

    const result: WagerTransactionResponseDto = {
      transactionId: transaction.id,

      status: WagerTransactionStatus.Rejected,

      failureCode,

      ...(wallet
        ? {
            balance: wallet.balance.toJSON(),
          }
        : {}),

      idempotentReplay: false,
    };

    await session.saveOutcome({
      transaction,

      result,

      outboxMessages: [
        OutboxMessage.enqueue(
          WagerTransactionRejected.from(transaction, {
            correlationId: context.correlationId,

            causationId: context.messageId,
          }),
        ),
      ],
    });

    return result;
  }

  private async pendingReference(
    session: WagerTransactionSession,
    transaction: WagerTransaction,
    wallet: Wallet,
    context: WagerProcessingContext,
    retry?: StoredWagerTransaction,
  ): Promise<WagerTransactionResponseDto> {
    if (
      retry &&
      (retry.referenceAttempts + 1 >= 12 ||
        Date.now() - transaction.createdAt.getTime() >= 3600000)
    ) {
      return this.reject(
        session,
        transaction,
        FailureCode.ReferenceNotFound,
        context,
        wallet,
      );
    }
    transaction.markPendingReference();

    const result: WagerTransactionResponseDto = retry?.result ?? {
      transactionId: transaction.id,

      status: WagerTransactionStatus.PendingReference,

      balance: wallet.balance.toJSON(),

      idempotentReplay: false,
    };

    const attempts = retry ? retry.referenceAttempts + 1 : 0;
    const nextAttemptAt = new Date(
      Date.now() + Math.min(1000 * 2 ** attempts, 300000),
    );

    await session.saveOutcome({
      transaction,

      result,

      referenceAttempts: attempts,

      nextAttemptAt,

      outboxMessages: retry
        ? []
        : [
            OutboxMessage.enqueue(
              WagerTransactionPendingReference.from(transaction, {
                correlationId: context.correlationId,

                causationId: context.messageId,
              }),
            ),
          ],
    });

    return result;
  }

  private isReversal(kind: WagerTransactionKind): boolean {
    return (
      kind === WagerTransactionKind.Refund ||
      kind === WagerTransactionKind.Rollback
    );
  }

  private getBusinessFailureCode(error: unknown): FailureCode | undefined {
    if (!(error instanceof DomainError)) {
      return undefined;
    }

    if (!BUSINESS_FAILURE_CODES.has(error.code)) {
      return undefined;
    }

    return error.code as FailureCode;
  }
}
