# Contrato preliminar do módulo financeiro

## CODEX-035D — estado operacional

O dashboard foi reorganizado para priorizar filtros, quatro indicadores estratégicos com minigráficos derivados da API, gráfico amplo de receitas/despesas, três cartões compactos, recebimentos em donut, ranking horizontal por unidade e ações rápidas. Indicadores secundários permanecem acessíveis em seção recolhível.

As operações administrativas pendentes da camada visual agora estão representadas por formulários para fechamento/pagamento de comissão, acerto manual, transferência/devolução de estoque e permissões de caixa. As regras comerciais continuam sendo as do backend: somente administrador executa essas operações e valores de comissão devem coincidir com o total pendente.

O banco demonstrativo contém dados sintéticos do período atual e anterior, incluindo recebimento parcial e pendência de recebível. Nenhuma métrica do frontend é fixa.

## CODEX-035E — auditoria e limites de acesso

Os valores atuais do seed v3 são R$ 508,00 de receita líquida, R$ 416,00 de recebimentos confirmados, R$ 396,00 liquidados, R$ 92,00 a receber, R$ 2.255,00 de despesas incorridas, R$ 2.135,00 pagas, R$ 162,40 de comissões geradas, R$ 18,00 de CMV, resultado operacional de -R$ 1.935,32 e resultado de caixa de -R$ 1.719,00. A diferença de R$ 7,92 entre a receita líquida menos despesas/comissões/CMV e o resultado operacional é exatamente a taxa financeira reconhecida.

O saldo a liquidar é a diferença entre recebimentos confirmados e liquidados (R$ 20,00 neste seed), enquanto contas a receber é a diferença entre receita líquida e confirmados (R$ 92,00). O saldo físico do caixa é separado das métricas de competência e de liquidação do provedor.

Profissionais consultam seus atendimentos, recebimentos e comissões nas unidades autorizadas. O backend bloqueia consolidado administrativo, despesas, taxas, CMV, custos, margens, estoque valorizado e exportações. Estornos, compras, transferências, devoluções, fechamento/pagamento de comissões e permissões de caixa são administrativos. A interface expõe essas operações em formulários, ainda com IDs técnicos temporários.

Status: CODEX-035E auditada; pendências reais limitam-se a decisões comerciais não especificadas e à etapa futura de UX/UI. A CODEX-036 depende de aprovação deste checkpoint, revisão do coordenador e autorização explícita para nova etapa.

## CODEX-035C — demonstração e operações de painel

O banco demonstrativo é um SQLite separado, criado pelo seed determinístico `scripts/seed-financial-demo.js`, com as quatro unidades, períodos atual/anterior, recebimentos, despesas, comissões, contas, caixa e estoque. O seed é recusado quando `DATABASE_PATH` não está dentro de `demo-data/`.

Os formulários são uma camada de interface sobre as rotas financeiras documentadas. Não criam regras comerciais para compras a prazo; permissões, estornos, descontos, caixa fechado, comissão e estoque continuam validados no backend.

## Dashboard e relatórios — CODEX-035

O dashboard usa a rota agregada `GET /api/admin/financial/dashboard`, com filtros de período, unidade e profissional. Receita líquida, descontos e CMV são indicadores de competência; recebimentos confirmados e despesas pagas compõem o fluxo de caixa. A interface informa que o ambiente é simulado.

As exportações `pdf` e `xlsx` são geradas no servidor, em formatos binários próprios, com os mesmos filtros e escopo da consulta. O XLSX é Open XML; nenhum cartão, token ou segredo entra no arquivo. A seção Financeiro é uma aba separada do painel operacional e fica indisponível para profissionais, enquanto as rotas continuam protegidas no backend.

O resultado de competência é `receita líquida - despesas incorridas - comissões geradas - taxas reconhecidas - CMV`. O resultado de caixa é `recebimentos confirmados - despesas pagas - comissões pagas`; liquidação é exibida separadamente e somente existe quando registrada pelo provedor. O comparativo usa a janela anterior de mesma duração e não calcula percentual quando a base anterior é zero.

Status: fundação e backend de atendimentos, recebíveis, pagamentos simulados e comissões implementados até a CODEX-032. Não há UI financeira ou integrações reais.

## 1. Diagnóstico da arquitetura existente

