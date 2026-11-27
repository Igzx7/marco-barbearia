const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { isIP } = require("node:net");
const auth = require("./auth");
const database = require("./database");
const reminders = require("./reminders");
const financial = require("./financial-service");
const commissions = require("./commission-service");
const cash = require("./cash-service");
const products = require("./product-service");
const dashboard = require("./financial-dashboard-service");
const payments = require("./payment-service");
const bookingConfig = require("../scripts/booking-config");

const professionals = [...new Set(bookingConfig.units.flatMap((unit) => unit.professionals))];
const units = new Map(bookingConfig.units.map((unit) => [unit.id, unit]));
const services = new Map(bookingConfig.services.map((service) => [service.name, service]));
const timeOptions = new Set(bookingConfig.timeOptions);
const bookingRateLimits = new Map();
const bookingRateLimitExpiryHeap = [];
const trustedProxyIps = new Set(
  (process.env.TRUSTED_PROXY_IPS || "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => isIP(value))
);

class ApiError extends Error {
  constructor(status, message, headers = {}, code = undefined) {
    super(message);
    this.status = status;
    this.headers = headers;
    this.code = code;
  }
}

function sendJson(response, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...headers
  });
  response.end(body);
}

function sendBinary(response, status, body, contentType, filename) {
  response.writeHead(status, { "Content-Type": contentType, "Content-Length": body.length, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    let oversized = false;
    request.on("data", (chunk) => {
      if (oversized) return;
      body += chunk;
      bytes += Buffer.byteLength(chunk);
      if (bytes > 16 * 1024) {
        oversized = true;
        reject(new ApiError(413, "A requisição excede o tamanho permitido."));
      }
    });
    request.on("end", () => {
      if (oversized) return;
      try {
        const value = JSON.parse(body);
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          reject(new ApiError(400, "O corpo da requisição deve ser um objeto JSON."));
          return;
        }
        resolve(value);
      } catch {
        reject(new ApiError(400, "JSON inválido."));
      }
    });
    request.on("error", reject);
  });
}

function readRawBody(request, limit = 64 * 1024, oversize = () => new ApiError(413, "O corpo do webhook excede o tamanho permitido.", {}, "WEBHOOK_TOO_LARGE")) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let oversized = false;
    request.on("data", (chunk) => {
      if (oversized) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > limit) {
        oversized = true;
        reject(oversize());
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    request.on("end", () => {
      if (!oversized) resolve(Buffer.concat(chunks));
    });
    request.on("aborted", () => reject(new ApiError(400, "Envio interrompido.")));
    request.on("error", reject);
  });
}

function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function todayString() {
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: bookingConfig.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date()).reduce((parts, part) => {
    if (part.type !== "literal") parts[part.type] = part.value;
    return parts;
  }, {});
  return `${date.year}-${date.month}-${date.day}`;
}

function addCalendarDays(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function bookingDateBounds() {
  const minDate = todayString();
  return {
    minDate,
    maxDate: addCalendarDays(minDate, bookingConfig.protection.maxAdvanceDays)
  };
}

function validateFutureDate(date) {
  if (!isValidDate(date) || date < todayString()) {
    throw new ApiError(400, "Escolha uma data válida, a partir de hoje.");
  }
}

function validateBookingAdvance(date) {
  const { maxDate } = bookingDateBounds();
  if (date > maxDate) {
    throw new ApiError(400, `Os agendamentos podem ser feitos com no máximo ${bookingConfig.protection.maxAdvanceDays} dias de antecedência.`);
  }
}

function validateBookingDate(date, time) {
  validateFutureDate(date);
  validateBookingAdvance(date);
  if (bookingConfig.openingHours.closedWeekdays.includes(new Date(`${date}T12:00:00`).getDay())) {
    throw new ApiError(400, "A unidade não atende aos domingos.");
  }
  if (timeOptions.has(time) && new Date(`${date}T${time}:00-03:00`).getTime() <= Date.now()) {
    throw new ApiError(400, "Escolha um horário que ainda não passou.");
  }
}

function validateUnit(unit) {
  if (!units.has(unit)) throw new ApiError(400, "Unidade inválida.");
}

function validateProfessional(professional) {
  if (!professionals.includes(professional)) throw new ApiError(400, "Profissional inválido.");
}

function validateUnitProfessional(unit, professional) {
  if (!units.get(unit).professionals.includes(professional)) {
    throw new ApiError(400, "Esse profissional não atende na unidade selecionada.");
  }
}

function normalizePhone(value) {
  if (typeof value !== "string") throw new ApiError(400, "Informe um telefone com WhatsApp.");
  const digits = value.replace(/\D/g, "");
  const phone = digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
  if (!/^55\d{10,11}$/.test(phone)) {
    throw new ApiError(400, "Informe um telefone brasileiro válido com DDD.");
  }
  return phone;
}

function normalizeConsent(value) {
  if (value === undefined) return { granted: false, channels: [], policyVersion: null };
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.granted !== "boolean" || !Array.isArray(value.channels) ||
      value.channels.some((channel) => channel !== "WHATSAPP") ||
      (value.granted && !value.channels.includes("WHATSAPP")) ||
      (value.policyVersion !== undefined &&
       (typeof value.policyVersion !== "string" || value.policyVersion.length > 50))) {
    throw new ApiError(400, "O consentimento de mensagens é inválido.", {}, "CONSENT_INVALID");
  }
  if (value.granted && value.policyVersion !== "v1") {
    throw new ApiError(400, "A versão da política de consentimento deve ser v1.", {}, "CONSENT_INVALID");
  }
  return {
    granted: value.granted,
    channels: [...new Set(value.channels)],
    policyVersion: value.granted ? "v1" : null
  };
}

