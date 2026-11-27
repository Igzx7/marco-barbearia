# Contrato vigente — lembretes via WhatsApp

Este é o contrato vigente da API implementada. Timestamps (`scheduledFor`, `sentAt`, `deliveredAt`, `readAt`, `confirmedAt`, `createdAt`, `updatedAt`) usam ISO 8601 em UTC (`Z`). Regras de calendário usam `America/Sao_Paulo`.

## Precisões vigentes da CODEX-018

Estas regras prevalecem sobre qualquer formulação anterior divergente neste arquivo. Em criação pública, fila cheia e chave de proteção ausente/inválida preservam o agendamento e retornam `201`; `notification.mode` é o modo efetivo do servidor (`SIMULATED` no desenvolvimento), não `NONE`. `NONE` é reservado à ausência de consentimento ou à notificação administrativa desativada. `enabled=false` também bloqueia `ADMIN_CANCELLATION`, mas não bloqueia novos agendamentos.

O webhook valida HMAC sobre o corpo bruto, limita-o a 64 KiB, retorna `400 WEBHOOK_INVALID_JSON` para JSON inválido e `413 WEBHOOK_TOO_LARGE` para excesso. A retenção minimiza dados detalhados após 180 dias e remove tarefas terminais, falhas agregadas e eventos antigos após 365 dias.

Motivos efetivamente usados incluem `CONSENT_NOT_GRANTED`, `REMINDERS_DISABLED`, `ADMIN_NOTIFICATION_DISABLED`, `REMINDER_QUEUE_CAPACITY`, `TOKEN_PROTECTION_UNAVAILABLE`, `NOTIFICATION_UNAVAILABLE`, `APPOINTMENT_CANCELED`, `CANCELED_BY_WHATSAPP`, `APPOINTMENT_NOT_FOUND`, `APPOINTMENT_EXPIRED`, `MISSED_WINDOW`, `SEND_RATE_LIMITED`, `WORKER_RESTARTED`, `PROVIDER_TIMEOUT_AMBIGUOUS`, `PROVIDER_REJECTED`, `RETRY_LIMIT_REACHED`, `TRANSIENT_PROVIDER_FAILURE` e `PROVIDER_REPORTED_FAILURE`.

## Permissões e estados

- Rotas públicas: configuração de datas, disponibilidade, criação e cancelamento pelo link.
- Administrador: configuração, histórico, métricas, agenda, blocos e exclusões administrativas.
- Barbeiro: agenda e presença somente dos próprios agendamentos.
- Webhook: somente com assinatura HMAC válida.

`notification.status` e `notification.state`: `PENDING`, `PROCESSING`, `RETRY_WAIT`, `SENT`, `DELIVERED`, `READ`, `FAILED`, `AMBIGUOUS`, `CANCELED` ou `SKIPPED`. `status` é o campo principal compatível; `state` repete o estado quando fornecido. `mode` é `NONE` somente quando nenhuma mensagem é criada por ausência de consentimento ou alerta administrativo desativado; nos demais resultados informa o modo efetivo (`SIMULATED`/`REAL`). `reason` explica o motivo interno e não é código HTTP.

Tipos: `CONFIRMATION`, `REMINDER_24H`, `REMINDER_1H`, `PRESENCE_CONFIRMED`, `CANCELLATION_RESPONSE` e `ADMIN_CANCELLATION`.

## Mensagens aprovadas e integração Meta

O modo simulado registra em `payload_json.message` o conteúdo planejado e seus botões. Os templates reais usam idioma `pt_BR` e devem ser aprovados na Meta antes de qualquer habilitação; `WHATSAPP_REAL_SEND_ENABLED` permanece `false`.