O projeto é um monólito Node.js CommonJS com node:http, frontend HTML/CSS/JavaScript vanilla e SQLite via better-sqlite3. [server.js](./server.js) serve arquivos estáticos e encaminha /api/* para [server/api.js](./server/api.js). [server/database.js](./server/database.js) abre o SQLite e executa migrações idempotentes.

A configuração de unidades, profissionais, serviços, preços e horários está em [scripts/booking-config.js](./scripts/booking-config.js):

- Unidades: Vinhedos, Container, Brooklin e Ironbarber.
- Profissionais: Marco, Rafael, Lucas e Bruno, associados às unidades.
- Serviços atuais: Corte (R$ 55), Corte + Barba (R$ 85), Barba (R$ 40) e Visagismo (R$ 90).
- Todos os serviços têm duração de 30 minutos; o horário usa America/Sao_Paulo.
- Preços e durações são configuração de código, não versões históricas persistidas.

Tabelas existentes:

- appointments: agendamento, cliente nominal/telefone, unidade, profissional, serviço textual, preço, data/hora, consentimento e cancelamento.
- blocks: bloqueios de agenda.
- reminder_settings, notification_jobs, notification_send_slots, notification_failures, notification_actions, appointment_presence e webhook_events: lembretes, presenças, ações e webhooks.

Não existem tabelas de clientes, atendimentos realizados, itens, pagamentos, recebíveis, despesas, comissões, caixa, produtos, estoque ou auditoria financeira.

A autenticação em [server/auth.js](./server/auth.js) usa ADMIN_PASSWORD e BARBER_PASSWORDS do ambiente, sessões em memória e os perfis Administrador/profissionais. Não há RBAC persistido. [scripts/admin-dashboard.js](./scripts/admin-dashboard.js) controla Agenda, Disponibilidade e Lembretes; Lembretes é exclusivo do administrador.

Rotas atuais: criação/cancelamento de agendamento, disponibilidade, login/sessão, agenda, bloqueios, lembretes, histórico/métricas e webhook WhatsApp autenticado. O preço atual é copiado para o agendamento, mas não há histórico de preço. Cancelamento remove o agendamento; fatos financeiros futuros não devem ser apagados.

## 2. Escopo financeiro aprovado

O módulo deve separar agendamento, atendimento realizado, itens, pagamentos/recebíveis, comissões, caixa, despesas, produtos/estoque, auditoria e relatórios.

Deve suportar:

- atendimento originado de agendamento e atendimento avulso;
- múltiplos serviços, produtos junto ao atendimento e venda independente;
- unidade/profissional responsáveis;
- Pix, dinheiro, crédito, débito, divisão, pagamento parcial e contas a receber;
- descontos controlados, estornos administrativos, comissões versionadas;
- caixa por unidade, suprimentos, sangrias, despesas e diferenças;
- produtos, estoque por unidade, custo e prevenção de saldo negativo;
- dashboard, filtros por período/unidade/profissional e exportações.

Não fazem parte desta etapa: implementação, migrações financeiras, escolha de fornecedor, contratação, processamento próprio de cartões, transações reais ou alteração da integração WhatsApp.

## 3. Arquitetura proposta

Camadas:

1. Domínio puro para centavos, arredondamento, estados, descontos, comissões e conciliação.
2. Casos de uso com transações SQLite.
3. Repositórios parametrizados.
4. Adaptadores externos, outbox, webhooks e reconciliação.
5. APIs administrativas autorizadas no backend.
6. Painel financeiro incremental e separado do painel de lembretes.

Unidades, profissionais e serviços podem ser inicialmente derivados de booking-config.js, mas o financeiro precisa de IDs persistentes. Preços e regras devem ser versionados; cada item guarda snapshot do preço, custo, desconto e regra aplicada. O módulo financeiro nunca deve tornar pagamento requisito para lembrete ou agendamento.

## 4. Modelo relacional proposto

Todos os valores monetários são inteiros em centavos BRL. Timestamps são UTC; datas de competência usam America/Sao_Paulo.

### Organização e catálogo

- financial_units(id, code, name, timezone, active, created_at, updated_at).
- professionals(id, external_name, display_name, active, created_at, updated_at).
- unit_professionals(unit_id, professional_id, valid_from, valid_to, active).
- customers(id, name, phone_e164, email, active, created_at, updated_at).
- services(id, code, name, duration_minutes, active).
- service_price_versions(id, service_id, unit_id, price_cents, valid_from, valid_to, created_by).
- products(id, sku, name, unit_of_measure, active).
- product_price_versions(id, product_id, unit_id, cost_cents, sale_price_cents, valid_from, valid_to).
- inventory_locations(id, unit_id, name, active).

Códigos/SKUs são únicos; preços não negativos; vigências não podem se sobrepor para a mesma entidade/unidade; profissional só opera em unidade associada.

### Atendimento

- attendances(id, appointment_id nullable, customer_id nullable, unit_id, professional_id, source, status, opened_at, completed_at, canceled_at, subtotal_cents, discount_cents, total_cents, created_at, updated_at).
- attendance_items(id, attendance_id, item_type, service_id nullable, product_id nullable, description_snapshot, quantity, unit_price_cents, gross_cents, discount_cents, net_cents, commission_base_cents, cost_cents_snapshot, commission_rule_snapshot_json).
- appointment_attendance_links, ou UNIQUE attendances.appointment_id quando um agendamento originar no máximo um atendimento.

source: APPOINTMENT ou WALK_IN. status: OPEN, COMPLETED, CANCELED ou NO_SHOW. Um atendimento concluído exige item e valores recalculados na mesma transação.

### Pagamentos e recebíveis

- receivables(id, attendance_id, customer_id, unit_id, amount_cents, due_at, status).
- payments(id, receivable_id, method, amount_cents, status, manual_reason, received_at, created_by).
- payment_allocations(id, payment_id, attendance_item_id, amount_cents).
- provider_transactions(id, payment_id, provider_key, external_id, operation, status, amount_cents, fee_cents, net_cents, authorized_at, confirmed_at, settled_at).
- payment_events(id, provider_transaction_id, provider_event_id, event_type, occurred_at, payload_hash, processed_at).
- refunds(id, payment_id, provider_transaction_id, amount_cents, status, reason, requested_by, completed_at).
- payment_idempotency_keys(key, operation, request_hash, response_reference, created_at).

Métodos: PIX, CASH, CREDIT_CARD, DEBIT_CARD. Recebível: OPEN, PARTIALLY_PAID, PAID, CANCELED, WRITTEN_OFF. Pagamento: PENDING, AUTHORIZED, CONFIRMED, SETTLED, FAILED, UNKNOWN, REFUNDED, PARTIALLY_REFUNDED, CHARGEBACK, CANCELED.

A soma das alocações não pode exceder o saldo; pagamentos duplicados são rejeitados por chave/id externo; estornos são fatos compensatórios. QR Code criado, autorização local ou sucesso do frontend não significam pagamento confirmado.

### Implementação CODEX-031 e CODEX-032

As rotas administrativas implementadas nesta etapa são:

- `POST/GET /api/admin/financial/attendances` para atendimento avulso ou derivado de agendamento.
- `GET/PATCH /api/admin/financial/attendances/:id` para consulta e edição enquanto `OPEN`.
- `POST /api/admin/financial/attendances/:id/items` e `DELETE /items/:itemId` para incluir/remover serviço aberto.
- `POST /api/admin/financial/attendances/:id/complete` e `/cancel`.
- `POST/GET /api/admin/financial/attendances/:id/payments` e `GET /api/admin/financial/receivables/:id` para pagamentos e recebível.

Criação, edição, conclusão, cancelamento e pagamento exigem `idempotencyKey`. Reutilização com payload diferente retorna `409 IDEMPOTENCY_KEY_REUSED`. O backend recalcula preços pelo catálogo vigente, distribui descontos em centavos, grava snapshots e registra auditoria. O pagamento exige sessão `OPEN` de caixa na unidade; dinheiro recebe `deliveredCents` e devolve `changeCents`. Pagamentos digitais simulados permanecem com `simulationMode: true` e `confirmationSource: SIMULATED`; não representam confirmação de banco ou maquininha.

Atendimento `OPEN` pode ser editado ou cancelado; se estiver vinculado a agendamento e não houver recebível/pagamento, o cancelamento legítimo marca o atendimento como `CANCELED`. Atendimento `COMPLETED`, recebível ou qualquer pagamento protege o histórico (`409 FINANCIAL_HISTORY_PROTECTED`). `COMPLETED` gera somente o recebível, sem marcar pagamento. A gestão completa de caixa, estornos operacionais, produtos e estoque permanece fora desta etapa.

### Comissões

- commission_rules(id, professional_id, unit_id, item_type, basis, rate_bps, fixed_cents, valid_from, valid_to, version, approved_by).
- commission_entries(id, attendance_item_id, professional_id, rule_id, basis_cents, amount_cents, status, period_id, generated_at, paid_at, reversed_at, payment_id, payment_allocation_id, rule_snapshot_json).
- commission_periods(id, unit_id, starts_on, ends_on, frequency, status, closed_at).
- commission_payouts(id, period_id, professional_id, amount_cents, paid_at, payment_reference).

basis: NET_SERVICE, NET_PRODUCT ou FIXED_ITEM. `GROSS_SERVICE` não é aceito. A base é sempre após descontos e antes de taxas; status: GENERATED, PENDING, PAID ou REVERSED. Regra e base aplicadas são snapshots imutáveis.

### Caixa

- cash_registers(id, unit_id, name, active).
- cash_sessions(id, register_id, opened_by, opened_at, opening_balance_cents, status, closed_by, closed_at, counted_balance_cents, difference_cents).
- cash_movements(id, session_id, type, amount_cents, payment_id nullable, expense_payment_id nullable, reason, created_by).
- cash_reconciliations(id, session_id, expected_cents, counted_cents, difference_cents, notes, confirmed_by).

Tipos: OPENING, RECEIPT, SUPPLY, WITHDRAWAL, CASH_EXPENSE, REFUND, ADJUSTMENT e CLOSING. Caixa fechado rejeita novas operações, salvo fechamento idempotente. Suprimento/sangria não são receita/despesa automaticamente.

### Despesas

- expense_categories(id, name, kind, active).
- payables(id, unit_id, category_id, description, supplier_snapshot, amount_cents, due_on, competence_on, recurrence_rule, status, created_by).
- payable_installments(id, payable_id, sequence, due_on, amount_cents, status).
- expense_payments(id, installment_id, method, amount_cents, paid_at, cash_movement_id, provider_transaction_id, created_by).

Previsão/incorrência fica em payables; pagamento efetivo fica em expense_payments. Não registrar pagamento como nova despesa.

### Produtos e estoque

- inventory_balances(product_id, location_id, quantity_on_hand, reserved_quantity, minimum_quantity, version).
- inventory_movements(id, product_id, location_id, type, quantity, unit_cost_cents, attendance_item_id, reference_id, created_by).
- inventory_cost_layers(id, product_id, location_id, quantity_remaining, unit_cost_cents).
- stock_adjustments(id, location_id, reason, approved_by, created_at).

Tipos: PURCHASE, SALE, RETURN, ADJUSTMENT_IN, ADJUSTMENT_OUT, TRANSFER_IN, TRANSFER_OUT e WASTE. Venda concluída baixa estoque em transação; estoque negativo é rejeitado. O método aprovado é média ponderada, preservando o custo histórico em cada item vendido.

### Auditoria e outbox

- financial_audit_events(id, actor_id, actor_role, unit_id, action, entity_type, entity_id, before_hash, after_hash, reason, created_at).
- financial_outbox(id, aggregate_type, aggregate_id, event_type, payload_json, idempotency_key, status, attempts, next_attempt_at).
- financial_locks(entity_type, entity_id, version).

Auditoria é append-only. Payloads sensíveis devem ser minimizados e armazenar hashes/referências.

## 5. Relacionamentos e estados

- Agendamento pode originar no máximo um atendimento.
- Atendimento contém vários itens; cada item é serviço ou produto.
- Atendimento concluído pode gerar um recebível com pagamentos parciais/divididos.
- Produto vendido referencia item e baixa de estoque.
- Comissão referencia item e regra versionada.
- Caixa referencia recebimentos em dinheiro e despesas pagas em dinheiro.
- Unidade é obrigatória em todo fato financeiro; profissional é obrigatório quando atribuível.

Atendimento: OPEN -> COMPLETED ou CANCELED/NO_SHOW. Somente COMPLETED é elegível a receita operacional; comissão só é gerada para alocações de pagamentos CONFIRMED/SETTLED.

Pagamento externo: PENDING -> AUTHORIZED -> CONFIRMED -> SETTLED. Falha pode gerar FAILED ou UNKNOWN; UNKNOWN exige consulta/reconciliação. Estornos e chargebacks são compensatórios e auditados.

## 6. APIs preliminares e implementadas

Todas as rotas financeiras exigem sessão e autorização backend por perfil, profissional e unidade. Nenhuma resposta contém cartão ou segredo.

Atendimentos:

- GET /api/admin/financial/attendances?from=&to=&unit=&professional=&status=&page=
- POST /api/admin/financial/attendances
- GET /api/admin/financial/attendances/:id
- POST /api/admin/financial/attendances/:id/complete
- POST /api/admin/financial/attendances/:id/cancel

Pagamentos:

- POST /api/admin/financial/receivables/:id/payments
- GET /api/admin/financial/receivables/:id
- POST /api/admin/financial/payments/pix/charges
- POST /api/admin/financial/payments/:id/refund
- GET /api/admin/financial/payments/:id/reconciliation
- POST /api/webhooks/payments/:provider

Comissões, caixa, despesas, estoque e relatórios:

- GET/POST /api/admin/financial/commission-rules.
- GET /api/admin/financial/commissions, /summary e /periods.
- POST /api/admin/financial/commission-periods/:id/close e `/pay`.
- GET /api/admin/financial/commission-settlements e POST `/commission-settlements/:id/resolve`.
- GET/POST /api/admin/financial/cash-sessions e /cash-sessions/:id/movements.
- POST /api/admin/financial/cash-sessions/:id/close.
- GET/POST /api/admin/financial/payables e /payables/:id/payments.
- GET/POST /api/admin/financial/products e /inventory/movements.
- GET /api/admin/financial/dashboard, /reports/revenue, /reports/cash-flow, /reports/commissions e /reports/inventory.
- GET /api/admin/financial/reports/:report/export?format=pdf|xlsx.

Escritas repetíveis devem aceitar chave de idempotência.

## 7. Matriz de permissões

| Operação | Administrador | Barbeiro responsável | Outro barbeiro |
|---|---|---|---|
| Dashboard consolidado | Sim | Não | Não |
| Próprios ganhos | Sim | Sim | Não |
| Criar atendimento próprio | Sim | Sim | Conforme unidade |
| Registrar pagamento | Sim | Sim, se autorizado | Não |
| Aplicar desconto | Sim, limite global | Sim, limite próprio | Não |
| Estornar | Sim | Não | Não |
| Abrir/fechar caixa | Sim | Só se autorizado | Não |
| Despesa/estoque | Sim | Conforme unidade | Não |
| Regra de comissão | Sim | Não | Não |
| Fechar/pagar período | Sim | Não | Não |
| Exportar consolidado | Sim | Não | Não |

A unidade e a propriedade do registro são verificadas no backend. Nomes exibidos no frontend não são autorização.

## 8. Integração de pagamentos

Definir adaptadores independentes de fornecedor com createPixCharge, getTransaction, reconcile, refund, parseWebhook e health. O núcleo financeiro não conhece SDK ou formato do provedor.

Fluxo:

1. Criar intenção local PENDING.
2. Solicitar cobrança ao adaptador.
3. Persistir identificador externo, valor bruto, taxa conhecida e liquidação prevista.
4. Exibir QR Code como cobrança pendente.
5. Validar webhook autenticado e idempotente.
6. CONFIRMED somente com evento confiável do provedor.
7. SETTLED somente com confirmação de liquidação.
8. Reconciliar pendências e UNKNOWN.
9. Registrar taxas, valor líquido, estornos e chargebacks.

Modo simulado é padrão de desenvolvimento. Não processar cartões na aplicação. Não armazenar número completo, CVV, senha bancária ou credencial sensível. Não escolher fornecedor nesta etapa. Documentar por fornecedor credenciais, sandbox, assinatura, limites, taxas, liquidação, estorno parcial e chargeback.

Chamadas externas nunca participam diretamente da transação SQLite. Usar outbox, inbox/eventos idempotentes e reconciliação. Evento tardio não reabre atendimento nem caixa fechado sem ajuste auditado.

## 9. Indicadores e contabilidade

Separar regime de competência e caixa:

- serviços realizados: itens de serviço em atendimentos COMPLETED;
- receita de produtos: itens de produto vendidos;
- receita recebida: pagamentos CONFIRMED/SETTLED, conforme política;
- contas a receber: OPEN/PARTIALLY_PAID;
- despesas incorridas: payables reconhecidos por competência;
- despesas pagas: expense_payments efetivos;
- comissões geradas/pagas: entries por regra e payouts;
- taxas: fee_cents separadas do bruto;
- CMV: custo histórico baixado;
- resultado operacional: receitas de competência menos despesas, com comissão/taxa/CMV sem duplicidade;
- fluxo de caixa: entradas e saídas liquidadas;
- ticket médio: receita líquida/atendimentos concluídos;
- atendimentos realizados: somente COMPLETED.

Transferências, suprimentos e sangrias não são receitas/despesas automaticamente. Todo relatório informa regime, período, unidade e profissional.

## 10. Segurança, migração e testes

Segurança:

- centavos inteiros e arredondamento determinístico;
- constraints de valores, parcelas, estoque e unicidade;
- transações SQLite para atendimento, pagamento, caixa e estoque;
- BEGIN IMMEDIATE ou controle otimista em disputas;
- auditoria append-only;
- autorização backend por perfil/unidade;
- webhooks com assinatura e replay protection;
- credenciais segregadas por ambiente;
- UTC para timestamps, America/Sao_Paulo para competência;
- backup consistente e teste de restauração.

Migração:

1. Backup oficial SQLite, hash e integrity_check.
2. IDs persistentes para unidades, profissionais e serviços.
3. Versões de preço sem reescrever histórico.
4. Clientes normalizados somente com política aprovada.
5. Não converter agendamentos automaticamente em atendimentos concluídos.
6. Migrações idempotentes e não destrutivas.
7. Backfill somente de referências comprováveis.
8. Validar foreign keys, contagens, relatórios e segunda execução em cópia.
9. Executar em janela controlada com recuperação aprovada.
10. Manter lembretes dependentes apenas de appointments.

Testes:

- unitários para dinheiro, estados, descontos, comissão e conciliação;
- integração com DATABASE_PATH temporário antes dos imports;
- migração em cópia oficial SQLite e segunda execução;
- permissões por administrador, profissional próprio, outro profissional e unidade;
- concorrência de estoque/caixa/pagamento;
- webhooks válidos, inválidos, repetidos e fora de ordem;
- provedor simulado com timeout, UNKNOWN, estorno e chargeback;
- relatórios de caixa/competência sem dupla contagem;
- limpeza de temporários, WAL e SHM;
- nenhum teste usa data/barbearia.sqlite.

## 10.1 Operação de caixa, despesas e recebíveis — CODEX-033

O modelo existente de `cash_registers`, `cash_sessions`, `cash_movements` e `cash_reconciliations` é reutilizado. A migração adiciona referências de origem e chaves de idempotência às movimentações, permissões explícitas por unidade e campos de origem nos pagamentos de despesas e comissões. Não há sessão de caixa criada automaticamente.

Estados operacionais de caixa são `OPEN` e `CLOSED`. Uma unidade admite somente uma sessão aberta por vez. O saldo esperado é saldo inicial + recebimentos em dinheiro + suprimentos - sangrias - despesas/devoluções em dinheiro + ajustes autorizados. Fechamento com diferença exige justificativa e não reabre a sessão.

`payables` representa obrigação por competência; `payable_installments` representa vencimentos; `expense_payments` representa pagamento efetivo. A situação da obrigação deriva das parcelas abertas, parcialmente pagas, pagas ou canceladas. Recorrência usa chave única e não pode gerar a mesma obrigação duas vezes.

Estornos locais são registrados em `refunds`, limitados ao recebido ainda não estornado e vinculados ao pagamento original. Estorno em dinheiro exige caixa aberto e gera uma saída física compensatória; estorno digital não altera a gaveta. Nenhuma operação externa é executada.

## 11. Indicadores, riscos e decisões pendentes

Decisões que exigem aprovação:

1. Fornecedor e limites comerciais de Pix/terminais.
2. Taxas, parcelamento e antecipação.
3. Política de cliente duplicado/consentimento e retenção/LGPD.
4. Tratamento fiscal e exportação contábil.
5. Formatos PDF/XLSX e bibliotecas aprovadas.
6. Fonte definitiva de unidades, profissionais e serviços.

Regras consolidadas: comissão de serviços/produtos usa base líquida após desconto e antes de taxas; comissão fixa é por serviço ou unidade de produto; pagamento parcial é proporcional ao recebido; estorno antes do pagamento reverte, e estorno após pagamento cria acerto manual sem desconto automático futuro. O limite inicial do barbeiro é 10%, descontos são distribuídos deterministicamente em centavos, e caixa fechado bloqueia novos recebimentos sem descartar confirmações externas previamente iniciadas.

Riscos: preço em código sem histórico, cancelamento atual que remove agendamento, eventos externos duplicados/atrasados, concorrência SQLite, sessões em memória para múltiplas instâncias, exposição de dados pessoais e dupla contagem de taxas/comissões/CMV.

Plano incremental:

## CODEX-035J.1 - evidencia isolada

Pix, dinheiro com troco e fechamento de caixa foram executados na copia isolada, nunca no banco demonstrativo. Recebimentos exigem caixa aberto por unidade; fechamento com divergencia exige justificativa.

Cartoes de credito e debito seguem o mesmo modo simulado e nao exibem dinheiro entregue ou troco. Requisitos de renegociacao e limites comerciais persistentes somente podem ser considerados homologados quando houver operacao completa e evidencia de auditoria.

1. Catálogo persistente, IDs, clientes, preços versionados e auditoria.
2. Atendimentos agendados/avulsos e itens.
3. Recebíveis e pagamentos manuais.
4. Provedor simulado, webhooks e conciliação.
5. Comissões e caixa.
6. Despesas e estoque.
7. Dashboard, relatórios e exportação.
8. Provedores reais somente após aprovação, sandbox, recuperação e autorização explícita.

O financeiro não altera tokens, consentimento, estados históricos ou worker de lembretes. Falha de pagamento não cancela automaticamente agendamento nem cria mensagem WhatsApp.

## 10.2 Produtos e estoque — CODEX-034

`products` é o cadastro único. `product_price_versions` preserva preço de venda e custo por unidade e vigência. `inventory_locations` reutiliza as unidades existentes; `inventory_balances` mantém quantidade, reserva, mínimo e custo médio. `inventory_movements` é append-only e registra origem, operador, motivo e idempotência.

O custo médio ponderado é atualizado somente em entradas e transferências recebidas. Saídas preservam o custo médio vigente e registram o custo histórico no movimento e no item do atendimento. A venda concluída baixa estoque na mesma transação da conclusão; ausência de saldo causa rollback. Produtos com histórico podem ser inativados, mas não excluídos fisicamente.

Barbeiros consultam produtos ativos, preços e estoques de unidades autorizadas. Custos, margens, compras, ajustes e transferências são administrativos. Devolução financeira e retorno físico são fatos distintos; estorno não repõe estoque automaticamente.

## CODEX-035F — operação pela interface

O contrato de operação financeira inclui tabelas, seleção de registros e detalhes contextuais. A interface administrativa não depende de digitação de IDs técnicos para atendimentos, pagamentos, contas a pagar, produtos, períodos de comissão, acertos, caixas e categorias: os campos são substituídos por seletores alimentados pelo banco demonstrativo. O modal de detalhes é somente leitura e preserva os mesmos valores retornados pela API.

Esta seção 035F substitui a observação histórica da seção 035E sobre IDs técnicos temporários; aquela observação descrevia o estado anterior ao checkpoint e não representa mais o comportamento vigente.

Não foram introduzidas novas regras comerciais. Permanecem válidas as regras auditadas da 035E: pagamentos e WhatsApp simulados, estorno administrativo, limite de desconto profissional, idempotência, prevenção de estoque negativo e escopo por unidade/profissional.
## CODEX-035G — rastreabilidade dos blocos

- **Bloco A — Estrutura compartilhada:** shell financeiro, cabeçalho contextual, ação primária, KPIs, toolbar e tabela responsiva compartilhados.
- **Bloco B — Operações comerciais:** workspace de atendimentos/vendas, busca por cliente/registro, status e ação de detalhes; formulários persistentes existentes preservados.
- **Bloco C — Gestão financeira:** recebíveis, despesas, comissões e caixa receberam o mesmo padrão operacional, filtros e ações contextuais.
- **Bloco D — Estoque e compras:** workspace de produtos/estoque com quantidade, valor, status de estoque e operações de compra, ajuste, transferência e devolução preservadas.
- **Bloco E — Administração:** exportações, configurações, permissões e escopo administrativo permanecem protegidos pelas APIs existentes.
- **Bloco F — Validação final:** suíte completa, checks de sintaxe/SQLite, HTTP e navegador devem ser executados após cada entrega da 035G.

As métricas e tabelas são derivadas das respostas do banco demonstrativo; nenhum número comercial foi fixado no frontend.

## CODEX-035H — diagnóstico e estado efetivo

O estado anterior tinha nove botões financeiros, formulários permanentes, tabelas genéricas e soma de todos os atendimentos paginados. A divergência de R$ 698,00 foi reproduzida: três atendimentos `OPEN` eram somados aos seis concluídos. A correção usa resumo agregado e confirma R$ 508,00 em concluídos. Cliente e itens são retornados antes da paginação.

As regras comerciais não foram ampliadas: desconto profissional limitado a 10%, comissão sobre base líquida, recebimento parcial proporcional, caixa/pagamento/WhatsApp simulados, estorno administrativo e estoque protegido contra saldo negativo. O piloto oferece tabela comercial, filtros, paginação, modal e painel contextual sem exibir UUIDs.

## CODEX-035H.1 — correções de conformidade do frontend

O resumo executivo global é exclusivo da Visão geral; os demais módulos possuem somente indicadores, filtros e ações próprios. Relatórios e Configurações não reutilizam registros para formar indicadores.

Atendimento e venda exigem unidade específica e profissional autorizado. O modal permite múltiplos itens, edição/remoção, quantidade, preço de referência, subtotal, descontos percentual/monetário e total de prévia; a validação definitiva permanece no backend. Recebimentos preservam pagamentos parciais/divididos e mostram dinheiro entregue/troco apenas para `CASH`.
## CODEX-035I — consolidaÃ§Ã£o funcional

A interface administrativa conecta as operaÃ§Ãµes de escrita jÃ¡ existentes no backend por modais persistentes, com validaÃ§Ã£o HTTP, mensagens de erro, idempotÃªncia e recarga da tabela apÃ³s sucesso. Contas a pagar exibem parcelas abertas por texto legÃ­vel; o identificador permanece apenas no payload gerado pela interface.

As operaÃ§Ãµes mantÃªm o escopo administrativo e as regras do backend para unidade, caixa, permissÃµes, estoque, comissÃµes e estornos. Pagamentos e WhatsApp continuam simulados; integraÃ§Ãµes reais e regras comerciais nÃ£o definidas permanecem fora desta etapa.
## CODEX-035J — correções de homologação

Modal e painel lateral possuem fechamento centralizado, sem submissão acidental: X, Cancelar, Fechar e Escape apenas encerram a operação aberta. Reaberturas recriam os listeners por delegação ou substituição de `onsubmit`, evitando duplicidade.

Recebimentos Pix, dinheiro e cartões seguem simulados e só podem ser confirmados com caixa aberto na unidade. Dinheiro enviado ao backend inclui valor entregue e troco calculado; os demais métodos não exibem esses campos. Profissionais visualizam somente dashboard e módulos autorizados, com dados próprios e unidades vinculadas; despesas administrativas, relatórios administrativos e configurações permanecem restritos.
## CODEX-035J.2 — continuidade

Compras a prazo aceitam parcelas com valores e vencimentos individualizados, gerando obrigação, estoque, custo médio e auditoria atomically. Renegociação administrativa preserva parcelas pagas e registra justificativa e histórico. Permissões de compras por profissional/unidade e limites de desconto persistem no banco isolado e são verificados também pelo backend. Pagamentos e integrações permanecem simulados.
## CODEX-035J.2 — cenários residuais

O ciclo de comissões respeita a sequência geração → fechamento → pagamento → estorno → acerto manual. O estorno de uma comissão já paga não apaga nem altera o pagamento histórico; cria pendência administrativa que somente o administrador pode resolver, com justificativa e auditoria. O cenário exato de serviço de R$ 100,00 permanece não reproduzido porque o catálogo demonstrativo não possui serviço nesse valor e não foi criada regra fictícia.
## CODEX-036H.1 - validacao residual

O ciclo homologado de comissao e geracao, fechamento, pagamento, estorno eletronico e acerto administrativo. Para uma comissao de R$ 1,60, estorno de R$ 10,00 em transacao de R$ 40,00 gera ajuste de R$ 0,40; o complemento de R$ 30,00 gera R$ 1,20, totalizando R$ 1,60. O payout original nao e alterado.
## CODEX-036H.2 - expiracao de cobrancas

`EXPIRED` diferencia vencimento automatico de `CANCELED`. O estado do provedor e persistido, enquanto o pagamento mantem o contrato historico de estados e recebe `expired_at`; o recebivel nao e quitado e nenhuma comissao e gerada. A reserva de pagamentos `PENDING` e liberada. Confirmacao tardia autenticada pode concluir a cobranca somente dentro do saldo; conflito de saldo resulta em `UNKNOWN` e exige conciliacao, sem descarte silencioso.
