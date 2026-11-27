const { createHash, randomUUID } = require("node:crypto");
const database = require("./database");
const bookingConfig = require("../scripts/booking-config");
const { assertCents, distribute } = require("./money");
const { recordAudit } = require("./financial-audit");
const commissions = require("./commission-service");
const products = require("./product-service");

class FinancialError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const unitByName = new Map(bookingConfig.units.map((unit) => [unit.id, unit]));
const serviceByName = new Map(bookingConfig.services.map((service) => [service.name, service]));
const professionalNames = new Set(bookingConfig.units.flatMap((unit) => unit.professionals));

function now() { return new Date().toISOString(); }
function id(prefix) { return `${prefix}-${randomUUID()}`; }
function hash(value) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function fail(status, message, code) { throw new FinancialError(status, message, code); }

function stableId(prefix, value) { return `${prefix}-${value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`; }

function ensureCatalog() {
  const timestamp = now();
  const insertUnit = database.prepare("INSERT OR IGNORE INTO financial_units (id, code, name, timezone, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)");
  const insertProfessional = database.prepare("INSERT OR IGNORE INTO professionals (id, external_name, display_name, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)");
  const insertService = database.prepare("INSERT OR IGNORE INTO services (id, code, name, duration_minutes, active) VALUES (?, ?, ?, ?, 1)");
  const insertLink = database.prepare("INSERT OR IGNORE INTO unit_professionals (unit_id, professional_id, valid_from, active) VALUES (?, ?, ?, 1)");
  const insertPrice = database.prepare("INSERT OR IGNORE INTO service_price_versions (id, service_id, unit_id, price_cents, valid_from) VALUES (?, ?, ?, ?, ?)");
  database.transaction(() => {
    for (const unit of bookingConfig.units) insertUnit.run(stableId("unit", unit.id), unit.id, unit.label, bookingConfig.timezone, timestamp, timestamp);
    for (const name of professionalNames) insertProfessional.run(stableId("professional", name), name, name, timestamp, timestamp);
    for (const service of bookingConfig.services) insertService.run(stableId("service", service.name), stableId("service", service.name), service.name, service.durationMinutes);
    for (const unit of bookingConfig.units) for (const professional of unit.professionals) insertLink.run(stableId("unit", unit.id), stableId("professional", professional), timestamp.slice(0, 10));
    for (const unit of bookingConfig.units) for (const service of bookingConfig.services) insertPrice.run(stableId("price", `${unit.id}-${service.name}`), stableId("service", service.name), stableId("unit", unit.id), Math.round(service.price * 100), "1970-01-01T00:00:00.000Z");
  })();
}
ensureCatalog();

function assertSession(session) {
  if (!session || typeof session.professional !== "string") fail(401, "Sessão administrativa inválida ou expirada.", "AUTHENTICATION_REQUIRED");
}

function assertAccess(session, unit, professional) {
  assertSession(session);
  const configuredUnit = unitByName.get(unit);
  if (!configuredUnit) fail(400, "Unidade financeira inválida.", "UNIT_INVALID");
  if (!professionalNames.has(professional) || !configuredUnit.professionals.includes(professional)) fail(400, "Profissional ou unidade inválidos.", "PROFESSIONAL_UNIT_INVALID");
  if (session.professional !== "Administrador" && session.professional !== professional) fail(403, "Você só pode acessar seus próprios atendimentos.", "FINANCIAL_ACCESS_DENIED");
}

function assertIdempotency(key) {
  if (typeof key !== "string" || key.trim().length < 8 || key.length > 200) fail(400, "Informe uma chave de idempotência válida.", "IDEMPOTENCY_KEY_REQUIRED");
  return key.trim();
}

