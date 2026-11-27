# Contrato vigente da API

## CODEX-035D — operações de painel e demonstração reproduzível

Além do dashboard agregado, a interface financeira expõe formulários persistentes para fechar e pagar períodos de comissão, resolver acertos manuais, transferir estoque, registrar devoluções e configurar permissões de operadores de caixa. As operações usam as rotas protegidas já existentes e `idempotencyKey`; nenhum formulário representa navegação sem persistência.

O seed `scripts/seed-financial-demo.js` versão 3 preenche atendimentos, venda de produto, recebimento parcial, recebível em aberto, descontos, despesas pagas e pendentes, comissões geradas e estoque baixo. O ambiente demonstrativo usa somente `demo-data/financial-demo.sqlite`, WhatsApp simulado e pagamentos simulados.

Os gráficos `revenue`, `expenses`, `commissions`, `receiptsByMethod` e `byUnit` são derivados do banco. Exportações PDF/XLSX usam os mesmos filtros e o XLSX não inclui fórmulas executáveis.

## CODEX-035E — auditoria técnica

`GET /api/admin/financial/dashboard` aceita `period` (`today`, `7d`, `month`, `previous-month`, `year`, `custom`), `from`, `to`, `unit` e `professional`. Administradores recebem o consolidado; profissionais recebem somente seus próprios atendimentos, recebimentos e comissões, sem despesas, taxas, CMV, custos, margem, estoque valorizado ou resultado administrativo. Unidades não autorizadas retornam `403 FINANCIAL_ACCESS_DENIED`.

Operações persistentes disponíveis: atendimentos e pagamentos (`/attendances`), estornos (`/payments/:id/refund`), caixa (`/cash-sessions` e `/cash-permissions`), contas (`/payables`), comissões (`/commission-periods`, `/:id/close`, `/:id/pay`, `/commission-settlements/:id/resolve`), produtos/estoque (`/products`, `/inventory/movements`, `/inventory/transfers`, `/inventory/returns`) e relatórios (`/reports/:name/export`). Exportações são exclusivas do administrador.

Fórmulas auditadas: receita bruta = soma dos subtotais; receita líquida = soma dos totais concluídos; recebimentos confirmados = pagamentos `CONFIRMED` + `SETTLED`; liquidados = somente `SETTLED`; contas a receber = receita líquida menos recebimentos confirmados; despesas incorridas = contas por competência; despesas pagas = pagamentos de parcelas no período; CMV = quantidade vendida × custo capturado; resultado operacional = receita líquida − despesas incorridas − comissões geradas − taxas − CMV; resultado de caixa = recebimentos confirmados − despesas pagas − comissões pagas. Estornos são abatidos por pagamento e não são contabilizados duas vezes.

Compras a prazo criam conta e parcelas; a decisão comercial sobre aprovação, vencimento e renegociação permanece fora desta entrega. A UX futura deve trocar IDs técnicos por seletores pesquisáveis e tabelas/modais contextuais.

## CODEX-035C — interface operacional e demonstração

O painel usa as rotas financeiras existentes para persistir atendimentos, pagamentos simulados, estornos administrativos, caixa, despesas, comissões, produtos e estoque. Os formulários geram `idempotencyKey` e só exibem sucesso após resposta HTTP bem-sucedida.

O seed reproduzível está em `scripts/seed-financial-demo.js` e exige `DATABASE_PATH` dentro de `demo-data/`; ele recusa o caminho padrão do banco principal. O ambiente validado usa `WHATSAPP_MODE=simulated` e `WHATSAPP_REAL_SEND_ENABLED=false`.

Este arquivo consolida a proteção de agendamentos e o subsistema de lembretes. Timestamps são ISO 8601 em UTC (`Z`); datas de calendário usam `America/Sao_Paulo`.

## Precisões vigentes da CODEX-018

Em criação pública, fila cheia ou chave de proteção ausente/inválida preservam o agendamento e retornam `201`; `notification.mode` é o modo efetivo (`SIMULATED` no desenvolvimento). `NONE` é reservado à ausência de consentimento ou à notificação administrativa desativada. `enabled=false` também bloqueia `ADMIN_CANCELLATION`, mas não bloqueia novos agendamentos.

O webhook valida HMAC sobre o corpo bruto, limita-o a 64 KiB, retorna `400 WEBHOOK_INVALID_JSON` para JSON inválido e `413 WEBHOOK_TOO_LARGE` para excesso. A retenção minimiza dados detalhados após 180 dias e remove tarefas terminais, falhas agregadas e eventos antigos após 365 dias.

