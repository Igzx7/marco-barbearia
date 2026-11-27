const { createHash, randomUUID } = require("node:crypto");
const database = require("./database");
const financial = require("./financial-service");
const cash = require("./cash-service");
const commissions = require("./commission-service");
const { distribute } = require("./money");
const { recordAudit } = require("./financial-audit");
const { SIMULATED_PROVIDER, getAdapter, signature } = require("./payment-adapters");

class PaymentError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code; } }
const now = () => new Date().toISOString();
const id = (prefix) => `${prefix}-${randomUUID()}`;
const fail = (status, message, code) => { throw new PaymentError(status, message, code); };
function sessionRequired(session) { if (!session?.professional) fail(401, "Sessão administrativa inválida ou expirada.", "AUTHENTICATION_REQUIRED"); }
function admin(session) { sessionRequired(session); if (session.professional !== "Administrador") fail(403, "Apenas o administrador pode executar esta operação.", "PAYMENT_ADMIN_REQUIRED"); }
function cents(value) { if (!Number.isSafeInteger(value) || value <= 0) fail(400, "Valor em centavos inválido.", "PAYMENT_AMOUNT_INVALID"); return value; }
function attendanceFor(attendanceId, session) {
  const row = database.prepare(`SELECT a.*,r.id AS receivable_id,r.amount_cents AS receivable_amount,r.status AS receivable_status,u.code AS unit,p.external_name AS professional FROM attendances a JOIN financial_units u ON u.id=a.unit_id JOIN professionals p ON p.id=a.professional_id LEFT JOIN receivables r ON r.attendance_id=a.id WHERE a.id=?`).get(attendanceId);
  if (!row) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
  if (session.professional !== "Administrador" && (row.professional !== session.professional || !require("../scripts/booking-config").units.some((u) => u.id === row.unit && u.professionals.includes(session.professional)))) fail(403, "Acesso financeiro negado.", "FINANCIAL_ACCESS_DENIED");
  if (!row.receivable_id) fail(409, "O atendimento ainda não possui recebível.", "RECEIVABLE_NOT_READY");
  return row;
}
function balance(receivableId) { return database.prepare(`SELECT r.amount_cents-COALESCE((SELECT SUM(p.amount_cents-COALESCE((SELECT SUM(rf.amount_cents) FROM refunds rf WHERE rf.payment_id=p.id AND rf.status='COMPLETED'),0)) FROM payments p WHERE p.receivable_id=r.id AND p.status IN ('CONFIRMED','SETTLED','PARTIALLY_REFUNDED')),0)-COALESCE((SELECT SUM(amount_cents) FROM payments WHERE receivable_id=r.id AND status IN ('PENDING','AUTHORIZED')),0) AS value FROM receivables r WHERE r.id=?`).get(receivableId).value; }
function cashIsOpen(unit) { return database.prepare(`SELECT cs.id FROM cash_sessions cs JOIN cash_registers cr ON cr.id=cs.register_id JOIN financial_units u ON u.id=cr.unit_id WHERE u.code=? AND cs.status='OPEN' ORDER BY cs.opened_at DESC LIMIT 1`).get(unit); }
function ensureConfig(session) { database.prepare(`INSERT OR IGNORE INTO payment_provider_configs (provider_key,mode,enabled,settings_json,updated_by,updated_at) VALUES (?,?,?,?,?,?)`).run(SIMULATED_PROVIDER, "SIMULATED", 1, JSON.stringify({ feeBps: 0, settlementDays: 0 }), session.professional, now()); return database.prepare("SELECT provider_key AS provider,mode,enabled,settings_json AS settings,updated_by AS updatedBy,updated_at AS updatedAt FROM payment_provider_configs WHERE provider_key=?").get(SIMULATED_PROVIDER); }
function config(session) { admin(session); const row = ensureConfig(session); return { ...row, settings: JSON.parse(row.settings) }; }
function updateConfig(body, session) { admin(session); const settings = { feeBps: Number(body.feeBps || 0), settlementDays: Number(body.settlementDays || 0) }; if (!Number.isInteger(settings.feeBps) || settings.feeBps < 0 || settings.feeBps > 10000 || !Number.isInteger(settings.settlementDays) || settings.settlementDays < 0 || settings.settlementDays > 90) fail(400, "Taxas ou prazo simulados inválidos.", "PAYMENT_CONFIG_INVALID"); database.prepare("INSERT INTO payment_provider_configs (provider_key,mode,enabled,settings_json,updated_by,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(provider_key) DO UPDATE SET enabled=excluded.enabled,settings_json=excluded.settings_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at").run(SIMULATED_PROVIDER, "SIMULATED", body.enabled === false ? 0 : 1, JSON.stringify(settings), session.professional, now()); recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "PAYMENT_PROVIDER_CONFIGURED", entityType: "PAYMENT_PROVIDER", entityId: SIMULATED_PROVIDER, reason: "Configuração simulada" }); return config(session); }
function health(session) { admin(session); return { provider: SIMULATED_PROVIDER, mode: "SIMULATED", enabled: Boolean(ensureConfig(session).enabled), ...getAdapter().health() }; }
function createCharge(body, session) {
  sessionRequired(session); const attendance = attendanceFor(body.attendanceId, session); if (body.currency && body.currency !== "BRL") fail(400, "A moeda simulada deve ser BRL.", "PAYMENT_CURRENCY_INVALID"); if (body.unit && body.unit !== attendance.unit) fail(409, "A unidade da cobrança não corresponde ao atendimento.", "PAYMENT_UNIT_MISMATCH"); const method = body.method; if (!["PIX", "CREDIT_CARD", "DEBIT_CARD"].includes(method)) fail(400, "Método eletrônico inválido.", "PAYMENT_METHOD_INVALID"); const amount = cents(body.amountCents); if (amount > balance(attendance.receivable_id)) fail(409, "A cobrança supera o saldo devido.", "PAYMENT_EXCEEDS_BALANCE"); if (!cashIsOpen(attendance.unit)) fail(409, "Abra o caixa da unidade antes de iniciar uma cobrança.", "CASH_CLOSED"); const existingPayment = body.idempotencyKey ? database.prepare("SELECT id FROM payments WHERE idempotency_key=?").get(body.idempotencyKey) : null; if (existingPayment) { const existing = database.prepare("SELECT id FROM provider_transactions WHERE payment_id=? AND operation='CHARGE'").get(existingPayment.id); if (existing) return { transaction: getTransaction(existing.id, session), idempotentReplay: true }; } const adapter = getAdapter(); const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString(); const result = financial.addPayment(body.attendanceId, { idempotencyKey: body.idempotencyKey, method, amountCents: amount, status: "PENDING", confirmationMode: "SIMULATED", manualReason: "Cobrança eletrônica simulada" }, session); const existing = database.prepare("SELECT id FROM provider_transactions WHERE payment_id=? AND operation='CHARGE'").get(result.payment.id); if (existing) return { transaction: getTransaction(existing.id, session), idempotentReplay: true }; const charge = method === "PIX" ? adapter.createPixCharge({ amountCents: amount, expiresAt }) : adapter.createCardPayment({ method, amountCents: amount }); const settings = JSON.parse(ensureConfig(session).settings); const fee = Math.round(amount * settings.feeBps / 10000); const txId = id("provider-transaction"); database.prepare("INSERT INTO provider_transactions (id,payment_id,provider_key,external_id,operation,status,amount_cents,fee_cents,net_cents,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(txId, result.payment.id, SIMULATED_PROVIDER, charge.externalId, "CHARGE", "PENDING", amount, fee, amount - fee, now()); recordAudit(database, { actorId: session.professional, actorRole: session.professional === "Administrador" ? "ADMIN" : "BARBER", unitId: attendance.unit_id, action: "SIMULATED_CHARGE_CREATED", entityType: "PROVIDER_TRANSACTION", entityId: txId, reason: "Fornecedor demonstrativo" }); return { transaction: { id: txId, provider: SIMULATED_PROVIDER, externalId: charge.externalId, paymentId: result.payment.id, method, amountCents: amount, feeCents: fee, netCents: amount - fee, status: "PENDING", simulationMode: true, ...(charge.qrCode ? { qrCode: charge.qrCode, expiresAt } : {}), terminalId: charge.terminalId || null } };
}
function getTransaction(transactionId, session) { sessionRequired(session); const tx = database.prepare(`SELECT pt.id,pt.payment_id AS paymentId,pt.provider_key AS provider,pt.external_id AS externalId,pt.operation,pt.status,pt.amount_cents AS amountCents,pt.fee_cents AS feeCents,pt.net_cents AS netCents,pt.authorized_at AS authorizedAt,pt.confirmed_at AS confirmedAt,pt.settled_at AS settledAt,a.id AS attendanceId,a.unit_id AS unitId,a.professional_id AS professionalId,p.external_name AS professional,u.code AS unit FROM provider_transactions pt JOIN payments pay ON pay.id=pt.payment_id JOIN receivables r ON r.id=pay.receivable_id JOIN attendances a ON a.id=r.attendance_id JOIN professionals p ON p.id=a.professional_id JOIN financial_units u ON u.id=a.unit_id WHERE pt.id=?`).get(transactionId); if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND"); if (session.professional !== "Administrador" && tx.professional !== session.professional) fail(403, "Acesso à transação negado.", "FINANCIAL_ACCESS_DENIED"); return { ...tx, simulationMode: true }; }
function allocateAndConfirm(tx, status, actor) { const payment = database.prepare("SELECT p.*,r.amount_cents AS receivable_amount,r.id AS receivable_id,r.unit_id,a.id AS attendance_id FROM payments p JOIN receivables r ON r.id=p.receivable_id JOIN attendances a ON a.id=r.attendance_id WHERE p.id=?").get(tx.payment_id); if (!payment) fail(404, "Pagamento não encontrado.", "PAYMENT_NOT_FOUND"); if (!["PENDING", "AUTHORIZED", "UNKNOWN"].includes(tx.status) && ["CONFIRMED", "AUTHORIZED"].includes(status)) fail(409, "Transição de pagamento inválida.", "PAYMENT_STATE_INVALID"); if (status === "AUTHORIZED") database.prepare("UPDATE provider_transactions SET status='AUTHORIZED',authorized_at=? WHERE id=?").run(now(), tx.id); if (status === "CONFIRMED") { database.prepare("UPDATE provider_transactions SET status='CONFIRMED',confirmed_at=? WHERE id=?").run(now(), tx.id); database.prepare("UPDATE payments SET status='CONFIRMED',received_at=? WHERE id=?").run(now(), payment.id); const items = database.prepare("SELECT id,net_cents FROM attendance_items WHERE attendance_id=? ORDER BY rowid").all(payment.attendance_id); if (!database.prepare("SELECT 1 FROM payment_allocations WHERE payment_id=?").get(payment.id)) for (const [index, value] of distribute(payment.amount_cents, items.map((item) => item.net_cents)).entries()) database.prepare("INSERT INTO payment_allocations (id,payment_id,attendance_item_id,amount_cents) VALUES (?,?,?,?)").run(id("allocation"), payment.id, items[index].id, value); const received = database.prepare("SELECT COALESCE(SUM(p.amount_cents-COALESCE((SELECT SUM(amount_cents) FROM refunds WHERE payment_id=p.id AND status='COMPLETED'),0)),0) AS value FROM payments p WHERE p.receivable_id=? AND p.status IN ('CONFIRMED','SETTLED','PARTIALLY_REFUNDED')").get(payment.receivable_id).value; database.prepare("UPDATE receivables SET status=? WHERE id=?").run(received >= payment.receivable_amount ? "PAID" : "PARTIALLY_PAID", payment.receivable_id); commissions.generateForPayment(payment.id, actor); recordAudit(database, { actorId: actor, actorRole: actor === "Administrador" ? "ADMIN" : "BARBER", unitId: payment.unit_id, action: "SIMULATED_PAYMENT_CONFIRMED", entityType: "PAYMENT", entityId: payment.id, reason: "Evento simulado autenticado" }); } if (["FAILED", "CANCELED", "UNKNOWN"].includes(status)) { database.prepare("UPDATE provider_transactions SET status=? WHERE id=?").run(status, tx.id); database.prepare("UPDATE payments SET status=? WHERE id=?").run(status, payment.id); } return getTransaction(tx.id, { professional: "Administrador" }); }
function simulate(transactionId, body, session) { admin(session); const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=?").get(transactionId); if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND"); const status = body.status || "CONFIRMED"; if (!["CONFIRMED", "FAILED", "CANCELED", "UNKNOWN", "AUTHORIZED"].includes(status)) fail(400, "Estado simulado inválido.", "PAYMENT_STATE_INVALID"); return database.transaction(() => { const eventId = body.eventId || `sim-event-${randomUUID()}`; const payload = { provider: SIMULATED_PROVIDER, externalId: tx.external_id, transactionId, eventId, status, amountCents: tx.amount_cents }; const inserted = database.prepare("INSERT OR IGNORE INTO payment_events (id,provider_transaction_id,provider_event_id,event_type,occurred_at,payload_hash,processed_at) VALUES (?,?,?,?,?,?,?)").run(id("payment-event"), transactionId, eventId, `TRANSACTION_${status}`, now(), createHash("sha256").update(JSON.stringify(payload)).digest("hex"), now()); if (!inserted.changes) return { ...getTransaction(transactionId, session), idempotentReplay: true }; return allocateAndConfirm(tx, status, session.professional); })(); }
function webhook(body, providedSignature, session) { admin(session); if (providedSignature !== signature(body)) fail(401, "Assinatura do webhook inválida.", "WEBHOOK_SIGNATURE_INVALID"); if (!body.eventId || !body.externalId) fail(400, "Evento externo incompleto.", "WEBHOOK_EVENT_INVALID"); const tx = database.prepare("SELECT * FROM provider_transactions WHERE external_id=? AND provider_key=?").get(body.externalId, SIMULATED_PROVIDER); if (!tx) fail(404, "Transação externa não encontrada.", "TRANSACTION_NOT_FOUND"); if (body.currency && body.currency !== "BRL") fail(400, "A moeda do evento deve ser BRL.", "PAYMENT_CURRENCY_INVALID"); if (body.amountCents !== undefined && body.amountCents !== tx.amount_cents) fail(409, "O valor do evento diverge da transação.", "PAYMENT_AMOUNT_MISMATCH"); if (body.eventType === "CHARGEBACK") { const event = database.prepare("SELECT id FROM payment_events WHERE provider_transaction_id=? AND provider_event_id=?").get(tx.id, body.eventId); if (event) return { idempotentReplay: true, chargeback: database.prepare("SELECT * FROM payment_chargebacks WHERE provider_transaction_id=? ORDER BY requested_at DESC LIMIT 1").get(tx.id) }; const result = createChargeback(tx.id, { amountCents: body.amountCents || tx.amount_cents, reason: body.reason || "Contestação simulada recebida" }, session); database.prepare("INSERT INTO payment_events (id,provider_transaction_id,provider_event_id,event_type,occurred_at,payload_hash,processed_at) VALUES (?,?,?,?,?,?,?)").run(id("payment-event"), tx.id, body.eventId, "CHARGEBACK", body.occurredAt || now(), createHash("sha256").update(JSON.stringify(body)).digest("hex"), now()); return result; } return simulate(tx.id, { ...body, eventId: body.eventId }, session); }
function listTransactions(filters, session) { sessionRequired(session); const clauses = ["1=1"]; const values = []; if (session.professional !== "Administrador") { clauses.push("p.external_name=?"); values.push(session.professional); } if (filters.status) { clauses.push("pt.status=?"); values.push(filters.status); } const rows = database.prepare(`SELECT pt.id,pt.external_id AS externalId,pt.operation,pt.status,pt.amount_cents AS amountCents,pt.fee_cents AS feeCents,pt.net_cents AS netCents,pt.created_at AS createdAt,pay.method,pay.id AS paymentId,u.code AS unit,p.external_name AS professional FROM provider_transactions pt JOIN payments pay ON pay.id=pt.payment_id JOIN receivables r ON r.id=pay.receivable_id JOIN attendances a ON a.id=r.attendance_id JOIN professionals p ON p.id=a.professional_id JOIN financial_units u ON u.id=a.unit_id WHERE ${clauses.join(" AND ")} ORDER BY pt.rowid DESC`).all(...values); const sum = (field, predicate = () => true) => rows.filter(predicate).reduce((total, row) => total + Number(row[field] || 0), 0); return { transactions: rows, summary: { confirmedCents: sum("amountCents", (r) => ["CONFIRMED", "SETTLED"].includes(r.status)), settledCents: sum("amountCents", (r) => r.status === "SETTLED"), netPendingCents: sum("netCents", (r) => ["PENDING", "AUTHORIZED", "UNKNOWN"].includes(r.status)), feesCents: sum("feeCents"), unknownCount: rows.filter((r) => r.status === "UNKNOWN").length, refundCount: rows.filter((r) => r.operation === "REFUND").length, chargebackCount: database.prepare("SELECT COUNT(*) AS value FROM payment_chargebacks").get().value }, simulated: true }; }
function reconcile(transactionId, body, session) { admin(session); const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=?").get(transactionId); if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND"); const difference = Number(body.differenceCents || 0); if (!Number.isInteger(difference)) fail(400, "Divergência inválida.", "RECONCILIATION_INVALID"); const target = body.resultStatus || (difference === 0 ? "SETTLED" : tx.status); if (!["SETTLED", "CONFIRMED", "FAILED", "UNKNOWN"].includes(target)) fail(400, "Resultado de conciliação inválido.", "RECONCILIATION_STATE_INVALID"); const recordId = id("reconciliation"); database.transaction(() => { if (target !== tx.status) database.prepare("UPDATE provider_transactions SET status=?,settled_at=? WHERE id=?").run(target, target === "SETTLED" ? now() : null, transactionId); database.prepare("INSERT INTO payment_reconciliation_records (id,provider_transaction_id,status,difference_cents,notes,resolved_by,resolved_at,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(provider_transaction_id) DO UPDATE SET status=excluded.status,difference_cents=excluded.difference_cents,notes=excluded.notes,resolved_by=excluded.resolved_by,resolved_at=excluded.resolved_at").run(recordId, transactionId, difference === 0 ? "RECONCILED" : "DIVERGENCE", difference, body.notes || null, difference === 0 ? session.professional : null, difference === 0 ? now() : null, now()); recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: difference === 0 ? "PAYMENT_RECONCILED" : "PAYMENT_DIVERGENCE_RECORDED", entityType: "PROVIDER_TRANSACTION", entityId: transactionId, reason: body.notes || "Conciliação simulada" }); })(); return getTransaction(transactionId, session); }
function reconcileRecovered(transactionId, body, session) { admin(session); const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=?").get(transactionId); if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND"); const difference = Number(body.differenceCents || 0); const target = body.resultStatus || (difference === 0 ? "SETTLED" : tx.status); if (target === "CONFIRMED" && tx.status === "UNKNOWN") { allocateAndConfirm(tx, "CONFIRMED", session.professional); } return reconcile(transactionId, { ...body, resultStatus: target }, session); }

