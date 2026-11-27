const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { createHash, createHmac } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const Database = require("better-sqlite3");

const root = path.join(__dirname, "..");
const adminPassword = "admin-password-test-123";
const barberPasswords = {
  Marco: "marco-password-test-123",
  Rafael: "rafael-password-test-123",
  Lucas: "lucas-password-test-123",
  Bruno: "bruno-password-test-123"
};

async function getFreePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function startServer(port, databasePath, options = {}) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      ADMIN_PASSWORD: adminPassword,
      BARBER_PASSWORDS: JSON.stringify(barberPasswords),
      DATABASE_PATH: databasePath,
      HOST: "127.0.0.1",
      PORT: String(port),
      PUBLIC_BASE_URL: "",
      WHATSAPP_ACCESS_TOKEN: "",
      WHATSAPP_PHONE_NUMBER_ID: "",
      WHATSAPP_API_VERSION: "",
      WHATSAPP_TEMPLATE_NAME: "",
      REMINDER_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      ...options
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  const startup = new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 10000);
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output.includes("disponível")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code) => {
      if (child.exitCode !== null) {
        clearTimeout(timeout);
        reject(new Error(`Server exited with code ${code}: ${output}`));
      }
    });
  });

  return { child, startup };
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => child.once("exit", resolve));
}

async function request(baseUrl, route, { method = "GET", body, cookie, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const result = await response.json();
  return {
    status: response.status,
    body: result,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
    headers: Object.fromEntries(response.headers.entries())
  };
}

function dateForWeekday(weekday) {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  while (date.getDay() !== weekday) date.setDate(date.getDate() + 1);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

test("booking API, admin permissions, and SQLite persistence", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-api-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  let running;

  t.after(async () => {
    if (running) await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let port = await getFreePort();
  running = startServer(port, databasePath);
  await running.startup;
  let baseUrl = `http://127.0.0.1:${port}`;

  const privateFile = await fetch(`${baseUrl}/server/api.js`);
  assert.equal(privateFile.status, 404);
  assert.equal((await fetch(`${baseUrl}/.env.example`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/package.json`)).status, 404);
  assert.equal((await request(baseUrl, "/api/admin/session")).status, 401);

  const login = await request(baseUrl, "/api/admin/login", {
    method: "POST",
    body: { professional: "Administrador", password: adminPassword }
  });
  assert.equal(login.status, 200);
  const adminCookie = login.cookie;

  const date = dateForWeekday(1);
  const appointment = {
    name: "Cliente de teste",
    phone: "(34) 99999-1234",
    unit: "Vinhedos",
    service: "Corte",
    professional: "Marco",
    date,
    time: "09:00"
  };
  assert.equal((await request(baseUrl, "/api/appointments", { method: "POST", body: appointment })).status, 201);
  assert.equal((await request(baseUrl, "/api/appointments", { method: "POST", body: appointment })).status, 409);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, unit: "Ironbarber" }
  })).status, 409);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, professional: "Marco", unit: "Container" }
  })).status, 400);
  assert.equal((await request(baseUrl, "/api/availability?date=" + date + "&unit=Container&professional=Marco")).status, 400);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, time: "18:00" }
  })).status, 400);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, phone: "123" }
  })).status, 400);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, name: "Outro cliente", professional: "Rafael", time: "11:00" }
  })).status, 201);

  const containerAppointment = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: {
      ...appointment,
      unit: "Container",
      professional: "Lucas",
      service: "Corte + Barba",
      time: "13:30"
    }
  });
  assert.equal(containerAppointment.status, 201);
  assert.equal(containerAppointment.body.notification.status, "SKIPPED");
  assert.equal((await fetch(`${baseUrl}/cancelar`)).status, 200);
  const cancellationToken = containerAppointment.body.cancellationToken;
  const cancellationParams = new URLSearchParams({ token: cancellationToken });
  const cancellationDetails = await request(
    baseUrl,
    `/api/appointments/cancellation?${cancellationParams}`
  );
  assert.equal(cancellationDetails.status, 200);
  assert.equal(cancellationDetails.body.appointment.professional, "Lucas");
  assert.equal(cancellationDetails.body.canCancel, true);
  assert.equal((await request(baseUrl, "/api/appointments/cancellation", {
    method: "POST",
    body: { token: cancellationToken }
  })).status, 200);
  assert.equal((await request(
    baseUrl,
    `/api/appointments/cancellation?${cancellationParams}`
  )).status, 404);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: {
      ...appointment,
      unit: "Container",
      professional: "Lucas",
      time: "13:30"
    }
  })).status, 201);

  let availability = await request(
    baseUrl,
    `/api/availability?date=${date}&unit=Vinhedos&professional=Marco`
  );
  assert.equal(availability.status, 200);
  assert.equal(availability.body.appointments[0].time, "09:00");

  const block = {
    date,
    time: "10:00",
    unit: "Vinhedos",
    professional: "Marco"
  };
  assert.equal((await request(baseUrl, "/api/admin/blocks", {
    method: "POST",
    body: block,
    cookie: adminCookie
  })).status, 201);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, time: "10:00" }
  })).status, 409);

  const appointmentList = await request(
    baseUrl,
    `/api/admin/appointments?date=${date}&unit=Vinhedos&professional=Todos`,
    { cookie: adminCookie }
  );
  assert.equal(appointmentList.status, 200);
  assert.equal(appointmentList.body.appointments.length, 2);
  const appointmentId = appointmentList.body.appointments.find((entry) => entry.professional === "Rafael").id;

  const barberLogin = await request(baseUrl, "/api/admin/login", {
    method: "POST",
    body: { professional: "Marco", password: barberPasswords.Marco }
  });
  assert.equal(barberLogin.status, 200);
  const barberCookie = barberLogin.cookie;
  assert.equal((await request(
    baseUrl,
    `/api/admin/appointments?date=${date}&unit=Vinhedos&professional=Rafael`,
    { cookie: barberCookie }
  )).status, 403);
  assert.equal((await request(baseUrl, `/api/admin/appointments/${appointmentId}`, {
    method: "DELETE",
    cookie: barberCookie
  })).status, 403);

  const sunday = dateForWeekday(0);
  assert.equal((await request(baseUrl, "/api/admin/blocks", {
    method: "POST",
    body: { date: sunday, time: null, unit: "Vinhedos", professional: "Rafael" },
    cookie: adminCookie
  })).status, 201);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...appointment, date: sunday, time: "09:00" }
  })).status, 400);

  await stopServer(running.child);
  port = await getFreePort();
  running = startServer(port, databasePath);
  await running.startup;
  baseUrl = `http://127.0.0.1:${port}`;
  assert.equal((await request(baseUrl, "/api/admin/session", { cookie: adminCookie })).status, 401);

  const nextLogin = await request(baseUrl, "/api/admin/login", {
    method: "POST",
    body: { professional: "Administrador", password: adminPassword }
  });
  assert.equal(nextLogin.status, 200);
  const persisted = await request(
    baseUrl,
    `/api/admin/appointments?date=${date}&unit=Vinhedos&professional=Todos`,
    { cookie: nextLogin.cookie }
  );
  assert.equal(persisted.status, 200);
  assert.equal(persisted.body.appointments.length, 2);
  assert.equal(persisted.body.appointments.find((entry) => entry.professional === "Marco").name, "Cliente de teste");
  assert.equal(persisted.body.appointments.find((entry) => entry.professional === "Marco").phone, "5534999991234");

  availability = await request(
    baseUrl,
    `/api/availability?date=${date}&unit=Vinhedos&professional=Marco`
  );
  assert.equal(availability.body.blocks.some((entry) => entry.time === "10:00"), true);
});

test("booking protection enforces configurable advance, rate, and phone limits", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-protection-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    BOOKING_MAX_ADVANCE_DAYS: "2",
    BOOKING_RATE_LIMIT_MAX_REQUESTS: "4",
    BOOKING_RATE_LIMIT_WINDOW_MS: "60000",
    BOOKING_MAX_ACTIVE_PER_PHONE: "1"
  });

  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const date = dateForWeekday(1);
  const appointment = {
    name: "Cliente protegido",
    phone: "(34) 98888-1111",
    unit: "Vinhedos",
    service: "Corte",
    professional: "Marco",
    date,
    time: "09:00"
  };

  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: appointment
  })).status, 400);

  const nearDate = new Date();
  nearDate.setDate(nearDate.getDate() + 1);
  while (nearDate.getDay() === 0) nearDate.setDate(nearDate.getDate() + 1);
  const tomorrow = `${nearDate.getFullYear()}-${String(nearDate.getMonth() + 1).padStart(2, "0")}-${String(nearDate.getDate()).padStart(2, "0")}`;
  const validAppointment = { ...appointment, date: tomorrow };
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: validAppointment
  })).status, 201);
  const phoneLimit = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...validAppointment, time: "09:30" }
  });
  assert.equal(phoneLimit.status, 409);
  assert.equal(phoneLimit.body.code, "ACTIVE_APPOINTMENT_LIMIT");
  assert.equal(phoneLimit.headers["retry-after"], undefined);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...validAppointment, phone: "(34) 98888-2222", time: "10:00" }
  })).status, 201);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...validAppointment, phone: "(34) 98888-3333", time: "10:30" }
  })).status, 429);
});