function withIdempotency(key, operation, requestBody, context, action) {
  const idempotencyKey = assertIdempotency(key);
  const requestHash = hash(requestBody);
  const actorId = context.actorId;
  const unitIdValue = context.unitId || null;
  const existing = database.prepare("SELECT operation, request_hash, response_reference, actor_id AS actorId, unit_id AS unitId FROM payment_idempotency_keys WHERE key = ?").get(idempotencyKey);
  if (existing) {
    if (existing.operation !== operation || existing.request_hash !== requestHash || existing.actorId !== actorId || existing.unitId !== unitIdValue) fail(409, "A chave de idempotência já foi usada por outro contexto ou com outro conteúdo.", "IDEMPOTENCY_KEY_REUSED");
    return { ...JSON.parse(existing.response_reference), idempotentReplay: true };
  }
  const result = database.transaction(() => {
    const response = action();
    database.prepare("INSERT INTO payment_idempotency_keys (key, operation, request_hash, response_reference, actor_id, unit_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(idempotencyKey, operation, requestHash, JSON.stringify(response), actorId, unitIdValue, now());
    return response;
  }).immediate();
  return { ...result, idempotentReplay: false };
}

function customerFromAppointment(appointment) {
  return { name: appointment.name, phone: appointment.phone || null };
}

function getOrCreateCustomer(input) {
  if (!input || typeof input.name !== "string" || !input.name.trim() || input.name.length > 100) fail(400, "Cliente inválido.", "CUSTOMER_INVALID");
  const phone = input.phone == null ? null : String(input.phone).replace(/\D/g, "");
  if (phone) {
    const found = database.prepare("SELECT id FROM customers WHERE phone_e164 = ? AND active = 1 LIMIT 1").get(phone);
    if (found) return found.id;
  }
  const customerId = id("customer");
  database.prepare("INSERT INTO customers (id, name, phone_e164, email, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)").run(customerId, input.name.trim(), phone, input.email || null, now(), now());
  return customerId;
}

function normalizeItems(items, unit) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) fail(400, "Inclua ao menos um serviço.", "ITEMS_INVALID");
  return items.map((item) => {
    if (!item || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) fail(400, "Item ou quantidade inválidos.", "ITEM_INVALID");
    if (typeof item.service === "string") {
      if (!serviceByName.has(item.service)) fail(400, "Serviço inválido.", "ITEM_INVALID");
      const service = serviceByName.get(item.service);
      return { itemType: "SERVICE", service, quantity: item.quantity, serviceName: service.name, serviceId: stableId("service", service.name), unitPriceCents: Math.round(service.price * 100), costCents: 0, grossCents: Math.round(service.price * 100) * item.quantity };
    }
    if (typeof item.product !== "string") fail(400, "Informe serviço ou produto.", "ITEM_INVALID");
    const product = database.prepare("SELECT * FROM products WHERE (id = ? OR sku = ?) AND active = 1").get(item.product, item.product);
    if (!product) fail(400, "Produto inválido ou inativo.", "PRODUCT_INVALID");
    const price = products.currentPrice(product.id, unit);
    if (!price) fail(409, "Produto sem preço vigente na unidade.", "PRODUCT_PRICE_REQUIRED");
    return { itemType: "PRODUCT", product, quantity: item.quantity, productName: product.name, productId: product.id, unitPriceCents: price.sale_price_cents, costCents: price.cost_cents, grossCents: price.sale_price_cents * item.quantity };
  });
}

function calculateItems(items, discountCents) {
  const gross = items.reduce((sum, item) => sum + item.grossCents, 0);
  assertCents(discountCents);
  if (discountCents > gross) fail(400, "O desconto não pode superar o valor do atendimento.", "DISCOUNT_INVALID");
  const discounts = distribute(discountCents, items.map((item) => item.grossCents));
  return { gross, discountCents, total: gross - discountCents, items: items.map((item, index) => ({ ...item, discountCents: discounts[index], netCents: item.grossCents - discounts[index] })) };
}