// Versão única e correta: considera apenas refunds COMPLETED e operações de estorno PENDING/UNKNOWN,
// evitando contar o mesmo estorno duas vezes (refunds COMPLETED + payment_refund_operations CONFIRMED).
function createRefund(transactionId, body, session) { admin(session); const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=? AND operation='CHARGE'").get(transactionId); if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND"); const amount = cents(body.amountCents); const completed = database.prepare("SELECT COALESCE(SUM(amount_cents),0) AS value FROM refunds WHERE payment_id=? AND status='COMPLETED'").get(tx.payment_id).value; const pending = database.prepare("SELECT COALESCE(SUM(amount_cents),0) AS value FROM payment_refund_operations WHERE payment_id=? AND status IN ('PENDING','UNKNOWN')").get(tx.payment_id).value; if (amount > tx.amount_cents - completed - pending) fail(409, "Estorno supera o valor disponível.", "REFUND_EXCEEDS_BALANCE"); if (!body.reason?.trim()) fail(400, "Justificativa obrigatória.", "REFUND_REASON_REQUIRED"); const refundId = id("payment-refund"); const ext = getAdapter().refund({ amountCents: amount }); const refundTransactionId = id("provider-refund"); database.transaction(() => { database.prepare("INSERT INTO provider_transactions (id,payment_id,provider_key,external_id,operation,status,amount_cents,fee_cents,net_cents,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(refundTransactionId, tx.payment_id, SIMULATED_PROVIDER, ext.externalId, "REFUND", "PENDING", amount, 0, amount, now()); database.prepare("INSERT INTO payment_refund_operations (id,payment_id,provider_transaction_id,amount_cents,status,reason,requested_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(refundId, tx.payment_id, refundTransactionId, amount, "PENDING", body.reason.trim(), session.professional, now(), now()); recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "SIMULATED_REFUND_CREATED", entityType: "REFUND", entityId: refundId, reason: body.reason.trim() }); })(); return { refund: { id: refundId, amountCents: amount, status: "PENDING", externalId: ext.externalId }, simulated: true }; }
function createChargeback(transactionId, body, session) { admin(session); const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=? AND operation='CHARGE'").get(transactionId); if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND"); if (!body.reason?.trim()) fail(400, "Motivo da contestação obrigatório.", "CHARGEBACK_REASON_REQUIRED"); const amount = cents(body.amountCents || tx.amount_cents); if (amount > tx.amount_cents) fail(409, "Contestação supera o valor da transação.", "CHARGEBACK_EXCEEDS_BALANCE"); const existing = database.prepare("SELECT id,status FROM payment_chargebacks WHERE provider_transaction_id=? AND status NOT IN ('RESOLVED_FAVOR_BARBER')").get(transactionId); if (existing) return { chargeback: { id: existing.id, status: existing.status }, idempotentReplay: true }; const chargebackId = id("chargeback"); database.prepare("INSERT INTO payment_chargebacks (id,payment_id,provider_transaction_id,amount_cents,status,reason,requested_at) VALUES (?,?,?,?,?,?,?)").run(chargebackId, tx.payment_id, transactionId, amount, "PENDING", body.reason.trim(), now()); recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "CHARGEBACK_OPENED", entityType: "CHARGEBACK", entityId: chargebackId, reason: body.reason.trim() }); return { chargeback: { id: chargebackId, amountCents: amount, status: "PENDING", reason: body.reason.trim() } }; }