function swapExpiryRecords(first, second) {
  [bookingRateLimitExpiryHeap[first], bookingRateLimitExpiryHeap[second]] =
    [bookingRateLimitExpiryHeap[second], bookingRateLimitExpiryHeap[first]];
  bookingRateLimitExpiryHeap[first].heapIndex = first;
  bookingRateLimitExpiryHeap[second].heapIndex = second;
}

function siftExpiryUp(index) {
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (bookingRateLimitExpiryHeap[parent].expiresAt <= bookingRateLimitExpiryHeap[index].expiresAt) break;
    swapExpiryRecords(parent, index);
    index = parent;
  }
}

function siftExpiryDown(index) {
  while (true) {
    const left = index * 2 + 1;
    const right = left + 1;
    let smallest = index;
    if (left < bookingRateLimitExpiryHeap.length &&
        bookingRateLimitExpiryHeap[left].expiresAt < bookingRateLimitExpiryHeap[smallest].expiresAt) {
      smallest = left;
    }
    if (right < bookingRateLimitExpiryHeap.length &&
        bookingRateLimitExpiryHeap[right].expiresAt < bookingRateLimitExpiryHeap[smallest].expiresAt) {
      smallest = right;
    }
    if (smallest === index) break;
    swapExpiryRecords(index, smallest);
    index = smallest;
  }
}

function addExpiryRecord(record) {
  record.heapIndex = bookingRateLimitExpiryHeap.length;
  bookingRateLimitExpiryHeap.push(record);
  siftExpiryUp(record.heapIndex);
}

function removeExpiryRecord(record) {
  if (record.heapIndex === undefined) return;
  const index = record.heapIndex;
  const last = bookingRateLimitExpiryHeap.pop();
  record.heapIndex = undefined;
  if (index === bookingRateLimitExpiryHeap.length) return;
  bookingRateLimitExpiryHeap[index] = last;
  last.heapIndex = index;
  siftExpiryUp(index);
  siftExpiryDown(last.heapIndex);
}

function updateExpiryRecord(record, expiresAt) {
  const previous = record.expiresAt;
  record.expiresAt = expiresAt;
  if (record.heapIndex === undefined) {
    addExpiryRecord(record);
  } else if (expiresAt < previous) {
    siftExpiryUp(record.heapIndex);
  } else {
    siftExpiryDown(record.heapIndex);
  }
}

function pruneBookingRateLimits(now = Date.now()) {
  while (bookingRateLimitExpiryHeap.length && bookingRateLimitExpiryHeap[0].expiresAt <= now) {
    const record = bookingRateLimitExpiryHeap[0];
    removeExpiryRecord(record);
    if (bookingRateLimits.get(record.key) === record) bookingRateLimits.delete(record.key);
  }
}

const bookingRateLimitCleanup = setInterval(() => pruneBookingRateLimits(), Math.min(
  bookingConfig.protection.rateLimitWindowMs,
  60 * 1000
));
bookingRateLimitCleanup.unref();

function enforceBookingRateLimit(key, maxRequests = bookingConfig.protection.rateLimitMaxRequests) {
  const now = Date.now();
  const windowMs = bookingConfig.protection.rateLimitWindowMs;
  pruneBookingRateLimits(now);
  let record = bookingRateLimits.get(key);
  if (!record) {
    if (bookingRateLimits.size >= bookingConfig.protection.rateLimitMaxKeys) {
      throw new ApiError(
        503,
        "A proteção contra solicitações atingiu sua capacidade temporária. Tente novamente em instantes.",
        { "Retry-After": String(Math.max(1, Math.ceil(windowMs / 1000))) },
        "RATE_LIMIT_CAPACITY"
      );
    }
    record = { key, timestamps: [], expiresAt: 0, heapIndex: undefined };
    bookingRateLimits.set(key, record);
    addExpiryRecord(record);
  }
  const current = record.timestamps.filter((timestamp) => now - timestamp < windowMs);
  if (current.length >= maxRequests) {
    const retryAfter = Math.max(1, Math.ceil((current[0] + windowMs - now) / 1000));
    throw new ApiError(
      429,
      "Muitas solicitações de agendamento. Tente novamente em alguns minutos.",
      { "Retry-After": String(retryAfter) },
      "RATE_LIMITED"
    );
  }
  current.push(now);
  record.timestamps = current;
  updateExpiryRecord(record, current[0] + windowMs);
}

function validatePhoneAbuse(phone) {
  const active = database.prepare(`
    SELECT COUNT(*) AS count FROM appointments
    WHERE phone = ? AND date >= ?
  `).get(phone, todayString()).count;
  if (active >= bookingConfig.protection.maxActiveAppointmentsPerPhone) {
    throw new ApiError(
      409,
      "Este telefone atingiu o limite de agendamentos ativos. Cancele um agendamento antes de criar outro.",
      {},
      "ACTIVE_APPOINTMENT_LIMIT"
    );
  }
}

function normalizeIp(value) {
  if (typeof value !== "string") return null;
  const address = value.trim().replace(/^\[(.*)\]$/, "$1");
  if (address.toLowerCase().startsWith("::ffff:")) {
    const ipv4 = address.slice(7);
    return isIP(ipv4) === 4 ? ipv4 : null;
  }
  return isIP(address) ? address : null;
}

