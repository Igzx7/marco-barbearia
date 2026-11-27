const { createHash, randomUUID } = require("node:crypto");
const database = require("./database");
const bookingConfig = require("../scripts/booking-config");
const { assertCents, commissionForItem } = require("./money");
const { recordAudit } = require("./financial-audit");

class CommissionError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const units = new Map(bookingConfig.units.map((unit) => [unit.id, unit]));
const professionals = new Set(bookingConfig.units.flatMap((unit) => unit.professionals));
const id = (prefix) => `${prefix}-${randomUUID()}`;
const now = () => new Date().toISOString();
const fail = (status, message, code) => { throw new CommissionError(status, message, code); };
const stable = (prefix, value) => `${prefix}-${value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

function assertAdmin(session) {
  if (!session || session.professional !== "Administrador") fail(403, "Apenas o administrador pode executar esta operação.", "COMMISSION_ADMIN_REQUIRED");
}

function assertSession(session) {
  if (!session || typeof session.professional !== "string") fail(401, "Sessão administrativa inválida ou expirada.", "AUTHENTICATION_REQUIRED");
}

function assertProfessionalUnit(professional, unit) {
  if (!professionals.has(professional) || !units.has(unit) || !units.get(unit).professionals.includes(professional)) fail(400, "Profissional ou unidade inválidos.", "PROFESSIONAL_UNIT_INVALID");
}

function assertProfessional(professional) {
  if (!professionals.has(professional)) fail(400, "Profissional inválido.", "PROFESSIONAL_INVALID");
}

function assertReadAccess(session, professional, unit) {
  assertSession(session);
  assertProfessionalUnit(professional, unit);
  if (session.professional !== "Administrador" && session.professional !== professional) fail(403, "Você só pode consultar suas próprias comissões.", "COMMISSION_ACCESS_DENIED");
}

function assertKey(key) {
  if (typeof key !== "string" || key.trim().length < 8 || key.length > 200) fail(400, "Informe uma chave de idempotência válida.", "IDEMPOTENCY_KEY_REQUIRED");
  return key.trim();
}

function idem(key, operation, body, session, unit, action) {
  const value = assertKey(key);
  const requestHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const existing = database.prepare("SELECT operation, request_hash, response_reference, actor_id AS actorId, unit_id AS unitId FROM payment_idempotency_keys WHERE key = ?").get(value);
  if (existing) {
    if (existing.operation !== operation || existing.request_hash !== requestHash || existing.actorId !== session.professional || existing.unitId !== (unit || null)) fail(409, "A chave de idempotência já foi usada por outro contexto ou conteúdo.", "IDEMPOTENCY_KEY_REUSED");
    return { ...JSON.parse(existing.response_reference), idempotentReplay: true };
  }
  const result = database.transaction(() => {
    const response = action();
    database.prepare("INSERT INTO payment_idempotency_keys (key, operation, request_hash, response_reference, actor_id, unit_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(value, operation, requestHash, JSON.stringify(response), session.professional, unit || null, now());
    return response;
  }).immediate();
  return { ...result, idempotentReplay: false };
}

function validateDate(value, name) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) fail(400, `${name} inválida.`, "COMMISSION_DATE_INVALID");
}

function createRule(body, session) {
  assertAdmin(session);
  assertProfessionalUnit(body.professional, body.unit);
  if (!["SERVICE", "PRODUCT"].includes(body.itemType)) fail(400, "Tipo de item inválido.", "COMMISSION_ITEM_TYPE_INVALID");
  const basis = body.basis;
  const validBases = body.itemType === "SERVICE" ? ["NET_SERVICE", "FIXED_ITEM"] : ["NET_PRODUCT", "FIXED_ITEM"];
  if (!validBases.includes(basis)) fail(400, "Base de comissão inválida; valores anteriores ao desconto não são aceitos.", "COMMISSION_BASIS_INVALID");
  const hasRate = body.ratePercent !== undefined;
  const hasFixed = body.fixedCents !== undefined;
  if (hasRate === hasFixed) fail(400, "Informe percentual ou valor fixo, mas não ambos.", "COMMISSION_VALUE_INVALID");
  let rateBps = null;
  let fixedCents = null;
  if (hasRate) {
    const percent = Number(body.ratePercent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) fail(400, "Percentual deve estar entre 0% e 100%.", "COMMISSION_VALUE_INVALID");
    rateBps = Math.round(percent * 100);
  } else {
    assertCents(body.fixedCents);
    fixedCents = body.fixedCents;
  }
  validateDate(body.validFrom, "validFrom");
  if (body.validTo != null) validateDate(body.validTo, "validTo");
  if (body.validTo && body.validTo <= body.validFrom) fail(400, "A vigência final deve ser posterior à inicial.", "COMMISSION_DATE_INVALID");
  const ruleId = id("commission-rule");
  const result = idem(body.idempotencyKey, "COMMISSION_RULE_CREATE", body, session, body.unit, () => {
    const overlap = database.prepare(`SELECT id FROM commission_rules WHERE professional_id = ? AND unit_id = ? AND item_type = ? AND valid_from < COALESCE(?, '9999-12-31') AND COALESCE(valid_to, '9999-12-31') > ? LIMIT 1`).get(stable("professional", body.professional), stable("unit", body.unit), body.itemType, body.validTo || null, body.validFrom);
    if (overlap) fail(409, "A vigência se sobrepõe a uma regra existente.", "COMMISSION_RULE_OVERLAP");
    const version = database.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS version FROM commission_rules WHERE professional_id = ? AND unit_id = ? AND item_type = ?").get(stable("professional", body.professional), stable("unit", body.unit), body.itemType).version;
    database.prepare("INSERT INTO commission_rules (id, professional_id, unit_id, item_type, basis, rate_bps, fixed_cents, valid_from, valid_to, version, approved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(ruleId, stable("professional", body.professional), stable("unit", body.unit), body.itemType, basis, rateBps, fixedCents, body.validFrom, body.validTo || null, version, session.professional);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", unitId: stable("unit", body.unit), action: "COMMISSION_RULE_CREATED", entityType: "COMMISSION_RULE", entityId: ruleId });
    return { rule: { id: ruleId, professional: body.professional, unit: body.unit, itemType: body.itemType, basis, rateBps, fixedCents, validFrom: body.validFrom, validTo: body.validTo || null, version } };
  });
  return result;
}

function listRules(filters, session) {
  assertAdmin(session);
  const clauses = ["1=1"]; const values = [];
  if (filters.professional) { assertProfessional(filters.professional); clauses.push("p.external_name = ?"); values.push(filters.professional); }
  if (filters.unit) { if (!units.has(filters.unit)) fail(400, "Unidade inválida.", "UNIT_INVALID"); clauses.push("u.code = ?"); values.push(filters.unit); }
  const rows = database.prepare(`SELECT r.id, p.external_name AS professional, u.code AS unit, r.item_type AS itemType, r.basis, r.rate_bps AS rateBps, r.fixed_cents AS fixedCents, r.valid_from AS validFrom, r.valid_to AS validTo, r.version FROM commission_rules r JOIN professionals p ON p.id = r.professional_id JOIN financial_units u ON u.id = r.unit_id WHERE ${clauses.join(" AND ")} ORDER BY r.valid_from DESC`).all(...values);
  return { rules: rows };
}

function activeRule(professionalId, unitId, itemType, at = now()) {
  return database.prepare("SELECT * FROM commission_rules WHERE professional_id = ? AND unit_id = ? AND item_type = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY version DESC, valid_from DESC LIMIT 1").get(professionalId, unitId, itemType, at, at);
}

function ruleSnapshotForItem(professionalId, unitId, itemType, at = now()) {
  const rule = activeRule(professionalId, unitId, itemType, at);
  if (!rule) return null;
  return { id: rule.id, basis: rule.basis, rateBps: rule.rate_bps, fixedCents: rule.fixed_cents, professionalId: rule.professional_id, unitId: rule.unit_id, version: rule.version };
}

function generateForPayment(paymentId, actorId = "SYSTEM") {
  const payment = database.prepare("SELECT p.*, r.attendance_id, r.unit_id FROM payments p JOIN receivables r ON r.id = p.receivable_id WHERE p.id = ?").get(paymentId);
  if (!payment || !["CONFIRMED", "SETTLED"].includes(payment.status)) return { generated: 0, skipped: "PAYMENT_NOT_RECEIVED" };
  let generated = 0;
  const allocations = database.prepare("SELECT pa.*, ai.attendance_id, ai.net_cents, ai.commission_rule_snapshot_json, a.professional_id FROM payment_allocations pa JOIN attendance_items ai ON ai.id = pa.attendance_item_id JOIN attendances a ON a.id = ai.attendance_id WHERE pa.payment_id = ?").all(paymentId);
  for (const allocation of allocations) {
    if (!allocation.commission_rule_snapshot_json) continue;
    const snapshot = JSON.parse(allocation.commission_rule_snapshot_json);
    const amount = commissionForItem({ netCents: allocation.net_cents, rateBps: snapshot.rateBps, fixedCents: snapshot.fixedCents, receivedCents: allocation.amount_cents });
    const receivedAt = payment.received_at || now();
    const date = receivedAt.slice(0, 10);
    const period = database.prepare("SELECT id FROM commission_periods WHERE unit_id = ? AND status = 'OPEN' AND starts_on <= ? AND ends_on >= ? ORDER BY starts_on LIMIT 1").get(payment.unit_id, date, date);
    const inserted = database.prepare(`INSERT OR IGNORE INTO commission_entries (id, attendance_item_id, professional_id, rule_id, basis_cents, amount_cents, status, period_id, generated_at, payment_id, payment_allocation_id, rule_snapshot_json)
      VALUES (?, ?, ?, ?, ?, ?, 'GENERATED', ?, ?, ?, ?, ?)`)
      .run(id("commission"), allocation.attendance_item_id, allocation.professional_id, snapshot.id, allocation.net_cents, amount, period?.id || null, receivedAt, paymentId, allocation.id, JSON.stringify(snapshot));
    if (inserted.changes > 0) generated += 1;
  }
  if (generated) recordAudit(database, { actorId, actorRole: actorId === "SYSTEM" ? "SYSTEM" : "BARBER", unitId: payment.unit_id, action: "COMMISSIONS_GENERATED", entityType: "PAYMENT", entityId: paymentId });
  return { generated };
}

function listCommissions(filters, session) {
  assertSession(session);
  const clauses = ["1=1"]; const values = [];
  if (session.professional !== "Administrador") { clauses.push("p.external_name = ?"); values.push(session.professional); }
  else if (filters.professional) { assertProfessional(filters.professional); clauses.push("p.external_name = ?"); values.push(filters.professional); }
  if (filters.unit) { if (!units.has(filters.unit)) fail(400, "Unidade inválida.", "UNIT_INVALID"); clauses.push("u.code = ?"); values.push(filters.unit); }
  if (filters.status) { clauses.push("ce.status = ?"); values.push(filters.status); }
  const page = Math.max(1, Number(filters.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(filters.pageSize) || 25));
  const where = clauses.join(" AND ");
  const total = database.prepare(`SELECT COUNT(*) AS count FROM commission_entries ce JOIN professionals p ON p.id = ce.professional_id JOIN commission_rules cr ON cr.id = ce.rule_id JOIN financial_units u ON u.id = cr.unit_id WHERE ${where}`).get(...values).count;
  const rows = database.prepare(`SELECT ce.id, p.external_name AS professional, u.code AS unit, ce.attendance_item_id AS attendanceItemId, ce.payment_id AS paymentId, ce.basis_cents AS basisCents, ce.amount_cents AS amountCents, ce.status, ce.period_id AS periodId, ce.generated_at AS generatedAt, ce.paid_at AS paidAt FROM commission_entries ce JOIN professionals p ON p.id = ce.professional_id JOIN commission_rules cr ON cr.id = ce.rule_id JOIN financial_units u ON u.id = cr.unit_id WHERE ${where} ORDER BY ce.generated_at DESC LIMIT ? OFFSET ?`).all(...values, pageSize, (page - 1) * pageSize);
  return { commissions: rows, page, pageSize, total };
}

function summary(filters, session) {
  const result = listCommissions({ ...filters, page: 1, pageSize: 100 }, session);
  const totals = result.commissions.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + row.amountCents; return acc; }, {});
  return { totalsCents: totals, count: result.total };
}

function createPeriod(body, session) {
  assertAdmin(session);
  if (!units.has(body.unit) || !["DAILY", "WEEKLY", "BIWEEKLY", "MONTHLY"].includes(body.frequency)) fail(400, "Unidade ou periodicidade inválida.", "COMMISSION_PERIOD_INVALID");
  validateDate(body.startsOn, "startsOn"); validateDate(body.endsOn, "endsOn");
  if (body.endsOn < body.startsOn) fail(400, "Período inválido.", "COMMISSION_PERIOD_INVALID");
  const periodId = id("commission-period");
  return idem(body.idempotencyKey, "COMMISSION_PERIOD_CREATE", body, session, body.unit, () => {
    const overlap = database.prepare("SELECT id FROM commission_periods WHERE unit_id = ? AND starts_on <= ? AND ends_on >= ? LIMIT 1").get(stable("unit", body.unit), body.endsOn, body.startsOn);
    if (overlap) fail(409, "Período sobreposto.", "COMMISSION_PERIOD_OVERLAP");
    database.prepare("INSERT INTO commission_periods (id, unit_id, starts_on, ends_on, frequency, status) VALUES (?, ?, ?, ?, ?, 'OPEN')").run(periodId, stable("unit", body.unit), body.startsOn, body.endsOn, body.frequency);
    return { period: { id: periodId, unit: body.unit, startsOn: body.startsOn, endsOn: body.endsOn, frequency: body.frequency, status: "OPEN" } };
  });
}

function listPeriods(filters, session) {
  assertSession(session);
  const clauses = ["1=1"]; const values = [];
  if (session.professional !== "Administrador") { clauses.push("EXISTS (SELECT 1 FROM commission_entries ce JOIN professionals p ON p.id = ce.professional_id WHERE ce.period_id = cp.id AND p.external_name = ?)"); values.push(session.professional); }
  if (filters.unit) { if (!units.has(filters.unit)) fail(400, "Unidade inválida.", "UNIT_INVALID"); clauses.push("u.code = ?"); values.push(filters.unit); }
  const rows = database.prepare(`SELECT cp.id, u.code AS unit, cp.starts_on AS startsOn, cp.ends_on AS endsOn, cp.frequency, cp.status, cp.closed_at AS closedAt FROM commission_periods cp JOIN financial_units u ON u.id = cp.unit_id WHERE ${clauses.join(" AND ")} ORDER BY cp.starts_on DESC`).all(...values);
  return { periods: rows };
}

function closePeriod(periodId, body, session) {
  assertAdmin(session);
  return idem(body.idempotencyKey, "COMMISSION_PERIOD_CLOSE", { periodId, ...body }, session, null, () => database.transaction(() => {
    const period = database.prepare("SELECT * FROM commission_periods WHERE id = ?").get(periodId);
    if (!period) fail(404, "Período não encontrado.", "COMMISSION_PERIOD_NOT_FOUND");
    if (period.status !== "OPEN") fail(409, "O período já foi fechado.", "COMMISSION_PERIOD_CLOSED");
    database.prepare("UPDATE commission_entries SET status = 'PENDING' WHERE period_id = ? AND status = 'GENERATED'").run(periodId);
    database.prepare("UPDATE commission_periods SET status = 'CLOSED', closed_at = ? WHERE id = ?").run(now(), periodId);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", unitId: period.unit_id, action: "COMMISSION_PERIOD_CLOSED", entityType: "COMMISSION_PERIOD", entityId: periodId });
    return { period: { id: periodId, status: "CLOSED" } };
  })());
}

function payPeriod(periodId, body, session) {
  assertAdmin(session);
  assertProfessionalUnit(body.professional, body.unit);
  return idem(body.idempotencyKey, "COMMISSION_PERIOD_PAY", { periodId, ...body }, session, body.unit, () => database.transaction(() => {
    const period = database.prepare("SELECT * FROM commission_periods WHERE id = ?").get(periodId);
    if (!period || period.status !== "CLOSED") fail(409, "O período precisa estar fechado para pagamento.", "COMMISSION_PERIOD_NOT_PAYABLE");
    const professionalId = stable("professional", body.professional);
    const expected = database.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM commission_entries WHERE period_id = ? AND professional_id = ? AND status = 'PENDING'").get(periodId, professionalId).total;
    assertCents(body.amountCents);
    if (body.amountCents !== expected) fail(409, "O valor do pagamento deve corresponder ao total pendente.", "COMMISSION_AMOUNT_MISMATCH");
    const method = body.method || "MANUAL";
    if (!["CASH", "PIX", "CREDIT_CARD", "DEBIT_CARD", "MANUAL"].includes(method)) fail(400, "Método de pagamento inválido.", "COMMISSION_PAYMENT_METHOD_INVALID");
    const payoutId = id("commission-payout");
    let cashMovementId = null;
    if (method === "CASH") {
      const unit = database.prepare("SELECT code FROM financial_units WHERE id = ?").get(period.unit_id)?.code;
      const open = database.prepare("SELECT cs.id FROM cash_sessions cs JOIN cash_registers cr ON cr.id = cs.register_id JOIN financial_units u ON u.id = cr.unit_id WHERE u.code = ? AND cs.status = 'OPEN' LIMIT 1").get(unit);
      if (!open) fail(409, "Abra o caixa da unidade antes de pagar a comissão.", "CASH_CLOSED");
      cashMovementId = id("cash-movement");
      database.prepare("INSERT INTO cash_movements (id, session_id, type, amount_cents, reason, created_by, created_at, origin_type, origin_id) VALUES (?, ?, 'CASH_EXPENSE', ?, ?, ?, ?, 'COMMISSION_PAYOUT', ?)").run(cashMovementId, open.id, body.amountCents, `Pagamento de comissão ${body.professional}`, session.professional, now(), payoutId);
    }
    database.prepare("INSERT INTO commission_payouts (id, period_id, professional_id, amount_cents, paid_at, payment_reference, method, unit_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(payoutId, periodId, professionalId, body.amountCents, now(), body.paymentReference || null, method, period.unit_id, session.professional);
    database.prepare("UPDATE commission_entries SET status = 'PAID', paid_at = ? WHERE period_id = ? AND professional_id = ? AND status = 'PENDING'").run(now(), periodId, professionalId);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", unitId: period.unit_id, action: "COMMISSION_PAID", entityType: "COMMISSION_PERIOD", entityId: periodId, reason: body.paymentReference || null });
    return { payout: { id: payoutId, periodId, professional: body.professional, amountCents: body.amountCents, method, cashMovementId, status: "PAID" } };
  })());
}

function listSettlements(filters, session) {
  assertAdmin(session);
  const status = filters.status || "MANUAL_SETTLEMENT_REQUIRED";
  const rows = database.prepare(`SELECT ca.id, ca.commission_entry_id AS commissionEntryId, ca.amount_cents AS amountCents, ca.reason, ca.status, ca.created_by AS createdBy, ca.created_at AS createdAt, ca.resolved_by AS resolvedBy, ca.resolved_at AS resolvedAt FROM commission_adjustments ca WHERE ca.status = ? ORDER BY ca.created_at DESC`).all(status);
  return { settlements: rows };
}

function reverseCommission(entryId, body, session) {
  assertAdmin(session);
  if (typeof body.reason !== "string" || !body.reason.trim()) fail(400, "Informe a justificativa do estorno.", "COMMISSION_REASON_REQUIRED");
  return idem(body.idempotencyKey, "COMMISSION_REVERSE", { entryId, ...body }, session, null, () => database.transaction(() => {
    const entry = database.prepare("SELECT * FROM commission_entries WHERE id = ?").get(entryId);
    if (!entry) fail(404, "Comissão não encontrada.", "COMMISSION_NOT_FOUND");
    if (database.prepare("SELECT id FROM commission_adjustments WHERE commission_entry_id = ? AND status IN ('REVERSED','MANUAL_SETTLEMENT_REQUIRED','RESOLVED') LIMIT 1").get(entryId)) fail(409, "A comissão já possui reversão.", "COMMISSION_ALREADY_REVERSED");
    const status = entry.status === "PAID" ? "MANUAL_SETTLEMENT_REQUIRED" : "REVERSED";
    const adjustmentId = id("commission-adjustment");
    database.prepare("INSERT INTO commission_adjustments (id, commission_entry_id, amount_cents, reason, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(adjustmentId, entryId, -entry.amount_cents, body.reason.trim(), status, session.professional, now());
    if (status === "REVERSED") database.prepare("UPDATE commission_entries SET status = 'REVERSED', reversed_at = ? WHERE id = ?").run(now(), entryId);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "COMMISSION_REVERSED", entityType: "COMMISSION_ENTRY", entityId: entryId, reason: body.reason.trim() });
    return { adjustment: { id: adjustmentId, commissionEntryId: entryId, amountCents: -entry.amount_cents, status } };
  })());
}

function resolveSettlement(settlementId, body, session) {
  assertAdmin(session);
  if (typeof body.reason !== "string" || !body.reason.trim()) fail(400, "Informe a justificativa da resolução.", "COMMISSION_REASON_REQUIRED");
  return idem(body.idempotencyKey, "COMMISSION_SETTLEMENT_RESOLVE", { settlementId, ...body }, session, null, () => database.transaction(() => {
    const result = database.prepare("UPDATE commission_adjustments SET status = 'RESOLVED', resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'MANUAL_SETTLEMENT_REQUIRED'").run(session.professional, now(), settlementId);
    if (result.changes !== 1) fail(409, "Pendência não encontrada ou já resolvida.", "COMMISSION_SETTLEMENT_INVALID");
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "COMMISSION_SETTLEMENT_RESOLVED", entityType: "COMMISSION_ADJUSTMENT", entityId: settlementId, reason: body.reason.trim() });
    return { settlement: { id: settlementId, status: "RESOLVED", resolvedBy: session.professional } };
  })());
}

function createReversalAdjustmentsForPayment(paymentId, amountCents, sourceType, sourceId, reason, session) {
  const payment = database.prepare("SELECT amount_cents FROM payments WHERE id = ?").get(paymentId);
  if (!payment || !Number.isInteger(amountCents) || amountCents <= 0) return [];
  const entries = database.prepare("SELECT id, amount_cents AS amountCents FROM commission_entries WHERE payment_id = ? AND status = 'PAID'").all(paymentId);
  const created = [];
  for (const entry of entries) {
    if (database.prepare("SELECT id FROM commission_adjustments WHERE source_type = ? AND source_id = ?").get(sourceType, sourceId)) continue;
    const already = database.prepare("SELECT COALESCE(SUM(-amount_cents), 0) AS value FROM commission_adjustments WHERE commission_entry_id = ? AND amount_cents < 0").get(entry.id).value;
    const eligible = Math.min(entry.amountCents, Math.floor(entry.amountCents * amountCents / payment.amount_cents));
    const remaining = sourceType === "ELECTRONIC_REFUND" ? eligible : Math.max(0, eligible - already);
    if (!remaining) continue;
    const adjustmentId = id("commission-adjustment");
    database.prepare("INSERT INTO commission_adjustments (id, commission_entry_id, amount_cents, reason, status, created_by, created_at, source_type, source_id) VALUES (?, ?, ?, ?, 'MANUAL_SETTLEMENT_REQUIRED', ?, ?, ?, ?)").run(adjustmentId, entry.id, -remaining, reason, session.professional, now(), sourceType, sourceId);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", action: "COMMISSION_ADJUSTMENT_CREATED", entityType: "COMMISSION_ADJUSTMENT", entityId: adjustmentId, reason });
    created.push({ id: adjustmentId, commissionEntryId: entry.id, amountCents: -remaining, status: "MANUAL_SETTLEMENT_REQUIRED" });
  }
  return created;
}

module.exports = { CommissionError, ruleSnapshotForItem, generateForPayment, createRule, listRules, listCommissions, summary, createPeriod, listPeriods, closePeriod, payPeriod, listSettlements, reverseCommission, resolveSettlement, createReversalAdjustmentsForPayment };