function simulateRefundWithCommission(refundId, body, session) {
  admin(session);
  const op = database.prepare("SELECT * FROM payment_refund_operations WHERE id=?").get(refundId);
  if (!op) fail(404, "Solicitação de estorno não encontrada.", "REFUND_NOT_FOUND");
  const status = body.status || "CONFIRMED";
  if (!["CONFIRMED", "DECLINED", "UNKNOWN"].includes(status)) fail(400, "Estado de estorno inválido.", "REFUND_STATE_INVALID");
  if (op.status === status) return { refund: { id: refundId, status }, idempotentReplay: true };
  if (["CONFIRMED", "DECLINED"].includes(op.status)) fail(409, "Estorno já possui resultado final.", "REFUND_STATE_FINAL");
  if (status === "CONFIRMED") {
    cash.refundPayment(op.payment_id, { amountCents: op.amount_cents, reason: op.reason, idempotencyKey: `sim-refund-${refundId}` }, session);
    commissions.createReversalAdjustmentsForPayment(op.payment_id, op.amount_cents, "ELECTRONIC_REFUND", refundId, op.reason, session);
  }
  database.transaction(() => {
    database.prepare("UPDATE payment_refund_operations SET status=?,updated_at=? WHERE id=?").run(status, now(), refundId);
    database.prepare("UPDATE provider_transactions SET status=?,confirmed_at=CASE WHEN ?='CONFIRMED' THEN ? ELSE confirmed_at END WHERE id=?").run(status, status, now(), op.provider_transaction_id);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: status === "CONFIRMED" ? "SIMULATED_REFUND_CONFIRMED" : "SIMULATED_REFUND_RESULT", entityType: "REFUND", entityId: refundId, reason: op.reason });
  })();
  return { refund: { id: refundId, amountCents: op.amount_cents, status }, idempotentReplay: false };
}

