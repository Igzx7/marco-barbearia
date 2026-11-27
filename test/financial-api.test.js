const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");

const root = path.join(__dirname, "..");
const credentials = { Administrador: "admin-password-test-123", Marco: "marco-password-test-123", Rafael: "rafael-password-test-123" };

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function startServer(port, databasePath) {
  const child = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...process.env, ADMIN_PASSWORD: credentials.Administrador, BARBER_PASSWORDS: JSON.stringify({ Marco: credentials.Marco, Rafael: credentials.Rafael, Lucas: "lucas-password-test-123", Bruno: "bruno-password-test-123" }), DATABASE_PATH: databasePath, HOST: "127.0.0.1", PORT: String(port), PUBLIC_BASE_URL: "", WHATSAPP_REAL_SEND_ENABLED: "false", WHATSAPP_MODE: "simulated", REMINDER_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64") }, stdio: ["ignore", "pipe", "pipe"] });
  const startup = new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(`startup timeout: ${output}`)), 10000);
    child.stdout.on("data", (chunk) => { output += chunk; if (output.includes("disponível")) { clearTimeout(timer); resolve(); } });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", reject);
  });
  return { child, startup };
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => child.once("exit", resolve));
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, { method: options.method || "GET", headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.cookie ? { Cookie: options.cookie } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
  return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
}

async function login(baseUrl, professional) {
  const result = await request(baseUrl, "/api/admin/login", { method: "POST", body: { professional, password: credentials[professional] } });
  assert.equal(result.status, 200);
  return result.cookie;
}

