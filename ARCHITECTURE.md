# Architecture — Distributed Wagering Processor

## Organização

Domain contém entidades, Money, enums, eventos e erros independentes de Nest/ORM. Application contém casos de uso, portas de repositório, validação e hashing. Infrastructure contém MikroORM, migrations, mappers, adaptadores SQS, workers e observabilidade. Presentation contém controllers, filtros e guard. A reconciliação é uma consulta de leitura especializada da infraestrutura exposta por controller.

## Consistência financeira

PostgreSQL é a fonte de verdade. Dinheiro é string decimal em trânsito e NUMERIC(20,2) no banco; Money usa decimal.js (50 dígitos de precisão, HALF_EVEN), rejeitando entradas inválidas, escalas maiores que dois, negativos de entrada e moeda divergente. BRL é a moeda exposta pela API. A abertura positiva cria transação interna OPENING, ledger de crédito e eventos na mesma transação SQL. Abertura zero não cria movimento. Versão começa em 1 e só aumenta quando saldo muda.

Operações são serializadas por `SELECT ... FOR UPDATE` na Wallet. Nenhum mutex global ou dependência de ordenação FIFO. Restrições únicas protegem player/moeda, idempotency key, provider/external ID, entrada de ledger por transação e versão. Constraints e triggers protegem saldo não negativo, imutabilidade do ledger e consistência diferida. Uma referência já revertida por REFUND ou ROLLBACK não pode ser novamente revertida diretamente, mesmo por outro tipo; é uma interpretação mais restritiva que o mínimo do enunciado. ROLLBACK de um REFUND continua possível, pois referencia outra transação. Uma referência opcional de LOSS, quando enviada, também precisa apontar para BET válida.

## Idempotência e Inbox

SHA-256 sobre JSON canônico: chaves ordenadas recursivamente, amount normalizado a duas casas, UUIDs minúsculos, referência ausente como null. Campos de negócio explícitos: providerId, externalTransactionId, playerId, walletId, roundId, gameId, kind, money e referência. Chave e metadados não entram no hash financeiro. Mesma chave/hash retorna snapshot salvo; hash diferente é conflito. Identidade externa com outra chave é conflito. Replays de resultado terminal conservam saldo observado naquele momento. PENDING_REFERENCE mantém snapshot durante retries e passa a devolver o snapshot terminal após resolução (GET também reflete estado terminal).

Inbox tem chave composta consumerName/messageId e hash do envelope normalizado (inclui identidade, timestamp, tipo, chave e hash financeiro). Inserção, marca processada, transação, wallet, ledger e outbox são atômicos. Redelivery depois de commit não gera novo movimento. Rejeições persistidas e pendências recebem ACK; payloads inválidos e conflitos permanentes vão à DLQ. Transientes e desconhecidos recebem retry limitado; o backoff usa visibilidade SQS (5, 10, 20, 40 segundos por padrão). O ACK é separado da falha financeira. A DLQ explícita é send-then-delete; redrive nativo é proteção adicional. Duplicatas na DLQ e entrega de operação já confirmada à DLQ por repetidas falhas de ACK são possíveis.

## Outbox

Eventos são gravados junto com o commit financeiro. O worker escolhe um evento devido por `FOR UPDATE SKIP LOCKED` (MikroORM PESSIMISTIC_PARTIAL_WRITE), mantém o lock da linha durante envio limitado a 10s e só marca publishedAt após sucesso. Publishers concorrentes podem assumir linhas distintas; não há lock global da Wallet durante envio. Falha de publicação conserva o evento e agenda retry exponencial (1s até 300s), sem descarte por número de tentativas. Crash antes da marca SQL permite recuperação por outro publisher. Crash após envio e antes da marca pode duplicar evento: semântica at-least-once, eventId estável e MessageDeduplicationId igual ao eventId. Consumidor externo deve deduplicar persistentemente por eventId. Não se garante ordenação total dos eventos com publishers concorrentes; walletVersion permite ordenar mudanças por wallet. FIFO oferece deduplicação temporária, não garantia permanente. A transação SQL permanece aberta durante I/O do publisher: compromisso deliberado por simplicidade e proteção contra claims abandonados.