function resolveChargebackWithCommission(chargebackId, body, session) {
  admin(session);
  const row = database.prepare("SELECT * FROM payment_chargebacks WHERE id=?").get(chargebackId);
  if (!row) fail(404, "Contestação não encontrada.", "CHARGEBACK_NOT_FOUND");
  if (["LOSS_CONFIRMED", "RESOLVED_FAVOR_BARBER"].includes(row.status)) return { chargeback: { id: row.id, status: row.status }, idempotentReplay: true };
  if (!body.resolution || !["LOSS_CONFIRMED", "RESOLVED_FAVOR_BARBER"].includes(body.resolution)) fail(400, "Resolução de contestação inválida.", "CHARGEBACK_RESOLUTION_INVALID");
  if (!body.notes?.trim()) fail(400, "Justificativa obrigatória.", "CHARGEBACK_NOTES_REQUIRED");
  database.transaction(() => {
    database.prepare("UPDATE payment_chargebacks SET status=?,resolved_at=?,resolved_by=?,resolution=?,notes=? WHERE id=?").run(body.resolution === "LOSS_CONFIRMED" ? "LOSS_CONFIRMED" : "RESOLVED_FAVOR_BARBER", now(), session.professional, body.resolution, body.notes.trim(), chargebackId);
    if (body.resolution === "LOSS_CONFIRMED") {
      database.prepare("UPDATE provider_transactions SET status='CHARGEBACK' WHERE id=?").run(row.provider_transaction_id);
      database.prepare("UPDATE payments SET status='CHARGEBACK' WHERE id=?").run(row.payment_id);
      const entries = database.prepare("SELECT id,status FROM commission_entries WHERE payment_id=? AND status IN ('GENERATED','PENDING','PAID')").all(row.payment_id);
      for (const entry of entries) {
        if (entry.status === "PAID") commissions.createReversalAdjustmentsForPayment(row.payment_id, row.amount_cents, "CHARGEBACK", chargebackId, "Chargeback confirmado", session);
        else database.prepare("UPDATE commission_entries SET status='REVERSED',reversed_at=? WHERE id=?").run(now(), entry.id);
      }
    }
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "CHARGEBACK_RESOLVED", entityType: "CHARGEBACK", entityId: chargebackId, reason: body.notes.trim() });
  })();
  return { chargeback: database.prepare("SELECT id,amount_cents AS amountCents,status,reason,resolution,notes,resolved_at AS resolvedAt FROM payment_chargebacks WHERE id=?").get(chargebackId) };
}