function discountFromBody(body, session, gross, unit = null) {
  const hasPercent = body.discountPercent !== undefined;
  const hasCents = body.discountCents !== undefined;
  if (hasPercent && hasCents) fail(400, "Informe desconto em percentual ou centavos, não ambos.", "DISCOUNT_INVALID");
  const percent = hasPercent ? Number(body.discountPercent) : null;
  const configuredLimit = session.professional !== "Administrador" && unit ? database.prepare("SELECT max_percent FROM professional_discount_limits WHERE professional_id=? AND unit_id=?").get(stableId("professional", session.professional), stableId("unit", unit)) : null;
  const discountLimit = configuredLimit ? Number(configuredLimit.max_percent) : 10;
  if (session.professional !== "Administrador" && percent !== null && percent > discountLimit) fail(403, "Limite de desconto excedido.", "DISCOUNT_LIMIT_EXCEEDED");
  if (session.professional !== "Administrador" && hasCents && Number.isSafeInteger(body.discountCents) && body.discountCents > Math.floor(gross * discountLimit / 100)) fail(403, "Limite de desconto excedido.", "DISCOUNT_LIMIT_EXCEEDED");
  if (percent !== null && (!Number.isFinite(percent) || percent < 0 || percent > 100)) fail(400, "Percentual de desconto inválido.", "DISCOUNT_INVALID");
  if (session.professional !== "Administrador" && percent !== null && percent > 10) fail(403, "O limite de desconto do barbeiro é 10%.", "DISCOUNT_LIMIT_EXCEEDED");
  if (session.professional !== "Administrador" && hasCents && (!Number.isSafeInteger(body.discountCents) || body.discountCents > Math.floor(gross * 10 / 100))) fail(403, "O limite de desconto do barbeiro é 10%.", "DISCOUNT_LIMIT_EXCEEDED");
  if (session.professional === "Administrador" && (percent === 100 || body.discountCents === gross) && typeof body.discountReason !== "string") fail(400, "Justifique descontos administrativos elevados.", "DISCOUNT_REASON_REQUIRED");
  const cents = percent === null ? (hasCents ? body.discountCents : 0) : Math.round(gross * percent / 100);
  assertCents(cents);
  return cents;
}