- `CONFIRMATION` (M01): confirmação imediata com cliente, data, horário, serviço, profissional e unidade; botão quick reply `Cancelar agendamento`.
- `REMINDER_24H` (M02): primeiro lembrete (padrão 1.440 minutos), com os mesmos dados; quick replies `Confirmar presença` e `Cancelar agendamento`.
- `REMINDER_1H` (M03, identificador histórico): segundo lembrete (padrão 120 minutos), com os mesmos dados; quick reply `Cancelar agendamento`. O texto usa o intervalo real, inclusive quando personalizado.
- `PRESENCE_CONFIRMED` (M04): resposta idempotente após confirmação válida; sem botão.
- `CANCELLATION_RESPONSE` (M05): resposta após cancelamento efetivo e consentimento; botão URL `Realizar novo agendamento` somente quando `PUBLIC_BASE_URL` for HTTPS, sem token.
- `ADMIN_CANCELLATION` (M06): alerta operacional com cliente, data, horário, serviço, profissional e unidade; somente ao administrador e ao barbeiro responsável configurados.

Os telefones operacionais são `WHATSAPP_ADMIN_PHONE` e o JSON `WHATSAPP_PROFESSIONAL_PHONES`. Telefones são normalizados; destinatários iguais recebem uma única mensagem. Destinatário ausente/inválido gera registro de falha sem desfazer o cancelamento ou impedir outro destinatário válido. Barbeiros continuam sem acesso ao painel administrativo.

Presença: `PENDING`, `CONFIRMED`, `CANCELED`, `EXPIRED`. `DECLINED` não é suportado nem persistido. Ações de webhook aceitas: `CONFIRM_PRESENCE` e `CANCEL_APPOINTMENT`.

## Configuração administrativa

### GET `/api/admin/reminders/config`

Exclusivo do administrador. Resposta `200`:

```json
{
  "enabled": false,
  "confirmationEnabled": true,
  "presenceConfirmationEnabled": true,
  "whatsappCancellationEnabled": true,
  "adminCancellationNotificationEnabled": true,
  "reminder24hEnabled": true,
  "reminder1hEnabled": true,
  "reminder24hLeadMinutes": 1440,
  "reminder1hLeadMinutes": 120,
  "maxAttempts": 5,
  "retryBaseSeconds": 30,
  "maxMessagesPerMinute": 30,
  "lateProcessingGraceMinutes": 15,
  "maxPendingJobs": 10000,
  "timezone": "America/Sao_Paulo",
  "simulation": true,
  "adminRecipientConfigured": false,
  "tokenProtectionConfigured": true
}
```

`simulation`, `adminRecipientConfigured`, `tokenProtectionConfigured` e `timezone` são somente leitura. `adminRecipientConfigured` apenas informa se `WHATSAPP_ADMIN_PHONE` existe; o número nunca é retornado.

### PUT `/api/admin/reminders/config`

Exclusivo do administrador. O corpo deve conter todos os campos editáveis; não inclua os campos somente leitura:

```json
{
  "enabled": true,
  "confirmationEnabled": true,
  "presenceConfirmationEnabled": true,
  "whatsappCancellationEnabled": true,
  "adminCancellationNotificationEnabled": true,
  "reminder24hEnabled": true,
  "reminder1hEnabled": true,
  "reminder24hLeadMinutes": 1440,
  "reminder1hLeadMinutes": 120,
  "maxAttempts": 5,
  "retryBaseSeconds": 30,
  "maxMessagesPerMinute": 30,
  "lateProcessingGraceMinutes": 15,
  "maxPendingJobs": 10000
}
```

Resposta `200`: o mesmo objeto do GET, incluindo os campos somente leitura. Booleanos são obrigatórios e booleanos. Inteiros: `reminder24hLeadMinutes` 60–2880, `reminder1hLeadMinutes` 15–720 (o primeiro maior), `maxAttempts` 1–10, `retryBaseSeconds` 5–3600, `maxMessagesPerMinute` 1–120, `lateProcessingGraceMinutes` 0–60 e `maxPendingJobs` 100–100000. `timezone` é opcional no PUT; se enviado, deve ser exatamente `America/Sao_Paulo`.

`enabled=false` afeta somente notificações; não impede novos agendamentos ou cancelamentos. Tarefas futuras pendentes são `SKIPPED` com `REMINDERS_DISABLED`. Chamadas externas já iniciadas podem terminar. O default novo do identificador histórico `REMINDER_1H` é 120 minutos (texto de 2 horas); instalações existentes preservam o valor persistido e não sofrem migração silenciosa.

`confirmationEnabled` controla a confirmação imediata; `enabled` controla o subsistema inteiro. Lembretes são elegíveis quando `início - intervalo configurado` está no futuro e antes do atendimento. O texto temporal é derivado do intervalo configurado; o segundo lembrete padrão é de 2 horas.