O frontend atual envia todos os campos editáveis do PUT e não envia `timezone`; portanto, `timezone` é somente leitura e opcional no PUT. Se recebido, o backend aceita somente `America/Sao_Paulo`. O PUT rejeita corpos parciais, campos somente leitura e fuso inválido com `400 CONFIGURATION_INVALID`, sem persistir alterações.

Rotas preservadas: autenticação administrativa, disponibilidade, cancelamento público, agenda, presença e blocos continuam disponíveis com suas regras de autorização existentes.

## Financeiro — CODEX-031

As rotas financeiras são exclusivamente administrativas e exigem sessão. Barbeiros só acessam atendimentos próprios em unidades autorizadas pelo catálogo; o administrador acessa todas as unidades. Não existem rotas públicas financeiras.

### Atendimentos

`POST /api/admin/financial/attendances` recebe atendimento avulso (`unit`, `professional`, `customer`, `items`) ou atendimento de agendamento (`appointmentId`). Cada item usa somente `service` e `quantity`; preços enviados pelo cliente são ignorados. `discountPercent` ou `discountCents` são recalculados no backend. A resposta contém `attendance` com snapshots em centavos.

`GET /api/admin/financial/attendances?status=&unit=&page=&pageSize=` lista atendimentos com paginação. `GET /api/admin/financial/attendances/:id` consulta detalhes. `PATCH` substitui os itens e o desconto somente enquanto `OPEN`; `POST /items` inclui serviço aberto e `DELETE /items/:itemId` remove item aberto. `POST /:id/complete` conclui o atendimento e cria o recebível, sem registrar pagamento. `POST /:id/cancel` cancela somente atendimento ainda aberto.

Exemplo de criação:

```json
{
  "idempotencyKey": "attendance-example-001",
  "unit": "Vinhedos", "professional": "Marco",
  "customer": { "name": "Cliente sintético", "phone": "5511999999999" },
  "items": [{ "service": "Corte", "quantity": 1 }, { "service": "Barba", "quantity": 1 }],
  "discountPercent": 10
}
```

### Pagamentos e recebíveis

`POST /api/admin/financial/attendances/:id/payments` recebe `method` (`PIX`, `CASH`, `CREDIT_CARD` ou `DEBIT_CARD`), `amountCents` e `idempotencyKey`. O caixa da unidade deve estar aberto. Para dinheiro, `deliveredCents` deve cobrir o valor e a resposta informa `changeCents`; o recebimento efetivo é `amountCents`. O saldo impede pagamento acima do devido.

O estado inicial é `CONFIRMED` apenas como registro local manual/simulado, nunca como confirmação bancária. `confirmationSource` informa `MANUAL` ou `SIMULATED`, e `simulationMode` permanece `true`. `status: PENDING` reserva saldo disponível, mas não reduz `receivedCents`; reservas simultâneas que excederiam o total são rejeitadas. `GET /api/admin/financial/attendances/:id/payments` e `GET /api/admin/financial/receivables/:id` retornam recebível, recebido, reservas, saldo e histórico. Repetição idêntica da chave pelo mesmo ator/unidade é idempotente; outro contexto ou conteúdo retorna `409 IDEMPOTENCY_KEY_REUSED`.

## Comissões — CODEX-032

As regras de comissão são administrativas e versionadas. `basis` aceita `NET_SERVICE`, `NET_PRODUCT` ou `FIXED_ITEM`; `GROSS_SERVICE` é rejeitado. A base percentual/fixa é calculada após descontos e antes de taxas, e o snapshot da regra fica no item do atendimento. A geração ocorre somente para pagamentos `CONFIRMED`/`SETTLED`, usando `payment_allocations`; atendimento concluído sem recebimento não gera comissão.

Rotas administrativas:

- `GET/POST /api/admin/financial/commission-rules`: consulta e cria versões; regras anteriores não são alteradas.
- `GET /api/admin/financial/commissions` e `/commissions/summary`: consulta paginada e resumo; barbeiros veem somente os próprios dados.
- `GET/POST /api/admin/financial/commission-periods`: consulta/cria períodos sem sobreposição.
- `POST /api/admin/financial/commission-periods/:id/close`: converte `GENERATED` em `PENDING`.
- `POST /api/admin/financial/commission-periods/:id/pay`: registra pagamento administrativo e converte `PENDING` em `PAID`.
- `GET /api/admin/financial/commission-settlements`: consulta acertos manuais.
- `POST /api/admin/financial/commissions/:id/reverse`: reverte comissão não paga ou cria acerto para comissão paga.
- `POST /api/admin/financial/commission-settlements/:id/resolve`: resolve acerto manual administrativo.

Exemplo de regra percentual:

```json
{
  "idempotencyKey": "rule-example-001",
  "professional": "Marco", "unit": "Vinhedos", "itemType": "SERVICE",
  "basis": "NET_SERVICE", "ratePercent": 40,
  "validFrom": "2026-01-01T00:00:00.000Z"
}
```