test("booking API exposes calendar bounds and respects the final allowed day", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-calendar-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const today = new Date();
  const daysUntilSaturday = ((6 - today.getDay()) + 7) % 7 || 7;
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    BOOKING_MAX_ADVANCE_DAYS: String(daysUntilSaturday),
    BOOKING_RATE_LIMIT_MAX_REQUESTS: "20"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config = await request(baseUrl, "/api/booking/config");
  assert.equal(config.status, 200);
  assert.equal(config.body.maxAdvanceDays, daysUntilSaturday);
  assert.match(config.body.minDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(config.body.maxDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(config.body.timezone, "America/Sao_Paulo");

  const appointment = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente do último dia",
      phone: "(34) 97777-1111",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: config.body.maxDate,
      time: "17:30"
    }
  });
  assert.equal(appointment.status, 201);
});

test("booking limits isolate invalid requests, expire, and ignore forged forwarding headers", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-limits-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    BOOKING_RATE_LIMIT_MAX_REQUESTS_IP: "4",
    BOOKING_RATE_LIMIT_MAX_REQUESTS_PHONE: "2",
    BOOKING_RATE_LIMIT_WINDOW_MS: "1000",
    BOOKING_MAX_ACTIVE_PER_PHONE: "8",
    TRUSTED_PROXY_IPS: ""
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const valid = {
    name: "Cliente dos limites",
    phone: "(34) 96666-1111",
    unit: "Vinhedos",
    service: "Corte",
    professional: "Marco",
    date: dateForWeekday(1),
    time: "09:00"
  };
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...valid, service: "Inexistente" }
  })).status, 400);
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: valid
  })).status, 201);
  const secondPhoneAppointment = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...valid, time: "09:30" }
  });
  assert.equal(secondPhoneAppointment.status, 201);
  const phoneLimit = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...valid, time: "10:00" }
  });
  assert.equal(phoneLimit.status, 429);
  assert.equal(phoneLimit.body.code, "RATE_LIMITED");
  assert.ok(Number(phoneLimit.headers["retry-after"]) >= 1);
  const ipLimit = await request(baseUrl, "/api/appointments", {
    method: "POST",
    headers: { "X-Forwarded-For": "198.51.100.10" },
    body: { ...valid, phone: "(34) 96666-2222", time: "10:30" }
  });
  assert.equal(ipLimit.status, 429);
  assert.equal(ipLimit.body.code, "RATE_LIMITED");
  assert.ok(Number(ipLimit.headers["retry-after"]) >= 1);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...valid, phone: "(34) 96666-3333", time: "10:30" }
  })).status, 201);
});

