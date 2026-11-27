const database = require("./database");
const bookingConfig = require("../scripts/booking-config");
const zlib = require("node:zlib");
const { Buffer } = require("node:buffer");

const RECEIVED = ["CONFIRMED", "SETTLED"];
class DashboardError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code; } }
const money = (cents) => Number(cents || 0) / 100;
const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);

function dateRange(filters = {}) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: bookingConfig.timezone }).format(new Date());
  let from = filters.from || today;
  let to = filters.to || today;
  if (filters.period === "7d") { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 6); from = d.toISOString().slice(0, 10); }
  if (filters.period === "month") from = `${today.slice(0, 8)}01`;
  if (filters.period === "previous-month") { const d = new Date(`${today.slice(0, 8)}01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); from = d.toISOString().slice(0, 10); to = new Date(`${today.slice(0, 8)}01T12:00:00Z`); to.setUTCDate(0); to = to.toISOString().slice(0, 10); }
  if (filters.period === "year") from = `${today.slice(0, 4)}-01-01`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Error("DASHBOARD_DATE_INVALID");
  return { from, to };
}

function access(session, filters) {
  if (!session || typeof session.professional !== "string") throw new DashboardError(401, "Autenticação necessária.", "AUTHENTICATION_REQUIRED");
  const admin = session.professional === "Administrador";
  const unit = filters.unit || null;
  const allowed = bookingConfig.units.filter((item) => admin || item.professionals.includes(session.professional)).map((item) => item.id);
  if (unit && !allowed.includes(unit)) throw new DashboardError(403, "Acesso financeiro negado.", "FINANCIAL_ACCESS_DENIED");
  return { admin, unit, allowed, professional: admin ? (filters.professional || null) : session.professional };
}

function whereFor(prefix, accessInfo, filters = {}) {
  const clauses = [`${prefix}.created_at >= ?`, `${prefix}.created_at < datetime(?, '+1 day')`];
  const values = [filters.from, filters.to];
  if (accessInfo.unit) { clauses.push(`${prefix}.unit_id = (SELECT id FROM financial_units WHERE code = ?)`); values.push(accessInfo.unit); }
  else if (!accessInfo.admin) { clauses.push(`${prefix}.unit_id IN (SELECT id FROM financial_units WHERE code IN (${accessInfo.allowed.map(() => "?").join(",")}))`); values.push(...accessInfo.allowed); }
  if (accessInfo.professional) { clauses.push(`${prefix}.professional_id = (SELECT id FROM professionals WHERE external_name = ?)`); values.push(accessInfo.professional); }
  return { sql: clauses.join(" AND "), values };
}

function dashboard(filters = {}, session, includeComparison = true) {
  const range = dateRange(filters);
  const accessInfo = access(session, filters);
  const scoped = { ...filters, ...range };
  const attendanceWhere = whereFor("a", accessInfo, scoped);
  const completed = database.prepare(`SELECT a.id,a.unit_id,a.professional_id,a.total_cents,a.subtotal_cents,a.discount_cents,a.completed_at FROM attendances a WHERE a.status='COMPLETED' AND ${attendanceWhere.sql}`).all(...attendanceWhere.values);
  const ids = completed.map((row) => row.id);
  const placeholders = ids.length ? ids.map(() => "?").join(",") : "NULL";
  const items = ids.length ? database.prepare(`SELECT ai.*,a.unit_id,a.professional_id FROM attendance_items ai JOIN attendances a ON a.id=ai.attendance_id WHERE ai.attendance_id IN (${placeholders})`).all(...ids) : [];
  const payments = ids.length ? database.prepare(`SELECT p.*,r.attendance_id,r.unit_id FROM payments p JOIN receivables r ON r.id=p.receivable_id WHERE r.attendance_id IN (${placeholders})`).all(...ids) : [];
  const received = payments.filter((row) => RECEIVED.includes(row.status));
  const attendanceIds = new Set(ids);
  const payableClauses = ["p.competence_on >= ?", "p.competence_on <= ?"];
  const payableValues = [range.from, range.to];
  if (accessInfo.unit) { payableClauses.push("p.unit_id = (SELECT id FROM financial_units WHERE code = ?)"); payableValues.push(accessInfo.unit); }
  else if (!accessInfo.admin) { payableClauses.push(`p.unit_id IN (SELECT id FROM financial_units WHERE code IN (${accessInfo.allowed.map(() => "?").join(",")}))`); payableValues.push(...accessInfo.allowed); }
  const payables = database.prepare(`SELECT p.* FROM payables p WHERE ${payableClauses.join(" AND ")}`).all(...payableValues);
  const payableIds = payables.map((row) => row.id);
  const installments = payableIds.length ? database.prepare(`SELECT pi.*,p.unit_id FROM payable_installments pi JOIN payables p ON p.id=pi.payable_id WHERE pi.payable_id IN (${payableIds.map(() => "?").join(",")})`).all(...payableIds) : [];
  const installmentIds = installments.map((row) => row.id);
  const expensePayments = installmentIds.length ? database.prepare(`SELECT ep.*,pi.payable_id,p.unit_id FROM expense_payments ep JOIN payable_installments pi ON pi.id=ep.installment_id JOIN payables p ON p.id=pi.payable_id WHERE ep.paid_at >= ? AND ep.paid_at < datetime(?, '+1 day') AND ep.installment_id IN (${installmentIds.map(() => "?").join(",")})`).all(range.from, range.to, ...installmentIds) : [];
  const commissions = accessInfo.professional ? database.prepare("SELECT ce.* FROM commission_entries ce WHERE ce.professional_id=(SELECT id FROM professionals WHERE external_name=?) AND ce.generated_at>=? AND ce.generated_at<datetime(?, '+1 day')").all(accessInfo.professional, range.from, range.to) : database.prepare("SELECT ce.* FROM commission_entries ce WHERE ce.generated_at>=? AND ce.generated_at<datetime(?, '+1 day')").all(range.from, range.to);
  const fees = database.prepare(`SELECT COALESCE(SUM(pt.fee_cents),0) AS value FROM provider_transactions pt WHERE pt.confirmed_at >= ? AND pt.confirmed_at < datetime(?, '+1 day')`).get(range.from, range.to).value;
  const gross = sum(completed, "subtotal_cents");
  const discounts = sum(completed, "discount_cents");
  const net = sum(completed, "total_cents");
  const receivedCents = sum(received, "amount_cents");
  const expenseCents = sum(payables, "amount_cents");
  const paidExpenseCents = sum(expensePayments, "amount_cents");
  const cmv = items.filter((item) => item.item_type === "PRODUCT").reduce((total, item) => total + item.quantity * item.cost_cents_snapshot, 0);
  const commissionGenerated = sum(commissions, "amount_cents");
  const commissionPaid = sum(commissions.filter((row) => row.status === "PAID"), "amount_cents");
  const pendingReceivable = Math.max(0, net - receivedCents);
  const revenueSeries = completed.reduce((days, row) => { const day = (row.completed_at || row.created_at).slice(0, 10); days[day] = (days[day] || 0) + row.total_cents; return days; }, {});
  const expenseSeries = payables.reduce((days, row) => { days[row.competence_on] = (days[row.competence_on] || 0) + row.amount_cents; return days; }, {});
  const cashSeries = received.reduce((days, row) => { const day = (row.received_at || row.created_at || "").slice(0, 10); days[day] = (days[day] || 0) + row.amount_cents; return days; }, {});
  const commissionSeries = commissions.reduce((days, row) => { const day = (row.generated_at || "").slice(0, 10); days[day] = (days[day] || 0) + row.amount_cents; return days; }, {});
  const toSeries = (values) => Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([day, cents]) => ({ day, cents }));
  const methods = database.prepare(`SELECT p.method,SUM(p.amount_cents) AS cents FROM payments p JOIN receivables r ON r.id=p.receivable_id WHERE p.status IN ('CONFIRMED','SETTLED') AND r.attendance_id IN (${placeholders}) GROUP BY p.method`).all(...ids);
  const byUnit = database.prepare(`SELECT u.code AS unit,SUM(a.total_cents) AS cents,COUNT(*) AS attendances FROM attendances a JOIN financial_units u ON u.id=a.unit_id WHERE a.status='COMPLETED' AND ${attendanceWhere.sql} GROUP BY u.code`).all(...attendanceWhere.values);
  const byProfessional = database.prepare(`SELECT pr.external_name AS professional,SUM(a.total_cents) AS cents,COUNT(*) AS attendances FROM attendances a JOIN professionals pr ON pr.id=a.professional_id WHERE a.status='COMPLETED' AND ${attendanceWhere.sql} GROUP BY pr.external_name`).all(...attendanceWhere.values);
  const overdue = installments.filter((row) => row.due_on < range.to && row.status !== "PAID").length;
  const inventory = database.prepare(`SELECT COALESCE(SUM(CASE WHEN ib.quantity_on_hand<=ib.minimum_quantity THEN 1 ELSE 0 END),0) AS low,COALESCE(SUM(ib.quantity_on_hand*ib.average_cost_cents),0) AS value FROM inventory_balances ib JOIN inventory_locations l ON l.id=ib.location_id WHERE l.unit_id IN (${accessInfo.unit ? "(SELECT id FROM financial_units WHERE code=?)" : accessInfo.allowed.map(() => "(SELECT id FROM financial_units WHERE code=?)").join(",")})`).get(...(accessInfo.unit ? [accessInfo.unit] : accessInfo.allowed));
  const metrics = { grossRevenueCents:gross, discountsCents:discounts, netRevenueCents:net, confirmedReceiptsCents:receivedCents, settledReceiptsCents:sum(received.filter((row) => row.status === "SETTLED"), "amount_cents"), pendingReceivablesCents:pendingReceivable, pendingPaymentsCents:sum(payments.filter((row) => row.status === "PENDING"), "amount_cents"), expensesIncurredCents:expenseCents, expensesPaidCents:paidExpenseCents, commissionsGeneratedCents:commissionGenerated, commissionsPendingCents:sum(commissions.filter((row) => ["GENERATED","PENDING"].includes(row.status)), "amount_cents"), commissionsPaidCents:commissionPaid, paymentFeesCents:Number(fees||0), cogsCents:cmv, inventoryValueCents:Number(inventory.value||0), competenceResultCents:net - expenseCents - commissionGenerated - Number(fees||0) - cmv, cashResultCents:receivedCents - paidExpenseCents - commissionPaid, operatingResultCents:net - expenseCents - commissionGenerated - Number(fees||0) - cmv, cashFlowCents:receivedCents - paidExpenseCents - commissionPaid, completedAttendances:completed.length, productsSold:items.filter((item) => item.item_type === "PRODUCT").reduce((total,item)=>total+item.quantity,0), overduePayables:overdue, lowStockProducts:Number(inventory.low||0), averageTicketCents:completed.length ? Math.round(net/completed.length) : 0 };
  const comparison = includeComparison ? (() => { const start = new Date(`${range.from}T12:00:00Z`); const end = new Date(`${range.to}T12:00:00Z`); const days = Math.round((end - start) / 86400000) + 1; const previousTo = new Date(start); previousTo.setUTCDate(previousTo.getUTCDate() - 1); const previousFrom = new Date(previousTo); previousFrom.setUTCDate(previousFrom.getUTCDate() - days + 1); const from = previousFrom.toISOString().slice(0, 10); const to = previousTo.toISOString().slice(0, 10); return { period: { from, to }, metrics: dashboard({ ...filters, period: "custom", from, to }, session, false).metrics }; })() : null;
  return { period: range, simulation: true, regime: { competence: "Atendimentos concluídos, despesas incorridas, comissões geradas, taxas e CMV", cash: "Recebimentos confirmados, despesas pagas e comissões pagas" }, metrics, comparison, charts: { revenue:toSeries(revenueSeries), expenses:toSeries(expenseSeries), cashFlow:toSeries(cashSeries), commissions:toSeries(commissionSeries), receiptsByMethod:methods, byUnit, byProfessional }, scope: { admin:accessInfo.admin, unit:accessInfo.unit, professional:accessInfo.professional } };
}

function professionalMetrics(metrics) { const allowed = ["grossRevenueCents", "discountsCents", "netRevenueCents", "confirmedReceiptsCents", "settledReceiptsCents", "pendingReceivablesCents", "commissionsGeneratedCents", "commissionsPendingCents", "commissionsPaidCents", "completedAttendances", "productsSold", "averageTicketCents"]; return Object.fromEntries(allowed.map((key) => [key, metrics[key]])); }
function publicDashboard(filters, session) { const data = dashboard(filters, session); if (session.professional === "Administrador" && !filters.professional) return data; return { ...data, regime: { competence: "Atendimentos concluídos e recebimentos do profissional", cash: "Recebimentos do profissional" }, metrics: professionalMetrics(data.metrics), comparison: data.comparison ? { ...data.comparison, metrics: professionalMetrics(data.comparison.metrics) } : null, charts: { revenue: data.charts.revenue, expenses: [], cashFlow: data.charts.cashFlow, commissions: data.charts.commissions, receiptsByMethod: data.charts.receiptsByMethod, byUnit: data.charts.byUnit, byProfessional: data.charts.byProfessional } }; }
function report(reportName, filters, session) {
  if (!session || session.professional !== "Administrador") throw new DashboardError(403, "Exportações financeiras são exclusivas do administrador.", "FINANCIAL_EXPORT_ADMIN_REQUIRED");
  const data = dashboard(filters, session);
  const rows = [["Indicador", "Valor"], ...Object.entries(data.metrics).map(([key, value]) => [key, value])];
  if (reportName === "revenue") rows.push(["Receita por dia", ""], ...data.charts.revenue.map((row) => [row.day, row.cents]));
  if (reportName === "cash-flow") rows.push(["Recebimentos por método", ""], ...data.charts.receiptsByMethod.map((row) => [row.method, row.cents]));
  if (reportName === "commissions") rows.push(["Comissões pendentes", data.metrics.commissionsPendingCents]);
  if (reportName === "inventory") rows.push(["Produtos abaixo do mínimo", data.metrics.lowStockProducts]);
  if (reportName === "expenses") rows.push(["Despesas pagas", data.metrics.expensesPaidCents]);
  if (reportName === "attendances") rows.push(["Atendimentos concluídos", data.metrics.completedAttendances]);
  return { data, rows };
}

function escapeXml(value) { return String(value ?? "").replace(/[<>&'\"]/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", "\"": "&quot;" }[char])); }
function crc32(buffer) { let crc = 0xffffffff; for (const byte of buffer) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ 0xffffffff) >>> 0; }
function zip(entries) {
  const locals = []; const central = []; let offset = 0;
  for (const entry of entries) { const raw = Buffer.from(entry.data); const data = zlib.deflateRawSync(raw); const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(8, 8); header.writeUInt32LE(crc32(raw), 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(raw.length, 22); header.writeUInt16LE(Buffer.byteLength(entry.name), 26); locals.push(header, Buffer.from(entry.name), data); const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(8, 10); directory.writeUInt32LE(crc32(raw), 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(raw.length, 24); directory.writeUInt16LE(Buffer.byteLength(entry.name), 28); directory.writeUInt32LE(offset, 42); central.push(directory, Buffer.from(entry.name)); offset += header.length + Buffer.byteLength(entry.name) + data.length; }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...locals, directory, end]);
}
function xlsx(rows) {
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => `<c r="${String.fromCharCode(65 + Math.min(c, 25))}${r + 1}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`;
  return zip([{ name: "[Content_Types].xml", data: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>` }, { name: "_rels/.rels", data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` }, { name: "xl/workbook.xml", data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Relatório" sheetId="1" r:id="rId1"/></sheets></workbook>` }, { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` }, { name: "xl/worksheets/sheet1.xml", data: sheet }]);
}
function pdf(rows) { const lines = rows.slice(0, 45).map((row) => `${row[0]}: ${row[1]}`); const content = `BT /F1 10 Tf 40 780 Td ${lines.map((line, i) => `(${String(line).replace(/[()\\]/g, "\\$&")}) Tj 0 -16 Td`).join(" ")} ET`; const objects = [`1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj`, `2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj`, `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj`, `4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj`, `5 0 obj<</Length ${Buffer.byteLength(content)}>>stream\n${content}\nendstream endobj`]; let pdf = "%PDF-1.4\n"; const offsets = [0]; objects.forEach((object) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${object}\n`; }); const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`; return Buffer.from(pdf); }

module.exports = { dashboard: publicDashboard, dateRange, money, report, xlsx, pdf, DashboardError };