Resposta resumida: `{ "rule": { "basis": "NET_SERVICE", "rateBps": 4000, "version": 1 } }`.
Percentual fora de 0–100%, base `GROSS_SERVICE`, vigência sobreposta ou profissional sem unidade autorizada retornam `400`/`409` com código específico. Ausência de regra não cria entrada; regra explícita de 0% cria entrada de comissão com valor zero.

Exemplo de apuração: item líquido de R$ 90,00, comissão de 40%, pagamento confirmado de R$ 45,00 gera R$ 18,00; segundo pagamento de R$ 45,00 gera mais R$ 18,00. Taxas não reduzem a base. Comissão fixa de R$ 30,00 em pagamentos de 50% gera R$ 15,00 em cada pagamento. `COMPLETED` sem recebimento e `PENDING` não geram comissão.

## Caixa, despesas e recebíveis — CODEX-033

As rotas abaixo são administrativas e exigem sessão. O caixa é individual por unidade; profissionais só operam unidades autorizadas e precisam de autorização explícita para abrir, fechar ou operar.

- `GET/POST /api/admin/financial/cash-registers`: consulta e cadastra caixas.
- `POST /api/admin/financial/cash-permissions`: configura autorização operacional por profissional e unidade.
- `GET/POST /api/admin/financial/cash-sessions`: consulta e abre sessões; não há criação automática de sessão.
- `GET /api/admin/financial/cash-sessions/:id`: consulta saldo esperado e movimentações.
- `POST /api/admin/financial/cash-sessions/:id/movements`: registra `SUPPLY`, `WITHDRAWAL`, `CASH_EXPENSE` ou `ADJUSTMENT`, sempre com motivo.
- `POST /api/admin/financial/cash-sessions/:id/close`: fecha com saldo contado; diferenças exigem justificativa.
- `GET/POST /api/admin/financial/expense-categories`: categorias de despesas.
- `GET/POST /api/admin/financial/payables`: obrigações e parcelas.
- `POST /api/admin/financial/payables/:id/payments`: pagamentos parciais ou integrais; dinheiro exige caixa aberto.
- `GET /api/admin/financial/receivables`: consulta paginada por unidade, profissional e estado.
- `POST /api/admin/financial/payments/:id/refund`: estorno local/simulado, integral ou parcial, com justificativa e idempotência.

Recebimentos em dinheiro criam uma movimentação `RECEIPT`; Pix e cartões não alteram a gaveta. Suprimentos, sangrias e saldo inicial não são receita. Pagamentos digitais e confirmações `CONFIRMED`/`SETTLED` não são contabilizados duas vezes. Pagamento de comissão em dinheiro cria uma única saída `CASH_EXPENSE` vinculada ao payout e exige caixa aberto.

O cenário de conferência usa centavos inteiros: saldo inicial de R$ 200,00, recebimentos físicos de R$ 350,00, digitais de R$ 2.100,00, despesa física de R$ 100,00 e sangria de R$ 150,00 resultam em R$ 300,00 esperados; contagem de R$ 290,00 registra diferença de -R$ 10,00 com justificativa obrigatória.

## Agendamento e proteção

`GET /api/booking/config` é público:

```json
{ "maxAdvanceDays": 60, "minDate": "YYYY-MM-DD", "maxDate": "YYYY-MM-DD", "timezone": "America/Sao_Paulo" }
```

`POST /api/appointments` exige `name`, `phone`, `unit`, `service`, `professional`, `date` e `time`. `messagingConsent` é opcional; quando concedido deve ser `{ "granted": true, "channels": ["WHATSAPP"], "policyVersion": "v1" }`. Ausência não impede a reserva e não cria mensagens. Valor inválido retorna `400 CONSENT_INVALID`.

A API aplica limites independentes por IP e telefone após validação dos campos. JSON/campos inválidos consomem somente IP. `429 RATE_LIMITED` inclui `Retry-After` em segundos; `409 ACTIVE_APPOINTMENT_LIMIT` não inclui esse cabeçalho. `BOOKING_RATE_LIMIT_MAX_KEYS` limita a memória; ao atingir capacidade, a API responde `503 RATE_LIMIT_CAPACITY` com `Retry-After`. `X-Forwarded-For` só é aceito de peers listados em `TRUSTED_PROXY_IPS`; a cadeia é percorrida da direita para a esquerda até o primeiro IP não confiável.