test("booking limit capacity fails closed and is released after expiry", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-capacity-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    BOOKING_RATE_LIMIT_MAX_KEYS: "2",
    BOOKING_RATE_LIMIT_MAX_REQUESTS_IP: "20",
    BOOKING_RATE_LIMIT_MAX_REQUESTS_PHONE: "20",
    BOOKING_RATE_LIMIT_WINDOW_MS: "1000"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const first = {
    name: "Cliente capacidade",
    phone: "(34) 95555-1111",
    unit: "Vinhedos",
    service: "Corte",
    professional: "Marco",
    date: dateForWeekday(1),
    time: "09:00"
  };
  assert.equal((await request(baseUrl, "/api/appointments", { method: "POST", body: first })).status, 201);
  const capacity = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...first, phone: "(34) 95555-2222", time: "09:30" }
  });
  assert.equal(capacity.status, 503);
  assert.equal(capacity.body.code, "RATE_LIMIT_CAPACITY");
  assert.equal(capacity.headers["retry-after"], "1");

  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal((await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: { ...first, phone: "(34) 95555-2222", time: "09:30" }
  })).status, 201);
});

test("booking rate limits honor trusted proxy chains and mapped IPv4 addresses", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-proxy-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    TRUSTED_PROXY_IPS: "127.0.0.1",
    BOOKING_RATE_LIMIT_MAX_REQUESTS_IP: "1",
    BOOKING_RATE_LIMIT_MAX_REQUESTS_PHONE: "20",
    BOOKING_RATE_LIMIT_WINDOW_MS: "60000"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const common = {
    name: "Cliente proxy",
    unit: "Vinhedos",
    service: "Corte",
    professional: "Marco",
    date: dateForWeekday(1)
  };
  const first = await request(baseUrl, "/api/appointments", {
    method: "POST",
    headers: { "X-Forwarded-For": "198.51.100.10, 203.0.113.5" },
    body: { ...common, phone: "(34) 94444-1111", time: "09:00" }
  });
  assert.equal(first.status, 201);

  const second = await request(baseUrl, "/api/appointments", {
    method: "POST",
    headers: { "X-Forwarded-For": "198.51.100.10, 203.0.113.6" },
    body: { ...common, phone: "(34) 94444-2222", time: "09:30" }
  });
  assert.equal(second.status, 201);

  const sameUntrustedAddress = await request(baseUrl, "/api/appointments", {
    method: "POST",
    headers: { "X-Forwarded-For": "203.0.113.6" },
    body: { ...common, phone: "(34) 94444-3333", time: "10:00" }
  });
  assert.equal(sameUntrustedAddress.status, 429);
  assert.equal(sameUntrustedAddress.body.code, "RATE_LIMITED");
});

