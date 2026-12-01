# Validação antes da entrega

Execute na raiz do repositório, em PowerShell, com Docker Desktop ativo. Pare servidores locais. O script `scripts/validar-entrega.ps1` prepara a infraestrutura, aplica migrations, formata, roda lint, typecheck, build, unidade, integração e concorrência. Ele grava logs fora do repositório e interrompe em qualquer falha.

## Matriz de evidências

| Requisito | Evidência automatizada |
|---|---|
| Money, Wallet, regras financeiras, eventos | tests/unit |
| Migrations, constraints, ledger e atomicidade | tests/integration/database-constraints.test.ts, wallet-persistence.test.ts, transactional-inbox.test.ts |
| HTTP e idempotência | tests/integration/wagering-http.test.ts, process-wager-transaction.test.ts |
| SQS, DLQ, retry, redelivery e crash após commit | tests/integration/sqs-localstack.test.ts |
| Publishers concorrentes, recuperação e evento estável | tests/integration/final-workers.test.ts |
| REFUND anterior à BET, retry e expiração | tests/integration/final-workers.test.ts |
| 50 duplicatas, disputa por saldo, wallets distintas, 3 processos, restart | tests/concurrency/distributed-wagering.test.ts |
| Reconciliação exata | tests/integration/final-workers.test.ts e verificações do ledger dos testes existentes |

## Demonstração manual

1. Ligue workers e consumidor (README); consulte health e metrics.
2. Crie wallet 100.00 e execute BET 25.00. Saldo 75.00, versão 2; ledger com OPENING e BET.
3. Reenvie mesma chave e corpo: replay true, saldo 75.00, sem novo ledger. Altere amount com mesma chave: HTTP 409.
4. BET de 100.00: HTTP 422, INSUFFICIENT_FUNDS, saldo inalterado.
5. REFUND de 25.00 referenciando BET: saldo 100.00; repetição idempotente não credita novamente.
6. POST reconciliation: consistent true, difference 0.00.
7. Consulte fila de eventos e outbox; eventos processados/rejeitados e alterações de saldo devem aparecer. Não consuma mensagens na fila de produção durante uma avaliação compartilhada.
8. Envie REFUND antes de sua BET com o mesmo contexto; consulte PENDING_REFERENCE. Envie BET; aguarde worker, consulte REFUND PROCESSED. Confirme reconciliação.
9. Demonstre concorrência e crash pelos testes automatizados. Não simule sucesso manualmente nem altere o banco para forçar aprovação.

## Comandos de conferência

```powershell
docker compose ps
bun run migration:pending
docker compose exec localstack awslocal sqs list-queues
docker compose exec postgres psql -U wagering_user -d wagering -c "SELECT status, count(*) FROM wager_transactions GROUP BY status;"
docker compose exec postgres psql -U wagering_user -d wagering -c "SELECT count(*) FROM outbox_messages WHERE published_at IS NULL;"
```

O total de testes deve ser o efetivamente reportado pelo Bun, sem falhas ou skips inesperados. O ZIP não contém logs fabricados. Testes adicionais precisam ser validados no ambiente real antes da entrega.

## Entrega Git

Depois de todas as validações, execute `git status`, `git diff --stat` e confira que `.env`, dependências e logs não estão staged. `git add -A`, `git diff --cached --stat`, `git commit -m "feat: complete outbox, reference recovery, reconciliation and observability"`, `git push`. Confirme que origin/main possui o commit.

## Roteiro de entrevista

Explique fluxo HTTP/SQS -> aplicação -> transação PostgreSQL -> outbox -> SQS. Destaque serialização por wallet, constraints, hash canônico e snapshot de resposta; depois, crash após commit antes do ACK, concorrência entre publishers e referências fora de ordem. Mostre testes e logs reais, reconheça a entrega at-least-once e limites do ambiente LocalStack, e explique por que não implementou autenticação completa.