Variáveis: `BOOKING_RATE_LIMIT_WINDOW_MS` (600000), `BOOKING_RATE_LIMIT_MAX_REQUESTS` (20), `BOOKING_RATE_LIMIT_MAX_REQUESTS_IP` (20), `BOOKING_RATE_LIMIT_MAX_REQUESTS_PHONE` (20), `BOOKING_RATE_LIMIT_MAX_KEYS` (10000), `BOOKING_MAX_ACTIVE_PER_PHONE` (8), `BOOKING_MAX_ADVANCE_DAYS` (60) e `TRUSTED_PROXY_IPS` (vazio localmente). A posse do telefone não é verificada.

## Lembretes

Estados de `notification.status`/`state`: `PENDING`, `PROCESSING`, `RETRY_WAIT`, `SENT`, `DELIVERED`, `READ`, `FAILED`, `AMBIGUOUS`, `CANCELED`, `SKIPPED`. Tipos: `CONFIRMATION`, `REMINDER_24H`, `REMINDER_1H` (identificador histórico do lembrete de 2 horas), `PRESENCE_CONFIRMED`, `CANCELLATION_RESPONSE` e `ADMIN_CANCELLATION`. Presença: `PENDING`, `CONFIRMED`, `CANCELED`, `EXPIRED`; `DECLINED` não existe. `mode` é `NONE`, `SIMULATED` ou `REAL`; `reason` é motivo interno, não código HTTP.

### Configuração

`GET /api/admin/reminders/config` e `PUT /api/admin/reminders/config` são exclusivos do administrador. O PUT exige todos os campos editáveis e não aceita `simulation`, `adminRecipientConfigured`, `operationalRecipientsConfigured` ou `tokenProtectionConfigured`:

```json
{
  "enabled": true, "confirmationEnabled": true,
  "presenceConfirmationEnabled": true, "whatsappCancellationEnabled": true,
  "adminCancellationNotificationEnabled": true,
  "reminder24hEnabled": true, "reminder1hEnabled": true,
  "reminder24hLeadMinutes": 1440, "reminder1hLeadMinutes": 120,
  "maxAttempts": 5, "retryBaseSeconds": 30,
  "maxMessagesPerMinute": 30, "lateProcessingGraceMinutes": 15,
  "maxPendingJobs": 10000
}
```

O GET/retorno PUT inclui os campos acima mais `simulation`, `adminRecipientConfigured`, `operationalRecipientsConfigured`, `tokenProtectionConfigured` e `timezone`. Padrões: `enabled=false`, confirmação/presença/cancelamento administrativo habilitados, intervalos 1440/120, cinco tentativas, backoff 30s, 30 mensagens/minuto e 10000 tarefas pendentes. Limites: 60–2880, 15–720, 1–10, 5–3600, 1–120, 0–60 e 100–100000, respectivamente. `timezone` é somente leitura e opcional no PUT; se enviado, deve ser `America/Sao_Paulo`.

`enabled=false` afeta exclusivamente notificações; novos agendamentos continuam permitidos. Tarefas futuras são `SKIPPED/REMINDERS_DISABLED`. Chamadas externas já iniciadas podem concluir. A instalação nova usa 120 minutos no segundo lembrete; valores persistidos não são sobrescritos automaticamente, inclusive 60 minutos, pois podem ser personalizados. O administrador deve revisar e salvar explicitamente o valor aprovado.

### Envelopes públicos

Sucesso de criação com fila (`201`):

```json
{ "ok": true, "cancellationToken": "token-aleatorio", "notification": { "status": "PENDING", "state": "PENDING", "mode": "SIMULATED", "notificationId": "uuid", "type": "CONFIRMATION", "scheduledFor": "2026-12-01T15:00:00.000Z" } }
```

Sem consentimento: `notification` usa `status/state: SKIPPED`, `mode: NONE`, `type: null`, `reason: CONSENT_NOT_GRANTED`. Com notificações desativadas, inclusive em modo real, o agendamento permanece confirmado e o modo informado é o modo efetivo (`SIMULATED` ou `REAL`), com `reason: REMINDERS_DISABLED`; nenhum envio é iniciado. Fila cheia ou chave ausente/inválida preservam a reserva e retornam `201` com o modo efetivo e `reason` `REMINDER_QUEUE_CAPACITY` ou `TOKEN_PROTECTION_UNAVAILABLE`. Esses casos não são HTTP 503 no fluxo público atual; os códigos 503 identificam a falha interna antes da conversão em resultado parcial.

Falha efetiva de agendamento retorna `400` ou `409` e `{ "error": "...", "code": "..." }`, sem envelope de notificação.

`POST /api/appointments/cancellation` recebe `{ "token": "..." }` e retorna `200` com `{ "ok": true, "notification": { ... } }`. Falha do alerta administrativo não desfaz o cancelamento; o motivo pode ser `ADMIN_NOTIFICATION_DISABLED` ou indisponibilidade de fila. O token é aleatório, hash-only e de uso único.