test("reminder queue exposes configuration, consent, presence, filters, and webhook authentication", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-reminders-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    REMINDERS_ENABLED: "true",
    WHATSAPP_MODE: "simulated",
    REMINDER_WORKER_INTERVAL_MS: "1000",
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: "test-webhook-token"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const configPublic = await request(baseUrl, "/api/booking/config");
  assert.equal(configPublic.status, 200);
  assert.equal(configPublic.body.timezone, "America/Sao_Paulo");
  const login = await request(baseUrl, "/api/admin/login", {
    method: "POST", body: { professional: "Administrador", password: adminPassword }
  });
  assert.equal(login.status, 200);
  const config = await request(baseUrl, "/api/admin/reminders/config", { cookie: login.cookie });
  assert.equal(config.status, 200);
  assert.equal(config.body.simulation, true);
  assert.equal(config.body.presenceConfirmationEnabled, true);
  const editableConfig = {
    enabled: config.body.enabled,
    confirmationEnabled: config.body.confirmationEnabled,
    presenceConfirmationEnabled: config.body.presenceConfirmationEnabled,
    whatsappCancellationEnabled: config.body.whatsappCancellationEnabled,
    adminCancellationNotificationEnabled: config.body.adminCancellationNotificationEnabled,
    reminder24hEnabled: config.body.reminder24hEnabled,
    reminder1hEnabled: config.body.reminder1hEnabled,
    reminder24hLeadMinutes: config.body.reminder24hLeadMinutes,
    reminder1hLeadMinutes: config.body.reminder1hLeadMinutes,
    maxAttempts: config.body.maxAttempts,
    retryBaseSeconds: config.body.retryBaseSeconds,
    maxMessagesPerMinute: config.body.maxMessagesPerMinute,
    lateProcessingGraceMinutes: config.body.lateProcessingGraceMinutes,
    maxPendingJobs: config.body.maxPendingJobs
  };
  const partial = await request(baseUrl, "/api/admin/reminders/config", {
    method: "PUT", cookie: login.cookie, body: { enabled: false }
  });
  assert.equal(partial.status, 400);
  assert.equal(partial.body.code, "CONFIGURATION_INVALID");
  const afterPartial = await request(baseUrl, "/api/admin/reminders/config", { cookie: login.cookie });
  assert.deepEqual(afterPartial.body, config.body);
  const missingField = { ...editableConfig };
  delete missingField.maxPendingJobs;
  const missing = await request(baseUrl, "/api/admin/reminders/config", {
    method: "PUT", cookie: login.cookie, body: missingField
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, "CONFIGURATION_INVALID");
  const readOnly = await request(baseUrl, "/api/admin/reminders/config", {
    method: "PUT", cookie: login.cookie, body: { ...editableConfig, simulation: false }
  });
  assert.equal(readOnly.status, 400);
  assert.equal(readOnly.body.code, "CONFIGURATION_INVALID");
  const invalidTimezone = await request(baseUrl, "/api/admin/reminders/config", {
    method: "PUT", cookie: login.cookie, body: { ...editableConfig, timezone: "UTC" }
  });
  assert.equal(invalidTimezone.status, 400);
  assert.equal(invalidTimezone.body.code, "CONFIGURATION_INVALID");
  const complete = await request(baseUrl, "/api/admin/reminders/config", {
    method: "PUT", cookie: login.cookie, body: editableConfig
  });
  assert.equal(complete.status, 200);
  assert.equal(complete.body.timezone, "America/Sao_Paulo");

  const common = {
    name: "Cliente lembrete",
    unit: "Vinhedos",
    service: "Corte",
    professional: "Marco",
    date: dateForWeekday(1),
    time: "17:30",
    phone: "(34) 93333-1111"
  };
  const withoutConsent = await request(baseUrl, "/api/appointments", { method: "POST", body: common });
  assert.equal(withoutConsent.status, 201);
  assert.equal(withoutConsent.body.notification.mode, "NONE");
  assert.equal(withoutConsent.body.notification.status, "SKIPPED");
  assert.equal(withoutConsent.body.notification.state, "SKIPPED");
  assert.equal(withoutConsent.body.notification.reason, "CONSENT_NOT_GRANTED");
  const invalidConsent = await request(baseUrl, "/api/appointments", {
      method: "POST", body: { ...common, phone: "(34) 93333-2222", time: "09:30", messagingConsent: { granted: true, channels: ["SMS"] } }
  });
  assert.equal(invalidConsent.status, 400);
  assert.equal(invalidConsent.body.code, "CONSENT_INVALID");
  const wrongPolicy = await request(baseUrl, "/api/appointments", {
    method: "POST", body: { ...common, phone: "(34) 93333-2223", time: "10:30", messagingConsent: { granted: true, channels: ["WHATSAPP"], policyVersion: "v0" } }
  });
  assert.equal(wrongPolicy.status, 400);
  assert.equal(wrongPolicy.body.code, "CONSENT_INVALID");
  const withConsent = await request(baseUrl, "/api/appointments", {
    method: "POST", body: {
      ...common,
      phone: "(34) 93333-3333",
      time: "10:00",
      messagingConsent: { granted: true, channels: ["WHATSAPP"], policyVersion: "v1" }
    }
  });
  assert.equal(withConsent.status, 201);
  assert.equal(withConsent.body.notification.mode, "SIMULATED");
  assert.equal(withConsent.body.notification.status, "PENDING");
  assert.equal(withConsent.body.notification.state, "PENDING");
  const stored = new Database(databasePath, { readonly: true });
  const storedPayload = stored.prepare("SELECT payload_json FROM notification_jobs WHERE id = ? AND type = 'CONFIRMATION'").get(withConsent.body.notification.notificationId);
  assert.ok(storedPayload);
  assert.equal(storedPayload.payload_json.includes(withConsent.body.cancellationToken), false);
  assert.match(storedPayload.payload_json, /cancellationTokenEncrypted/);
  stored.close();
  assert.equal(withConsent.body.notification.type, "CONFIRMATION");
  const notifications = await request(baseUrl, "/api/admin/notifications?mode=SIMULATED&professional=Marco", { cookie: login.cookie });
  assert.equal(notifications.status, 200);
  assert.ok(notifications.body.items.some((item) => item.type === "CONFIRMATION"));
  assert.ok(notifications.body.items.every((item) => item.mode === "SIMULATED"));
  const metrics = await request(baseUrl, "/api/admin/notifications/metrics?mode=SIMULATED&professional=Marco", { cookie: login.cookie });
  assert.equal(metrics.status, 200);
  assert.ok("presenceConfirmed" in metrics.body);
  assert.ok("canceledByWhatsApp" in metrics.body);
  assert.equal(metrics.body.queuePressure.capacity, 10000);
  assert.ok(metrics.body.queuePressure.pending >= 1);
  const invalidPeriod = await request(baseUrl, "/api/admin/notifications/metrics?from=not-a-date", { cookie: login.cookie });
  assert.equal(invalidPeriod.status, 400);
  assert.equal(invalidPeriod.body.code, "FILTER_INVALID");
  const appointments = await request(baseUrl, `/api/admin/appointments?date=${common.date}&unit=Vinhedos&professional=Marco`, { cookie: login.cookie });
  assert.equal(appointments.status, 200);
  assert.ok(appointments.body.appointments.every((item) => "presenceStatus" in item));
  const ownPresence = await request(baseUrl, `/api/admin/appointments/${appointments.body.appointments[0].id}/presence`, { cookie: login.cookie });
  assert.equal(ownPresence.status, 200);
  const barberLogin = await request(baseUrl, "/api/admin/login", {
    method: "POST", body: { professional: "Marco", password: barberPasswords.Marco }
  });
  assert.equal(barberLogin.status, 200);
  const barberPresence = await request(baseUrl, `/api/admin/appointments/${appointments.body.appointments[0].id}/presence`, { cookie: barberLogin.cookie });
  assert.equal(barberPresence.status, 200);
  const webhook = await request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", body: { entry: [] } });
  assert.equal(webhook.status, 401);
  assert.equal(webhook.body.code, "WEBHOOK_UNAUTHORIZED");
  const webhookPayload = { eventId: "event-1", providerMessageId: "provider-1", kind: "DELIVERY_STATUS", action: "delivered", occurredAt: new Date().toISOString() };
  const webhookBody = JSON.stringify(webhookPayload);
  const signature = `sha256=${createHmac("sha256", "test-secret").update(webhookBody).digest("hex")}`;
  const signedPort = await getFreePort();
  const signedServer = startServer(signedPort, path.join(directory, "signed.sqlite"), {
    WHATSAPP_APP_SECRET: "test-secret"
  });
  await signedServer.startup;
  const signedDatabase = new Database(path.join(directory, "signed.sqlite"));
  const providerJobTimestamp = new Date(Date.now() + 86400000).toISOString();
  signedDatabase.prepare(`INSERT INTO notification_jobs
    (id, appointment_reference, professional, type, mode, status, scheduled_for, provider_message_id, created_at, updated_at)
    VALUES ('provider-job', 'provider-appointment', 'Marco', 'CONFIRMATION', 'REAL', 'SENT', ?, 'provider-1', ?, ?)`)
    .run(providerJobTimestamp, providerJobTimestamp, providerJobTimestamp);
  signedDatabase.close();
  const signedBaseUrl = `http://127.0.0.1:${signedPort}`;
  const signedWebhook = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": signature }, body: webhookPayload
  });
  assert.equal(signedWebhook.status, 200);
  const duplicateWebhook = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": signature }, body: webhookPayload
  });
  assert.equal(duplicateWebhook.body.duplicate, true);
  const invalidTimestamp = { eventId: "event-invalid-timestamp", providerMessageId: "provider-invalid-timestamp", kind: "DELIVERY_STATUS", action: "delivered", occurredAt: "not-a-timestamp" };
  const invalidTimestampBody = JSON.stringify(invalidTimestamp);
  const invalidTimestampSignature = `sha256=${createHmac("sha256", "test-secret").update(invalidTimestampBody).digest("hex")}`;
  const invalidTimestampWebhook = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": invalidTimestampSignature }, body: invalidTimestamp
  });
  assert.equal(invalidTimestampWebhook.status, 400);
  assert.equal(invalidTimestampWebhook.body.code, "WEBHOOK_INVALID");
  const sameProviderRead = { eventId: "event-provider-read", providerMessageId: "provider-1", kind: "DELIVERY_STATUS", action: "read", occurredAt: new Date().toISOString() };
  const sameProviderBody = JSON.stringify(sameProviderRead);
  const sameProviderSignature = `sha256=${createHmac("sha256", "test-secret").update(sameProviderBody).digest("hex")}`;
  const sameProviderWebhook = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": sameProviderSignature }, body: sameProviderRead
  });
  assert.equal(sameProviderWebhook.status, 200);
  const outOfOrderRead = { eventId: "event-read-first", providerMessageId: "provider-1", kind: "DELIVERY_STATUS", action: "read", occurredAt: "2026-11-24T12:00:00Z" };
  const outOfOrderReadBody = JSON.stringify(outOfOrderRead);
  const outOfOrderReadSignature = `sha256=${createHmac("sha256", "test-secret").update(outOfOrderReadBody).digest("hex")}`;
  const outOfOrderReadResponse = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": outOfOrderReadSignature }, body: outOfOrderRead
  });
  assert.equal(outOfOrderReadResponse.status, 200);
  const outOfOrderDelivered = { eventId: "event-delivered-later", providerMessageId: "provider-1", kind: "DELIVERY_STATUS", action: "delivered", occurredAt: "2026-11-24T12:01:00Z" };
  const outOfOrderDeliveredBody = JSON.stringify(outOfOrderDelivered);
  const outOfOrderDeliveredSignature = `sha256=${createHmac("sha256", "test-secret").update(outOfOrderDeliveredBody).digest("hex")}`;
  const outOfOrderDeliveredResponse = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": outOfOrderDeliveredSignature }, body: outOfOrderDelivered
  });
  assert.equal(outOfOrderDeliveredResponse.status, 200);
  const verifyDeliveryDatabase = new Database(path.join(directory, "signed.sqlite"), { readonly: true });
  const verifiedDelivery = verifyDeliveryDatabase.prepare("SELECT status, delivered_at AS deliveredAt, delivery_inferred AS deliveryInferred FROM notification_jobs WHERE id = 'provider-job'").get();
  verifyDeliveryDatabase.close();
  assert.equal(verifiedDelivery.status, "READ");
  assert.equal(verifiedDelivery.deliveredAt, "2026-11-24T12:01:00.000Z");
  assert.equal(verifiedDelivery.deliveryInferred, 0);
  const unsupportedPayload = { eventId: "event-unknown-action", providerMessageId: "provider-unknown-action", kind: "BUTTON_REPLY", action: "DECLINED", actionToken: "opaque", from: "5511999999999", occurredAt: new Date().toISOString() };
  const unsupportedBody = JSON.stringify(unsupportedPayload);
  const unsupportedSignature = `sha256=${createHmac("sha256", "test-secret").update(unsupportedBody).digest("hex")}`;
  const unsupportedWebhook = await request(signedBaseUrl, "/api/webhooks/whatsapp", {
    method: "POST", headers: { "X-Hub-Signature-256": unsupportedSignature }, body: unsupportedPayload
  });
  assert.equal(unsupportedWebhook.status, 422);
  assert.equal(unsupportedWebhook.body.code, "WEBHOOK_EVENT_UNSUPPORTED");
  await stopServer(signedServer.child);
  const verify = await fetch(`${baseUrl}/api/webhooks/whatsapp?hub.verify_token=test-webhook-token&hub.challenge=abc`);
  assert.equal(verify.status, 200);
  assert.equal(await verify.text(), "abc");
});