function expireDueCharges() {
  const due = database.prepare("SELECT pt.id, pt.payment_id AS paymentId FROM provider_transactions pt WHERE pt.operation='CHARGE' AND pt.status='PENDING' AND pt.expires_at IS NOT NULL AND pt.expires_at <= ?").all(now());
  if (!due.length) return 0;
  return database.transaction(() => {
    for (const row of due) {
      database.prepare("UPDATE provider_transactions SET status='EXPIRED' WHERE id=? AND status='PENDING'").run(row.id);
      database.prepare("UPDATE payments SET status='CANCELED', expired_at=? WHERE id=? AND status='PENDING'").run(now(), row.paymentId);
      recordAudit(database, { actorId: "SYSTEM", actorRole: "SYSTEM", action: "SIMULATED_PAYMENT_EXPIRED", entityType: "PAYMENT", entityId: row.paymentId, reason: "Cobrança Pix vencida" });
    }
    return due.length;
  })();
}

function createChargeWithExpiration(body, session) {
  expireDueCharges();
  const result = createCharge(body, session);
  if (result.transaction?.expiresAt) database.prepare("UPDATE provider_transactions SET expires_at=? WHERE id=?").run(result.transaction.expiresAt, result.transaction.id);
  return result;
}

function getTransactionWithExpiration(transactionId, session) {
  expireDueCharges();
  return getTransaction(transactionId, session);
}