function insertItems(attendanceId, calculated) {
  const attendance = database.prepare("SELECT professional_id, unit_id FROM attendances WHERE id = ?").get(attendanceId);
  const statement = database.prepare(`INSERT INTO attendance_items
    (id, attendance_id, item_type, service_id, product_id, description_snapshot, quantity, unit_price_cents, gross_cents, discount_cents, net_cents, commission_base_cents, cost_cents_snapshot, commission_rule_snapshot_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of calculated.items) {
    const ruleSnapshot = commissions.ruleSnapshotForItem(attendance.professional_id, attendance.unit_id, item.itemType);
    statement.run(id("item"), attendanceId, item.itemType, item.serviceId || null, item.productId || null, item.serviceName || item.productName, item.quantity, item.unitPriceCents, item.grossCents, item.discountCents, item.netCents, item.netCents, item.costCents || 0, ruleSnapshot ? JSON.stringify(ruleSnapshot) : null);
  }
}

function attendanceView(attendanceId, session) {
  const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
  if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
  const unit = database.prepare("SELECT code FROM financial_units WHERE id = ?").get(attendance.unit_id)?.code;
  const professional = database.prepare("SELECT external_name FROM professionals WHERE id = ?").get(attendance.professional_id)?.external_name;
  assertAccess(session, unit, professional);
  const items = database.prepare("SELECT id, item_type AS itemType, service_id AS serviceId, product_id AS productId, description_snapshot AS description, quantity, unit_price_cents AS unitPriceCents, gross_cents AS grossCents, discount_cents AS discountCents, net_cents AS netCents, commission_base_cents AS commissionBaseCents FROM attendance_items WHERE attendance_id = ? ORDER BY rowid").all(attendanceId);
  const receivable = database.prepare("SELECT id, amount_cents AS amountCents, due_at AS dueAt, status FROM receivables WHERE attendance_id = ?").get(attendanceId) || null;
  return { id: attendance.id, appointmentId: attendance.appointment_id, customerId: attendance.customer_id, unitId: attendance.unit_id, professionalId: attendance.professional_id, source: attendance.source, status: attendance.status, subtotalCents: attendance.subtotal_cents, discountCents: attendance.discount_cents, totalCents: attendance.total_cents, items, receivable };
}

function unitId(unit) { return stableId("unit", unit); }
function professionalId(professional) { return stableId("professional", professional); }

function assertCashOpen(unit) {
  const row = database.prepare(`SELECT cs.id, cs.register_id FROM cash_sessions cs JOIN cash_registers cr ON cr.id = cs.register_id JOIN financial_units u ON u.id = cr.unit_id WHERE u.code = ? AND cs.status = 'OPEN' ORDER BY cs.opened_at DESC LIMIT 1`).get(unit);
  if (!row) fail(409, "Abra o caixa da unidade antes de iniciar um recebimento.", "CASH_CLOSED");
  return row;
}

function createAttendance(body, session) {
  const result = withIdempotency(body.idempotencyKey, "ATTENDANCE_CREATE", body, { actorId: session.professional, unitId: body.unit || null }, () => {
    let appointment = null;
    if (body.appointmentId !== undefined) {
      if (typeof body.appointmentId !== "string") fail(400, "Agendamento inválido.", "APPOINTMENT_INVALID");
      appointment = database.prepare("SELECT * FROM appointments WHERE id = ?").get(body.appointmentId);
      if (!appointment) fail(404, "Agendamento não encontrado ou cancelado.", "APPOINTMENT_NOT_FOUND");
      if (database.prepare("SELECT id FROM attendances WHERE appointment_id = ?").get(appointment.id)) fail(409, "Este agendamento já possui atendimento.", "ATTENDANCE_DUPLICATE");
    }
    const unit = appointment ? appointment.unit : body.unit;
    const professional = appointment ? appointment.professional : body.professional;
    assertAccess(session, unit, professional);
    const inputCustomer = appointment ? customerFromAppointment(appointment) : body.customer;
    const customerId = getOrCreateCustomer(inputCustomer);
    const normalized = normalizeItems(appointment ? [{ service: appointment.service, quantity: 1 }] : body.items, unit);
    const gross = normalized.reduce((sum, item) => sum + item.grossCents, 0);
    const discountCents = discountFromBody(body, session, gross, unit);
    const calculated = calculateItems(normalized, discountCents);
    const attendanceId = id("attendance");
    database.prepare(`INSERT INTO attendances (id, appointment_id, customer_id, unit_id, professional_id, source, status, opened_at, subtotal_cents, discount_cents, total_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, ?)`)
      .run(attendanceId, appointment?.id || null, customerId, unitId(unit), professionalId(professional), appointment ? "APPOINTMENT" : "WALK_IN", now(), calculated.gross, calculated.discountCents, calculated.total, now(), now());
    insertItems(attendanceId, calculated);
    recordAudit(database, { actorId: session.professional, actorRole: session.professional === "Administrador" ? "ADMIN" : "BARBER", unitId: unitId(unit), action: "ATTENDANCE_CREATED", entityType: "ATTENDANCE", entityId: attendanceId, reason: calculated.discountCents ? body.discountReason || "Desconto informado" : null });
    return { attendance: attendanceView(attendanceId, session) };
  });
  return result;
}

function updateAttendance(attendanceId, body, session) {
  const existing = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
  if (!existing) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
  assertAccess(session, database.prepare("SELECT code FROM financial_units WHERE id = ?").get(existing.unit_id)?.code, database.prepare("SELECT external_name FROM professionals WHERE id = ?").get(existing.professional_id)?.external_name);
  if (existing.status !== "OPEN") fail(409, "Somente atendimentos abertos podem ser editados.", "ATTENDANCE_NOT_OPEN");
  const unit = database.prepare("SELECT code FROM financial_units WHERE id = ?").get(existing.unit_id)?.code;
  const items = normalizeItems(body.items, unit);
  const gross = items.reduce((sum, item) => sum + item.grossCents, 0);
  const calculated = calculateItems(items, discountFromBody(body, session, gross, unit));
  return withIdempotency(body.idempotencyKey, "ATTENDANCE_UPDATE", { attendanceId, ...body }, { actorId: session.professional, unitId: existing.unit_id }, () => database.transaction(() => {
    database.prepare("DELETE FROM attendance_items WHERE attendance_id = ?").run(attendanceId);
    database.prepare("UPDATE attendances SET subtotal_cents = ?, discount_cents = ?, total_cents = ?, updated_at = ? WHERE id = ?").run(calculated.gross, calculated.discountCents, calculated.total, now(), attendanceId);
    insertItems(attendanceId, calculated);
    recordAudit(database, { actorId: session.professional, actorRole: session.professional === "Administrador" ? "ADMIN" : "BARBER", unitId: existing.unit_id, action: "ATTENDANCE_UPDATED", entityType: "ATTENDANCE", entityId: attendanceId, reason: calculated.discountCents ? body.discountReason || "Desconto informado" : null });
    return { attendance: attendanceView(attendanceId, session) };
  })());
}

function completeAttendance(attendanceId, body, session) {
  return withIdempotency(body.idempotencyKey, "ATTENDANCE_COMPLETE", { attendanceId, ...body }, { actorId: session.professional, unitId: database.prepare("SELECT unit_id FROM attendances WHERE id = ?").get(attendanceId)?.unit_id }, () => database.transaction(() => {
    const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
    if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
    assertAccess(session, database.prepare("SELECT code FROM financial_units WHERE id = ?").get(attendance.unit_id)?.code, database.prepare("SELECT external_name FROM professionals WHERE id = ?").get(attendance.professional_id)?.external_name);
    if (attendance.status !== "OPEN") fail(409, "O atendimento não está aberto.", "ATTENDANCE_NOT_OPEN");
    if (database.prepare("SELECT 1 FROM attendance_items WHERE attendance_id = ?").get(attendanceId) == null) fail(409, "O atendimento precisa ter itens.", "ATTENDANCE_ITEMS_REQUIRED");
    products.consumeAttendanceProducts(attendanceId, session.professional);
    const timestamp = now();
    database.prepare("UPDATE attendances SET status = 'COMPLETED', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'OPEN'").run(timestamp, timestamp, attendanceId);
    const receivableId = id("receivable");
    database.prepare("INSERT INTO receivables (id, attendance_id, customer_id, unit_id, amount_cents, due_at, status) VALUES (?, ?, ?, ?, ?, ?, 'OPEN')").run(receivableId, attendanceId, attendance.customer_id, attendance.unit_id, attendance.total_cents, body.dueAt || timestamp,);
    recordAudit(database, { actorId: session.professional, actorRole: session.professional === "Administrador" ? "ADMIN" : "BARBER", unitId: attendance.unit_id, action: "ATTENDANCE_COMPLETED", entityType: "ATTENDANCE", entityId: attendanceId });
    return { attendance: attendanceView(attendanceId, session), receivable: database.prepare("SELECT id, amount_cents AS amountCents, due_at AS dueAt, status FROM receivables WHERE id = ?").get(receivableId) };
  })());
}

function cancelAttendance(attendanceId, body, session) {
  return withIdempotency(body.idempotencyKey, "ATTENDANCE_CANCEL", { attendanceId, ...body }, { actorId: session.professional, unitId: database.prepare("SELECT unit_id FROM attendances WHERE id = ?").get(attendanceId)?.unit_id }, () => database.transaction(() => {
    const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
    if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
    assertAccess(session, database.prepare("SELECT code FROM financial_units WHERE id = ?").get(attendance.unit_id)?.code, database.prepare("SELECT external_name FROM professionals WHERE id = ?").get(attendance.professional_id)?.external_name);
    if (attendance.status !== "OPEN") fail(409, "Atendimento concluído não pode ser cancelado por esta rota.", "ATTENDANCE_NOT_OPEN");
    database.prepare("UPDATE attendances SET status = 'CANCELED', canceled_at = ?, updated_at = ? WHERE id = ? AND status = 'OPEN'").run(now(), now(), attendanceId);
    recordAudit(database, { actorId: session.professional, actorRole: session.professional === "Administrador" ? "ADMIN" : "BARBER", unitId: attendance.unit_id, action: "ATTENDANCE_CANCELED", entityType: "ATTENDANCE", entityId: attendanceId, reason: body.reason || "Cancelamento administrativo" });
    return { attendance: attendanceView(attendanceId, session) };
  })());
}

function addPayment(attendanceId, body, session) {
  return withIdempotency(body.idempotencyKey, "PAYMENT_CREATE", { attendanceId, ...body }, { actorId: session.professional, unitId: database.prepare("SELECT unit_id FROM attendances WHERE id = ?").get(attendanceId)?.unit_id }, () => database.transaction(() => {
    const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
    if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
    const unit = database.prepare("SELECT code FROM financial_units WHERE id = ?").get(attendance.unit_id)?.code;
    const professional = database.prepare("SELECT external_name FROM professionals WHERE id = ?").get(attendance.professional_id)?.external_name;
    assertAccess(session, unit, professional);
    if (attendance.status !== "COMPLETED") fail(409, "Conclua o atendimento antes de registrar pagamento.", "ATTENDANCE_NOT_COMPLETED");
    const receivable = database.prepare("SELECT * FROM receivables WHERE attendance_id = ?").get(attendanceId);
    const received = database.prepare("SELECT COALESCE(SUM(p.amount_cents - COALESCE((SELECT SUM(rf.amount_cents) FROM refunds rf WHERE rf.payment_id = p.id AND rf.status = 'COMPLETED'), 0)), 0) AS value FROM payments p WHERE p.receivable_id = ? AND p.status IN ('CONFIRMED','SETTLED','PARTIALLY_REFUNDED')").get(receivable.id).value;
    const reserved = database.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS value FROM payments WHERE receivable_id = ? AND status = 'PENDING'").get(receivable.id).value;
    const amount = body.amountCents;
    assertCents(amount, { allowZero: false });
    if (amount > receivable.amount_cents - received - reserved) fail(409, "O pagamento supera o saldo disponível após reservas pendentes.", "PAYMENT_EXCEEDS_BALANCE");
    if (!["PIX", "CASH", "CREDIT_CARD", "DEBIT_CARD"].includes(body.method)) fail(400, "Forma de pagamento inválida.", "PAYMENT_METHOD_INVALID");
    const cashSession = assertCashOpen(unit);
    const status = body.status || "CONFIRMED";
    if (!["PENDING", "CONFIRMED"].includes(status)) fail(400, "Estado inicial de pagamento inválido.", "PAYMENT_STATUS_INVALID");
    const paymentId = id("payment");
    const confirmationSource = body.confirmationMode || (body.method === "CASH" ? "MANUAL" : "SIMULATED");
    if (status === "CONFIRMED" && !["MANUAL", "SIMULATED"].includes(confirmationSource)) fail(400, "Fonte de confirmação inválida.", "PAYMENT_CONFIRMATION_INVALID");
    database.prepare("INSERT INTO payments (id, receivable_id, method, amount_cents, status, simulation_mode, manual_reason, received_at, created_by) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)")
      .run(paymentId, receivable.id, body.method, amount, status, body.manualReason || null, status === "CONFIRMED" ? now() : null, session.professional);
    if (status === "CONFIRMED") {
      const items = database.prepare("SELECT id, net_cents FROM attendance_items WHERE attendance_id = ? ORDER BY rowid").all(attendanceId);
      for (const [index, allocation] of distribute(amount, items.map((item) => item.net_cents)).entries()) database.prepare("INSERT INTO payment_allocations (id, payment_id, attendance_item_id, amount_cents) VALUES (?, ?, ?, ?)").run(id("allocation"), paymentId, items[index].id, allocation);
      if (body.method === "CASH") {
        if (!Number.isSafeInteger(body.deliveredCents) || body.deliveredCents < amount) fail(400, "O valor entregue em dinheiro não cobre o pagamento.", "CASH_DELIVERED_INVALID");
        database.prepare("INSERT INTO cash_movements (id, session_id, type, amount_cents, payment_id, reason, created_by, created_at, origin_type, origin_id) VALUES (?, ?, 'RECEIPT', ?, ?, ?, ?, ?, 'PAYMENT', ?)").run(id("cash-movement"), cashSession.id, amount, paymentId, "Recebimento de atendimento", session.professional, now(), paymentId);
      }
    }
    const totalReceived = received + (status === "CONFIRMED" ? amount : 0);
    const receivableStatus = totalReceived === receivable.amount_cents ? "PAID" : totalReceived > 0 ? "PARTIALLY_PAID" : "OPEN";
    database.prepare("UPDATE receivables SET status = ? WHERE id = ?").run(receivableStatus, receivable.id);
    const commissionResult = commissions.generateForPayment(paymentId, session.professional);
    recordAudit(database, { actorId: session.professional, actorRole: session.professional === "Administrador" ? "ADMIN" : "BARBER", unitId: attendance.unit_id, action: "PAYMENT_RECORDED", entityType: "PAYMENT", entityId: paymentId, reason: confirmationSource === "MANUAL" ? body.manualReason : "Simulação local" });
    const changeCents = body.method === "CASH" && status === "CONFIRMED" ? body.deliveredCents - amount : 0;
    return { payment: { id: paymentId, amountCents: amount, method: body.method, status, simulationMode: true, confirmationSource, changeCents }, commissionsGenerated: commissionResult.generated, receivable: { id: receivable.id, amountCents: receivable.amount_cents, receivedCents: totalReceived, reservedCents: status === "PENDING" ? reserved + amount : reserved, balanceCents: receivable.amount_cents - totalReceived, status: receivableStatus } };
  })());
}

function getAttendance(attendanceId, session) { return attendanceView(attendanceId, session); }

function removeItem(attendanceId, itemId, body, session) {
  const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
  if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
  const item = database.prepare("SELECT id FROM attendance_items WHERE id = ? AND attendance_id = ?").get(itemId, attendanceId);
  if (!item) fail(404, "Item não encontrado.", "ITEM_NOT_FOUND");
  const items = database.prepare("SELECT description_snapshot AS service, quantity FROM attendance_items WHERE attendance_id = ? AND id <> ? ORDER BY rowid").all(attendanceId, itemId);
  return updateAttendance(attendanceId, { ...body, items }, session);
}

function addItem(attendanceId, body, session) {
  const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
  if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
  const current = database.prepare("SELECT description_snapshot AS service, quantity FROM attendance_items WHERE attendance_id = ? ORDER BY rowid").all(attendanceId);
  return updateAttendance(attendanceId, { ...body, items: [...current, { service: body.service, quantity: body.quantity }] }, session);
}

function getReceivable(receivableId, session) {
  const receivable = database.prepare("SELECT id, attendance_id FROM receivables WHERE id = ?").get(receivableId);
  if (!receivable) fail(404, "Recebível não encontrado.", "RECEIVABLE_NOT_FOUND");
  return listPayments(receivable.attendance_id, session);
}

function listAttendances(filters, session) {
  assertSession(session);
  const clauses = [];
  const values = [];
  if (session.professional !== "Administrador") { clauses.push("a.professional_id = ?"); values.push(professionalId(session.professional)); }
  if (filters.status) { clauses.push("a.status = ?"); values.push(filters.status); }
  if (filters.unit) { clauses.push("u.code = ?"); values.push(filters.unit); }
  if (filters.professional) {
    if (session.professional !== "Administrador" && filters.professional !== session.professional) fail(403, "Acesso financeiro negado.", "FINANCIAL_ACCESS_DENIED");
    clauses.push("p.external_name = ?"); values.push(filters.professional);
  }
  if (filters.paymentStatus) { clauses.push("COALESCE(r.status, 'NO_RECEIVABLE') = ?"); values.push(filters.paymentStatus); }
  if (filters.q) { clauses.push("(COALESCE(c.name, '') LIKE ? OR COALESCE(c.phone_e164, '') LIKE ?)"); values.push(`%${filters.q}%`, `%${filters.q}%`); }
  if (filters.from) { clauses.push("date(a.created_at) >= date(?)"); values.push(filters.from); }
  if (filters.to) { clauses.push("date(a.created_at) <= date(?)"); values.push(filters.to); }
  if (filters.period && !filters.from && !filters.to) {
    const periodDays = { today: 0, "7d": 7, month: 31, "previous-month": 62, year: 366 }[filters.period];
    if (periodDays !== undefined) { clauses.push("date(a.created_at) >= date('now', ?)"); values.push(`-${periodDays} day`); }
  }
  const page = Math.max(1, Number(filters.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(filters.pageSize) || 25));
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const fromSql = "FROM attendances a JOIN financial_units u ON u.id = a.unit_id JOIN professionals p ON p.id = a.professional_id LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN receivables r ON r.attendance_id = a.id";
  const total = database.prepare(`SELECT COUNT(*) AS count ${fromSql} ${where}`).get(...values).count;
  const summary = database.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN a.status = 'OPEN' THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN a.status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed, COALESCE(SUM(CASE WHEN a.status = 'COMPLETED' THEN a.total_cents ELSE 0 END), 0) AS completedValueCents ${fromSql} ${where}`).get(...values);
  const rows = database.prepare(`SELECT a.id, a.appointment_id AS appointmentId, c.name AS customerName, c.phone_e164 AS customerPhone, u.code AS unit, p.external_name AS professional, a.source, a.status, r.status AS paymentStatus, a.total_cents AS totalCents, a.created_at AS createdAt, COALESCE((SELECT GROUP_CONCAT(ai.description_snapshot || ' × ' || ai.quantity, ', ') FROM attendance_items ai WHERE ai.attendance_id = a.id), '') AS itemsSummary ${fromSql} ${where} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`).all(...values, pageSize, (page - 1) * pageSize);
  return { attendances: rows, page, pageSize, total, summary: { total: summary.total || 0, open: summary.open || 0, completed: summary.completed || 0, completedValueCents: summary.completedValueCents || 0 } };
}