test("reminder queue rejects capacity without plaintext tokens", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-reminder-capacity-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    REMINDER_QUEUE_MAX_PENDING: "100",
    REMINDERS_ENABLED: "true",
    REMINDER_WORKER_INTERVAL_MS: "600000"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await running.startup;
  const database = new Database(databasePath);
  const timestamp = new Date(Date.now() + 86400000).toISOString();
  const insert = database.prepare(`INSERT INTO notification_jobs
    (id, appointment_reference, professional, type, mode, status, scheduled_for, next_attempt_at, created_at, updated_at)
    VALUES (?, ?, 'Marco', 'REMINDER_1H', 'SIMULATED', 'PENDING', ?, ?, ?, ?)`);
  const insertMany = database.transaction(() => {
    for (let index = 0; index < 100; index += 1) insert.run(`capacity-${index}`, `capacity-${index}`, timestamp, timestamp, timestamp, timestamp);
  });
  insertMany();
  database.close();
  const baseUrl = `http://127.0.0.1:${port}`;
  const result = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente capacidade",
      phone: "(34) 94444-5555",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: dateForWeekday(2),
      time: "10:00",
      messagingConsent: { granted: true, channels: ["WHATSAPP"], policyVersion: "v1" }
    }
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.notification.status, "SKIPPED");
  assert.equal(result.body.notification.reason, "REMINDER_QUEUE_CAPACITY");
  const persisted = new Database(databasePath, { readonly: true });
  assert.equal(persisted.prepare("SELECT COUNT(*) AS count FROM appointments").get().count, 1);
  assert.equal(persisted.prepare("SELECT reason FROM notification_failures WHERE reason = 'REMINDER_QUEUE_CAPACITY'").get().reason, "REMINDER_QUEUE_CAPACITY");
  persisted.close();
});