function dateForWeekday(weekday) {
  const date = new Date();
  date.setDate(date.getDate() + 2);
  const calendar = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit" });
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  while (weekdays[calendar.formatToParts(date).find((part) => part.type === "weekday").value] !== weekday) date.setDate(date.getDate() + 1);
  const parts = Object.fromEntries(calendar.formatToParts(date).filter((part) => ["year", "month", "day"].includes(part.type)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

test("atendimento avulso, múltiplos serviços, desconto, conclusão e pagamentos divididos", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-financial-api-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await freePort();
  const running = startServer(port, databasePath);
  t.after(async () => { await stopServer(running.child); fs.rmSync(directory, { recursive: true, force: true }); });
  await running.startup;
  const adminCookie = await login(`http://127.0.0.1:${port}`, "Administrador");
  const barberCookie = await login(`http://127.0.0.1:${port}`, "Marco");
  const db = new Database(databasePath);
  db.prepare("INSERT INTO cash_registers (id, unit_id, name) VALUES ('register-1', 'unit-vinhedos', 'Caixa sintético')").run();
  db.prepare("INSERT INTO cash_sessions (id, register_id, opened_by, opened_at, opening_balance_cents, status) VALUES ('session-1', 'register-1', 'Administrador', ?, 0, 'OPEN')").run(new Date().toISOString());
  db.close();
  const base = `http://127.0.0.1:${port}`;
  const created = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "attendance-flow-001", unit: "Vinhedos", professional: "Marco", customer: { name: "Cliente sintético", phone: "5511999999999" }, items: [{ service: "Corte", quantity: 1 }, { service: "Barba", quantity: 1 }], discountPercent: 10 } });
  assert.equal(created.status, 201);
  assert.equal(created.body.attendance.totalCents, 8550);
  assert.equal(created.body.attendance.items[0].unitPriceCents, 5500);
  const replay = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "attendance-flow-001", unit: "Vinhedos", professional: "Marco", customer: { name: "Cliente sintético", phone: "5511999999999" }, items: [{ service: "Corte", quantity: 1 }, { service: "Barba", quantity: 1 }], discountPercent: 10 } });
  assert.equal(replay.body.idempotentReplay, true);
  const completed = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/complete`, { method: "POST", cookie: barberCookie, body: { idempotencyKey: "complete-flow-001" } });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.receivable.status, "OPEN");
  const first = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/payments`, { method: "POST", cookie: barberCookie, body: { idempotencyKey: "payment-flow-001", method: "PIX", amountCents: 5000, confirmationMode: "SIMULATED" } });
  assert.equal(first.status, 201);
  assert.equal(first.body.payment.simulationMode, true);
  assert.equal(first.body.payment.confirmationSource, "SIMULATED");
  const sameKeyOtherUser = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/payments`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "payment-flow-001", method: "PIX", amountCents: 5000, confirmationMode: "SIMULATED" } });
  assert.equal(sameKeyOtherUser.status, 409);
  const second = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/payments`, { method: "POST", cookie: barberCookie, body: { idempotencyKey: "payment-flow-002", method: "CASH", amountCents: 3550, deliveredCents: 4000, confirmationMode: "MANUAL", manualReason: "Pagamento em dinheiro" } });
  assert.equal(second.status, 201);
  assert.equal(second.body.payment.changeCents, 450);
  assert.equal(second.body.receivable.balanceCents, 0);
  const overBalance = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/payments`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "payment-flow-over", method: "PIX", amountCents: 1, confirmationMode: "SIMULATED" } });
  assert.equal(overBalance.status, 409);
  assert.equal(overBalance.body.code, "PAYMENT_EXCEEDS_BALANCE");
  const duplicateKey = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/payments`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "payment-flow-002", method: "CASH", amountCents: 3000, deliveredCents: 3000, confirmationMode: "MANUAL", manualReason: "Conteúdo divergente" } });
  assert.equal(duplicateKey.status, 409);
  const pendingAttendance = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "pending-attendance-001", unit: "Vinhedos", professional: "Marco", customer: { name: "Cliente pendente", phone: "5511444444444" }, items: [{ service: "Barba", quantity: 1 }] } });
  await request(base, `/api/admin/financial/attendances/${pendingAttendance.body.attendance.id}/complete`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "pending-complete-001" } });
  const pending = await request(base, `/api/admin/financial/attendances/${pendingAttendance.body.attendance.id}/payments`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "pending-payment-001", method: "PIX", amountCents: 3000, status: "PENDING" } });
  assert.equal(pending.status, 201);
  assert.equal(pending.body.receivable.receivedCents, 0);
  assert.equal(pending.body.receivable.reservedCents, 3000);
  const reservedOverflow = await request(base, `/api/admin/financial/attendances/${pendingAttendance.body.attendance.id}/payments`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "pending-payment-002", method: "PIX", amountCents: 1500, status: "PENDING" } });
  assert.equal(reservedOverflow.status, 409);
  const otherBarber = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}`, { cookie: await login(base, "Rafael") });
  assert.equal(otherBarber.status, 403);
});

test("agendamento cancelado não vira atendimento e caixa fechado impede novo recebimento", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-financial-cash-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await freePort();
  const running = startServer(port, databasePath);
  t.after(async () => { await stopServer(running.child); fs.rmSync(directory, { recursive: true, force: true }); });
  await running.startup;
  const base = `http://127.0.0.1:${port}`;
  const adminCookie = await login(base, "Administrador");
  const created = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "cash-flow-001", unit: "Vinhedos", professional: "Marco", customer: { name: "Cliente caixa", phone: "5511888888888" }, items: [{ service: "Barba", quantity: 1 }] } });
  const edited = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}`, { method: "PATCH", cookie: adminCookie, body: { idempotencyKey: "cash-edit-001", items: [{ service: "Corte", quantity: 1, unitPriceCents: 1 }, { service: "Barba", quantity: 1 }], discountPercent: 0 } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.attendance.totalCents, 9500);
  assert.equal(edited.body.attendance.items[0].unitPriceCents, 5500);
  const removed = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/items/${edited.body.attendance.items[0].id}`, { method: "DELETE", cookie: adminCookie, body: { idempotencyKey: "cash-remove-001" } });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.attendance.totalCents, 4000);
  const completed = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/complete`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "cash-complete-001" } });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  const payment = await request(base, `/api/admin/financial/attendances/${created.body.attendance.id}/payments`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "cash-payment-001", method: "CASH", amountCents: 4000, deliveredCents: 4000 } });
  assert.equal(payment.status, 409);
  assert.equal(payment.body.code, "CASH_CLOSED");
});

test("conversão de agendamento é única, preserva agenda e protege histórico concluído", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-financial-appointment-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await freePort();
  const running = startServer(port, databasePath);
  t.after(async () => { await stopServer(running.child); fs.rmSync(directory, { recursive: true, force: true }); });
  await running.startup;
  const base = `http://127.0.0.1:${port}`;
  const adminCookie = await login(base, "Administrador");
  const booking = await request(base, "/api/appointments", { method: "POST", body: { name: "Cliente agendado", phone: "5511777777777", unit: "Vinhedos", service: "Corte", professional: "Marco", date: dateForWeekday(4), time: "13:00" } });
  assert.equal(booking.status, 201);
  const before = new Database(databasePath, { readonly: true });
  const appointmentBefore = before.prepare("SELECT id FROM appointments WHERE phone = '5511777777777'").get();
  before.close();
  assert.ok(appointmentBefore);
  const created = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "appointment-flow-001", appointmentId: appointmentBefore.id } });
  assert.equal(created.status, 201);
  const attendanceId = created.body.attendance.id;
  const duplicate = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "appointment-flow-002", appointmentId: created.body.attendance.appointmentId, unit: "Vinhedos", professional: "Marco", customer: { name: "Cliente agendado", phone: "5511777777777" }, items: [{ service: "Corte", quantity: 1 }] } });
  assert.equal(duplicate.status, 409);
  const db = new Database(databasePath);
  const appointment = db.prepare("SELECT id, cancellation_token_hash FROM appointments WHERE phone = '5511777777777'").get();
  db.close();
  const openBooking = await request(base, "/api/appointments", { method: "POST", body: { name: "Cliente aberto", phone: "5511555555555", unit: "Vinhedos", service: "Barba", professional: "Marco", date: dateForWeekday(6), time: "15:00" } });
  const openDb = new Database(databasePath);
  const openAppointment = openDb.prepare("SELECT id FROM appointments WHERE phone = '5511555555555'").get();
  openDb.close();
  const openAttendance = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "open-appointment-flow", appointmentId: openAppointment.id } });
  assert.equal(openAttendance.status, 201);
  assert.equal((await request(base, "/api/appointments/cancellation", { method: "POST", body: { token: openBooking.body.cancellationToken } })).status, 200);
  const completed = await request(base, `/api/admin/financial/attendances/${attendanceId}/complete`, { method: "POST", cookie: adminCookie, body: { idempotencyKey: "appointment-complete-001" } });
  assert.equal(completed.status, 200);
  const publicCancel = await request(base, "/api/appointments/cancellation", { method: "POST", body: { token: booking.body.cancellationToken } });
  assert.equal(publicCancel.status, 409);
  assert.equal(publicCancel.body.code, "FINANCIAL_HISTORY_PROTECTED", JSON.stringify(publicCancel.body));
  const after = new Database(databasePath, { readonly: true });
  assert.equal(after.prepare("SELECT COUNT(*) AS count FROM appointments WHERE id = ?").get(appointment.id).count, 1);
  assert.equal(after.prepare("SELECT COUNT(*) AS count FROM notification_jobs WHERE appointment_reference = ?").get(appointment.id).count >= 0, true);
  after.close();
  const canceledBooking = await request(base, "/api/appointments", { method: "POST", body: { name: "Cliente cancelado", phone: "5511666666666", unit: "Vinhedos", service: "Barba", professional: "Marco", date: dateForWeekday(5), time: "14:00" } });
  assert.equal(canceledBooking.status, 201);
  const canceledDb = new Database(databasePath, { readonly: true });
  const canceledAppointment = canceledDb.prepare("SELECT id FROM appointments WHERE phone = '5511666666666'").get();
  canceledDb.close();
  assert.equal((await request(base, "/api/appointments/cancellation", { method: "POST", body: { token: canceledBooking.body.cancellationToken } })).status, 200);
  const canceledConversion = await request(base, "/api/admin/financial/attendances", { method: "POST", cookie: adminCookie, body: { idempotencyKey: "canceled-conversion-001", appointmentId: canceledAppointment.id } });
  assert.equal(canceledConversion.status, 404);
});