### Histórico e métricas

`GET /api/admin/notifications` aceita `status`, `type`, `mode`, `professional`, `appointmentId`, `from`, `to`, `page`, `pageSize` (1–100) e retorna itens com `scheduledFor`, `sentAt`, `deliveredAt`, `readAt`, `deliveryInferred`, `providerMessageId` e `failureReason`, além de `page`, `pageSize` e `total`.

`GET /api/admin/notifications/metrics` aceita `mode`, `professional`, `from` e `to` e retorna `byType`, `byStatus`, `presenceConfirmed`, `canceledByWhatsApp` e `queuePressure`:

```json
{ "presenceConfirmed": 1, "canceledByWhatsApp": 0, "queuePressure": { "pending": 2, "capacity": 10000, "utilization": 0.0002 } }
```

`queuePressure` é global; `utilization` é a razão adimensional `pending/capacity` e pode ultrapassar 1 quando o backlog existente exceder a capacidade atual, por exemplo após a redução de `maxPendingJobs`. A API não limita artificialmente esse valor; a barra visual pode limitar apenas sua representação. Os demais indicadores respeitam profissional, modo e período. Cada tarefa é contada uma vez pelo estado atual; `failed` inclui `FAILED` e `AMBIGUOUS`. `from`/`to` são UTC e inclusivos; datas inválidas ou períodos invertidos retornam `400 FILTER_INVALID`.

### Agenda e presença

`GET /api/admin/appointments?date=YYYY-MM-DD&unit=Vinhedos&professional=Marco` inclui `presenceStatus`, `presenceConfirmedAt` e `presenceSource` em cada agendamento, evitando requisições individuais. `GET /api/admin/appointments/:id/presence` permite administrador ou o barbeiro do próprio agendamento.

### Webhook

## CODEX-035J.1 - homologacao isolada

A homologacao usa `demo-data/financial-homolog-035J1.sqlite`, criada por `backup()` do SQLite. A copia passou por `PRAGMA integrity_check` (`ok`) e `PRAGMA foreign_key_check` sem linhas. A instancia isolada roda em `127.0.0.1:3007`; a demonstrativa permanece em `127.0.0.1:3005`.

O controlador passou a converter `countedBalanceCents` de reais para centavos antes do JSON. A falha reproduzida anteriormente (HTTP 500 no fechamento) foi corrigida; a divergencia de -R$5,00 foi persistida pela interface.

Na CODEX-035J.2, H foi validado no navegador para credito e debito simulados. A API existente tambem possui recebimentos parciais, estornos, periodos de comissao, acertos e compras de estoque; os fluxos que exigem campos nao expostos pelo controlador visual (parcelas com datas personalizadas e renegociacao) nao foram apresentados como concluidos.