function listTransactionsWithExpiration(filters, session) {
  expireDueCharges();
  return listTransactions(filters, session);
}

function confirmExpired(transactionId, eventId, session) {
  admin(session);
  const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=? AND operation='CHARGE'").get(transactionId);
  if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND");
  if (tx.status !== "EXPIRED") fail(409, "A cobrança não está expirada.", "PAYMENT_STATE_INVALID");
  const payment = database.prepare("SELECT p.*, r.amount_cents AS receivable_amount, r.id AS receivable_id, r.unit_id, a.id AS attendance_id FROM payments p JOIN receivables r ON r.id=p.receivable_id JOIN attendances a ON a.id=r.attendance_id WHERE p.id=?").get(tx.payment_id);
  const existing = database.prepare("SELECT id FROM payment_events WHERE provider_transaction_id=? AND provider_event_id=?").get(tx.id, eventId);
  if (existing) return { ...getTransaction(tx.id, session), idempotentReplay: true };
  return database.transaction(() => {
    database.prepare("INSERT INTO payment_events (id,provider_transaction_id,provider_event_id,event_type,occurred_at,payload_hash,processed_at) VALUES (?,?,?,?,?,?,?)").run(id("payment-event"), tx.id, eventId, "TRANSACTION_CONFIRMED", now(), createHash("sha256").update(JSON.stringify({ transactionId, eventId, status: "CONFIRMED", amountCents: tx.amount_cents })).digest("hex"), now());
    const received = database.prepare("SELECT COALESCE(SUM(amount_cents-COALESCE((SELECT SUM(amount_cents) FROM refunds WHERE payment_id=payments.id AND status='COMPLETED'),0)),0) AS value FROM payments WHERE receivable_id=? AND status IN ('CONFIRMED','SETTLED','PARTIALLY_REFUNDED')").get(payment.receivable_id).value;
    if (received + tx.amount_cents > payment.receivable_amount) {
      database.prepare("UPDATE provider_transactions SET status='UNKNOWN' WHERE id=?").run(tx.id);
      database.prepare("UPDATE payments SET status='UNKNOWN', expired_at=NULL WHERE id=?").run(payment.id);
      recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "LATE_PAYMENT_REQUIRES_RECONCILIATION", entityType: "PAYMENT", entityId: payment.id, reason: "Confirmação tardia excede saldo já recebido" });
      return { ...getTransaction(tx.id, session), lateConfirmation: "REQUIRES_RECONCILIATION" };
    }
    database.prepare("UPDATE provider_transactions SET status='CONFIRMED',confirmed_at=? WHERE id=?").run(now(), tx.id);
    database.prepare("UPDATE payments SET status='CONFIRMED',received_at=?,expired_at=NULL WHERE id=?").run(now(), payment.id);
    const items = database.prepare("SELECT id,net_cents FROM attendance_items WHERE attendance_id=? ORDER BY rowid").all(payment.attendance_id);
    for (const [index, amount] of distribute(payment.amount_cents, items.map((item) => item.net_cents)).entries()) database.prepare("INSERT INTO payment_allocations (id,payment_id,attendance_item_id,amount_cents) VALUES (?,?,?,?)").run(id("allocation"), payment.id, items[index].id, amount);
    database.prepare("UPDATE receivables SET status=? WHERE id=?").run(received + tx.amount_cents >= payment.receivable_amount ? "PAID" : "PARTIALLY_PAID", payment.receivable_id);
    commissions.generateForPayment(payment.id, session.professional);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "LATE_PAYMENT_CONFIRMED", entityType: "PAYMENT", entityId: payment.id, reason: "Confirmação tardia autenticada" });
    return getTransaction(tx.id, session);
  })();
}