function clientIp(request) {
  const remoteAddress = normalizeIp(request.socket.remoteAddress) || "unknown";
  if (!trustedProxyIps.has(remoteAddress)) return remoteAddress;

  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded !== "string") return remoteAddress;
  const chain = forwarded.split(",").map(normalizeIp).filter(Boolean);
  chain.push(remoteAddress);
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    if (!trustedProxyIps.has(chain[index])) return chain[index];
  }
  return remoteAddress;
}

function requireSession(request) {
  const session = auth.getSession(request);
  if (!session) throw new ApiError(401, "Sessão administrativa inválida ou expirada.");
  return session;
}

function authorizedProfessional(session, requested) {
  if (session.professional === "Administrador") {
    if (requested === "Todos") return null;
    validateProfessional(requested);
    return requested;
  }
  if (requested && requested !== session.professional) {
    throw new ApiError(403, "Você só pode acessar a própria agenda.");
  }
  return session.professional;
}

function hasConflict(date, time, unit, professional) {
  return Boolean(database.prepare(`
    SELECT 1 FROM blocks
    WHERE date = ? AND unit = ? AND professional = ?
      AND (time IS NULL OR time = ?)
    LIMIT 1
  `).get(date, unit, professional, time));
}

function hasAppointmentConflict(date, time, professional) {
  return Boolean(database.prepare(`
    SELECT 1 FROM appointments
    WHERE date = ? AND time = ? AND professional = ?
    LIMIT 1
  `).get(date, time, professional));
}

function handleLogin(request, response, body, address) {
  const token = auth.login(address, body.professional, body.password);
  if (!token) throw new ApiError(401, "Profissional ou senha inválidos.");
  sendJson(response, 200, { professional: body.professional }, {
    "Set-Cookie": auth.sessionCookie(token, auth.sessionDuration / 1000)
  });
}