`GET /api/webhooks/whatsapp` usa `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. `POST /api/webhooks/whatsapp` valida HMAC-SHA256 do corpo bruto em `X-Hub-Signature-256`; o payload original da Meta é normalizado internamente. Eventos duplicados são idempotentes, ações válidas são apenas `CONFIRM_PRESENCE` e `CANCEL_APPOINTMENT`, e o registro do evento, consumo do token e efeito são atômicos. `DELIVERED`/`READ` são monotônicos; `READ` sem entrega explícita usa `deliveryInferred=true`. Resultados ambíguos não têm retry automático.

## Segurança e operação

O envio real exige `WHATSAPP_REAL_SEND_ENABLED=true`, `WHATSAPP_MODE=real`, credenciais válidas, URL HTTPS e templates. O modo simulado não chama serviços externos. Tokens de ação são aleatórios, expirados, vinculados a telefone/agendamento/ação e protegidos por criptografia autenticada. Backups SQLite antigos podem conter payloads legados e devem ser tratados como sensíveis.

Erros implementados: `CONSENT_INVALID`, `CONFIGURATION_INVALID`, `FILTER_INVALID`, `WEBHOOK_UNAUTHORIZED`, `WEBHOOK_INVALID_JSON`, `ACTIVE_APPOINTMENT_LIMIT`, `ACTION_ALREADY_PROCESSED`, `WEBHOOK_EVENT_UNSUPPORTED`, `RATE_LIMITED`, `RATE_LIMIT_CAPACITY`, `REMINDER_QUEUE_CAPACITY` e `TOKEN_PROTECTION_UNAVAILABLE`, nos códigos HTTP descritos acima.

## Produtos e estoque — CODEX-034

Rotas administrativas: `GET/POST /api/admin/financial/products`, `PATCH /products/:id`, `POST /product-prices`, `GET /inventory`, `GET /inventory/low-stock`, `GET/POST /inventory/movements`, `POST /inventory/purchases`, `POST /inventory/adjustments`, `POST /inventory/returns` e `POST /inventory/transfers`. Produtos usam SKU único, preços/custos versionados por unidade e inativação sem exclusão histórica.

O custo médio ponderado é atualizado nas entradas e transferências recebidas. Dez unidades a R$ 20,00 mais dez a R$ 30,00 resultam em 20 unidades a R$ 25,00; a venda de três unidades registra CMV de R$ 75,00 e deixa 17 unidades avaliadas em R$ 425,00.

Vendas reutilizam atendimentos, itens, recebíveis e pagamentos com `{ "product": "SKU", "quantity": 1 }`. A baixa ocorre atomicamente na conclusão; estoque insuficiente causa rollback. Comissão de produto nasce somente após recebimento confirmado. Estorno financeiro não devolve produto automaticamente; retorno físico exige movimentação `RETURN` autorizada.

## Dashboard financeiro — CODEX-035

`GET /api/admin/financial/dashboard` agrega o período inteiro, sem depender de respostas paginadas. Aceita `period=today|7d|month|previous-month|year|custom`, `from`, `to` e `unit`. A resposta distingue competência e caixa, marca `simulation: true` e aplica o escopo do administrador ou profissional no backend.

A resposta também expõe `comparison` para o período anterior equivalente, `settledReceiptsCents` somente quando houver liquidação registrada pelo provedor e `pendingPaymentsCents` sem tratá-los como recebimento. `competenceResultCents` usa despesas incorridas e comissões geradas; `cashResultCents` usa pagamentos efetivos e comissões pagas.

Relatórios JSON: `GET /api/admin/financial/reports/:report`, com `revenue`, `expenses`, `cash-flow`, `commissions`, `attendances` ou `inventory`. Exportações reais: `GET /api/admin/financial/reports/:report/export?format=pdf|xlsx`; XLSX é um pacote Office Open XML e PDF é um documento PDF, ambos gerados localmente e respeitando o filtro.
## CODEX-035F — camada operacional de UX financeira

Além dos endpoints descritos nas seções anteriores, o dashboard utiliza `GET /api/admin/financial/payments` para listar pagamentos simulados respeitando unidade e profissional da sessão. A resposta contém `payments` com `id`, `attendanceId`, `receivableId`, `unit`, `professional`, `method`, `status`, `amountCents` e `receivedAt`.

As páginas financeiras renderizam tabelas operacionais a partir das respostas da API, com ação contextual de detalhes em modal. Formulários que exigem atendimento, pagamento, conta, produto, período, acerto, caixa ou categoria carregam seletores a partir dos endpoints de consulta; os identificadores permanecem no contrato HTTP, mas não são digitados pelo usuário.

Estados e métodos são apresentados em português na interface. Os gráficos continuam derivados do dashboard filtrado: o eixo monetário e o donut de recebimentos são calculados em tempo de execução, sem valores fixos no frontend.
## CODEX-035G — consumo frontend compartilhado

O backend financeiro permanece inalterado em suas regras de negócio. A camada frontend 035G consome as coleções existentes para construir workspaces de atendimentos, recebíveis, contas, comissões, caixas e estoque. Cada workspace usa busca textual, filtro por status, KPIs calculados da resposta, tabela responsiva e abertura contextual do registro. Os endpoints e filtros aceitos permanecem os documentados nas seções anteriores.

### CODEX-035H — módulos e atendimentos paginados

`GET /api/admin/financial/attendances` aceita `page`, `pageSize` (1–100), `q`, `unit`, `professional`, `status`, `paymentStatus`, `from`, `to` e `period`. A busca consulta nome/telefone antes da paginação; a resposta inclui cliente, itens, pagamento, `total` e `summary` com atendimentos abertos, concluídos e valor concluído. O valor operacional não inclui registros abertos.

O frontend separa os onze módulos financeiros. Relatórios e Configurações não reutilizam estoque. O piloto de Atendimentos e vendas usa tabela comercial, filtros, paginação, modal de criação/edição, múltiplos itens e painel contextual. Pagamentos e WhatsApp permanecem simulados.

### CODEX-035H.1 — contrato de isolamento visual

Não foram criadas novas regras comerciais ou rotas financeiras. A interface exige `unit` específico em atendimento/venda, envia `professional` filtrado pela unidade e mantém o backend como autoridade para preço, desconto, estoque, permissões e idempotência. `deliveredCents` só é enviado para o método `CASH`.

Relatórios e Configurações não exibem KPIs de registros de atendimento nem métricas fictícias; as exportações visíveis são únicas e continuam usando as rotas já documentadas.
## CODEX-035I — operaÃ§Ãµes conectadas ao dashboard

O painel administrativo conecta os modais Ã s rotas financeiras existentes: recebimentos em `POST /api/admin/financial/attendances/:id/payments` com `confirmationMode=SIMULATED`; contas a pagar em `POST /api/admin/financial/payables`; pagamentos de parcelas em `POST /api/admin/financial/payables/:id/payments` com parcela selecionada por descriÃ§Ã£o; regras e perÃ­odos de comissÃ£o; sessÃµes e movimentos de caixa; produtos, movimentos de estoque, categorias e permissÃµes de caixa.

Estornos continuam administrativos em `POST /api/admin/financial/payments/:id/refund`. A listagem de contas a pagar inclui parcelas abertas para que o usuÃ¡rio nÃ£o precise digitar identificadores internos. Pagamentos e WhatsApp permanecem simulados.
## CODEX-035J — homologação operacional

O fechamento de modal é tratado por delegação global para os atributos `data-finance-dialog-close`, `data-finance-form-close` e `data-finance-side-close`, incluindo a tecla Escape. O fechamento não envia requisição. O backend continua protegendo pagamentos com idempotência e exige caixa aberto por unidade antes de qualquer recebimento, inclusive Pix simulado.

O dashboard financeiro é disponibilizado também para profissionais, mas o frontend limita as seções administrativas e o backend aplica o escopo de profissional/unidade. O controlador de caixa expõe abertura, movimentos e fechamento em `POST /api/admin/financial/cash-sessions/:id/close`, com saldo contado, divergência e justificativa quando necessária.
## CODEX-036 — central de pagamentos simulados

Rotas administrativas: `GET/PUT /api/admin/financial/payment-providers/config`, `GET /api/admin/financial/payment-transactions`, `POST /api/admin/financial/payment-charges`, `GET/POST /api/admin/financial/payment-transactions/:id`, `POST /simulate`, `POST /reconcile`, `POST /refunds` e `POST /api/admin/financial/payment-webhooks/simulated`.

O adaptador `simulated-demo` suporta Pix e cartões sem comunicação externa. Cobranças iniciam como `PENDING`; apenas confirmação simulada autenticada altera pagamentos, recebíveis e comissões. Pix e cartões não geram movimento no caixa físico. A conciliação liquida transações confirmadas ou registra divergência auditável. Estornos eletrônicos são iniciados como operações pendentes e permanecem administrativos.

## CODEX-035J.2 — continuidade

Rotas homologadas: compras parceladas em `POST/GET /api/admin/financial/inventory/purchases`, renegociação administrativa em `POST /api/admin/financial/payables/:id/renegotiate`, permissões de compras em `POST /api/admin/financial/purchase-permissions` e limites persistentes em `GET/POST /api/admin/financial/discount-limits`.
## CODEX-035J.2 — cenários residuais

O ciclo administrativo de comissões está conectado à interface: `POST /api/admin/financial/commission-periods/:id/close`, `POST /api/admin/financial/commission-periods/:id/pay`, `POST /api/admin/financial/commissions/:id/reverse` e `POST /api/admin/financial/commission-settlements/:id/resolve`. O payout histórico permanece preservado; estorno de comissão paga gera ajuste manual auditável.
## CODEX-036 — Central de pagamentos simulados

As rotas `/api/admin/financial/payment-providers/health`, `/api/admin/financial/payment-refunds/:id/simulate`, `/api/admin/financial/payment-transactions/:id/chargebacks` e `/api/admin/financial/payment-chargebacks/:id/resolve` suportam saúde do provedor, estados de estorno e contestação administrativa. Webhooks simulados usam `x-simulated-signature`, `eventId` único e validação de valor/moeda; eventos repetidos são idempotentes. A conciliação permanece contextual em Receitas e registra divergências sem criar receitas artificiais.

Homologação CODEX-036H: cobranças A–G, recuperação H, pagamentos divididos I, taxas/liquidação J, divergência K, estornos L–N, chargeback O, caixa fechado Q e permissões R foram exercitados no navegador contra `financial-homolog-035J1.sqlite`. P depende de comprovação adicional do fluxo de comissão já paga e acerto administrativo no navegador.
## CODEX-036H.1 - comissao ja paga e reversao

Estorno eletronico confirmado gera acerto proporcional por origem (`ELECTRONIC_REFUND`), com identificador unico, justificativa e auditoria. Estornos parciais complementares somam exatamente a comissao elegivel; chargeback posterior nao cria reversao acima do limite original. O pagamento historico permanece `PAID` e a resolucao exige administrador e justificativa.
## CODEX-036H.2 - expiracao Pix

O estado `EXPIRED` e persistido no provedor simulado e exposto na consulta/listagem de transacoes. A migracao financeira 8 adiciona `provider_transactions.expires_at` e `payments.expired_at` de forma idempotente. Cobrancas Pix vencidas sao expiradas automaticamente na consulta, liberam a reserva e nao geram receita ou comissao. Uma confirmacao tardia autenticada e aceita quando ainda ha saldo; se o saldo ja foi recebido por outra cobranca, a transacao fica `UNKNOWN` para conciliacao administrativa.


## Reels e destaques

| Método e rota | Resposta |
| --- | --- |
| GET /api/reels | 200 com settings e reels publicados, autorizados e em ordem. Quando a seção está desativada, reels é vazio. |
| GET /api/admin/reels | 200 com reels e covers, a lista de capas locais disponíveis. |
| POST /api/admin/reels | 201 com o Reel cadastrado. |
| PATCH /api/admin/reels/:id | 200 com o Reel atualizado. Aceita alterações parciais. |
| DELETE /api/admin/reels/:id | 200 com o Reel arquivado. |
| PUT /api/admin/reels/order | 200 com reels reordenados. Recebe ids com todos os IDs da lista, na sequência desejada. |
| GET /api/admin/reels/settings | 200 com as configurações da seção. |
| PUT /api/admin/reels/settings | 200 com as configurações atualizadas. Recebe enabled (booleano), title, subtitle e followers (textos). |

Campos de escrita do Reel: url, title, person, description, cover, alt, position, status, authorized, crop_x e crop_y. A URL aceita /reel/ e /p/ com HTTPS e domínio oficial. O identificador é único entre ambos os formatos. title e alt podem ser omitidos no cadastro e são derivados de person quando presente. Alterações parciais preservam os valores existentes. crop_x e crop_y são inteiros de 0 a 100, com padrão 50. cover aceita a URL relativa retornada pelo upload ou uma capa legada válida. Status aceita published, hidden e archived. position deve ser um inteiro não negativo. authorized é booleano. Valores opcionais no cadastro incluem person, description, position, status (hidden por padrão) e authorized (false por padrão). O administrador precisa confirmar a autorização para publicar.

Rotas administrativas exigem sessão de administrador. Os erros seguem o formato existente, com error e, quando aplicável, code. As operações podem retornar 400 (validação), 401 (sem sessão), 403 (sem permissão), 404 (registro ou rota inexistente) e 409 (duplicidade ou lista de ordenação incompatível).


Na instalação inicial, a seção está habilitada com o título e subtítulo da marca e o texto “Cerca de 25 mil seguidores”. A resposta pública começa com a lista vazia. Registros de demonstração são filtrados quando REELS_DEMO não é true.


### Biblioteca de capas dos Reels

| Método e rota | Requisição e resposta |
| --- | --- |
| GET /api/admin/reels/media | 200 com media, contendo id, url, format, size, width, height, created_at, created_by e usage. |
| POST /api/admin/reels/media | Bytes da imagem no corpo, com Content-Type image/jpeg, image/png ou image/webp e X-Reels-Filename com extensão correspondente. Retorna 201 com id, url, format, size, width, height e usage. |
| DELETE /api/admin/reels/media/:id | 200 com ok quando a capa não tem referências. Retorna 409 se houver qualquer Reel associado, incluindo arquivados. |
| GET ou HEAD /api/reels/media/:id | Entrega WebP de capa existente ao administrador ou quando referenciada por um Reel público autorizado. Retorna 404 para imagens privadas ou ausentes. |

Upload bruto de até 5 MiB, sem multipart ou URL remota. Imagens estáticas, até 6000 px por lado e 12 milhões de pixels, são reprocessadas em WebP de até 1600 px por lado. Apenas administradores podem listar, enviar e excluir. Respostas de erro usam error e code. Códigos incluem 401, 403, 404, 409 (REELS_MEDIA_IN_USE), 413 (REELS_MEDIA_TOO_LARGE), 415 (REELS_MEDIA_FORMAT), 422 (REELS_MEDIA_INVALID), 429 (REELS_MEDIA_BUSY) e 500 (REELS_MEDIA_STORAGE).


Ao substituir a URL de um registro demonstrativo em PATCH /api/admin/reels/:id, envie um permalink válido, person, uma cover autorizada que não seja demonstrativa e authorized true. O servidor mantém o ID e remove a identificação de demonstração somente após validar a alteração. Omitir url em ajustes de uma demonstração preserva a URL interna.


A partir da integração CODEX-038D, o upload da biblioteca exige sharp 0.35.5 instalado pelo lockfile. As imagens reprocessadas integram o backup SQLite da instância. POST na biblioteca nunca publica um registro. Para substituir um demonstrativo, siga o contrato do PATCH acima.