test("notification protection failure does not roll back the appointment", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-reminder-key-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    REMINDER_TOKEN_ENCRYPTION_KEY: "",
    REMINDERS_ENABLED: "true",
    REMINDER_WORKER_INTERVAL_MS: "600000"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await running.startup;
  const result = await request(`http://127.0.0.1:${port}`, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente sem chave",
      phone: "(34) 95555-6666",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: dateForWeekday(3),
      time: "11:00",
      messagingConsent: { granted: true, channels: ["WHATSAPP"], policyVersion: "v1" }
    }
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.notification.reason, "TOKEN_PROTECTION_UNAVAILABLE");
  const persisted = new Database(databasePath, { readonly: true });
  assert.equal(persisted.prepare("SELECT COUNT(*) AS count FROM appointments").get().count, 1);
  assert.equal(persisted.prepare("SELECT COUNT(*) AS count FROM notification_jobs WHERE recipient_phone = '34955556666'").get().count, 0);
  persisted.close();
});

test("enabled=false impede novas notificações de confirmação e lembrete", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-reminder-disabled-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, { REMINDERS_ENABLED: "false" });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await running.startup;
  const result = await request(`http://127.0.0.1:${port}`, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente desativado",
      phone: "(34) 91111-2222",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: dateForWeekday(1),
      time: "15:00",
      messagingConsent: { granted: true, channels: ["WHATSAPP"], policyVersion: "v1" }
    }
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.notification.status, "SKIPPED");
  assert.equal(result.body.notification.reason, "REMINDERS_DISABLED");
  const database = new Database(databasePath, { readonly: true });
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM notification_jobs").get().count, 0);
  database.close();
});

test("cancelamento preserva a exclusão quando o alerta administrativo não pode ser criado", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-cancel-alert-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, {
    REMINDERS_ENABLED: "true",
    REMINDER_QUEUE_MAX_PENDING: "100",
    WHATSAPP_ADMIN_PHONE: "5511999999999",
    REMINDER_WORKER_INTERVAL_MS: "600000"
  });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const appointment = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente cancelamento",
      phone: "(34) 96666-7777",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: dateForWeekday(4),
      time: "13:00"
    }
  });
  assert.equal(appointment.status, 201);
  assert.equal(typeof appointment.body.cancellationToken, "string");
  const database = new Database(databasePath);
  const timestamp = new Date(Date.now() + 86400000).toISOString();
  const insert = database.prepare(`INSERT INTO notification_jobs
    (id, appointment_reference, professional, type, mode, status, scheduled_for, next_attempt_at, created_at, updated_at)
    VALUES (?, ?, 'Marco', 'REMINDER_1H', 'SIMULATED', 'PENDING', ?, ?, ?, ?)`);
  const fill = database.transaction(() => {
    for (let index = 0; index < 100; index += 1) insert.run(`cancel-capacity-${index}`, `cancel-capacity-${index}`, timestamp, timestamp, timestamp, timestamp);
  });
  fill();
  database.close();
  const canceled = await request(baseUrl, "/api/appointments/cancellation", {
    method: "POST", body: { token: appointment.body.cancellationToken }
  });
  assert.equal(canceled.status, 200);
  assert.equal(canceled.body.ok, true);
  assert.equal(canceled.body.notification.reason, "REMINDER_QUEUE_CAPACITY");
  const verify = new Database(databasePath, { readonly: true });
  assert.equal(verify.prepare("SELECT COUNT(*) AS count FROM appointments WHERE phone = '34966667777'").get().count, 0);
  assert.equal(verify.prepare("SELECT reason FROM notification_failures WHERE reason = 'REMINDER_QUEUE_CAPACITY'").get().reason, "REMINDER_QUEUE_CAPACITY");
  verify.close();
});

test("dois workers compartilham a reserva e processam uma notificação uma única vez", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-workers-"));
  const databasePath = path.join(directory, "test.sqlite");
  const firstPort = await getFreePort();
  const secondPort = await getFreePort();
  const options = {
    REMINDERS_ENABLED: "true",
    REMINDER_WORKER_INTERVAL_MS: "1000"
  };
  const first = startServer(firstPort, databasePath, options);
  t.after(async () => {
    await Promise.all([stopServer(first.child), stopServer(second.child)]);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await first.startup;
  await new Promise((resolve) => setTimeout(resolve, 100));
  const second = startServer(secondPort, databasePath, options);
  await second.startup;
  const result = await request(`http://127.0.0.1:${firstPort}`, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente workers",
      phone: "(34) 97777-8888",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: dateForWeekday(5),
      time: "13:00",
      messagingConsent: { granted: true, channels: ["WHATSAPP"], policyVersion: "v1" }
    }
  });
  assert.equal(result.status, 201);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const database = new Database(databasePath, { readonly: true });
  const job = database.prepare("SELECT status, attempts, provider_message_id AS providerMessageId FROM notification_jobs WHERE id = ?").get(result.body.notification.notificationId);
  database.close();
  assert.equal(job.status, "SENT");
  assert.equal(job.attempts, 1);
  assert.match(job.providerMessageId, /^simulated-/);
});