function simulateWithExpiration(transactionId, body, session) {
  expireDueCharges();
  if (body.status === "CONFIRMED") {
    const tx = database.prepare("SELECT status FROM provider_transactions WHERE id=?").get(transactionId);
    if (tx?.status === "EXPIRED") return confirmExpired(transactionId, body.eventId || `sim-event-${randomUUID()}`, session);
  }
  if (body.status !== "EXPIRED") return simulate(transactionId, body, session);
  admin(session);
  const tx = database.prepare("SELECT * FROM provider_transactions WHERE id=? AND operation='CHARGE'").get(transactionId);
  if (!tx) fail(404, "Transação não encontrada.", "TRANSACTION_NOT_FOUND");
  const eventId = body.eventId || `sim-event-${randomUUID()}`;
  const existing = database.prepare("SELECT id FROM payment_events WHERE provider_transaction_id=? AND provider_event_id=?").get(tx.id, eventId);
  if (existing) return { ...getTransaction(tx.id, session), idempotentReplay: true };
  return database.transaction(() => {
    database.prepare("INSERT INTO payment_events (id,provider_transaction_id,provider_event_id,event_type,occurred_at,payload_hash,processed_at) VALUES (?,?,?,?,?,?,?)").run(id("payment-event"), tx.id, eventId, "TRANSACTION_EXPIRED", now(), createHash("sha256").update(JSON.stringify({ transactionId, eventId, status: "EXPIRED", amountCents: tx.amount_cents })).digest("hex"), now());
    database.prepare("UPDATE provider_transactions SET status='EXPIRED' WHERE id=? AND status='PENDING'").run(tx.id);
    database.prepare("UPDATE payments SET status='CANCELED',expired_at=? WHERE id=? AND status='PENDING'").run(now(), tx.payment_id);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "SIMULATED_PAYMENT_EXPIRED", entityType: "PAYMENT", entityId: tx.payment_id, reason: "Cobrança Pix expirada pelo adaptador simulado" });
    return getTransaction(tx.id, session);
  })();
}

module.exports = { PaymentError, config, updateConfig, health, createCharge: createChargeWithExpiration, getTransaction: getTransactionWithExpiration, listTransactions: listTransactionsWithExpiration, simulate: simulateWithExpiration, webhook, reconcile, reconcileRecovered, createRefund, simulateRefund: simulateRefundWithCommission, createChargeback, resolveChargeback: resolveChargebackWithCommission, signature, SIMULATED_PROVIDER };