function listPayments(attendanceId, session) {
  const attendance = database.prepare("SELECT * FROM attendances WHERE id = ?").get(attendanceId);
  if (!attendance) fail(404, "Atendimento não encontrado.", "ATTENDANCE_NOT_FOUND");
  const professional = database.prepare("SELECT external_name FROM professionals WHERE id = ?").get(attendance.professional_id)?.external_name;
  assertAccess(session, database.prepare("SELECT code FROM financial_units WHERE id = ?").get(attendance.unit_id)?.code, professional);
  const receivable = database.prepare("SELECT id, amount_cents AS amountCents, due_at AS dueAt, status FROM receivables WHERE attendance_id = ?").get(attendanceId) || null;
  const payments = receivable ? database.prepare("SELECT id, method, amount_cents AS amountCents, status, simulation_mode AS simulationMode, received_at AS receivedAt, created_by AS createdBy FROM payments WHERE receivable_id = ? ORDER BY rowid").all(receivable.id) : [];
  const receivedCents = payments.filter((payment) => ["CONFIRMED", "SETTLED", "PARTIALLY_REFUNDED"].includes(payment.status)).reduce((sum, payment) => sum + payment.amountCents - database.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS value FROM refunds WHERE payment_id = ? AND status = 'COMPLETED'").get(payment.id).value, 0);
  const reservedCents = payments.filter((payment) => payment.status === "PENDING").reduce((sum, payment) => sum + payment.amountCents, 0);
  return { receivable: receivable ? { ...receivable, receivedCents, reservedCents, balanceCents: receivable.amountCents - receivedCents } : null, payments };
}

function listAllPayments(filters, session) {
  assertSession(session);
  const clauses = [];
  const values = [];
  if (session.professional !== "Administrador") { clauses.push("p2.external_name = ?"); values.push(session.professional); }
  if (filters.unit) { clauses.push("u.code = ?"); values.push(filters.unit); }
  if (filters.professional) { if (session.professional !== "Administrador" && filters.professional !== session.professional) fail(403, "Acesso financeiro negado.", "FINANCIAL_ACCESS_DENIED"); clauses.push("p2.external_name = ?"); values.push(filters.professional); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = database.prepare(`SELECT p.id, p.amount_cents AS amountCents, p.method, p.status, p.received_at AS receivedAt, r.id AS receivableId, a.id AS attendanceId, u.code AS unit, p2.external_name AS professional FROM payments p JOIN receivables r ON r.id = p.receivable_id JOIN attendances a ON a.id = r.attendance_id JOIN financial_units u ON u.id = r.unit_id JOIN professionals p2 ON p2.id = a.professional_id ${where} ORDER BY p.rowid DESC LIMIT 100`).all(...values);
  return { payments: rows };
}

function setDiscountLimit(body, session) { if(session.professional!=="Administrador") fail(403,"Apenas o administrador pode configurar limites.","DISCOUNT_LIMIT_ADMIN_REQUIRED"); if(typeof body.professional!=="string"||typeof body.unit!=="string"||!Number.isFinite(Number(body.maxPercent))||Number(body.maxPercent)<0||Number(body.maxPercent)>100) fail(400,"Limite de desconto inválido.","DISCOUNT_LIMIT_INVALID"); database.prepare("INSERT INTO professional_discount_limits (professional_id,unit_id,max_percent,updated_by,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(professional_id,unit_id) DO UPDATE SET max_percent=excluded.max_percent,updated_by=excluded.updated_by,updated_at=excluded.updated_at").run(stableId("professional",body.professional),stableId("unit",body.unit),Number(body.maxPercent),session.professional,now()); recordAudit(database,{actorId:session.professional,actorRole:"ADMIN",unitId:stableId("unit",body.unit),action:"DISCOUNT_LIMIT_UPDATED",entityType:"DISCOUNT_LIMIT",entityId:`${body.professional}:${body.unit}`,reason:body.reason||null}); return {limit:{professional:body.professional,unit:body.unit,maxPercent:Number(body.maxPercent)}}; }
function listDiscountLimits(session) { assertSession(session); if(session.professional!=="Administrador") fail(403,"Acesso administrativo necessário.","DISCOUNT_LIMIT_ADMIN_REQUIRED"); return {limits:database.prepare("SELECT p.external_name AS professional,u.code AS unit,dl.max_percent AS maxPercent,dl.updated_at AS updatedAt FROM professional_discount_limits dl JOIN professionals p ON p.id=dl.professional_id JOIN financial_units u ON u.id=dl.unit_id ORDER BY p.external_name,u.code").all()}; }
module.exports = { FinancialError, createAttendance, updateAttendance, addItem, removeItem, completeAttendance, cancelAttendance, addPayment, getAttendance, listAttendances, listPayments, listAllPayments, getReceivable, ensureCatalog, setDiscountLimit, listDiscountLimits };
