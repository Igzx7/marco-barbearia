const { randomUUID, createHash } = require("node:crypto");
const database = require("./database");
const bookingConfig = require("../scripts/booking-config");
const { assertCents, distribute } = require("./money");
const { recordAudit } = require("./financial-audit");

class CashError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code; } }
const id = (prefix) => `${prefix}-${randomUUID()}`;
const now = () => new Date().toISOString();
const fail = (status, message, code) => { throw new CashError(status, message, code); };
const stable = (prefix, value) => `${prefix}-${String(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
const units = new Map(bookingConfig.units.map((unit) => [unit.id, unit]));
const professionals = new Set(bookingConfig.units.flatMap((unit) => unit.professionals));

function assertSession(session) { if (!session || typeof session.professional !== "string") fail(401, "Sessão administrativa inválida.", "AUTHENTICATION_REQUIRED"); }
function assertUnit(unit) { if (!units.has(unit)) fail(400, "Unidade inválida.", "UNIT_INVALID"); }
function assertUnitAccess(session, unit, professional = null) {
  assertSession(session); assertUnit(unit);
  if (professional && (!professionals.has(professional) || !units.get(unit).professionals.includes(professional))) fail(400, "Profissional ou unidade inválidos.", "PROFESSIONAL_UNIT_INVALID");
  if (session.professional !== "Administrador" && professional && session.professional !== professional) fail(403, "Acesso financeiro negado.", "FINANCIAL_ACCESS_DENIED");
}
function key(value) { if (typeof value !== "string" || value.trim().length < 8 || value.length > 200) fail(400, "Informe uma chave de idempotência válida.", "IDEMPOTENCY_KEY_REQUIRED"); return value.trim(); }
function idem(body, operation, unit, session, action) {
  const value = key(body.idempotencyKey);
  const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const found = database.prepare("SELECT operation, request_hash, response_reference, actor_id, unit_id FROM payment_idempotency_keys WHERE key = ?").get(value);
  if (found) {
    if (found.operation !== operation || found.request_hash !== hash || found.actor_id !== session.professional || found.unit_id !== (unit || null)) fail(409, "Chave de idempotência reutilizada.", "IDEMPOTENCY_KEY_REUSED");
    return { ...JSON.parse(found.response_reference), idempotentReplay: true };
  }
  const result = database.transaction(() => {
    const response = action();
    database.prepare("INSERT INTO payment_idempotency_keys (key, operation, request_hash, response_reference, actor_id, unit_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(value, operation, hash, JSON.stringify(response), session.professional, unit || null, now());
    return response;
  }).immediate();
  return { ...result, idempotentReplay: false };
}
function registerRow(registerId) { const row = database.prepare("SELECT cr.*, u.code AS unit FROM cash_registers cr JOIN financial_units u ON u.id = cr.unit_id WHERE cr.id = ? AND cr.active = 1").get(registerId); if (!row) fail(404, "Caixa não encontrado.", "CASH_REGISTER_NOT_FOUND"); return row; }
function permission(unit, professional, action) {
  if (professional === "Administrador") return true;
  const row = database.prepare("SELECT can_open, can_close, can_operate FROM cash_operator_permissions WHERE unit_id = ? AND professional_id = ?").get(stable("unit", unit), stable("professional", professional));
  return Boolean(row && row[action]);
}
function assertOperator(session, unit, action) { assertUnitAccess(session, unit); if (!permission(unit, session.professional, action)) fail(403, "Profissional não autorizado para esta operação de caixa.", "CASH_PERMISSION_DENIED"); }
function openSession(unit) { return database.prepare("SELECT cs.*, cr.name AS register_name, u.code AS unit FROM cash_sessions cs JOIN cash_registers cr ON cr.id = cs.register_id JOIN financial_units u ON u.id = cr.unit_id WHERE u.code = ? AND cs.status = 'OPEN' LIMIT 1").get(unit); }
function sessionRow(sessionId, session, action = "can_operate") {
  const row = database.prepare("SELECT cs.*, cr.name AS register_name, u.code AS unit FROM cash_sessions cs JOIN cash_registers cr ON cr.id = cs.register_id JOIN financial_units u ON u.id = cr.unit_id WHERE cs.id = ?").get(sessionId);
  if (!row) fail(404, "Sessão de caixa não encontrada.", "CASH_SESSION_NOT_FOUND");
  assertOperator(session, row.unit, action); return row;
}
function cashExpected(sessionId) {
  const row = database.prepare(`SELECT opening_balance_cents + COALESCE(SUM(CASE WHEN type IN ('RECEIPT','SUPPLY') THEN amount_cents WHEN type IN ('WITHDRAWAL','CASH_EXPENSE','REFUND') THEN -amount_cents WHEN type = 'ADJUSTMENT' THEN amount_cents ELSE 0 END), 0) AS expectedCents FROM cash_sessions cs LEFT JOIN cash_movements cm ON cm.session_id = cs.id WHERE cs.id = ? GROUP BY cs.id`).get(sessionId);
  return row?.expectedCents ?? 0;
}

function listRegisters(filters, session) {
  assertSession(session); const clauses = []; const values = [];
  if (filters.unit) { assertUnitAccess(session, filters.unit); clauses.push("u.code = ?"); values.push(filters.unit); }
  if (session.professional !== "Administrador") { clauses.push("u.code IN (SELECT u2.code FROM financial_units u2 JOIN unit_professionals up ON up.unit_id = u2.id JOIN professionals p2 ON p2.id = up.professional_id WHERE p2.external_name = ?)"); values.push(session.professional); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return { registers: database.prepare(`SELECT cr.id, cr.name, u.code AS unit, cr.active FROM cash_registers cr JOIN financial_units u ON u.id = cr.unit_id ${where} ORDER BY u.code, cr.name`).all(...values) };
}
function createRegister(body, session) {
  if (session.professional !== "Administrador") fail(403, "Apenas o administrador pode cadastrar caixas.", "CASH_ADMIN_REQUIRED");
  assertUnit(body.unit); if (typeof body.name !== "string" || !body.name.trim()) fail(400, "Nome do caixa obrigatório.", "CASH_REGISTER_INVALID");
  const registerId = id("cash-register"); database.prepare("INSERT INTO cash_registers (id, unit_id, name) VALUES (?, ?, ?)").run(registerId, stable("unit", body.unit), body.name.trim());
  return { register: { id: registerId, unit: body.unit, name: body.name.trim() } };
}
function setPermission(body, session) {
  if (session.professional !== "Administrador") fail(403, "Apenas o administrador pode autorizar operadores.", "CASH_ADMIN_REQUIRED");
  assertUnit(body.unit); if (!professionals.has(body.professional) || !units.get(body.unit).professionals.includes(body.professional)) fail(400, "Profissional ou unidade inválidos.", "PROFESSIONAL_UNIT_INVALID");
  database.prepare(`INSERT INTO cash_operator_permissions (unit_id, professional_id, can_open, can_close, can_operate) VALUES (?, ?, ?, ?, ?) ON CONFLICT(unit_id, professional_id) DO UPDATE SET can_open=excluded.can_open, can_close=excluded.can_close, can_operate=excluded.can_operate`).run(stable("unit", body.unit), stable("professional", body.professional), body.canOpen ? 1 : 0, body.canClose ? 1 : 0, body.canOperate ? 1 : 0);
  return { ok: true };
}
function setPurchasePermission(body, session) { if(session.professional!=="Administrador") fail(403,"Apenas o administrador pode autorizar compras.","PURCHASE_PERMISSION_ADMIN_REQUIRED"); assertUnit(body.unit); if(!professionals.has(body.professional)||!units.get(body.unit).professionals.includes(body.professional)) fail(400,"Profissional ou unidade inválidos.","PROFESSIONAL_UNIT_INVALID"); database.prepare("INSERT INTO purchase_operator_permissions (unit_id,professional_id,can_purchase) VALUES (?,?,?) ON CONFLICT(unit_id,professional_id) DO UPDATE SET can_purchase=excluded.can_purchase").run(stable("unit",body.unit),stable("professional",body.professional),body.canPurchase?1:0); recordAudit(database,{actorId:session.professional,actorRole:"ADMIN",unitId:stable("unit",body.unit),action:"PURCHASE_PERMISSION_UPDATED",entityType:"PURCHASE_PERMISSION",entityId:`${body.professional}:${body.unit}`,reason:body.reason||null}); return {permission:{unit:body.unit,professional:body.professional,canPurchase:Boolean(body.canPurchase)}}; }
function openCash(body, session) {
  assertUnit(body.unit); assertCents(body.openingBalanceCents, { allowZero: true }); assertOperator(session, body.unit, "can_open");
  return idem(body, "CASH_OPEN", body.unit, session, () => database.transaction(() => {
    if (openSession(body.unit)) fail(409, "Já existe uma sessão de caixa aberta nesta unidade.", "CASH_ALREADY_OPEN");
    const register = body.registerId ? registerRow(body.registerId) : database.prepare("SELECT cr.* FROM cash_registers cr WHERE cr.unit_id = ? AND cr.active = 1 ORDER BY cr.name LIMIT 1").get(stable("unit", body.unit));
    if (!register || (body.registerId && register.unit !== body.unit)) fail(409, "Cadastre ou selecione um caixa ativo da unidade.", "CASH_REGISTER_REQUIRED");
    const sessionId = id("cash-session"); const timestamp = now();
    database.prepare("INSERT INTO cash_sessions (id, register_id, opened_by, opened_at, opening_balance_cents, status) VALUES (?, ?, ?, ?, ?, 'OPEN')").run(sessionId, register.id, session.professional, timestamp, body.openingBalanceCents);
    database.prepare("INSERT INTO cash_movements (id, session_id, type, amount_cents, reason, created_by, created_at, origin_type, origin_id) VALUES (?, ?, 'OPENING', ?, ?, ?, ?, 'CASH_SESSION', ?)").run(id("cash-movement"), sessionId, body.openingBalanceCents, body.reason || "Saldo inicial", session.professional, timestamp, sessionId);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", unitId: register.unit_id, action: "CASH_OPENED", entityType: "CASH_SESSION", entityId: sessionId, reason: body.reason || null });
    return { session: { id: sessionId, registerId: register.id, unit: body.unit, openingBalanceCents: body.openingBalanceCents, status: "OPEN" } };
  })());
}
function listSessions(filters, session) {
  assertSession(session); const clauses = []; const values = [];
  if (filters.unit) { assertUnitAccess(session, filters.unit); clauses.push("u.code = ?"); values.push(filters.unit); }
  if (session.professional !== "Administrador") { clauses.push("(cs.opened_by = ? OR u.code IN (SELECT u2.code FROM financial_units u2 JOIN unit_professionals up ON up.unit_id=u2.id JOIN professionals p ON p.id=up.professional_id WHERE p.external_name=?))"); values.push(session.professional, session.professional); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = database.prepare(`SELECT cs.id, u.code AS unit, cr.name AS registerName, cs.opened_by AS openedBy, cs.opened_at AS openedAt, cs.opening_balance_cents AS openingBalanceCents, cs.status, cs.closed_by AS closedBy, cs.closed_at AS closedAt, cs.counted_balance_cents AS countedBalanceCents, cs.difference_cents AS differenceCents FROM cash_sessions cs JOIN cash_registers cr ON cr.id=cs.register_id JOIN financial_units u ON u.id=cr.unit_id ${where} ORDER BY cs.opened_at DESC`).all(...values);
  return { sessions: rows };
}
function getSession(sessionId, session) { const row = sessionRow(sessionId, session); return { session: { ...row, expectedCents: cashExpected(sessionId) }, movements: database.prepare("SELECT id, type, amount_cents AS amountCents, payment_id AS paymentId, reason, created_by AS createdBy, created_at AS createdAt, origin_type AS originType, origin_id AS originId FROM cash_movements WHERE session_id = ? ORDER BY created_at, rowid").all(sessionId) }; }
function movement(sessionId, body, session) {
  const row = sessionRow(sessionId, session); if (row.status !== "OPEN") fail(409, "O caixa está fechado.", "CASH_CLOSED");
  if (!["SUPPLY", "WITHDRAWAL", "CASH_EXPENSE", "ADJUSTMENT"].includes(body.type)) fail(400, "Tipo de movimentação inválido.", "CASH_MOVEMENT_INVALID");
  assertCents(body.amountCents); if (typeof body.reason !== "string" || !body.reason.trim()) fail(400, "Informe o motivo.", "CASH_REASON_REQUIRED");
  return idem(body, "CASH_MOVEMENT", row.unit, session, () => database.transaction(() => {
    const movementId = id("cash-movement"); database.prepare("INSERT INTO cash_movements (id, session_id, type, amount_cents, reason, created_by, created_at, origin_type, origin_id, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?, 'MANUAL', ?, ?)").run(movementId, sessionId, body.type, body.amountCents, body.reason.trim(), session.professional, now(), movementId, body.idempotencyKey);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", unitId: stable("unit", row.unit), action: "CASH_MOVEMENT_RECORDED", entityType: "CASH_MOVEMENT", entityId: movementId, reason: body.reason.trim() });
    return { movement: { id: movementId, sessionId, type: body.type, amountCents: body.amountCents, reason: body.reason.trim() } };
  })());
}
function closeCash(sessionId, body, session) {
  const row = sessionRow(sessionId, session, "can_close"); if (row.status !== "OPEN") fail(409, "O caixa já está fechado.", "CASH_ALREADY_CLOSED");
  assertCents(body.countedBalanceCents, { allowZero: true }); const expected = cashExpected(sessionId); const difference = body.countedBalanceCents - expected;
  if (difference !== 0 && (typeof body.notes !== "string" || !body.notes.trim())) fail(400, "Informe justificativa para a diferença de caixa.", "CASH_DIFFERENCE_REASON_REQUIRED");
  return idem(body, "CASH_CLOSE", row.unit, session, () => database.transaction(() => {
    const timestamp = now(); database.prepare("INSERT INTO cash_reconciliations (id, session_id, expected_cents, counted_cents, difference_cents, notes, confirmed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id("cash-reconciliation"), sessionId, expected, body.countedBalanceCents, difference, body.notes?.trim() || null, session.professional, timestamp);
    database.prepare("UPDATE cash_sessions SET status='CLOSED', closed_by=?, closed_at=?, counted_balance_cents=?, difference_cents=? WHERE id=? AND status='OPEN'").run(session.professional, timestamp, body.countedBalanceCents, difference, sessionId);
    recordAudit(database, { actorId: session.professional, actorRole: "ADMIN", unitId: stable("unit", row.unit), action: "CASH_CLOSED", entityType: "CASH_SESSION", entityId: sessionId, reason: body.notes || null });
    return { session: { id: sessionId, status: "CLOSED", expectedCents: expected, countedBalanceCents: body.countedBalanceCents, differenceCents: difference } };
  })());
}

function listCategories(session) { if (session.professional !== "Administrador") fail(403, "Acesso administrativo necessário.", "FINANCIAL_ACCESS_DENIED"); return { categories: database.prepare("SELECT id, name, kind, active FROM expense_categories ORDER BY name").all() }; }
function createCategory(body, session) { if (session.professional !== "Administrador") fail(403, "Acesso administrativo necessário.", "FINANCIAL_ACCESS_DENIED"); if (typeof body.name !== "string" || !body.name.trim()) fail(400, "Categoria inválida.", "EXPENSE_CATEGORY_INVALID"); const categoryId=id("expense-category"); database.prepare("INSERT INTO expense_categories (id,name,kind) VALUES (?,?,?)").run(categoryId,body.name.trim(),body.kind||"GENERAL"); return { category: { id: categoryId, name: body.name.trim(), kind: body.kind||"GENERAL" } }; }
function createPayable(body, session) {
  if (session.professional !== "Administrador") fail(403, "Apenas o administrador pode cadastrar despesas.", "EXPENSE_ADMIN_REQUIRED"); assertUnit(body.unit); assertCents(body.amountCents, { allowZero: false });
  if (typeof body.description !== "string" || !body.description.trim() || typeof body.dueOn !== "string" || typeof body.competenceOn !== "string") fail(400, "Dados da obrigação inválidos.", "PAYABLE_INVALID");
  const category = database.prepare("SELECT id FROM expense_categories WHERE id = ? AND active = 1").get(body.categoryId); if (!category) fail(400, "Categoria inválida.", "EXPENSE_CATEGORY_INVALID");
  if (body.recurrenceKey && database.prepare("SELECT id FROM payables WHERE recurrence_key = ?").get(body.recurrenceKey)) fail(409, "A recorrência já gerou esta obrigação.", "PAYABLE_RECURRENCE_DUPLICATE");
  const count = Math.max(1, Math.min(120, Number(body.installments) || 1)); const amounts = distribute(body.amountCents, Array.from({ length: count }, () => 1));
  return idem(body, "PAYABLE_CREATE", body.unit, session, () => database.transaction(() => {
    const payableId=id("payable"); database.prepare("INSERT INTO payables (id,unit_id,category_id,description,supplier_snapshot,amount_cents,due_on,competence_on,recurrence_rule,status,created_by,recurrence_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(payableId,stable("unit",body.unit),category.id,body.description.trim(),body.supplier||null,body.amountCents,body.dueOn,body.competenceOn,body.recurrenceRule||null,"OPEN",session.professional,body.recurrenceKey||null);
    const insert=database.prepare("INSERT INTO payable_installments (id,payable_id,sequence,due_on,amount_cents,status) VALUES (?,?,?,?,?,'OPEN')"); amounts.forEach((amount,index)=>insert.run(id("installment"),payableId,index+1,body.installmentDueDates?.[index]||body.dueOn,amount));
    recordAudit(database,{actorId:session.professional,actorRole:"ADMIN",unitId:stable("unit",body.unit),action:"PAYABLE_CREATED",entityType:"PAYABLE",entityId:payableId}); return { payable: payableView(payableId) };
  })());
}
function payableView(payableId) { const payable=database.prepare("SELECT p.id,u.code AS unit,p.description,p.amount_cents AS amountCents,p.due_on AS dueOn,p.competence_on AS competenceOn,p.status,p.recurrence_rule AS recurrenceRule FROM payables p JOIN financial_units u ON u.id=p.unit_id WHERE p.id=?").get(payableId); return { ...payable, installments: database.prepare("SELECT id,sequence,due_on AS dueOn,amount_cents AS amountCents,status FROM payable_installments WHERE payable_id=? ORDER BY sequence").all(payableId) }; }
function listPayables(filters, session) { if (session.professional !== "Administrador") fail(403,"Acesso administrativo necessário.","FINANCIAL_ACCESS_DENIED"); const clauses=[];const values=[];if(filters.unit){assertUnit(filters.unit);clauses.push("u.code=?");values.push(filters.unit);}if(filters.status){clauses.push("p.status=?");values.push(filters.status);}const where=clauses.length?`WHERE ${clauses.join(" AND ")}`:"";return {payables:database.prepare(`SELECT p.id,u.code AS unit,p.description,p.amount_cents AS amountCents,p.due_on AS dueOn,p.competence_on AS competenceOn,p.status FROM payables p JOIN financial_units u ON u.id=p.unit_id ${where} ORDER BY p.due_on`).all(...values)}; }
function listPayablesWithInstallments(filters, session) { if (session.professional !== "Administrador") fail(403, "Acesso administrativo.", "FINANCIAL_ACCESS_DENIED"); const clauses=[]; const values=[]; if(filters.unit){assertUnit(filters.unit); clauses.push("u.code=?"); values.push(filters.unit);} if(filters.status){clauses.push("p.status=?"); values.push(filters.status);} const where=clauses.length?`WHERE ${clauses.join(" AND ")}`:""; const payables=database.prepare(`SELECT p.id,u.code AS unit,p.description,p.amount_cents AS amountCents,p.due_on AS dueOn,p.competence_on AS competenceOn,p.status FROM payables p JOIN financial_units u ON u.id=p.unit_id ${where} ORDER BY p.due_on`).all(...values); return { payables: payables.map((payable) => ({ ...payable, installments: database.prepare("SELECT id,sequence,due_on AS dueOn,amount_cents AS amountCents,status FROM payable_installments WHERE payable_id=? ORDER BY sequence").all(payable.id) })) }; }
function renegotiatePayable(payableId, body, session) {
  if(session.professional!=="Administrador") fail(403,"Apenas o administrador pode renegociar contas.","PAYABLE_RENEGOTIATION_ADMIN_REQUIRED");
  if(typeof body.reason!=="string"||!body.reason.trim()||!Array.isArray(body.installments)||!body.installments.length) fail(400,"Informe justificativa e novas parcelas.","PAYABLE_RENEGOTIATION_INVALID");
  const payable=database.prepare("SELECT p.*,u.code AS unit FROM payables p JOIN financial_units u ON u.id=p.unit_id WHERE p.id=?").get(payableId); if(!payable) fail(404,"Conta a pagar não encontrada.","PAYABLE_NOT_FOUND");
  const current=database.prepare("SELECT * FROM payable_installments WHERE payable_id=? ORDER BY sequence").all(payableId); const paid=current.filter((part)=>part.status==="PAID"); const pending=current.filter((part)=>!["PAID","CANCELED"].includes(part.status)); const pendingCents=pending.reduce((sum,part)=>sum+part.amount_cents,0);
  if(body.installments.some((part)=>!Number.isSafeInteger(part.amountCents)||part.amountCents<=0||typeof part.dueOn!=="string")||body.installments.reduce((sum,part)=>sum+part.amountCents,0)!==pendingCents) fail(400,"Novas parcelas devem preservar o saldo pendente.","PAYABLE_RENEGOTIATION_TOTAL_INVALID");
  return database.transaction(()=>{ const idValue=id("payable-renegotiation"), original=JSON.stringify(pending.map((part)=>({id:part.id,sequence:part.sequence,dueOn:part.due_on,amountCents:part.amount_cents,status:part.status}))), created=[]; pending.forEach((part,index)=>{ const next=body.installments[index]; if(next){ database.prepare("UPDATE payable_installments SET due_on=?,amount_cents=? WHERE id=?").run(next.dueOn,next.amountCents,part.id); created.push({id:part.id,sequence:part.sequence,dueOn:next.dueOn,amountCents:next.amountCents,status:part.status}); } else database.prepare("UPDATE payable_installments SET status='CANCELED' WHERE id=?").run(part.id); }); for(let i=pending.length;i<body.installments.length;i++){const next=body.installments[i], iid=id("installment");database.prepare("INSERT INTO payable_installments (id,payable_id,sequence,due_on,amount_cents,status) VALUES (?,?,?,?,?,'OPEN')").run(iid,payableId,paid.length+i+1,next.dueOn,next.amountCents);created.push({id:iid,sequence:paid.length+i+1,dueOn:next.dueOn,amountCents:next.amountCents,status:"OPEN"});} const newJson=JSON.stringify(created); database.prepare("INSERT INTO payable_renegotiations (id,payable_id,reason,original_json,new_json,created_by,created_at) VALUES (?,?,?,?,?,?,?)").run(idValue,payableId,body.reason.trim(),original,newJson,session.professional,now()); recordAudit(database,{actorId:session.professional,actorRole:"ADMIN",unitId:stable("unit",payable.unit),action:"PAYABLE_RENEGOTIATED",entityType:"PAYABLE",entityId:payableId,reason:body.reason.trim()}); return {payable:payableView(payableId),renegotiation:{id:idValue,reason:body.reason.trim()}}; })();
}
function payInstallment(payableId, body, session) {
  if(session.professional!=="Administrador") fail(403,"Apenas o administrador pode pagar despesas.","EXPENSE_ADMIN_REQUIRED"); assertCents(body.amountCents); if (!["CASH", "PIX", "CREDIT_CARD", "DEBIT_CARD"].includes(body.method)) fail(400, "Método de pagamento inválido.", "EXPENSE_PAYMENT_METHOD_INVALID"); const installment=database.prepare("SELECT pi.*,p.unit_id,p.status AS payable_status,u.code AS unit FROM payable_installments pi JOIN payables p ON p.id=pi.payable_id JOIN financial_units u ON u.id=p.unit_id WHERE pi.id=? AND p.id=?").get(body.installmentId,payableId); if(!installment) fail(404,"Parcela não encontrada.","INSTALLMENT_NOT_FOUND");
  return idem(body,"EXPENSE_PAYMENT",installment.unit,session,()=>database.transaction(()=>{ const paid=database.prepare("SELECT COALESCE(SUM(amount_cents),0) AS value FROM expense_payments WHERE installment_id=?").get(installment.id).value; if(body.amountCents>installment.amount_cents-paid) fail(409,"Pagamento supera o saldo da parcela.","PAYMENT_EXCEEDS_BALANCE"); let cashMovementId=null; if(body.method==="CASH"){const cs=openSession(installment.unit);if(!cs)fail(409,"Abra o caixa da unidade.","CASH_CLOSED");cashMovementId=id("cash-movement");database.prepare("INSERT INTO cash_movements (id,session_id,type,amount_cents,reason,created_by,created_at,origin_type,origin_id,idempotency_key) VALUES (?,?, 'CASH_EXPENSE',?,?,?,?,'EXPENSE_PAYMENT',?,?)").run(cashMovementId,cs.id,body.amountCents,`Despesa: ${payableView(payableId).description}`,session.professional,now(),cashMovementId,body.idempotencyKey); } const paymentId=id("expense-payment");database.prepare("INSERT INTO expense_payments (id,installment_id,method,amount_cents,paid_at,cash_movement_id,created_by,idempotency_key) VALUES (?,?,?,?,?,?,?,?)").run(paymentId,installment.id,body.method,body.amountCents,now(),cashMovementId,session.professional,body.idempotencyKey);const total=paid+body.amountCents;database.prepare("UPDATE payable_installments SET status=? WHERE id=?").run(total===installment.amount_cents?"PAID":"PARTIALLY_PAID",installment.id);const open=database.prepare("SELECT COUNT(*) AS c FROM payable_installments WHERE payable_id=? AND status NOT IN ('PAID','CANCELED')").get(payableId).c;database.prepare("UPDATE payables SET status=? WHERE id=?").run(open?"PARTIALLY_PAID":"PAID",payableId);recordAudit(database,{actorId:session.professional,actorRole:"ADMIN",unitId:installment.unit_id,action:"EXPENSE_PAYMENT_RECORDED",entityType:"EXPENSE_PAYMENT",entityId:paymentId});return {payment:{id:paymentId,amountCents:body.amountCents,method:body.method},payable:payableView(payableId)}; })());
}
function listReceivables(filters, session) {
  assertSession(session); const clauses=[]; const values=[];
  if(filters.unit){assertUnitAccess(session,filters.unit);clauses.push("u.code=?");values.push(filters.unit);}
  if(session.professional!=="Administrador"){clauses.push("p.external_name=?");values.push(session.professional);}
  if(filters.professional){if(session.professional!=="Administrador"&&filters.professional!==session.professional)fail(403,"Acesso financeiro negado.","FINANCIAL_ACCESS_DENIED");clauses.push("p.external_name=?");values.push(filters.professional);}
  if(filters.status){clauses.push("r.status=?");values.push(filters.status);}
  if(filters.overdue === "true"){clauses.push("r.due_at < ? AND r.status IN ('OPEN','PARTIALLY_PAID')");values.push(now());}
  const where=clauses.length?`WHERE ${clauses.join(" AND ")}`:""; const page=Math.max(1,Number(filters.page)||1); const pageSize=Math.min(100,Math.max(1,Number(filters.pageSize)||25));
  const from=`FROM receivables r JOIN attendances a ON a.id=r.attendance_id JOIN financial_units u ON u.id=r.unit_id JOIN professionals p ON p.id=a.professional_id ${where}`;
  const total=database.prepare(`SELECT COUNT(*) AS count ${from}`).get(...values).count;
  const rows=database.prepare(`SELECT r.id,r.attendance_id AS attendanceId,u.code AS unit,p.external_name AS professional,r.amount_cents AS amountCents,r.due_at AS dueAt,r.status,COALESCE((SELECT SUM(CASE WHEN p2.status IN ('CONFIRMED','SETTLED','PARTIALLY_REFUNDED') THEN p2.amount_cents-COALESCE((SELECT SUM(ref.amount_cents) FROM refunds ref WHERE ref.payment_id=p2.id AND ref.status='COMPLETED'),0) ELSE 0 END) FROM payments p2 WHERE p2.receivable_id=r.id),0) AS receivedCents,COALESCE((SELECT SUM(p3.amount_cents) FROM payments p3 WHERE p3.receivable_id=r.id AND p3.status='PENDING'),0) AS reservedCents ${from} ORDER BY r.due_at LIMIT ? OFFSET ?`).all(...values,pageSize,(page-1)*pageSize);
  return {receivables:rows.map((row)=>({...row,balanceCents:row.amountCents-row.receivedCents}),),page,pageSize,total};
}
function refundPayment(paymentId, body, session) { if(session.professional!=="Administrador")fail(403,"Apenas o administrador pode estornar pagamentos.","REFUND_ADMIN_REQUIRED");if(typeof body.reason!=="string"||!body.reason.trim())fail(400,"Justificativa obrigatória.","REFUND_REASON_REQUIRED");assertCents(body.amountCents);const payment=database.prepare("SELECT p.*,r.id AS receivable_id,r.amount_cents AS receivable_amount,r.unit_id,u.code AS unit FROM payments p JOIN receivables r ON r.id=p.receivable_id JOIN financial_units u ON u.id=r.unit_id WHERE p.id=?").get(paymentId);if(!payment)fail(404,"Pagamento não encontrado.","PAYMENT_NOT_FOUND");return idem(body,"PAYMENT_REFUND",payment.unit,session,()=>database.transaction(()=>{const refunded=database.prepare("SELECT COALESCE(SUM(amount_cents),0) AS value FROM refunds WHERE payment_id=? AND status='COMPLETED'").get(paymentId).value;if(body.amountCents>payment.amount_cents-refunded)fail(409,"Estorno supera o valor recebido disponível.","REFUND_EXCEEDS_BALANCE");let cashMovementId=null;if(payment.method==='CASH'){const cs=openSession(payment.unit);if(!cs)fail(409,"Abra o caixa para devolver dinheiro.","CASH_CLOSED");cashMovementId=id("cash-movement");database.prepare("INSERT INTO cash_movements (id,session_id,type,amount_cents,reason,created_by,created_at,origin_type,origin_id,idempotency_key) VALUES (?,?, 'REFUND',?,?,?,?,'REFUND',?,?)").run(cashMovementId,cs.id,body.amountCents,body.reason.trim(),session.professional,now(),cashMovementId,body.idempotencyKey);}const refundId=id("refund");database.prepare("INSERT INTO refunds (id,payment_id,amount_cents,status,reason,requested_by,completed_at,idempotency_key) VALUES (?,?,?,'COMPLETED',?,?,?,?)").run(refundId,paymentId,body.amountCents,body.reason.trim(),session.professional,now(),body.idempotencyKey);const total=refunded+body.amountCents;database.prepare("UPDATE payments SET status=? WHERE id=?").run(total===payment.amount_cents?'REFUNDED':'PARTIALLY_REFUNDED',paymentId);const received=database.prepare("SELECT COALESCE(SUM(p.amount_cents-COALESCE((SELECT SUM(r.amount_cents) FROM refunds r WHERE r.payment_id=p.id AND r.status='COMPLETED'),0)),0) AS value FROM payments p WHERE p.receivable_id=? AND p.status IN ('CONFIRMED','SETTLED','PARTIALLY_REFUNDED')").get(payment.receivable_id).value;database.prepare("UPDATE receivables SET status=? WHERE id=?").run(received>=payment.receivable_amount?'PAID':received>0?'PARTIALLY_PAID':'OPEN',payment.receivable_id);recordAudit(database,{actorId:session.professional,actorRole:"ADMIN",unitId:payment.unit_id,action:"PAYMENT_REFUNDED",entityType:"REFUND",entityId:refundId,reason:body.reason.trim()});return {refund:{id:refundId,paymentId,amountCents:body.amountCents,status:"COMPLETED"},cashMovementId}; })()); }

module.exports = { CashError, listRegisters, createRegister, setPermission, setPurchasePermission, openCash, listSessions, getSession, movement, closeCash, listCategories, createCategory, createPayable, listPayables: listPayablesWithInstallments, payInstallment, renegotiatePayable, listReceivables, refundPayment };
