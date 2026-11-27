# Contrato de pagamentos simulados

## Arquitetura

O módulo usa `payment-adapters.js` como contrato independente de fornecedor e `payment-service.js` como orquestrador transacional. Nesta etapa existe somente o adaptador `simulated-demo`; nenhum segredo real ou chamada externa é utilizado.

Operações disponíveis: cobrança Pix/cartão, consulta, confirmação simulada, cancelamento simulado, estorno pendente, conciliação e consulta de saúde/configuração.

## Estados e idempotência

As transações reutilizam `provider_transactions`, `payments` e `payment_events`. Eventos possuem identificador único e hash; confirmações repetidas são replay idempotente. O saldo do recebível é validado antes da criação da cobrança e o caixa físico não recebe movimento para Pix ou cartões.

Estados suportados: `PENDING`, `AUTHORIZED`, `CONFIRMED`, `SETTLED`, `FAILED`, `UNKNOWN`, `CANCELED`, `PARTIALLY_REFUNDED`, `REFUNDED` e `CHARGEBACK`, respeitando transições explícitas.

## Webhooks e segurança

O webhook simulado exige `X-Simulated-Signature` HMAC-SHA256, `externalId` e `eventId`. O segredo é configurável por ambiente e nunca é devolvido pela API. Estornos e conciliação exigem administrador; profissionais só podem criar e consultar cobranças dos próprios atendimentos e unidades autorizadas.

## Taxas, liquidação e conciliação

Taxa em basis points e prazo de liquidação são configurações fictícias, persistidas em `payment_provider_configs`. O valor bruto, taxa, líquido e liquidação permanecem separados em `provider_transactions`. Divergências são registradas em `payment_reconciliation_records` com justificativa e auditoria; não criam receita silenciosamente.

## Limitações

Não há conexão com banco, adquirente, Pix real, maquininha real ou webhook externo. O QR exibido é texto demonstrativo não pagável. A implementação futura de fornecedor real deve manter este contrato, acrescentar autenticação segura e testes de reconciliação antes de habilitar qualquer modo real.
# CODEX-036 — Estados adicionais

Estornos eletrônicos passam por `PENDING`, `UNKNOWN`, `CONFIRMED` ou `DECLINED`; somente `CONFIRMED` produz reflexo financeiro. Contestação simulada passa por `PENDING`, `LOSS_CONFIRMED` ou `RESOLVED_FAVOR_BARBER`, preserva o histórico e não reabre automaticamente recebíveis. Em perda confirmada, comissões ainda não pagas são revertidas e comissões pagas geram acerto administrativo manual. A conciliação registra divergências e liquidação, sem criar receita silenciosa.

Na homologação H, confirmação autorizada, confirmação tardia, falha, cancelamento, taxas, liquidação, estornos e chargeback foram executados somente com o adaptador `simulated-demo`. Nenhuma integração bancária real, QR pagável ou chamada externa faz parte desta entrega.
## CODEX-036H.1 - acertos de reversao

Reversoes confirmadas por estorno eletronico possuem origem e identificador unicos. A comissao paga permanece historica; o acerto administrativo e proporcional ao valor revertido, exige resolucao do administrador e justificativa, e nao pode ser resolvido por profissional. Eventos repetidos e combinacoes de estorno/chargeback nao duplicam o acerto.
## CODEX-036H.2 - estado EXPIRED

O adaptador simulado diferencia `CANCELED` (cancelamento voluntario) de `EXPIRED` (vencimento). A expiracao e idempotente, auditada e nao converte historicos cancelados. O estado e filtravel e traduzido na interface como "Expirado". Confirmacoes tardias autenticadas sao processadas com validacao de saldo; quando houver conflito, permanecem `UNKNOWN` para conciliacao.