## Referências pendentes

Worker busca candidatos vencidos em lotes de 50; cada candidato é revalidado sob o mesmo lock da Wallet usado no processamento inicial. Uma segunda instância reconsulta estado e nextAttemptAt antes de atuar. Reutiliza o caso de uso e as validações originais, evitando duplicar lógica financeira. Backoff exponencial de 1s, limitado a 300s; no máximo 12 tentativas do worker ou idade de 1h enquanto a referência continua ausente/não terminal, resultando em REJECTED/REFERENCE_NOT_FOUND e evento correspondente. Referência existente mas rejeitada gera REFERENCE_NOT_PROCESSED. Não emite novamente o evento PendingReference em cada tentativa. Se o banco estiver indisponível, não se registra tentativa não confirmada; recuperação ocorre no próximo ciclo. O TTL é avaliado no processamento devido, não em tempo real.

## Reconciliação e observabilidade

Uma consulta SQL única reconstrói saldo com SUM(CREDIT-DEBIT) usando o mesmo snapshot MVCC do saldo armazenado. Retorna diferença (stored - calculated), consistência e número de entradas; não corrige silenciosamente. Divergências geram log e contador. `/metrics` é Prometheus por processo: status, replays, retries por componente, DLQ explícita, conflitos observados de lock, idade do evento pendente mais antigo e histograma de latência de processamento confirmado. Não representa contagens globais nem redrive automático do broker; para produção agregue as instâncias e monitore a fila. Logs JSON de operações confirmadas incluem correlationId, messageId quando SQS, transactionId, walletId, providerId. Não são logados envelopes completos. Nest usa prefixo de logger textual; JSON está no conteúdo da mensagem. Liveness verifica processo, readiness alcançabilidade de banco e filas. Readiness retorna 503 quando o entrypoint inicia a drenagem; não mede backlog.

## Shutdown e autenticação

SIGINT/SIGTERM cancelam polling e drenam consumidor e workers antes de app.close. Heartbeat renova visibilidade durante execução financeira. Timeout global 30s encerra o processo caso necessário; mensagens não confirmadas são recuperáveis. No Windows o comportamento de sinais difere do Linux; valide SIGTERM no ambiente de implantação. O guard ProviderAuthGuard é no-op explícito: autenticação foi omitida conforme permitido no desafio. Em produção, integrar IdP OIDC externo (Keycloak/Zitadel), validar JWT/JWKS, issuer, audience e mapear provider autorizado ao payload, excluindo health da exigência. Não usar esta API aberta em rede pública.

## Limitações e operação

- LocalStack é ambiente de desenvolvimento sem volume persistente de SQS; não simula todas as garantias operacionais de AWS. Reiniciar/recriar o container pode apagar filas e mensagens. PostgreSQL possui volume persistente; não execute `docker compose down -v` em dados reais.
- A segunda migration permite persistir rejeições para wallet inexistente. Seu down pode falhar caso existam rejeições órfãs; reversão segura requer banco descartável ou estratégia de arquivamento aprovada. Não apague registros auditáveis para forçar rollback.
- Triggers protegem ledger e atualização de transações terminais, mas acesso SQL privilegiado e exclusões diretas não são cobertos por todas as invariantes. Restringir permissões em produção. A verificação diferida do saldo pode ser custosa para ledgers grandes.
- Métricas e logs são locais e não substituem auditoria do banco. Retry de outbox não descarta eventos permanentemente; requer alertas operacionais para falhas prolongadas.
- Testes de falhas transitórias usam injeção controlada, com PostgreSQL/SQS reais nos cenários de integração. Crash da entrada SQS é processo real; o crash de marcação da Outbox também utiliza processo auxiliar real, encerrado após envio e antes da marca. Testes de concorrência HTTP usam três processos; testes adicionais de publisher usam conexões ORM independentes. Não há teste de carga ou prova formal de todas as interleavings.