function createAppointment(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) {
    throw new ApiError(400, "Informe um nome com até 100 caracteres.");
  }
  validateUnit(body.unit);
  validateProfessional(body.professional);
  validateUnitProfessional(body.unit, body.professional);
  const phone = normalizePhone(body.phone);
  validateBookingDate(body.date, body.time);
  if (!services.has(body.service)) throw new ApiError(400, "Serviço inválido.");
  if (!timeOptions.has(body.time)) throw new ApiError(400, "Horário inválido.");
  const consent = normalizeConsent(body.messagingConsent);
  validatePhoneAbuse(phone);
  enforceBookingRateLimit(`phone:${phone}`, bookingConfig.protection.rateLimitMaxRequestsByPhone);

  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const appointmentId = randomUUID();
  const createdAt = new Date().toISOString();
  let notification;
  const create = database.transaction(() => {
    if (hasAppointmentConflict(body.date, body.time, body.professional)) {
      throw new ApiError(409, "Esse profissional já tem um agendamento nesse horário.");
    }
    if (hasConflict(body.date, body.time, body.unit, body.professional)) {
      throw new ApiError(409, "Este horário está bloqueado. Escolha outro.");
    }

    database.prepare(`
      INSERT INTO appointments
        (id, name, unit, service, price, professional, phone, date, time, created_at,
         cancellation_token_hash, messaging_consent, consent_policy_version, consent_granted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      appointmentId,
      name,
      body.unit,
      body.service,
      services.get(body.service).price,
      body.professional,
      phone,
      body.date,
      body.time,
      createdAt,
      tokenHash,
      consent.granted ? 1 : 0,
      consent.policyVersion,
      consent.granted ? createdAt : null
    );
  });

  try {
    create();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      throw new ApiError(409, "Este horário acabou de ser reservado. Escolha outro.");
    }
    throw error;
  }
  try {
    notification = reminders.createAppointmentNotifications({
      id: appointmentId,
      name,
      unit: body.unit,
      service: body.service,
      professional: body.professional,
      phone,
      date: body.date,
      time: body.time,
      scheduleVersion: 1,
      cancellationToken: token
    }, consent);
  } catch (error) {
    notification = reminders.recordNotificationFailure(appointmentId, error);
  }
  return { token, phone, notification };
}

function getAppointments(date, unit, professional) {
  const appointments = database.prepare(`
    SELECT a.id, a.name, a.unit, a.service, a.price, a.professional, a.phone, a.date, a.time,
      a.created_at AS createdAt, p.status AS presenceStatus, p.confirmed_at AS presenceConfirmedAt,
      p.source AS presenceSource
    FROM appointments a
    LEFT JOIN appointment_presence p ON p.appointment_reference = a.id
    WHERE a.date = ? AND a.unit = ? AND (? IS NULL OR a.professional = ?)
    ORDER BY a.time, a.professional
  `).all(date, unit, professional, professional);
  return appointments.map((appointment) => ({
    ...appointment,
    presenceStatus: appointment.presenceStatus || reminders.defaultPresenceStatus(appointment),
    presenceConfirmedAt: appointment.presenceConfirmedAt || null,
    presenceSource: appointment.presenceSource || null
  }));
}

function appointmentStart(date, time) {
  return new Date(`${date}T${time}:00-03:00`).getTime();
}

function getCancellation(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new ApiError(404, "Link de cancelamento inválido ou expirado.");
  }
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const appointment = database.prepare(`
    SELECT id, name, unit, service, professional, phone, date, time, messaging_consent
    FROM appointments
    WHERE cancellation_token_hash = ?
  `).get(tokenHash);
  if (!appointment) throw new ApiError(404, "Agendamento não encontrado ou já cancelado.");
  if (appointmentStart(appointment.date, appointment.time) <= Date.now()) {
    throw new ApiError(410, "Este link expirou porque o horário do atendimento já passou.");
  }
  return appointment;
}

function getAppointmentFinancialAttendance(appointmentId) {
  return database.prepare(`
    SELECT a.id, a.status,
      EXISTS (SELECT 1 FROM receivables r WHERE r.attendance_id = a.id) AS has_receivable,
      EXISTS (SELECT 1 FROM payments p JOIN receivables r ON r.id = p.receivable_id WHERE r.attendance_id = a.id) AS has_payment
    FROM attendances a WHERE a.appointment_id = ?
  `).get(appointmentId);
}

function hasProtectedFinancialHistory(attendance) {
  return attendance && (attendance.status !== "OPEN" || attendance.has_receivable === 1 || attendance.has_payment === 1);
}

function cancelAppointment(token) {
  const appointment = getCancellation(token);
  const financialAttendance = getAppointmentFinancialAttendance(appointment.id);
  if (hasProtectedFinancialHistory(financialAttendance)) {
    throw new ApiError(409, "Este agendamento já possui histórico financeiro e não pode ser removido.", {}, "FINANCIAL_HISTORY_PROTECTED");
  }
  const cutoff = appointmentStart(appointment.date, appointment.time) -
    bookingConfig.cancellationCutoffHours * 60 * 60 * 1000;
  if (Date.now() > cutoff) {
    throw new ApiError(409, "O prazo para cancelar este agendamento já terminou.");
  }
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const cancel = database.transaction(() => {
    if (financialAttendance) database.prepare("UPDATE attendances SET status = 'CANCELED', canceled_at = ?, updated_at = ? WHERE id = ? AND status = 'OPEN'").run(new Date().toISOString(), new Date().toISOString(), financialAttendance.id);
    const notification = reminders.onAppointmentCanceled(appointment, "SITE");
    const result = database.prepare(`
      DELETE FROM appointments WHERE cancellation_token_hash = ?
    `).run(tokenHash);
    return { result, notification };
  });
  const outcome = cancel();
  if (outcome.result.changes !== 1) throw new ApiError(404, "Agendamento não encontrado ou já cancelado.");
  return outcome.notification;
}

function getBlocks(unit, professional) {
  return database.prepare(`
    SELECT id, date, time, unit, professional, created_at AS createdAt
    FROM blocks
    WHERE unit = ? AND (? IS NULL OR professional = ?)
    ORDER BY date, time, professional
  `).all(unit, professional, professional);
}

function createBlock(body, session) {
  const date = body.date;
  const time = body.time === null || body.time === undefined || body.time === "" ? null : body.time;
  validateFutureDate(date);
  validateUnit(body.unit);
  if (time !== null && !timeOptions.has(time)) throw new ApiError(400, "Horário inválido.");

  const professional = authorizedProfessional(session, body.professional);
  if (!professional) throw new ApiError(400, "Selecione um profissional para o bloqueio.");
  validateUnitProfessional(body.unit, professional);

  const create = database.transaction(() => {
    const appointment = time === null
      ? database.prepare(`
          SELECT 1 FROM appointments
          WHERE date = ? AND unit = ? AND professional = ?
          LIMIT 1
        `).get(date, body.unit, professional)
      : database.prepare(`
          SELECT 1 FROM appointments
          WHERE date = ? AND time = ? AND unit = ? AND professional = ?
          LIMIT 1
        `).get(date, time, body.unit, professional);
    if (appointment) {
      throw new ApiError(409, "Não é possível bloquear um horário que já tem agendamento.");
    }

    if (time !== null && database.prepare(`
      SELECT 1 FROM blocks
      WHERE date = ? AND unit = ? AND professional = ? AND time IS NULL
      LIMIT 1
    `).get(date, body.unit, professional)) {
      throw new ApiError(409, "O dia inteiro já está bloqueado.");
    }

    database.prepare(`
      INSERT INTO blocks (id, date, time, unit, professional, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), date, time, body.unit, professional, new Date().toISOString());
  });

  try {
    create();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      throw new ApiError(409, "Esse bloqueio já existe.");
    }
    throw error;
  }
}

function deleteOwnedRecord(table, id, session) {
  if (!/^[\da-f-]{36}$/i.test(id)) throw new ApiError(400, "Identificador inválido.");
  const record = database.prepare(`SELECT professional FROM ${table} WHERE id = ?`).get(id);
  if (!record) throw new ApiError(404, "Registro não encontrado.");
  if (session.professional !== "Administrador" && record.professional !== session.professional) {
    throw new ApiError(403, "Você não pode alterar registros de outro profissional.");
  }
  if (table === "appointments") {
    const cancel = database.transaction(() => {
      const appointment = database.prepare("SELECT * FROM appointments WHERE id = ?").get(id);
      const financialAttendance = getAppointmentFinancialAttendance(id);
      if (hasProtectedFinancialHistory(financialAttendance)) {
        throw new ApiError(409, "Este agendamento já possui histórico financeiro e não pode ser removido.", {}, "FINANCIAL_HISTORY_PROTECTED");
      }
      if (financialAttendance) database.prepare("UPDATE attendances SET status = 'CANCELED', canceled_at = ?, updated_at = ? WHERE id = ? AND status = 'OPEN'").run(new Date().toISOString(), new Date().toISOString(), financialAttendance.id);
      const notification = reminders.onAppointmentCanceled(appointment, "SITE");
      const result = database.prepare("DELETE FROM appointments WHERE id = ?").run(id);
      return { result, notification };
    });
    return cancel();
  }
  database.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
}

const handleReels = require('./reels')({ ApiError, sendJson, readJson, readRawBody, requireSession });