## Agendamento público e envelopes

`POST /api/appointments` exige `name`, `phone`, `unit`, `service`, `professional`, `date` e `time`. `messagingConsent` é opcional:

```json
{ "granted": true, "channels": ["WHATSAPP"], "policyVersion": "v1" }
```

Consentimento concedido exige `policyVersion: "v1"` e canal `WHATSAPP`; ausência não impede o agendamento e não cria mensagens. Valor inválido retorna `400 CONSENT_INVALID`.

Agendamento confirmado com notificação enfileirada (`201`):

```json
{
  "ok": true,
  "cancellationToken": "token-aleatorio-de-43-caracteres",
  "notification": {
    "status": "PENDING", "state": "PENDING", "mode": "SIMULATED",
    "notificationId": "uuid", "type": "CONFIRMATION",
    "scheduledFor": "2026-12-01T15:00:00.000Z"
  }
}
```

O modo real usa `mode: "REAL"` somente quando habilitado explicitamente no servidor. Sem consentimento (`201`):

```json
{
  "ok": true,
  "cancellationToken": "token-aleatorio-de-43-caracteres",
  "notification": { "status": "SKIPPED", "state": "SKIPPED", "mode": "NONE", "type": null, "reason": "CONSENT_NOT_GRANTED" }
}
```

Com lembretes desativados (`201`), o agendamento permanece confirmado:

```json
{ "ok": true, "cancellationToken": "token-aleatorio-de-43-caracteres", "notification": { "status": "SKIPPED", "state": "SKIPPED", "mode": "SIMULATED", "notificationId": null, "type": null, "scheduledFor": null, "reason": "REMINDERS_DISABLED" } }
```

Fila cheia ou chave de proteção ausente/inválida também preservam o agendamento e retornam `201`, com o modo efetivo (`SIMULATED` no desenvolvimento) e respectivamente `reason: "REMINDER_QUEUE_CAPACITY"` ou `"TOKEN_PROTECTION_UNAVAILABLE"`. No fluxo público atual esses motivos são resultado parcial, não HTTP 503.

Falha efetiva do agendamento, como conflito, não retorna envelope de notificação: usa `409` para conflito/limite de ativos ou `400` para dados inválidos, com `{ "error": "...", "code": "..." }` quando houver código.

## Cancelamento

`POST /api/appointments/cancellation` recebe `{ "token": "..." }`. Sucesso (`200`) mantém o cancelamento mesmo quando o alerta administrativo falha:

```json
{ "ok": true, "notification": { "status": "SKIPPED", "state": "SKIPPED", "mode": "SIMULATED", "reason": "REMINDER_QUEUE_CAPACITY" } }
```

Com o alerta desativado, o motivo é `ADMIN_NOTIFICATION_DISABLED`. Tarefas futuras são canceladas, tokens de ação invalidados e o histórico é preservado de forma minimizada. O link é aleatório, armazenado por hash e de uso único.

## Histórico e métricas

`GET /api/admin/notifications` aceita `professional`, `mode`, `status`, `type`, `appointmentId`, `from`, `to`, `page` e `pageSize`:

```json
{
  "items": [{
    "id": "uuid", "appointmentId": "uuid", "professional": "Marco",
    "type": "CONFIRMATION", "channel": "WHATSAPP", "status": "READ", "mode": "SIMULATED",
    "scheduledFor": "2026-12-01T15:00:00.000Z", "attempts": 1, "nextAttemptAt": null,
    "sentAt": "2026-12-01T15:00:01.000Z", "deliveredAt": "2026-12-01T15:00:02.000Z",
    "readAt": "2026-12-01T15:00:03.000Z", "deliveryInferred": false,
    "providerMessageId": "provider-id", "failureReason": null
  }],
  "page": 1, "pageSize": 50, "total": 1
}
```

`from` e `to` são inclusivos, normalizados para UTC e filtram `createdAt`. Datas inválidas ou período invertido retornam `400 FILTER_INVALID`; `pageSize` é 1–100.

`GET /api/admin/notifications/metrics` aceita `professional`, `mode`, `from` e `to`:

```json
{
  "from": "2026-12-01T00:00:00.000Z", "to": "2026-12-01T23:59:59.999Z",
  "mode": "SIMULATED", "professional": "Marco",
  "byType": { "CONFIRMATION": { "queued": 0, "sent": 0, "delivered": 0, "read": 1, "failed": 0 } },
  "byStatus": { "READ": 1 }, "presenceConfirmed": 1, "canceledByWhatsApp": 0,
  "queuePressure": { "pending": 2, "capacity": 10000, "utilization": 0.0002 }
}
```

`queuePressure` é global: `pending` e `capacity` são contagens de tarefas e `utilization` é uma razão adimensional `pending / capacity`. Esse valor pode ultrapassar 1 quando o backlog existente exceder a capacidade atual, por exemplo após a redução de `maxPendingJobs`; a API não o limita artificialmente, embora a interface possa limitar somente a largura visual da barra. Os demais contadores respeitam profissional, modo e período. Cada tarefa é contada uma vez pelo estado atual; `failed` inclui `FAILED` e `AMBIGUOUS`; presença e cancelamento contam registros de presença sem duplicação por mensagens. `deliveryInferred=true` indica `READ` sem `DELIVERED`; uma entrega posterior corrige `deliveredAt` e remove a inferência.

## Agenda e presença

`GET /api/admin/appointments?date=YYYY-MM-DD&unit=Vinhedos&professional=Marco` já inclui a presença:

```json
{ "appointments": [{ "id": "uuid", "professional": "Marco", "date": "2026-12-01", "time": "12:00", "presenceStatus": "PENDING", "presenceConfirmedAt": null, "presenceSource": null }] }
```

Não são necessárias requisições individuais. `GET /api/admin/appointments/:id/presence` respeita as permissões; barbeiros só consultam os próprios registros.

## Webhooks

`POST /api/webhooks/whatsapp` exige `X-Hub-Signature-256: sha256=<HMAC-SHA256 do corpo bruto>`. Eventos duplicados são idempotentes. Registro do evento, consumo do token e efeito da ação são atômicos; falhas permitem replay.

```json
{ "eventId": "event-id", "providerMessageId": "provider-id", "kind": "BUTTON_REPLY", "action": "CONFIRM_PRESENCE", "actionToken": "token", "from": "5534999999999", "occurredAt": "2026-12-01T15:00:00.000Z" }
```

O payload original da Meta é normalizado internamente. `DELIVERED`, `READ` e `FAILED` não regridem estados; timestamps inválidos retornam 4xx. Resultados ambíguos de envio viram `AMBIGUOUS` sem retry automático.

## Segurança, fila e retenção

Envio real exige configuração explícita do servidor, credenciais válidas, `WHATSAPP_REAL_SEND_ENABLED=true`, `WHATSAPP_MODE=real`, URL HTTPS e templates. O modo simulado não faz chamadas externas.

Tokens de ação são aleatórios, vinculados a agendamento, telefone e ação, expirados, consumidos atomicamente e protegidos por criptografia autenticada. Sem chave válida, não são persistidos em texto puro; payloads legados são migrados quando possível ou saneados. Backups SQLite antigos devem ser tratados como sensíveis; rotação de chave exige migração operacional controlada. A posse do telefone não é verificada.

A fila tem `maxPendingJobs`, reservas atômicas, limite por minuto e retenção independente do worker. Agendamentos e cancelamentos legítimos não são desfeitos por falhas opcionais de notificações.

## Erros implementados

`400 CONSENT_INVALID`, `400 CONFIGURATION_INVALID`, `400 FILTER_INVALID`, `400 WEBHOOK_INVALID_JSON`, `401 WEBHOOK_UNAUTHORIZED`, `409 ACTIVE_APPOINTMENT_LIMIT`, `409 ACTION_ALREADY_PROCESSED`, `422 WEBHOOK_EVENT_UNSUPPORTED`, `503 REMINDER_QUEUE_CAPACITY` e `503 TOKEN_PROTECTION_UNAVAILABLE` são códigos implementados. Nos fluxos públicos de criação/cancelamento, os dois últimos são convertidos em `201`/`200` com `notification.reason`.