test("falhas de transporte incertas não entram em retry automático", { timeout: 20000 }, () => {
  for (const errorName of ["TypeError", "TimeoutError"]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-ambiguous-"));
    const databasePath = path.join(directory, "test.sqlite");
    const script = `
      process.env.DATABASE_PATH = ${JSON.stringify(databasePath)};
      process.env.REMINDERS_ENABLED = "true";
      process.env.PUBLIC_BASE_URL = "https://example.test";
      process.env.WHATSAPP_ACCESS_TOKEN = "synthetic-token";
      process.env.WHATSAPP_PHONE_NUMBER_ID = "123456";
      process.env.WHATSAPP_API_VERSION = "v20.0";
      process.env.WHATSAPP_TEMPLATE_NAME = "booking_confirmation";
      process.env.WHATSAPP_APP_SECRET = "synthetic-secret";
      process.env.WHATSAPP_REAL_SEND_ENABLED = "true";
      process.env.WHATSAPP_MODE = "real";
      process.env.REMINDER_TOKEN_ENCRYPTION_KEY = ${JSON.stringify(Buffer.alloc(32, 8).toString("base64"))};
      const db = require('./server/database');
      const reminders = require('./server/reminders');
      const now = new Date().toISOString();
      const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      db.prepare('INSERT INTO appointments (id, name, unit, service, price, professional, phone, date, time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('ambiguous-appointment', 'Synthetic', 'Vinhedos', 'Corte', 40, 'Marco', '5534999999999', date, '14:00', now);
      db.prepare('INSERT INTO notification_jobs (id, appointment_id, appointment_reference, professional, type, mode, status, scheduled_for, next_attempt_at, recipient_phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('ambiguous-job', 'ambiguous-appointment', 'ambiguous-appointment', 'Marco', 'CONFIRMATION', 'REAL', 'PENDING', now, null, '5534999999999', now, now);
      global.fetch = async () => { const error = new Error('synthetic transport'); error.name = ${JSON.stringify(errorName)}; throw error; };
      (async () => {
        const claimed = reminders.claimJob('worker-test');
        await reminders.processJob(claimed, 'worker-test');
        const row = db.prepare('SELECT status, attempts, next_attempt_at, failure_reason FROM notification_jobs WHERE id = ?').get('ambiguous-job');
        process.stdout.write(JSON.stringify(row));
      })().catch((error) => { console.error(error); process.exit(1); });
    `;
    const result = JSON.parse(execFileSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" }));
    assert.equal(result.status, "AMBIGUOUS");
    assert.equal(result.attempts, 1);
    assert.equal(result.next_attempt_at, null);
    assert.equal(result.failure_reason, "PROVIDER_TIMEOUT_AMBIGUOUS");
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("reservas expiradas são recuperadas e a retenção roda sem worker", { timeout: 20000 }, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-retention-"));
  const databasePath = path.join(directory, "test.sqlite");
  const script = `
    process.env.DATABASE_PATH = ${JSON.stringify(databasePath)};
    process.env.REMINDER_TOKEN_ENCRYPTION_KEY = ${JSON.stringify(Buffer.alloc(32, 6).toString("base64"))};
    const db = require('./server/database');
    const reminders = require('./server/reminders');
    const old = new Date(Date.now() - 400 * 86400000).toISOString();
    const veryOld = new Date(Date.now() - 800 * 86400000).toISOString();
    db.prepare('INSERT INTO notification_jobs (id, appointment_reference, professional, type, mode, status, scheduled_for, reserved_until, reserved_by, created_at, updated_at, recipient_phone, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('stale-job', 'stale-ref', 'Marco', 'CONFIRMATION', 'SIMULATED', 'PROCESSING', old, old, 'old-worker', old, old, '5534999999999', '{"safe":true}');
    db.prepare('INSERT INTO notification_jobs (id, appointment_reference, professional, type, mode, status, scheduled_for, created_at, updated_at, recipient_phone, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('old-job', 'old-ref', 'Marco', 'CONFIRMATION', 'SIMULATED', 'SENT', veryOld, veryOld, veryOld, '5534999999999', '{"secret":"remove"}');
    db.prepare('INSERT INTO notification_failures (id, appointment_reference, reason, created_at) VALUES (?, ?, ?, ?)').run('old-failure', 'old-ref', 'TEST', veryOld);
    db.prepare('INSERT INTO notification_jobs (id, appointment_reference, professional, type, mode, status, scheduled_for, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('pending-job', 'pending-ref', 'Marco', 'REMINDER_1H', 'SIMULATED', 'PENDING', new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
    const claimed = reminders.claimJob('new-worker');
    const stale = db.prepare("SELECT status, reserved_by FROM notification_jobs WHERE id = 'stale-job'").get();
    reminders.runRetention();
    const retained = db.prepare("SELECT COUNT(*) AS count FROM notification_jobs WHERE id = 'old-job'").get().count;
    const failures = db.prepare("SELECT COUNT(*) AS count FROM notification_failures WHERE id = 'old-failure'").get().count;
    process.stdout.write(JSON.stringify({ claimed: claimed.id, stale, retained, failures }));
  `;
  const result = JSON.parse(execFileSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" }));
  assert.equal(result.claimed, "pending-job");
  assert.equal(result.stale.status, "AMBIGUOUS");
  assert.equal(result.stale.reserved_by, null);
  assert.equal(result.retained, 0);
  assert.equal(result.failures, 0);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("migração de token legado remove texto puro de forma idempotente", { timeout: 20000 }, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-token-migration-"));
  const databasePath = path.join(directory, "legacy.sqlite");
  const script = `
    process.env.DATABASE_PATH = ${JSON.stringify(databasePath)};
    process.env.REMINDER_TOKEN_ENCRYPTION_KEY = ${JSON.stringify(Buffer.alloc(32, 9).toString("base64"))};
    const db = require('./server/database');
    db.prepare(\"INSERT INTO notification_jobs (id, appointment_reference, professional, type, mode, status, scheduled_for, created_at, updated_at, payload_json) VALUES ('legacy-job', 'legacy-appointment', 'Marco', 'CONFIRMATION', 'SIMULATED', 'PENDING', ?, ?, ?, ?)\").run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString(), JSON.stringify({ cancellationToken: 'legacy-secret', other: 'safe' }));
    const reminders = require('./server/reminders');
    reminders.migrateLegacyTokenPayloads();
    const row = db.prepare(\"SELECT payload_json FROM notification_jobs WHERE id = 'legacy-job'\").get();
    if (row.payload_json.includes('legacy-secret') || !row.payload_json.includes('cancellationTokenEncrypted')) process.exit(1);
  `;
  execFileSync(process.execPath, ["-e", script], { cwd: root, stdio: "pipe" });
  const database = new Database(databasePath, { readonly: true });
  const row = database.prepare("SELECT payload_json FROM notification_jobs WHERE id = 'legacy-job'").get();
  assert.equal(row.payload_json.includes("legacy-secret"), false);
  assert.match(row.payload_json, /cancellationTokenEncrypted/);
  database.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("token de ação é consumido uma única vez e a reutilização não altera o estado", { timeout: 20000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-action-token-"));
  const databasePath = path.join(directory, "test.sqlite");
  const port = await getFreePort();
  const running = startServer(port, databasePath, { WHATSAPP_APP_SECRET: "action-secret" });
  t.after(async () => {
    await stopServer(running.child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await running.startup;
  const baseUrl = `http://127.0.0.1:${port}`;
  const appointmentResponse = await request(baseUrl, "/api/appointments", {
    method: "POST",
    body: {
      name: "Cliente ação",
      phone: "(34) 98888-9999",
      unit: "Vinhedos",
      service: "Corte",
      professional: "Marco",
      date: dateForWeekday(6),
      time: "14:00"
    }
  });
  assert.equal(appointmentResponse.status, 201);
  let database = new Database(databasePath);
  const appointment = database.prepare("SELECT * FROM appointments ORDER BY created_at DESC LIMIT 1").get();
  assert.ok(appointment);
  const jobId = "action-job";
  const actionToken = "action-secret-token";
  const timestamp = new Date().toISOString();
  database.prepare(`INSERT INTO notification_jobs
    (id, appointment_id, appointment_reference, professional, type, mode, status, scheduled_for, recipient_phone, created_at, updated_at)
    VALUES (?, ?, ?, 'Marco', 'REMINDER_1H', 'SIMULATED', 'SENT', ?, ?, ?, ?)`)
    .run(jobId, appointment.id, appointment.id, timestamp, appointment.phone, timestamp, timestamp);
  database.prepare(`INSERT INTO notification_actions
    (id, job_id, appointment_reference, action, token_hash, recipient_phone, expires_at, created_at)
    VALUES ('action-row', ?, ?, 'CANCEL_APPOINTMENT', ?, ?, ?, ?)`)
    .run(jobId, appointment.id, createHash("sha256").update(actionToken).digest("hex"), appointment.phone,
      new Date(Date.now() + 3600000).toISOString(), timestamp);
  database.close();
  const payload = { eventId: "action-event-1", providerMessageId: "action-provider", kind: "BUTTON_REPLY", action: "CANCEL_APPOINTMENT", actionToken, from: appointment.phone, occurredAt: new Date().toISOString() };
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", "action-secret").update(body).digest("hex")}`;
  const wrongPhonePayload = { ...payload, eventId: "action-wrong-phone", from: "5511999999999" };
  const wrongPhoneBody = JSON.stringify(wrongPhonePayload);
  const wrongPhoneSignature = `sha256=${createHmac("sha256", "action-secret").update(wrongPhoneBody).digest("hex")}`;
  const wrongPhone = await request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": wrongPhoneSignature }, body: wrongPhonePayload });
  assert.equal(wrongPhone.status, 409);
  assert.equal(wrongPhone.body.code, "ACTION_ALREADY_PROCESSED");
  const invalidAction = { ...payload, eventId: "action-invalid", action: "DECLINED" };
  const invalidBody = JSON.stringify(invalidAction);
  const invalidSignature = `sha256=${createHmac("sha256", "action-secret").update(invalidBody).digest("hex")}`;
  const invalid = await request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": invalidSignature }, body: invalidAction });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.code, "WEBHOOK_EVENT_UNSUPPORTED");

  database = new Database(databasePath);
  database.prepare(`INSERT INTO notification_jobs
    (id, appointment_id, appointment_reference, professional, type, mode, status, scheduled_for, recipient_phone, created_at, updated_at)
    VALUES ('expired-action-job', ?, ?, 'Marco', 'REMINDER_24H', 'SIMULATED', 'SENT', ?, ?, ?, ?)`)
    .run(appointment.id, appointment.id, timestamp, appointment.phone, timestamp, timestamp);
  database.prepare(`INSERT INTO notification_actions
    (id, job_id, appointment_reference, action, token_hash, recipient_phone, expires_at, created_at)
    VALUES ('expired-action-row', 'expired-action-job', ?, 'CANCEL_APPOINTMENT', ?, ?, ?, ?)`)
    .run(appointment.id, createHash("sha256").update("expired-token").digest("hex"), appointment.phone,
      new Date(Date.now() - 1000).toISOString(), timestamp);
  database.close();
  const expired = { ...payload, eventId: "action-expired", actionToken: "expired-token" };
  const expiredBody = JSON.stringify(expired);
  const expiredSignature = `sha256=${createHmac("sha256", "action-secret").update(expiredBody).digest("hex")}`;
  const expiredResponse = await request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": expiredSignature }, body: expired });
  assert.equal(expiredResponse.status, 409);
  assert.equal(expiredResponse.body.code, "ACTION_ALREADY_PROCESSED");

  database = new Database(databasePath);
  database.exec("CREATE TRIGGER fail_cancel BEFORE DELETE ON appointments BEGIN SELECT RAISE(ABORT, 'forced rollback'); END;");
  database.close();
  const failed = await request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": signature }, body: payload });
  assert.equal(failed.status, 500);
  database = new Database(databasePath);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM webhook_events WHERE event_id = 'action-event-1'").get().count, 0);
  assert.equal(database.prepare("SELECT consumed_at FROM notification_actions WHERE id = 'action-row'").get().consumed_at, null);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM appointments WHERE id = ?").get(appointment.id).count, 1);
  database.exec("DROP TRIGGER fail_cancel");
  database.close();

  const concurrent = ["action-event-concurrent-a", "action-event-concurrent-b"].map((eventId) => ({ ...payload, eventId }));
  const concurrentResults = await Promise.all(concurrent.map((candidate) => {
    const candidateBody = JSON.stringify(candidate);
    const candidateSignature = `sha256=${createHmac("sha256", "action-secret").update(candidateBody).digest("hex")}`;
    return request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": candidateSignature }, body: candidate });
  }));
  assert.deepEqual(concurrentResults.map((result) => result.status).sort(), [200, 409]);
  const replay = { ...payload, eventId: "action-event-replay" };
  const replayBody = JSON.stringify(replay);
  const replaySignature = `sha256=${createHmac("sha256", "action-secret").update(replayBody).digest("hex")}`;
  const second = await request(baseUrl, "/api/webhooks/whatsapp", { method: "POST", headers: { "X-Hub-Signature-256": replaySignature }, body: replay });
  assert.equal(second.status, 409);
  const verify = new Database(databasePath, { readonly: true });
  assert.equal(verify.prepare("SELECT COUNT(*) AS count FROM appointments WHERE id = ?").get(appointment.id).count, 0);
  assert.ok(verify.prepare("SELECT consumed_at FROM notification_actions WHERE id = 'action-row'").get().consumed_at);
  verify.close();
});