async function handleApi(request, response, url) {
  if (!url.pathname.startsWith("/api/")) return false;

  try {
    const { method } = request;
    const { pathname, searchParams } = url;
    if (pathname === '/api/reels' || pathname.startsWith('/api/reels/media/') || /^\/api\/admin\/reels(?:\/|$)/.test(pathname)) {
      await handleReels(request, response, pathname);
      return true;
    }

    if (method === "POST" && pathname === "/api/admin/login") {
      handleLogin(request, response, await readJson(request), clientIp(request));
      return true;
    }
    if (method === "GET" && pathname === "/api/booking/config") {
      const { minDate, maxDate } = bookingDateBounds();
      sendJson(response, 200, {
        maxAdvanceDays: bookingConfig.protection.maxAdvanceDays,
        minDate,
        maxDate,
        timezone: bookingConfig.timezone
      });
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/session") {
      const session = requireSession(request);
      sendJson(response, 200, session);
      return true;
    }
    if (method === "POST" && pathname === "/api/admin/logout") {
      auth.clearSession(request);
      sendJson(response, 200, { ok: true }, { "Set-Cookie": auth.sessionCookie("", 0) });
      return true;
    }
    if (method === "GET" && pathname === "/api/webhooks/whatsapp") {
      if (!process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || searchParams.get("hub.verify_token") !== process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) {
        throw new ApiError(403, "Verificação do webhook recusada.", {}, "WEBHOOK_VERIFY_FAILED");
      }
      const challenge = searchParams.get("hub.challenge");
      if (!challenge) throw new ApiError(400, "Desafio do webhook ausente.", {}, "WEBHOOK_CHALLENGE_MISSING");
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(challenge);
      return true;
    }
    if (method === "POST" && pathname === "/api/webhooks/whatsapp") {
      const rawBody = await readRawBody(request);
      if (!reminders.verifySignature(rawBody, request.headers["x-hub-signature-256"])) {
        throw new ApiError(401, "Assinatura do webhook inválida.", {}, "WEBHOOK_UNAUTHORIZED");
      }
      let payload;
      try { payload = JSON.parse(rawBody.toString("utf8")); }
      catch { throw new ApiError(400, "JSON do webhook inválido.", {}, "WEBHOOK_INVALID_JSON"); }
      sendJson(response, 200, reminders.processWebhook(payload));
      return true;
    }
    if (method === "GET" && pathname === "/api/availability") {
      const date = searchParams.get("date");
      const unit = searchParams.get("unit");
      const professional = searchParams.get("professional");
      if (!isValidDate(date)) throw new ApiError(400, "Data inválida.");
      validateUnit(unit);
      validateProfessional(professional);
      validateUnitProfessional(unit, professional);
      const appointments = database.prepare(`
        SELECT time, professional FROM appointments
        WHERE date = ? AND professional = ?
      `).all(date, professional);
      const blocks = database.prepare(`
        SELECT time, professional FROM blocks
        WHERE date = ? AND unit = ? AND professional = ?
      `).all(date, unit, professional);
      sendJson(response, 200, { appointments, blocks });
      return true;
    }
    if (method === "POST" && pathname === "/api/appointments") {
      enforceBookingRateLimit(`ip:${clientIp(request)}`, bookingConfig.protection.rateLimitMaxRequestsByIp);
      const body = await readJson(request);
      const { token, notification } = createAppointment(body);
      /* A confirmação agora é persistida na fila pela mesma transação do agendamento. */
      sendJson(response, 201, { ok: true, cancellationToken: token, notification });
      return true;
    }
    if (method === "GET" && pathname === "/api/appointments/cancellation") {
      const appointment = getCancellation(searchParams.get("token"));
      const cutoff = appointmentStart(appointment.date, appointment.time) -
        bookingConfig.cancellationCutoffHours * 60 * 60 * 1000;
      sendJson(response, 200, {
        appointment: {
          name: appointment.name,
          unit: appointment.unit,
          service: appointment.service,
          professional: appointment.professional,
          date: appointment.date,
          time: appointment.time
        },
        canCancel: Date.now() <= cutoff
      });
      return true;
    }
    if (method === "POST" && pathname === "/api/appointments/cancellation") {
      const body = await readJson(request);
      const notification = cancelAppointment(body.token);
      sendJson(response, 200, { ok: true, notification });
      return true;
    }

    if (!pathname.startsWith("/api/admin/")) {
      sendJson(response, 404, { error: "Endpoint não encontrado." });
      return true;
    }

    const session = requireSession(request);
    if (pathname === "/api/admin/financial/dashboard" && method === "GET") {
      try { sendJson(response, 200, dashboard.dashboard(Object.fromEntries(searchParams.entries()), session)); }
      catch (error) { if (error.message === "DASHBOARD_DATE_INVALID") throw new ApiError(400, "Período inválido.", {}, "DASHBOARD_DATE_INVALID"); throw error; }
      return true;
    }
    if (pathname === "/api/admin/financial/payment-providers/config" && method === "GET") { sendJson(response, 200, payments.config(session)); return true; }
    if (pathname === "/api/admin/financial/payment-providers/config" && method === "PUT") { sendJson(response, 200, payments.updateConfig(await readJson(request), session)); return true; }
    if (pathname === "/api/admin/financial/payment-providers/health" && method === "GET") { sendJson(response, 200, payments.health(session)); return true; }
    if (pathname === "/api/admin/financial/payment-transactions" && method === "GET") { sendJson(response, 200, payments.listTransactions(Object.fromEntries(searchParams.entries()), session)); return true; }
    if (pathname === "/api/admin/financial/payment-charges" && method === "POST") { sendJson(response, 201, payments.createCharge(await readJson(request), session)); return true; }
    const paymentTransaction = pathname.match(/^\/api\/admin\/financial\/payment-transactions\/([^/]+)$/);
    if (paymentTransaction && method === "GET") { sendJson(response, 200, payments.getTransaction(paymentTransaction[1], session)); return true; }
    const paymentSimulation = pathname.match(/^\/api\/admin\/financial\/payment-transactions\/([^/]+)\/simulate$/);
    if (paymentSimulation && method === "POST") { sendJson(response, 200, payments.simulate(paymentSimulation[1], await readJson(request), session)); return true; }
    const paymentReconcile = pathname.match(/^\/api\/admin\/financial\/payment-transactions\/([^/]+)\/reconcile$/);
    if (paymentReconcile && method === "POST") { sendJson(response, 200, payments.reconcileRecovered(paymentReconcile[1], await readJson(request), session)); return true; }
    const paymentTransactionRefund = pathname.match(/^\/api\/admin\/financial\/payment-transactions\/([^/]+)\/refunds$/);
    if (paymentTransactionRefund && method === "POST") { sendJson(response, 201, payments.createRefund(paymentTransactionRefund[1], await readJson(request), session)); return true; }
    const paymentRefundSimulation = pathname.match(/^\/api\/admin\/financial\/payment-refunds\/([^/]+)\/simulate$/);
    if (paymentRefundSimulation && method === "POST") { sendJson(response, 200, payments.simulateRefund(paymentRefundSimulation[1], await readJson(request), session)); return true; }
    const paymentChargeback = pathname.match(/^\/api\/admin\/financial\/payment-transactions\/([^/]+)\/chargebacks$/);
    if (paymentChargeback && method === "POST") { sendJson(response, 201, payments.createChargeback(paymentChargeback[1], await readJson(request), session)); return true; }
    const chargebackResolution = pathname.match(/^\/api\/admin\/financial\/payment-chargebacks\/([^/]+)\/resolve$/);
    if (chargebackResolution && method === "POST") { sendJson(response, 200, payments.resolveChargeback(chargebackResolution[1], await readJson(request), session)); return true; }
    if (pathname === "/api/admin/financial/payment-webhooks/simulated" && method === "POST") { const body = await readJson(request); sendJson(response, 200, payments.webhook(body, request.headers["x-simulated-signature"], session)); return true; }
    const reportExport = pathname.match(/^\/api\/admin\/financial\/reports\/([a-z-]+)\/export$/);
    if (reportExport && method === "GET") {
      const format = searchParams.get("format") || "xlsx";
      const generated = dashboard.report(reportExport[1], Object.fromEntries(searchParams.entries()), session);
      if (format === "pdf") sendBinary(response, 200, dashboard.pdf(generated.rows), "application/pdf", `${reportExport[1]}.pdf`);
      else if (format === "xlsx") sendBinary(response, 200, dashboard.xlsx(generated.rows), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${reportExport[1]}.xlsx`);
      else throw new ApiError(400, "Formato de exportação inválido.", {}, "REPORT_FORMAT_INVALID");
      return true;
    }
    const reportData = pathname.match(/^\/api\/admin\/financial\/reports\/([a-z-]+)$/);
    if (reportData && method === "GET") { sendJson(response, 200, dashboard.report(reportData[1], Object.fromEntries(searchParams.entries()), session)); return true; }
    if (pathname === "/api/admin/financial/commission-rules" && method === "GET") {
      sendJson(response, 200, commissions.listRules(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/commission-rules" && method === "POST") {
      sendJson(response, 201, commissions.createRule(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/commissions" && method === "GET") {
      sendJson(response, 200, commissions.listCommissions(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/commissions/summary" && method === "GET") {
      sendJson(response, 200, commissions.summary(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/commission-periods" && method === "GET") {
      sendJson(response, 200, commissions.listPeriods(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/commission-periods" && method === "POST") {
      sendJson(response, 201, commissions.createPeriod(await readJson(request), session));
      return true;
    }
    const commissionPeriodClose = pathname.match(/^\/api\/admin\/financial\/commission-periods\/([^/]+)\/close$/);
    if (commissionPeriodClose && method === "POST") {
      sendJson(response, 200, commissions.closePeriod(commissionPeriodClose[1], await readJson(request), session));
      return true;
    }
    const commissionPeriodPay = pathname.match(/^\/api\/admin\/financial\/commission-periods\/([^/]+)\/pay$/);
    if (commissionPeriodPay && method === "POST") {
      sendJson(response, 200, commissions.payPeriod(commissionPeriodPay[1], await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/commission-settlements" && method === "GET") {
      sendJson(response, 200, commissions.listSettlements(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    const commissionSettlement = pathname.match(/^\/api\/admin\/financial\/commission-settlements\/([^/]+)\/resolve$/);
    if (commissionSettlement && method === "POST") {
      sendJson(response, 200, commissions.resolveSettlement(commissionSettlement[1], await readJson(request), session));
      return true;
    }
    const commissionReverse = pathname.match(/^\/api\/admin\/financial\/commissions\/([^/]+)\/reverse$/);
    if (commissionReverse && method === "POST") {
      sendJson(response, 200, commissions.reverseCommission(commissionReverse[1], await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/cash-registers" && method === "GET") {
      sendJson(response, 200, cash.listRegisters(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/cash-registers" && method === "POST") {
      sendJson(response, 201, cash.createRegister(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/cash-permissions" && method === "POST") {
      sendJson(response, 200, cash.setPermission(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/discount-limits" && method === "GET") {
      sendJson(response, 200, financial.listDiscountLimits(session));
      return true;
    }
    if (pathname === "/api/admin/financial/discount-limits" && method === "POST") {
      sendJson(response, 200, financial.setDiscountLimit(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/purchase-permissions" && method === "POST") {
      sendJson(response, 200, cash.setPurchasePermission(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/cash-sessions" && method === "GET") {
      sendJson(response, 200, cash.listSessions(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/cash-sessions" && method === "POST") {
      sendJson(response, 201, cash.openCash(await readJson(request), session));
      return true;
    }
    const cashSessionId = pathname.match(/^\/api\/admin\/financial\/cash-sessions\/([^/]+)$/);
    if (cashSessionId && method === "GET") {
      sendJson(response, 200, cash.getSession(cashSessionId[1], session));
      return true;
    }
    const cashMovement = pathname.match(/^\/api\/admin\/financial\/cash-sessions\/([^/]+)\/movements$/);
    if (cashMovement && method === "POST") {
      sendJson(response, 201, cash.movement(cashMovement[1], await readJson(request), session));
      return true;
    }
    const cashClose = pathname.match(/^\/api\/admin\/financial\/cash-sessions\/([^/]+)\/close$/);
    if (cashClose && method === "POST") {
      sendJson(response, 200, cash.closeCash(cashClose[1], await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/expense-categories" && method === "GET") {
      sendJson(response, 200, cash.listCategories(session));
      return true;
    }
    if (pathname === "/api/admin/financial/expense-categories" && method === "POST") {
      sendJson(response, 201, cash.createCategory(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/payables" && method === "GET") {
      sendJson(response, 200, cash.listPayables(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/payables" && method === "POST") {
      sendJson(response, 201, cash.createPayable(await readJson(request), session));
      return true;
    }
    const payablePayment = pathname.match(/^\/api\/admin\/financial\/payables\/([^/]+)\/payments$/);
    if (payablePayment && method === "POST") {
      sendJson(response, 201, cash.payInstallment(payablePayment[1], await readJson(request), session));
      return true;
    }
    const payableRenegotiation = pathname.match(/^\/api\/admin\/financial\/payables\/([^/]+)\/renegotiate$/);
    if (payableRenegotiation && method === "POST") {
      sendJson(response, 200, cash.renegotiatePayable(payableRenegotiation[1], await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/receivables" && method === "GET") {
      sendJson(response, 200, cash.listReceivables(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    const paymentRefund = pathname.match(/^\/api\/admin\/financial\/payments\/([^/]+)\/refund$/);
    if (paymentRefund && method === "POST") {
      sendJson(response, 200, cash.refundPayment(paymentRefund[1], await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/products" && method === "GET") {
      sendJson(response, 200, products.listProducts(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/products" && method === "POST") {
      sendJson(response, 201, products.createProduct(await readJson(request), session));
      return true;
    }
    const productId = pathname.match(/^\/api\/admin\/financial\/products\/([^/]+)$/);
    if (productId && method === "PATCH") {
      sendJson(response, 200, products.setProductActive(productId[1], await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/product-prices" && method === "POST") {
      sendJson(response, 201, products.setPrice(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory" && method === "GET") {
      sendJson(response, 200, products.listInventory(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/movements" && method === "GET") {
      sendJson(response, 200, products.listMovements(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/low-stock" && method === "GET") {
      sendJson(response, 200, products.lowStock(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/movements" && method === "POST") {
      sendJson(response, 201, products.movement(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/purchases" && method === "POST") {
      sendJson(response, 201, products.purchase(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/purchases" && method === "GET") {
      sendJson(response, 200, products.listPurchases(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/adjustments" && method === "POST") {
      const body = await readJson(request);
      sendJson(response, 201, products.movement({ ...body, type: body.direction === "OUT" ? "ADJUSTMENT_OUT" : "ADJUSTMENT_IN" }, session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/returns" && method === "POST") {
      sendJson(response, 201, products.movement({ ...(await readJson(request)), type: "RETURN" }, session));
      return true;
    }
    if (pathname === "/api/admin/financial/inventory/transfers" && method === "POST") {
      sendJson(response, 201, products.transfer(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/attendances" && method === "POST") {
      sendJson(response, 201, financial.createAttendance(await readJson(request), session));
      return true;
    }
    if (pathname === "/api/admin/financial/attendances" && method === "GET") {
      sendJson(response, 200, financial.listAttendances(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    if (pathname === "/api/admin/financial/payments" && method === "GET") {
      sendJson(response, 200, financial.listAllPayments(Object.fromEntries(searchParams.entries()), session));
      return true;
    }
    const financialAttendanceId = pathname.match(/^\/api\/admin\/financial\/attendances\/([^/]+)$/);
    if (financialAttendanceId && method === "GET") {
      sendJson(response, 200, { attendance: financial.getAttendance(financialAttendanceId[1], session) });
      return true;
    }
    if (financialAttendanceId && method === "PATCH") {
      sendJson(response, 200, financial.updateAttendance(financialAttendanceId[1], await readJson(request), session));
      return true;
    }
    const financialItemCollection = pathname.match(/^\/api\/admin\/financial\/attendances\/([^/]+)\/items$/);
    if (financialItemCollection && method === "POST") {
      sendJson(response, 200, financial.addItem(financialItemCollection[1], await readJson(request), session));
      return true;
    }
    const financialItemId = pathname.match(/^\/api\/admin\/financial\/attendances\/([^/]+)\/items\/([^/]+)$/);
    if (financialItemId && method === "DELETE") {
      sendJson(response, 200, financial.removeItem(financialItemId[1], financialItemId[2], await readJson(request), session));
      return true;
    }
    const financialComplete = pathname.match(/^\/api\/admin\/financial\/attendances\/([^/]+)\/complete$/);
    if (financialComplete && method === "POST") {
      sendJson(response, 200, financial.completeAttendance(financialComplete[1], await readJson(request), session));
      return true;
    }
    const financialCancel = pathname.match(/^\/api\/admin\/financial\/attendances\/([^/]+)\/cancel$/);
    if (financialCancel && method === "POST") {
      sendJson(response, 200, financial.cancelAttendance(financialCancel[1], await readJson(request), session));
      return true;
    }
    const financialPayments = pathname.match(/^\/api\/admin\/financial\/attendances\/([^/]+)\/payments$/);
    if (financialPayments && method === "POST") {
      sendJson(response, 201, financial.addPayment(financialPayments[1], await readJson(request), session));
      return true;
    }
    if (financialPayments && method === "GET") {
      sendJson(response, 200, financial.listPayments(financialPayments[1], session));
      return true;
    }
    const financialReceivable = pathname.match(/^\/api\/admin\/financial\/receivables\/([^/]+)$/);
    if (financialReceivable && method === "GET") {
      sendJson(response, 200, financial.getReceivable(financialReceivable[1], session));
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/reminders/config") {
      if (session.professional !== "Administrador") throw new ApiError(403, "Apenas o administrador pode consultar esta configuração.");
      sendJson(response, 200, reminders.getConfig());
      return true;
    }
    if (method === "PUT" && pathname === "/api/admin/reminders/config") {
      if (session.professional !== "Administrador") throw new ApiError(403, "Apenas o administrador pode alterar esta configuração.");
      sendJson(response, 200, reminders.updateConfig(await readJson(request)));
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/notifications") {
      if (session.professional !== "Administrador") throw new ApiError(403, "Apenas o administrador pode consultar notificações.");
      sendJson(response, 200, reminders.getNotifications(Object.fromEntries(searchParams.entries())));
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/notifications/metrics") {
      if (session.professional !== "Administrador") throw new ApiError(403, "Apenas o administrador pode consultar métricas.");
      sendJson(response, 200, reminders.getMetrics(Object.fromEntries(searchParams.entries())));
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/appointments") {
      const date = searchParams.get("date");
      const unit = searchParams.get("unit");
      if (!isValidDate(date)) throw new ApiError(400, "Data inválida.");
      validateUnit(unit);
      const professional = authorizedProfessional(session, searchParams.get("professional"));
      if (professional) validateUnitProfessional(unit, professional);
      sendJson(response, 200, { appointments: getAppointments(date, unit, professional) });
      return true;
    }
    const presenceId = pathname.match(/^\/api\/admin\/appointments\/([^/]+)\/presence$/);
    if (method === "GET" && presenceId) {
      const appointment = database.prepare("SELECT id, professional FROM appointments WHERE id = ?").get(presenceId[1]);
      if (!appointment) throw new ApiError(404, "Agendamento não encontrado.");
      if (session.professional !== "Administrador" && session.professional !== appointment.professional) {
        throw new ApiError(403, "Você só pode consultar a própria presença.");
      }
      sendJson(response, 200, reminders.getPresence(appointment.id));
      return true;
    }
    if (method === "GET" && pathname === "/api/admin/blocks") {
      const unit = searchParams.get("unit");
      validateUnit(unit);
      const professional = authorizedProfessional(session, searchParams.get("professional"));
      if (professional) validateUnitProfessional(unit, professional);
      sendJson(response, 200, { blocks: getBlocks(unit, professional) });
      return true;
    }
    if (method === "POST" && pathname === "/api/admin/blocks") {
      createBlock(await readJson(request), session);
      sendJson(response, 201, { ok: true });
      return true;
    }

    const appointmentId = pathname.match(/^\/api\/admin\/appointments\/([^/]+)$/);
    if (method === "DELETE" && appointmentId) {
      const outcome = deleteOwnedRecord("appointments", appointmentId[1], session);
      sendJson(response, 200, { ok: true, ...(outcome?.notification ? { notification: outcome.notification } : {}) });
      return true;
    }
    const blockId = pathname.match(/^\/api\/admin\/blocks\/([^/]+)$/);
    if (method === "DELETE" && blockId) {
      deleteOwnedRecord("blocks", blockId[1], session);
      sendJson(response, 200, { ok: true });
      return true;
    }

    sendJson(response, 404, { error: "Endpoint não encontrado." });
  } catch (error) {
    if (error instanceof reminders.ReminderError) {
      sendJson(response, error.status, { error: error.message, code: error.code });
      return true;
    }
    if (error instanceof ApiError) {
      sendJson(response, error.status, {
        error: error.message,
        ...(error.code ? { code: error.code } : {})
      }, error.headers);
      return true;
    }
    if (error instanceof financial.FinancialError) {
      sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      return true;
    }
    if (error instanceof commissions.CommissionError) {
      sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      return true;
    }
    if (error instanceof cash.CashError) {
      sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      return true;
    }
    if (error instanceof products.ProductError) {
      sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      return true;
    }
    if (error instanceof dashboard.DashboardError) {
      sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      return true;
    }
    if (error instanceof payments.PaymentError) {
      sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      return true;
    }
    console.error("Erro ao processar API:", error);
    sendJson(response, 500, { error: "Erro interno do servidor." });
  }

  return true;
}

module.exports = handleApi;
