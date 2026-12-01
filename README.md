# Distributed Wagering Processor

Backend do desafio técnico Jungle Gaming. Processa operações financeiras de wagering por HTTP e SQS com PostgreSQL como fonte de verdade. Não inclui frontend.

## Stack

Bun 1.x (projeto original 1.4.5), TypeScript strict, NestJS, MikroORM 6, PostgreSQL 16, LocalStack SQS, Docker Compose, decimal.js e Prometheus (prom-client).

## Executar (Windows PowerShell)

Pré-requisitos: Bun, Docker Desktop com Compose e Git. Na raiz:

```powershell
bun install --frozen-lockfile
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
docker compose up -d --wait
bun run migration:up
bun run build
$env:SQS_CONSUMER_ENABLED = 'true'
$env:BACKGROUND_WORKERS_ENABLED = 'true'
bun run start:prod
```

A API escuta na porta 3000. PostgreSQL e SQS são expostos localmente em 5432 e 4566. O serviço inclui workers de consumo, outbox e referências. Para alterar a porta, use `$env:PORT = '3001'` em outro terminal. Não use credenciais de produção no ambiente local.

```powershell
Invoke-RestMethod http://localhost:3000/health/live
Invoke-RestMethod http://localhost:3000/health/ready
Invoke-WebRequest http://localhost:3000/metrics
```

Migrations: `bun run migration:up`, `migration:list`, `migration:pending`, `migration:down`. A última reverte uma migration; só use em banco descartável (ver ARCHITECTURE.md). Não use `schema:update` no banco de avaliação.

## API HTTP

| Método | Rota | Finalidade |
|---|---|---|
| POST | `/wallets` | Criar wallet única por player/moeda |
| GET | `/wallets/:walletId` | Saldo e versão |
| GET | `/wallets/:walletId/ledger?limit=50&cursor=...` | Ledger paginado |
| POST | `/wagering/transactions` | Submeter operação (Idempotency-Key obrigatório) |
| GET | `/wagering/transactions/:transactionId` | Consultar pelo ID interno |
| GET | `/providers/:providerId/wagering/transactions/:externalTransactionId` | Consultar identidade externa |
| POST | `/wallets/:walletId/reconciliation` | Conferir saldo e ledger, sem modificar valores |
| GET | `/health/live`, `/health/ready` | Health checks |
| GET | `/metrics` | Métricas Prometheus |

Exemplo de criação:

```json
{"playerId":"0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1","initialBalance":{"amount":"100.00","currency":"BRL"}}
```

Exemplo BET (substituir walletId pelo retornado):

```json
{"providerId":"provider-a","externalTransactionId":"bet-001","playerId":"0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1","walletId":"0192f291-27dd-7d3f-8071-5f8685deef37","roundId":"round-001","gameId":"fortune-chimp","kind":"BET","money":{"amount":"25.00","currency":"BRL"}}
```

Header `Idempotency-Key: provider-a:bet-001`. Resultado esperado: saldo 75.00; reenviar o mesmo payload e chave não movimenta novamente. Alterar a quantia com a mesma chave gera 409. Use `referenceExternalTransactionId` em REFUND/ROLLBACK. Valores monetários são strings decimais, BRL na API. LOSS não movimenta saldo.

HTTP: 201 criação/processamento novo; 200 replay processado e consultas; 202 pendente; 400 payload inválido; 404 consulta inexistente; 409 conflito de identidade; 422 rejeição financeira; 503 falha transitória; 500 falha inesperada. A mesma chave retorna o snapshot persistido, não o saldo corrente. Pendências evoluem para o resultado terminal quando resolvidas.

Importe `docs/Distributed-Wagering.postman_collection.json` no Postman. Execute as requisições na ordem, começando pela criação da wallet.

## SQS

Filas: `wager-transactions.fifo`, `wager-transactions-dlq.fifo`, `wager-events.fifo`. A mensagem de entrada é um JSON com `messageId`, `type: WagerTransactionRequested`, `occurredAt` ISO UTC e `data` contendo os mesmos campos da operação HTTP mais `idempotencyKey`. FIFO não é usado como garantia financeira. O evento de saída possui `eventId`, `eventType`, `aggregateId`, `correlationId`, `causationId` (quando aplicável), `occurredAt`, `version` e `data`.

## Testes

Pare qualquer servidor local antes da suíte; o teste distribuído utiliza as portas 3001, 3002 e 3003. As filas de testes são temporárias; wallets de teste permanecem no ledger auditável. Use um banco local descartável.

```powershell
$env:SQS_CONSUMER_ENABLED = 'false'
$env:BACKGROUND_WORKERS_ENABLED = 'false'
bun run format
bun run lint
bun run typecheck
bun run build
bun run test:unit
bun run test:integration
bun run test:concurrency
```

Ou execute `powershell -ExecutionPolicy Bypass -File .\scripts\validar-entrega.ps1`, que prepara o ambiente, formata, valida e grava logs. `bun run test:sqs` executa os cenários de mensageria e `bun run test:workers` executa a integração adicional. `bun run test` executa toda a suíte, exigindo build e infraestrutura ativos. Não habilite workers automáticos durante testes: eles disputariam registros usados pelas asserções.

Consulte `docs/VALIDACAO.md` para a matriz de testes, resultados esperados e demonstração. Consulte `ARCHITECTURE.md` para garantias, decisões e limitações.
