const {
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  timingSafeEqual
} = require("node:crypto");
const database = require("./database");
const bookingConfig = require("../scripts/booking-config");

const TIMEZONE = "America/Sao_Paulo";
const TERMINAL_STATUSES = ["SENT", "DELIVERED", "READ", "FAILED", "AMBIGUOUS", "CANCELED", "SKIPPED"];
const DELIVERY_RANK = { PENDING: 0, PROCESSING: 0, RETRY_WAIT: 0, SENT: 1, DELIVERED: 2, READ: 3 };
const DEFAULTS = {
  enabled: false,
  presenceConfirmationEnabled: true,
  whatsappCancellationEnabled: true,
  adminCancellationNotificationEnabled: true,
  confirmationEnabled: true,
  reminder24hEnabled: true,
  reminder1hEnabled: true,
  reminder24hLeadMinutes: 1440,
  reminder1hLeadMinutes: 120,
  maxAttempts: 5,
  retryBaseSeconds: 30,
  maxMessagesPerMinute: 30,
  lateProcessingGraceMinutes: 15,
  maxPendingJobs: 10000
};

class ReminderError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function nowIso(date = new Date()) {
  return date.toISOString();
}

function parseBoolean(value, fallback) {
  if (value === "true" || value === true) return true;
  if (value === "false" || value === false) return false;
  return fallback;
}

function parseNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function defaultSettings() {
  return {
    ...DEFAULTS,
    enabled: parseBoolean(process.env.REMINDERS_ENABLED, DEFAULTS.enabled),
    presenceConfirmationEnabled: parseBoolean(
      process.env.PRESENCE_CONFIRMATION_ENABLED,
      DEFAULTS.presenceConfirmationEnabled
    ),
    whatsappCancellationEnabled: parseBoolean(
      process.env.WHATSAPP_CANCELLATION_ENABLED,
      DEFAULTS.whatsappCancellationEnabled
    ),
    adminCancellationNotificationEnabled: parseBoolean(
      process.env.ADMIN_CANCELLATION_NOTIFICATION_ENABLED,
      DEFAULTS.adminCancellationNotificationEnabled
    ),
    confirmationEnabled: parseBoolean(process.env.REMINDER_CONFIRMATION_ENABLED, DEFAULTS.confirmationEnabled),
    reminder24hEnabled: parseBoolean(process.env.REMINDER_24H_ENABLED, DEFAULTS.reminder24hEnabled),
    reminder1hEnabled: parseBoolean(process.env.REMINDER_1H_ENABLED, DEFAULTS.reminder1hEnabled),
    reminder24hLeadMinutes: parseNumber(
      process.env.REMINDER_24H_LEAD_MINUTES,
      DEFAULTS.reminder24hLeadMinutes
    ),
    reminder1hLeadMinutes: parseNumber(
      process.env.REMINDER_1H_LEAD_MINUTES,
      DEFAULTS.reminder1hLeadMinutes
    ),
    maxAttempts: parseNumber(process.env.REMINDER_MAX_ATTEMPTS, DEFAULTS.maxAttempts),
    retryBaseSeconds: parseNumber(process.env.REMINDER_RETRY_BASE_SECONDS, DEFAULTS.retryBaseSeconds),
    maxMessagesPerMinute: parseNumber(
      process.env.REMINDER_MAX_MESSAGES_PER_MINUTE,
      DEFAULTS.maxMessagesPerMinute
    ),
    lateProcessingGraceMinutes: parseNumber(
      process.env.REMINDER_LATE_PROCESSING_GRACE_MINUTES,
      DEFAULTS.lateProcessingGraceMinutes
    ),
    maxPendingJobs: parseNumber(process.env.REMINDER_QUEUE_MAX_PENDING, DEFAULTS.maxPendingJobs)
  };
}

function notificationUnavailable(error) {
  const code = error?.code === "REMINDER_QUEUE_CAPACITY"
    ? "REMINDER_QUEUE_CAPACITY"
    : error?.code === "TOKEN_PROTECTION_UNAVAILABLE"
      ? "TOKEN_PROTECTION_UNAVAILABLE"
      : "NOTIFICATION_UNAVAILABLE";
  return {
    status: "SKIPPED",
    state: "SKIPPED",
    mode: deliveryMode(),
    type: null,
    notificationId: null,
    scheduledFor: null,
    reason: code
  };
}

function recordNotificationFailure(appointmentReference, error) {
  const notification = notificationUnavailable(error);
  try {
    database.prepare("INSERT INTO notification_failures (id, appointment_reference, reason, created_at) VALUES (?, ?, ?, ?)").run(
      randomUUID(), appointmentReference, notification.reason, nowIso()
    );
  } catch (recordingError) {
    console.error("Falha ao registrar indisponibilidade de notificação:", recordingError.message);
  }
  return notification;
}

function seedSettings() {
  const values = defaultSettings();
  const insert = database.prepare(`
    INSERT OR IGNORE INTO reminder_settings (key, value, updated_at)
    VALUES (?, ?, ?)
  `);
  const timestamp = nowIso();
  for (const [key, value] of Object.entries(values)) insert.run(key, JSON.stringify(value), timestamp);
}

seedSettings();

function realCredentials() {
  const required = [
    process.env.WHATSAPP_ACCESS_TOKEN,
    process.env.WHATSAPP_PHONE_NUMBER_ID,
    process.env.WHATSAPP_API_VERSION,
    process.env.PUBLIC_BASE_URL,
    process.env.WHATSAPP_APP_SECRET
  ];
  return required.every(Boolean) &&
    process.env.WHATSAPP_REAL_SEND_ENABLED === "true" &&
    process.env.WHATSAPP_MODE === "real" &&
    /^v\d+\.\d+$/.test(process.env.WHATSAPP_API_VERSION) &&
    /^\d+$/.test(process.env.WHATSAPP_PHONE_NUMBER_ID);
}

function deliveryMode() {
  return realCredentials() ? "REAL" : "SIMULATED";
}

function getConfig() {
  const values = new Map(database.prepare("SELECT key, value FROM reminder_settings").all()
    .map((entry) => [entry.key, JSON.parse(entry.value)]));
  const config = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (values.has(key)) config[key] = values.get(key);
  }
  return {
    ...config,
    timezone: TIMEZONE,
    simulation: deliveryMode() === "SIMULATED",
    adminRecipientConfigured: Boolean(process.env.WHATSAPP_ADMIN_PHONE),
    tokenProtectionConfigured: Boolean(readTokenKey(false)),
    operationalRecipientsConfigured: operationalRecipients().length > 0
  };
}

function operationalRecipients(professional) {
  const configured = new Map();
  const add = (role, value) => {
    const phone = normalizePhone(value);
    if (/^55\d{10,11}$/.test(phone)) configured.set(phone, role);
  };
  add("ADMINISTRADOR", process.env.WHATSAPP_ADMIN_PHONE);
  try {
    const values = JSON.parse(process.env.WHATSAPP_PROFESSIONAL_PHONES || "{}");
    if (values && typeof values === "object") {
      if (professional) add(professional, values[professional]);
      else Object.entries(values).forEach(([role, phone]) => add(role, phone));
    }
  } catch {
    // Configuração inválida é tratada como destinatário ausente; não bloqueia o cancelamento.
  }
  return [...configured.entries()].map(([phone, role]) => ({ phone, role }));
}

function validateConfig(input) {
  const numeric = [
    ["reminder24hLeadMinutes", 60, 2880],
    ["reminder1hLeadMinutes", 15, 720],
    ["maxAttempts", 1, 10],
    ["retryBaseSeconds", 5, 3600],
    ["maxMessagesPerMinute", 1, 120],
    ["lateProcessingGraceMinutes", 0, 60],
    ["maxPendingJobs", 100, 100000]
  ];
  for (const [field, minimum, maximum] of numeric) {
    if (!Number.isInteger(input[field]) || input[field] < minimum || input[field] > maximum) {
      throw new ReminderError(400, "CONFIGURATION_INVALID", "A configuração dos lembretes é inválida.");
    }
  }
  if (input.reminder24hLeadMinutes <= input.reminder1hLeadMinutes) {
    throw new ReminderError(400, "CONFIGURATION_INVALID", "O intervalo de 24 horas deve ser maior que o intervalo de 1 hora.");
  }
  for (const field of [
    "enabled",
    "presenceConfirmationEnabled",
    "whatsappCancellationEnabled",
    "confirmationEnabled",
    "reminder24hEnabled",
    "reminder1hEnabled",
    "adminCancellationNotificationEnabled"
  ]) {
    if (typeof input[field] !== "boolean") {
      throw new ReminderError(400, "CONFIGURATION_INVALID", "A configuração dos lembretes é inválida.");
    }
  }
  if (input.timezone !== TIMEZONE) {
    throw new ReminderError(400, "CONFIGURATION_INVALID", "O fuso horário dos lembretes não pode ser alterado.");
  }
  if (input.maxPendingJobs !== Math.trunc(input.maxPendingJobs)) {
    throw new ReminderError(400, "CONFIGURATION_INVALID", "A capacidade da fila deve ser um número inteiro.");
  }
}

function updateConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ReminderError(400, "CONFIGURATION_INVALID", "A configuração dos lembretes é inválida.");
  }
  if (Object.prototype.hasOwnProperty.call(input, "simulation")) {
    throw new ReminderError(400, "CONFIGURATION_INVALID", "simulation é informativo e não pode ser alterado.");
  }
  for (const field of Object.keys(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) {
      throw new ReminderError(400, "CONFIGURATION_INVALID", "Todos os campos editáveis da configuração são obrigatórios.");
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, "timezone") && input.timezone !== TIMEZONE) {
    throw new ReminderError(400, "CONFIGURATION_INVALID", "O fuso horário dos lembretes não pode ser alterado.");
  }
  const current = getConfig();
  const next = { ...current, ...input, timezone: TIMEZONE };
  validateConfig(next);
  const save = database.transaction(() => {
    const upsert = database.prepare(`
      INSERT INTO reminder_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    const timestamp = nowIso();
    for (const key of Object.keys(DEFAULTS)) upsert.run(key, JSON.stringify(next[key]), timestamp);
    const pending = database.prepare(`
      SELECT n.id, n.type, n.appointment_id, a.date, a.time
      FROM notification_jobs n LEFT JOIN appointments a ON a.id = n.appointment_id
      WHERE n.status IN ('PENDING', 'RETRY_WAIT') AND n.type IN ('REMINDER_24H', 'REMINDER_1H')
    `).all();
    const update = database.prepare(`
      UPDATE notification_jobs
      SET scheduled_for = ?, next_attempt_at = ?, status = ?, failure_reason = ?, updated_at = ?
      WHERE id = ? AND status IN ('PENDING', 'RETRY_WAIT')
    `);
    for (const job of pending) {
      const enabled = next.enabled && (job.type === "REMINDER_24H" ? next.reminder24hEnabled : next.reminder1hEnabled);
      if (!enabled || !job.date || !job.time) {
        update.run(job.date ? new Date().toISOString() : timestamp, null, "SKIPPED", "REMINDERS_DISABLED", timestamp, job.id);
        continue;
      }
      const lead = job.type === "REMINDER_24H" ? next.reminder24hLeadMinutes : next.reminder1hLeadMinutes;
      const scheduled = new Date(appointmentStart({ date: job.date, time: job.time }) - lead * 60 * 1000);
      if (scheduled.getTime() <= Date.now()) {
        update.run(scheduled.toISOString(), null, "SKIPPED", "MISSED_WINDOW", timestamp, job.id);
      } else {
        update.run(scheduled.toISOString(), scheduled.toISOString(), "PENDING", null, timestamp, job.id);
      }
    }
    if (!next.enabled) {
      database.prepare(`
        UPDATE notification_jobs
        SET status = 'SKIPPED', failure_reason = 'REMINDERS_DISABLED', next_attempt_at = NULL,
            reserved_by = NULL, reserved_until = NULL, updated_at = ?
        WHERE status IN ('PENDING', 'RETRY_WAIT')
      `).run(timestamp);
    }
  });
  save();
  return getConfig();
}

function normalizeFilterTimestamp(value, field) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ReminderError(400, "FILTER_INVALID", `O filtro ${field} deve ser um timestamp ISO 8601.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new ReminderError(400, "FILTER_INVALID", `O filtro ${field} deve ser um timestamp ISO 8601 válido.`);
  }
  return parsed.toISOString();
}

function normalizeFilters(filters) {
  const normalized = { ...filters };
  normalized.from = normalizeFilterTimestamp(filters.from, "from");
  normalized.to = normalizeFilterTimestamp(filters.to, "to");
  if (normalized.from && normalized.to && normalized.from > normalized.to) {
    throw new ReminderError(400, "FILTER_INVALID", "O início do período deve ser anterior ou igual ao fim.");
  }
  return normalized;
}

function appointmentStart(appointment) {
  return new Date(`${appointment.date}T${appointment.time}:00-03:00`).getTime();
}

function defaultPresenceStatus(appointment) {
  return appointmentStart(appointment) <= Date.now() ? "EXPIRED" : "PENDING";
}

function normalizePhone(value) {
  return typeof value === "string" ? value.replace(/\D/g, "") : "";
}

function hashToken(value) {
  return createHash("sha256").update(value).digest("hex");
}

function readTokenKey(required = true) {
  const raw = process.env.REMINDER_TOKEN_ENCRYPTION_KEY;
  if (!raw) {
    if (required) throw new ReminderError(503, "TOKEN_PROTECTION_UNAVAILABLE", "A proteção de tokens não está configurada.");
    return null;
  }
  let key;
  try {
    key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  } catch {
    key = null;
  }
  if (!key || key.length !== 32) {
    if (required) throw new ReminderError(503, "TOKEN_PROTECTION_UNAVAILABLE", "A chave de proteção de tokens é inválida.");
    return null;
  }
  return key;
}

function encryptSecret(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", readTokenKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${ciphertext.toString("base64url")}`;
}

function decryptSecret(value) {
  if (typeof value !== "string" || !value.startsWith("v1:")) {
    throw new ReminderError(503, "TOKEN_PROTECTION_UNAVAILABLE", "O token persistido não está protegido.");
  }
  const [, ivText, tagText, ciphertextText] = value.split(":");
  try {
    const decipher = createDecipheriv("aes-256-gcm", readTokenKey(), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new ReminderError(503, "TOKEN_PROTECTION_UNAVAILABLE", "O token persistido não pôde ser protegido.");
  }
}

function migrateLegacyTokenPayloads() {
  const legacy = database.prepare("SELECT id, payload_json FROM notification_jobs WHERE payload_json LIKE '%cancellationToken%'").all();
  if (!legacy.length) return 0;
  const keyAvailable = Boolean(readTokenKey(false));
  const migrate = database.transaction(() => {
    let count = 0;
    for (const job of legacy) {
      let payload;
      let parseFailed = false;
      try { payload = JSON.parse(job.payload_json); } catch { payload = {}; parseFailed = true; }
      if (typeof payload.cancellationToken !== "string" || !payload.cancellationToken) {
        if (parseFailed) {
          database.prepare("UPDATE notification_jobs SET payload_json = NULL, failure_reason = 'TOKEN_PROTECTION_UNAVAILABLE', updated_at = ? WHERE id = ?").run(nowIso(), job.id);
          count += 1;
        }
        continue;
      }
      const next = { ...payload };
      if (keyAvailable) {
        next.cancellationTokenEncrypted = encryptSecret(payload.cancellationToken);
      }
      delete next.cancellationToken;
      database.prepare("UPDATE notification_jobs SET payload_json = ?, failure_reason = CASE WHEN ? THEN failure_reason ELSE 'TOKEN_PROTECTION_UNAVAILABLE' END, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(next), keyAvailable ? 1 : 0, nowIso(), job.id);
      count += 1;
    }
    return count;
  });
  return migrate();
}

function createActionToken() {
  return randomBytes(32).toString("base64url");
}

function enqueueJob(appointment, type, scheduledFor, mode, payload = {}) {
  const capacity = getConfig().maxPendingJobs;
  const pending = database.prepare("SELECT COUNT(*) AS count FROM notification_jobs WHERE status IN ('PENDING','PROCESSING','RETRY_WAIT')").get().count;
  if (pending >= capacity) {
    throw new ReminderError(503, "REMINDER_QUEUE_CAPACITY", "A fila de lembretes atingiu sua capacidade operacional.");
  }
  const id = randomUUID();
  database.prepare(`
    INSERT OR IGNORE INTO notification_jobs
      (id, appointment_id, appointment_reference, professional, type, mode, status,
       scheduled_for, schedule_version, attempts, next_attempt_at, recipient_phone,
       payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 0, ?, ?, ?, ?, ?)
  `).run(
    id,
    appointment.id,
    appointment.id,
    appointment.professional,
    type,
    mode,
    scheduledFor,
    appointment.scheduleVersion || 1,
    scheduledFor,
    normalizePhone(appointment.phone),
    JSON.stringify(payload),
    nowIso(),
    nowIso()
  );
  return id;
}

function reserveSendSlot(jobId, maxMessagesPerMinute) {
  const now = Date.now();
  const nowText = new Date(now).toISOString();
  const reservedUntil = new Date(now + 60 * 1000).toISOString();
  return database.transaction(() => {
    database.prepare("DELETE FROM notification_send_slots WHERE reserved_until <= ?").run(nowText);
    const count = database.prepare("SELECT COUNT(*) AS count FROM notification_send_slots WHERE reserved_until > ?").get(nowText).count;
    if (count >= maxMessagesPerMinute) return false;
    database.prepare(`
      INSERT OR IGNORE INTO notification_send_slots (id, job_id, reserved_until, created_at)
      VALUES (?, ?, ?, ?)
    `).run(randomUUID(), jobId, reservedUntil, nowText);
    return true;
  })();
}

function releaseSendSlot(jobId) {
  database.prepare("DELETE FROM notification_send_slots WHERE job_id = ?").run(jobId);
}

function createAppointmentNotifications(appointment, consent) {
  const create = database.transaction(() => {
    const config = getConfig();
    const timestamp = nowIso();
    const presenceStatus = config.presenceConfirmationEnabled
      ? "PENDING"
      : defaultPresenceStatus(appointment);
    database.prepare(`
    INSERT INTO appointment_presence
      (appointment_reference, appointment_id, professional, status, mode, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(appointment_reference) DO UPDATE SET
      appointment_id = excluded.appointment_id,
      professional = excluded.professional,
      status = excluded.status,
      mode = excluded.mode,
      updated_at = excluded.updated_at
    `).run(appointment.id, appointment.id, appointment.professional, presenceStatus, "NONE", timestamp);

    if (!consent.granted || !consent.channels.includes("WHATSAPP")) {
      return { status: "SKIPPED", mode: "NONE", state: "SKIPPED", type: null, reason: "CONSENT_NOT_GRANTED" };
    }

    const mode = deliveryMode();
    const jobs = [];
    const payload = appointment.cancellationToken
      ? { cancellationTokenEncrypted: encryptSecret(appointment.cancellationToken) }
      : {};
    if (config.enabled && config.confirmationEnabled) {
      jobs.push({
        id: enqueueJob(appointment, "CONFIRMATION", timestamp, mode, payload),
        type: "CONFIRMATION",
        scheduledFor: timestamp
      });
    }
    const start = appointmentStart(appointment);
    const now = Date.now();
    if (config.enabled && start > now) {
      const reminders = [
        ["REMINDER_24H", config.reminder24hEnabled, config.reminder24hLeadMinutes],
        ["REMINDER_1H", config.reminder1hEnabled, config.reminder1hLeadMinutes]
      ];
      for (const [type, enabled, leadMinutes] of reminders) {
        const scheduledAt = start - leadMinutes * 60 * 1000;
        if (enabled && scheduledAt > now && scheduledAt < start) {
          const scheduled = new Date(scheduledAt).toISOString();
          jobs.push({ id: enqueueJob(appointment, type, scheduled, mode, { ...payload, leadMinutes }), type, scheduledFor: scheduled });
        }
      }
    }
    const confirmation = jobs.find((job) => job.type === "CONFIRMATION");
    return {
      status: confirmation ? "PENDING" : "SKIPPED",
      mode,
      state: confirmation ? "PENDING" : "SKIPPED",
      notificationId: confirmation?.id || null,
      type: confirmation?.type || null,
      scheduledFor: confirmation?.scheduledFor || null,
      reason: confirmation ? undefined : "REMINDERS_DISABLED"
    };
  });
  return create();
}

function publicBookingUrl() {
  try {
    const url = new URL(process.env.PUBLIC_BASE_URL || "");
    if (url.protocol !== "https:") return null;
    return new URL("/", url).toString();
  } catch {
    return null;
  }
}

function messageFor(type, appointment, payload = {}) {
  const date = appointment?.date ? formatDate(appointment.date) : payload.date || "";
  const time = appointment?.time || payload.time || "";
  const customer = appointment?.name || payload.customer || "Cliente";
  const service = appointment?.service || payload.service || "";
  const professional = appointment?.professional || payload.professional || "";
  const unit = appointment?.unit || payload.unit || "";
  const details = `\n📅 Data: ${date}\n🕒 Horário: ${time}\n✂️ Serviço: ${service}\n👤 Profissional: ${professional}\n📍 Unidade: ${unit}`;
  if (type === "CONFIRMATION") return {
    text: `Agendamento realizado com sucesso! 💈\n\nOlá, ${customer}! Seu horário na Marco Barbearia está reservado.${details}\n\nAgradecemos pela preferência. Esperamos por você!`,
    buttons: [{ type: "QUICK_REPLY", label: "Cancelar agendamento", action: "CANCEL_APPOINTMENT" }]
  };
  const leadMinutes = Number(payload.leadMinutes);
  const temporal = Number.isFinite(leadMinutes) && leadMinutes !== 1440
    ? `em ${leadMinutes >= 60 ? `${leadMinutes / 60} hora${leadMinutes === 60 ? "" : "s"}` : `${leadMinutes} minutos`}`
    : "amanhã";
  if (type === "REMINDER_24H") return {
    text: `Seu horário é ${temporal}! 💈\n\nOlá, ${customer}! Estamos passando para lembrar do seu agendamento na Marco Barbearia.${details}\n\nPodemos contar com sua presença?`,
    buttons: [{ type: "QUICK_REPLY", label: "Confirmar presença", action: "CONFIRM_PRESENCE" }, { type: "QUICK_REPLY", label: "Cancelar agendamento", action: "CANCEL_APPOINTMENT" }]
  };
  if (type === "REMINDER_1H") return {
    text: `Está chegando a hora! ⏰\n\nOlá, ${customer}! Faltam apenas ${Number.isFinite(leadMinutes) ? `${leadMinutes / 60} horas` : "2 horas"} para o seu atendimento na Marco Barbearia.${details}\n\nEstamos esperando por você. Até breve! 💈`,
    buttons: [{ type: "QUICK_REPLY", label: "Cancelar agendamento", action: "CANCEL_APPOINTMENT" }]
  };
  if (type === "PRESENCE_CONFIRMED") return {
    text: `Presença confirmada! ✅\n\nObrigado, ${customer}!\n\nSua presença foi registrada com sucesso. Seu horário está reservado.\n\nAté breve, na Marco Barbearia! 💈`,
    buttons: []
  };
  if (type === "CANCELLATION_RESPONSE") return {
    text: `Agendamento cancelado com sucesso.\n\nOlá, ${customer}! Seu agendamento foi cancelado conforme solicitado.\n\nQuando desejar, estaremos à disposição para recebê-lo novamente.\n\nA Marco Barbearia agradece pela preferência!`,
    buttons: publicBookingUrl() ? [{ type: "URL", label: "Realizar novo agendamento", url: publicBookingUrl() }] : []
  };
  return {
    text: `⚠️ Agendamento cancelado\n\nUm cliente cancelou seu agendamento.\n\n👤 Cliente: ${customer}${details}\n\nO horário foi liberado automaticamente para novos agendamentos.`,
    buttons: []
  };
}

function enqueueResponse(appointment, type, payload = {}) {
  const config = getConfig();
  if (!config.enabled || (type === "CANCELLATION_RESPONSE" && !appointment.phone)) return null;
  const consentGranted = payload.consentGranted !== false;
  if (type === "CANCELLATION_RESPONSE" && !consentGranted) return null;
  const message = messageFor(type, appointment, payload);
  const mode = deliveryMode();
  const id = enqueueJob({ ...appointment, phone: appointment.phone }, type, nowIso(), mode, { ...appointment, ...payload, message });
  return { status: "PENDING", state: "PENDING", mode, notificationId: id, type, scheduledFor: nowIso() };
}

function cancelFutureJobs(appointmentReference, reason) {
  const timestamp = nowIso();
  database.prepare(`
    UPDATE notification_jobs
    SET status = 'CANCELED', failure_reason = ?, recipient_phone = NULL,
        action_token_hash = NULL, updated_at = ?
    WHERE appointment_reference = ? AND status IN ('PENDING', 'RETRY_WAIT', 'PROCESSING')
  `).run(reason, timestamp, appointmentReference);
  database.prepare(`
    UPDATE notification_actions SET consumed_at = COALESCE(consumed_at, ?)
    WHERE appointment_reference = ? AND consumed_at IS NULL
  `).run(timestamp, appointmentReference);
}

function onAppointmentCanceled(appointment, source = "SITE", mode = null) {
  const config = getConfig();
  const timestamp = nowIso();
  let notification = { status: "SKIPPED", state: "SKIPPED", mode: "NONE", reason: "ADMIN_NOTIFICATION_DISABLED" };
  cancelFutureJobs(appointment.id, source === "WHATSAPP" ? "CANCELED_BY_WHATSAPP" : "APPOINTMENT_CANCELED");
  database.prepare(`
    UPDATE appointment_presence
    SET appointment_id = NULL, status = 'CANCELED', source = ?, mode = COALESCE(?, mode), updated_at = ?
    WHERE appointment_reference = ?
  `).run(source, mode, timestamp, appointment.id);
  if (source === "SITE") {
    try { enqueueResponse(appointment, "CANCELLATION_RESPONSE", { consentGranted: appointment.messaging_consent === 1 }); }
    catch (error) { recordNotificationFailure(appointment.id, error); }
  }
  if (config.enabled && config.adminCancellationNotificationEnabled) {
    try {
      const recipients = operationalRecipients(appointment.professional);
      if (!recipients.length) throw new ReminderError(503, "ADMIN_RECIPIENT_UNAVAILABLE", "Nenhum destinatário operacional válido está configurado.");
      const message = messageFor("ADMIN_CANCELLATION", appointment);
      let firstId = null;
      const mode = deliveryMode();
      for (const recipient of recipients) {
      const pending = database.prepare("SELECT COUNT(*) AS count FROM notification_jobs WHERE status IN ('PENDING','PROCESSING','RETRY_WAIT')").get().count;
      if (pending >= config.maxPendingJobs) {
        throw new ReminderError(503, "REMINDER_QUEUE_CAPACITY", "A fila de lembretes atingiu sua capacidade operacional.");
      }
      const id = randomUUID();
      database.prepare(`
      INSERT INTO notification_jobs
        (id, appointment_id, appointment_reference, professional, type, mode, status,
         scheduled_for, schedule_version, attempts, next_attempt_at, recipient_phone,
         payload_json, created_at, updated_at)
      VALUES (?, NULL, ?, ?, 'ADMIN_CANCELLATION', ?, 'PENDING', ?, 1, 0, ?, ?, ?, ?, ?)
      `).run(
         id, appointment.id, appointment.professional, mode, timestamp, timestamp,
         recipient.phone,
         JSON.stringify({ ...appointment, recipientRole: recipient.role, message }),
        timestamp, timestamp
      );
       firstId ||= id;
      }
      notification = { status: "PENDING", state: "PENDING", mode, notificationId: firstId, type: "ADMIN_CANCELLATION", scheduledFor: timestamp };
    } catch (error) {
      notification = notificationUnavailable(error);
      try {
        database.prepare("INSERT INTO notification_failures (id, appointment_reference, reason, created_at) VALUES (?, ?, ?, ?)").run(
          randomUUID(), appointment.id, notification.reason, timestamp
        );
      } catch (recordingError) {
        console.error("Falha ao registrar indisponibilidade de notificação:", recordingError.message);
      }
    }
  }
  return notification;
}

function claimJob(workerId) {
  const now = Date.now();
  const nowText = new Date(now).toISOString();
  const reservedUntil = new Date(now + 2 * 60 * 1000).toISOString();
  const claim = database.transaction(() => {
    database.prepare(`
      UPDATE notification_jobs
      SET status = 'AMBIGUOUS', failure_reason = 'WORKER_RESTARTED', reserved_by = NULL,
          reserved_until = NULL, updated_at = ?
      WHERE status = 'PROCESSING' AND reserved_until IS NOT NULL AND reserved_until < ?
    `).run(nowText, nowText);
    const job = database.prepare(`
      SELECT * FROM notification_jobs
      WHERE status IN ('PENDING', 'RETRY_WAIT')
        AND scheduled_for <= ?
        AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY scheduled_for, created_at
      LIMIT 1
    `).get(nowText, nowText);
    if (!job) return null;
    const reservationId = `${workerId}:${randomUUID()}`;
    database.prepare(`
      UPDATE notification_jobs
      SET status = 'PROCESSING', reserved_by = ?, reserved_until = ?,
          attempts = attempts + 1, updated_at = ?
      WHERE id = ? AND status IN ('PENDING', 'RETRY_WAIT')
    `).run(reservationId, reservedUntil, nowText, job.id);
    return database.prepare("SELECT * FROM notification_jobs WHERE id = ?").get(job.id);
  });
  return claim();
}

function updateJob(jobId, fields, reservationId = null) {
  const entries = Object.entries(fields);
  const set = entries.map(([key]) => `${key} = ?`).join(", ");
  const condition = reservationId
    ? "WHERE id = ? AND status = 'PROCESSING' AND reserved_by = ?"
    : "WHERE id = ?";
  const parameters = [...entries.map(([, value]) => value), nowIso(), jobId];
  if (reservationId) parameters.push(reservationId);
  return database.prepare(`UPDATE notification_jobs SET ${set}, updated_at = ? ${condition}`).run(...parameters).changes;
}

function getAppointmentForJob(job) {
  if (!job.appointment_id) {
    if (["CANCELLATION_RESPONSE", "PRESENCE_CONFIRMED"].includes(job.type) && job.payload_json) {
      try {
        const payload = JSON.parse(job.payload_json);
        return { id: job.appointment_reference, name: payload.name || payload.customer, phone: payload.phone || job.recipient_phone,
          unit: payload.unit, service: payload.service, professional: payload.professional, date: payload.date, time: payload.time };
      } catch { return null; }
    }
    return null;
  }
  return database.prepare(`
    SELECT id, name, unit, service, professional, phone, date, time
    FROM appointments WHERE id = ?
  `).get(job.appointment_id);
}

function templateFor(job) {
  if (job.type === "CONFIRMATION") return process.env.WHATSAPP_TEMPLATE_NAME;
  if (job.type === "REMINDER_24H") return process.env.WHATSAPP_REMINDER_24H_TEMPLATE_NAME;
  if (job.type === "REMINDER_1H") return process.env.WHATSAPP_REMINDER_1H_TEMPLATE_NAME;
  if (job.type === "PRESENCE_CONFIRMED") return process.env.WHATSAPP_PRESENCE_CONFIRMED_TEMPLATE_NAME;
  if (job.type === "CANCELLATION_RESPONSE") return process.env.WHATSAPP_CANCELLATION_RESPONSE_TEMPLATE_NAME;
  return process.env.WHATSAPP_ADMIN_CANCELLATION_TEMPLATE_NAME;
}

function formatDate(date) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("pt-BR", { timeZone: TIMEZONE });
}

function createActionTokens(job, appointment) {
  const config = getConfig();
  const actions = [];
  if (job.type === "REMINDER_24H" && config.presenceConfirmationEnabled) actions.push("CONFIRM_PRESENCE");
  if (["CONFIRMATION", "REMINDER_24H", "REMINDER_1H"].includes(job.type) && config.whatsappCancellationEnabled) {
    actions.push("CANCEL_APPOINTMENT");
  }
  if (!actions.length) return [];
  const expiresAt = new Date(appointmentStart(appointment)).toISOString();
  const createdAt = nowIso();
  const tokens = actions.map((action) => ({ action, token: createActionToken() }));
  const save = database.transaction(() => {
    for (const entry of tokens) {
      database.prepare(`
        INSERT INTO notification_actions
          (id, job_id, appointment_reference, action, token_hash, recipient_phone, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), job.id, appointment.id, entry.action, hashToken(entry.token),
        normalizePhone(appointment.phone), expiresAt, createdAt
      );
    }
  });
  save();
  return tokens;
}

async function sendReal(job, appointment) {
  if (!realCredentials()) {
    const error = new Error("Credenciais reais do WhatsApp não estão habilitadas.");
    error.permanent = true;
    throw error;
  }
  const templateName = templateFor(job);
  if (!templateName) {
    const error = new Error("Template do WhatsApp não configurado.");
    error.permanent = true;
    throw error;
  }
  const storedPayload = job.payload_json ? JSON.parse(job.payload_json) : {};
  const data = appointment || storedPayload;
  const actionTokens = appointment && ["CONFIRMATION", "REMINDER_24H", "REMINDER_1H"].includes(job.type)
    ? createActionTokens(job, appointment)
    : [];
  const actionByName = new Map(actionTokens.map((entry) => [entry.action, entry.token]));
  const cancellationUrl = appointment && storedPayload.cancellationTokenEncrypted
    ? `${process.env.PUBLIC_BASE_URL}/cancelar?token=${encodeURIComponent(decryptSecret(storedPayload.cancellationTokenEncrypted))}`
    : "";
  const bodyParameters = data
    ? [data.name, data.service, formatDate(data.date), data.time,
      data.unit, data.professional, cancellationUrl]
    : ["", "Cancelamento", "", "", "", job.professional, ""];
  const components = [{
    type: "body",
    parameters: bodyParameters.map((text) => ({ type: "text", text: String(text) }))
  }];
  if (actionByName.has("CONFIRM_PRESENCE")) {
    components.push({
      type: "button",
      sub_type: "quick_reply",
      index: "0",
      parameters: [{ type: "payload", payload: `CONFIRM_PRESENCE:${actionByName.get("CONFIRM_PRESENCE") || ""}` }]
    });
  }
  if (actionByName.has("CANCEL_APPOINTMENT")) {
    components.push({
      type: "button",
      sub_type: "quick_reply",
      index: "1",
      parameters: [{ type: "payload", payload: `CANCEL_APPOINTMENT:${actionByName.get("CANCEL_APPOINTMENT") || ""}` }]
    });
  }
  let publicBaseUrl;
  try {
    publicBaseUrl = new URL(process.env.PUBLIC_BASE_URL);
  } catch {
    const error = new Error("PUBLIC_BASE_URL inválida.");
    error.permanent = true;
    throw error;
  }
  if (publicBaseUrl.protocol !== "https:") {
    const error = new Error("PUBLIC_BASE_URL precisa usar HTTPS.");
    error.permanent = true;
    throw error;
  }
  const response = await fetch(
    `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: job.recipient_phone,
        type: "template",
        template: { name: templateName, language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "pt_BR" }, components }
      }),
      signal: AbortSignal.timeout(10000)
    }
  );
  if (!response.ok) {
    const error = new Error(`WhatsApp respondeu HTTP ${response.status}.`);
    error.transient = response.status === 408 || response.status === 429 || response.status >= 500;
    throw error;
  }
  const result = await response.json().catch(() => ({}));
  return result.messages?.[0]?.id || null;
}

async function processJob(job, workerId) {
  const reservationId = job.reserved_by;
  const appointment = getAppointmentForJob(job);
  if (job.type !== "ADMIN_CANCELLATION" && !appointment) {
    updateJob(job.id, { status: "SKIPPED", failure_reason: "APPOINTMENT_NOT_FOUND", reserved_by: null, reserved_until: null }, reservationId);
    return;
  }
  if (appointment && appointmentStart(appointment) <= Date.now()) {
    updateJob(job.id, { status: "SKIPPED", failure_reason: "APPOINTMENT_EXPIRED", reserved_by: null, reserved_until: null }, reservationId);
    return;
  }
  const lateLimit = getConfig().lateProcessingGraceMinutes * 60 * 1000;
  if (appointment && Date.now() - new Date(job.scheduled_for).getTime() > lateLimit) {
    updateJob(job.id, { status: "SKIPPED", failure_reason: "MISSED_WINDOW", reserved_by: null, reserved_until: null }, reservationId);
    return;
  }
  const config = getConfig();
  if (!config.enabled) {
    updateJob(job.id, { status: "SKIPPED", failure_reason: "REMINDERS_DISABLED", reserved_by: null, reserved_until: null }, reservationId);
    return;
  }
  if (!reserveSendSlot(job.id, config.maxMessagesPerMinute)) {
    updateJob(job.id, {
      status: "RETRY_WAIT",
      next_attempt_at: new Date(Date.now() + 60 * 1000).toISOString(),
      failure_reason: "SEND_RATE_LIMITED",
      reserved_by: null,
      reserved_until: null
    }, reservationId);
    return;
  }
  const currentReservation = database.prepare("SELECT status, reserved_by FROM notification_jobs WHERE id = ?").get(job.id);
  const currentAppointment = getAppointmentForJob(job);
  if (!currentReservation || currentReservation.status !== "PROCESSING" || currentReservation.reserved_by !== reservationId ||
      (currentAppointment && appointmentStart(currentAppointment) <= Date.now())) {
    return;
  }
  if (job.type !== "ADMIN_CANCELLATION" && !currentAppointment) {
    updateJob(job.id, { status: "SKIPPED", failure_reason: "APPOINTMENT_NOT_FOUND", reserved_by: null, reserved_until: null }, reservationId);
    return;
  }
  const beforeExternalSend = database.prepare("SELECT status, reserved_by FROM notification_jobs WHERE id = ?").get(job.id);
  if (!beforeExternalSend || beforeExternalSend.status !== "PROCESSING" || beforeExternalSend.reserved_by !== reservationId || !getConfig().enabled) {
    releaseSendSlot(job.id);
    if (beforeExternalSend?.status === "PROCESSING" && beforeExternalSend.reserved_by === reservationId && !getConfig().enabled) {
      updateJob(job.id, { status: "SKIPPED", failure_reason: "REMINDERS_DISABLED", reserved_by: null, reserved_until: null }, reservationId);
    }
    return;
  }
  const mode = job.mode;
  if (mode === "SIMULATED") {
    if (job.payload_json) {
      const payload = JSON.parse(job.payload_json);
      if (!payload.message) {
        const message = messageFor(job.type, currentAppointment, payload);
        database.prepare("UPDATE notification_jobs SET payload_json = ?, updated_at = ? WHERE id = ? AND status = 'PROCESSING'")
          .run(JSON.stringify({ ...payload, message }), nowIso(), job.id);
      }
    }
    const updated = updateJob(job.id, {
      status: "SENT",
      sent_at: nowIso(),
      provider_message_id: `simulated-${job.id}`,
      reserved_by: null,
      reserved_until: null,
      next_attempt_at: null
    }, reservationId);
    if (!updated) database.prepare("UPDATE notification_jobs SET last_provider_result = 'SUBMITTED_DURING_CANCEL', updated_at = ? WHERE id = ? AND status = 'CANCELED'").run(nowIso(), job.id);
    return;
  }
  try {
    const providerMessageId = await sendReal(job, currentAppointment);
    const updated = updateJob(job.id, {
      status: "SENT",
      sent_at: nowIso(),
      provider_message_id: providerMessageId,
      reserved_by: null,
      reserved_until: null,
      next_attempt_at: null
    }, reservationId);
    if (!updated) database.prepare("UPDATE notification_jobs SET last_provider_result = 'SUBMITTED_DURING_CANCEL', updated_at = ? WHERE id = ? AND status = 'CANCELED'").run(nowIso(), job.id);
  } catch (error) {
    const ambiguous = !error.permanent && (error.ambiguous || error.name === "TypeError" || error.name === "AbortError" || error.name === "TimeoutError");
    const transient = !ambiguous && error.transient;
    if (!transient || error.permanent || ambiguous) {
      if (!ambiguous) {
        releaseSendSlot(job.id);
        database.prepare("DELETE FROM notification_actions WHERE job_id = ? AND consumed_at IS NULL").run(job.id);
      }
      updateJob(job.id, {
        status: ambiguous ? "AMBIGUOUS" : "FAILED",
        failure_reason: ambiguous ? "PROVIDER_TIMEOUT_AMBIGUOUS" : "PROVIDER_REJECTED",
        reserved_by: null,
        reserved_until: null
      }, reservationId);
      return;
    }
    if (job.attempts >= config.maxAttempts) {
      releaseSendSlot(job.id);
      database.prepare("DELETE FROM notification_actions WHERE job_id = ? AND consumed_at IS NULL").run(job.id);
      updateJob(job.id, { status: "FAILED", failure_reason: "RETRY_LIMIT_REACHED", reserved_by: null, reserved_until: null }, reservationId);
      return;
    }
    const delay = config.retryBaseSeconds * 1000 * (2 ** Math.max(0, job.attempts - 1));
    releaseSendSlot(job.id);
    database.prepare("DELETE FROM notification_actions WHERE job_id = ? AND consumed_at IS NULL").run(job.id);
    updateJob(job.id, {
      status: "RETRY_WAIT",
      next_attempt_at: new Date(Date.now() + delay).toISOString(),
      failure_reason: "TRANSIENT_PROVIDER_FAILURE",
      reserved_by: null,
      reserved_until: null
    }, reservationId);
  }
}

function runRetention() {
  const detailedCutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
  const deleteCutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
  database.prepare(`
    UPDATE notification_jobs
    SET recipient_phone = NULL, payload_json = NULL, action_token_hash = NULL,
        provider_message_id = NULL
    WHERE updated_at < ? AND status IN (${TERMINAL_STATUSES.map(() => "?").join(",")})
  `).run(detailedCutoff, ...TERMINAL_STATUSES);
  database.prepare("DELETE FROM notification_actions WHERE created_at < ? OR (consumed_at IS NOT NULL AND consumed_at < ?)").run(detailedCutoff, detailedCutoff);
  database.prepare("DELETE FROM notification_failures WHERE created_at < ?").run(deleteCutoff);
  database.prepare("DELETE FROM webhook_events WHERE received_at < ?").run(detailedCutoff);
  database.prepare(`
    DELETE FROM notification_jobs WHERE updated_at < ? AND status IN (${TERMINAL_STATUSES.map(() => "?").join(",")})
  `).run(deleteCutoff, ...TERMINAL_STATUSES);
}

migrateLegacyTokenPayloads();

function claimAndProcess(workerId) {
  const job = claimJob(workerId);
  return job ? processJob(job, workerId) : Promise.resolve();
}

function normalizeProviderTimestamp(value) {
  if (value === undefined || value === null || value === "") return null;
  const numeric = typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))
    ? Number(value) * 1000
    : NaN;
  const date = Number.isFinite(numeric) ? new Date(numeric) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new ReminderError(400, "WEBHOOK_INVALID", "O timestamp do webhook é inválido.");
  }
  return date.toISOString();
}

function normalizeWebhookPayload(payload) {
  if (payload && payload.eventId && ["BUTTON_REPLY", "DELIVERY_STATUS", "MESSAGE"].includes(payload.kind)) {
    if (payload.kind === "BUTTON_REPLY" && (!payload.action || !payload.actionToken || !payload.from)) {
      throw new ReminderError(400, "WEBHOOK_INVALID", "O evento de ação está incompleto.");
    }
    if (payload.kind === "DELIVERY_STATUS" && !["delivered", "read", "failed"].includes(String(payload.action).toLowerCase())) {
      throw new ReminderError(400, "WEBHOOK_INVALID", "O estado de entrega é inválido.");
    }
    return { ...payload, occurredAt: normalizeProviderTimestamp(payload.occurredAt) };
  }
  const value = payload?.entry?.[0]?.changes?.[0]?.value;
  const message = value?.messages?.[0];
  const status = value?.statuses?.[0];
  if (message) {
    const button = message.button?.payload || message.interactive?.button_reply?.id;
    const [action, actionToken] = String(button || "").split(":");
    if (!message.id || !message.from || (button && !["CONFIRM_PRESENCE", "CANCEL_APPOINTMENT"].includes(action))) {
      throw new ReminderError(400, "WEBHOOK_INVALID", "O evento de mensagem é inválido.");
    }
    return {
      eventId: message.id,
      providerMessageId: message.id,
      from: message.from,
      kind: button ? "BUTTON_REPLY" : "MESSAGE",
      action: action || null,
      actionToken: actionToken || null,
      occurredAt: normalizeProviderTimestamp(message.timestamp)
    };
  }
  if (status) {
    if (!status.id || !["delivered", "read", "failed"].includes(String(status.status).toLowerCase())) {
      throw new ReminderError(400, "WEBHOOK_INVALID", "O evento de entrega é inválido.");
    }
    return {
      eventId: `${status.id}:${status.status}:${status.timestamp || ""}`,
      providerMessageId: status.id,
      kind: "DELIVERY_STATUS",
      action: status.status,
      occurredAt: normalizeProviderTimestamp(status.timestamp)
    };
  }
  throw new ReminderError(422, "WEBHOOK_EVENT_UNSUPPORTED", "Evento do webhook não suportado.");
}

function verifySignature(rawBody, signature) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || typeof signature !== "string" || !signature.startsWith("sha256=")) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(signature);
  return expectedBuffer.length === receivedBuffer.length && timingSafeEqual(expectedBuffer, receivedBuffer);
}

function processWebhookUnsafe(payload) {
  const event = normalizeWebhookPayload(payload);
  const eventHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const inserted = database.prepare(`
    INSERT OR IGNORE INTO webhook_events
      (event_id, provider_message_id, event_kind, payload_hash, occurred_at, received_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(event.eventId, event.providerMessageId || null, event.kind, eventHash, event.occurredAt, nowIso());
  if (!inserted.changes) return { received: true, duplicate: true };

  if (event.kind === "DELIVERY_STATUS") {
    const job = database.prepare("SELECT id, status, delivered_at FROM notification_jobs WHERE provider_message_id = ?").get(event.providerMessageId);
    if (job) {
      const status = event.action.toUpperCase();
      const eventAt = event.occurredAt;
      const rank = DELIVERY_RANK[status] || 0;
      const currentRank = DELIVERY_RANK[job.status] || 0;
      if (status === "FAILED") {
        database.prepare(`
          UPDATE notification_jobs
          SET last_provider_result = 'FAILED',
              status = CASE WHEN status IN ('READ', 'DELIVERED') THEN status ELSE 'FAILED' END,
              failure_reason = CASE WHEN status IN ('READ', 'DELIVERED') THEN failure_reason ELSE 'PROVIDER_REPORTED_FAILURE' END,
              updated_at = ?
          WHERE id = ?
        `).run(nowIso(), job.id);
      } else if (status === "DELIVERED" && job.status === "READ" && eventAt) {
        database.prepare("UPDATE notification_jobs SET delivered_at = ?, delivery_inferred = 0, updated_at = ? WHERE id = ? AND status = 'READ'")
          .run(eventAt, nowIso(), job.id);
      } else if (rank > currentRank) {
        const fields = { status };
        if (status === "DELIVERED" && eventAt) {
          fields.delivered_at = eventAt;
          fields.delivery_inferred = 0;
        }
        if (status === "READ" && eventAt) {
          fields.read_at = eventAt;
          if (!job.delivered_at) {
            fields.delivered_at = eventAt;
            fields.delivery_inferred = 1;
          }
        }
        updateJob(job.id, fields);
      }
    }
  }
  if (event.kind === "BUTTON_REPLY") {
    if (!["CONFIRM_PRESENCE", "CANCEL_APPOINTMENT"].includes(event.action)) {
      throw new ReminderError(422, "WEBHOOK_EVENT_UNSUPPORTED", "Ação do webhook não suportada.");
    }
    if (!event.actionToken || !event.from) throw new ReminderError(401, "WEBHOOK_UNAUTHORIZED", "Ação sem token autorizado.");
    const actionHash = hashToken(event.actionToken);
    const job = database.prepare(`
      SELECT n.*, a.id AS action_id
      FROM notification_actions a
      JOIN notification_jobs n ON n.id = a.job_id
      WHERE a.token_hash = ? AND a.action = ? AND a.recipient_phone = ?
        AND a.expires_at > ? AND a.consumed_at IS NULL
        AND n.status IN ('SENT', 'DELIVERED', 'READ')
      ORDER BY a.created_at DESC LIMIT 1
    `).get(actionHash, event.action, normalizePhone(event.from), nowIso());
    if (!job) throw new ReminderError(409, "ACTION_ALREADY_PROCESSED", "A ação já foi processada ou expirou.");
    const appointment = database.prepare("SELECT * FROM appointments WHERE id = ?").get(job.appointment_id);
    if (!appointment) throw new ReminderError(404, "APPOINTMENT_NOT_FOUND", "Agendamento não encontrado.");
    const applyAction = database.transaction(() => {
      const timestamp = nowIso();
      const consumed = database.prepare(`
        UPDATE notification_actions SET consumed_at = ?
        WHERE id = ? AND consumed_at IS NULL AND expires_at > ?
      `).run(timestamp, job.action_id, timestamp);
      if (consumed.changes !== 1) throw new ReminderError(409, "ACTION_ALREADY_PROCESSED", "A ação já foi processada ou expirou.");
      database.prepare("UPDATE notification_actions SET consumed_at = COALESCE(consumed_at, ?) WHERE job_id = ?").run(timestamp, job.id);
      if (event.action === "CANCEL_APPOINTMENT") {
        try { enqueueResponse(appointment, "CANCELLATION_RESPONSE", { consentGranted: appointment.messaging_consent === 1 }); }
        catch (error) { recordNotificationFailure(appointment.id, error); }
        onAppointmentCanceled(appointment, "WHATSAPP", job.mode);
        database.prepare("DELETE FROM appointments WHERE id = ?").run(appointment.id);
      } else {
        database.prepare(`UPDATE appointment_presence SET status = 'CONFIRMED', confirmed_at = ?, source = 'WHATSAPP', mode = ?, updated_at = ? WHERE appointment_reference = ?`)
          .run(timestamp, job.mode, timestamp, appointment.id);
        try { enqueueResponse(appointment, "PRESENCE_CONFIRMED"); }
        catch (error) { recordNotificationFailure(appointment.id, error); }
      }
    });
    applyAction();
    database.prepare("UPDATE webhook_events SET processed_at = ? WHERE event_id = ?").run(nowIso(), event.eventId);
  }
  database.prepare("UPDATE webhook_events SET processed_at = ? WHERE event_id = ?").run(nowIso(), event.eventId);
  return { received: true, duplicate: false };
}

function processWebhook(payload) {
  return database.transaction(() => processWebhookUnsafe(payload))();
}

function getNotifications(filters) {
  filters = normalizeFilters(filters);
  const conditions = [];
  const values = [];
  const add = (sql, value) => { conditions.push(sql); values.push(value); };
  if (filters.status) add("n.status = ?", filters.status);
  if (filters.type) add("n.type = ?", filters.type);
  if (filters.mode) add("n.mode = ?", filters.mode);
  if (filters.professional) add("n.professional = ?", filters.professional);
  if (filters.appointmentId) add("n.appointment_reference = ?", filters.appointmentId);
  if (filters.from) add("n.created_at >= ?", filters.from);
  if (filters.to) add("n.created_at <= ?", filters.to);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const page = Math.max(1, Number(filters.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(filters.pageSize) || 50));
  const total = database.prepare(`SELECT COUNT(*) AS count FROM notification_jobs n ${where}`).get(...values).count;
  const items = database.prepare(`
    SELECT id, appointment_reference AS appointmentId, professional, type, channel, status, mode,
      scheduled_for AS scheduledFor, attempts, next_attempt_at AS nextAttemptAt,
      sent_at AS sentAt, delivered_at AS deliveredAt, read_at AS readAt,
      delivery_inferred AS deliveryInferred,
      provider_message_id AS providerMessageId, failure_reason AS failureReason
    FROM notification_jobs n ${where} ORDER BY scheduled_for DESC LIMIT ? OFFSET ?
  `).all(...values, pageSize, (page - 1) * pageSize);
  return { items, page, pageSize, total };
}

function getMetrics(filters) {
  filters = normalizeFilters(filters);
  const conditions = [];
  const values = [];
  if (filters.from) { conditions.push("created_at >= ?"); values.push(filters.from); }
  if (filters.to) { conditions.push("created_at <= ?"); values.push(filters.to); }
  if (filters.mode) { conditions.push("mode = ?"); values.push(filters.mode); }
  if (filters.professional) { conditions.push("professional = ?"); values.push(filters.professional); }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = database.prepare(`SELECT type, status, mode, COUNT(*) AS count FROM notification_jobs ${where} GROUP BY type, status, mode`).all(...values);
  const byType = {};
  const byStatus = {};
  for (const row of rows) {
    byType[row.type] ||= { queued: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
    if (["PENDING", "PROCESSING", "RETRY_WAIT"].includes(row.status)) byType[row.type].queued += row.count;
    if (row.status === "SENT") byType[row.type].sent += row.count;
    if (row.status === "DELIVERED") byType[row.type].delivered += row.count;
    if (row.status === "READ") byType[row.type].read += row.count;
    if (["FAILED", "AMBIGUOUS"].includes(row.status)) byType[row.type].failed += row.count;
  }
  for (const row of rows) byStatus[row.status] = (byStatus[row.status] || 0) + row.count;
  const presenceConditions = ["status = 'CONFIRMED'"];
  const presenceValues = [];
  if (filters.mode) { presenceConditions.push("mode = ?"); presenceValues.push(filters.mode); }
  if (filters.professional) { presenceConditions.push("professional = ?"); presenceValues.push(filters.professional); }
  if (filters.from) { presenceConditions.push("updated_at >= ?"); presenceValues.push(filters.from); }
  if (filters.to) { presenceConditions.push("updated_at <= ?"); presenceValues.push(filters.to); }
  const presenceWhere = presenceConditions.join(" AND ");
  const presenceConfirmed = database.prepare(`SELECT COUNT(*) AS count FROM appointment_presence WHERE ${presenceWhere}`).get(...presenceValues).count;
  const canceledConditions = ["status = 'CANCELED'", "source = 'WHATSAPP'"];
  const canceledValues = [];
  if (filters.mode) { canceledConditions.push("mode = ?"); canceledValues.push(filters.mode); }
  if (filters.professional) { canceledConditions.push("professional = ?"); canceledValues.push(filters.professional); }
  if (filters.from) { canceledConditions.push("updated_at >= ?"); canceledValues.push(filters.from); }
  if (filters.to) { canceledConditions.push("updated_at <= ?"); canceledValues.push(filters.to); }
  const canceledByWhatsApp = database.prepare(`SELECT COUNT(*) AS count FROM appointment_presence WHERE ${canceledConditions.join(" AND ")}`).get(...canceledValues).count;
  const queue = database.prepare("SELECT COUNT(*) AS pending FROM notification_jobs WHERE status IN ('PENDING','PROCESSING','RETRY_WAIT')").get();
  const capacity = getConfig().maxPendingJobs;
  return {
    from: filters.from || null,
    to: filters.to || null,
    mode: filters.mode || null,
    professional: filters.professional || null,
    byType,
    byStatus,
    presenceConfirmed,
    canceledByWhatsApp,
    queuePressure: { pending: queue.pending, capacity, utilization: capacity ? queue.pending / capacity : 1 }
  };
}

function getPresence(appointmentId) {
  const appointment = database.prepare("SELECT id, date, time, professional FROM appointments WHERE id = ?").get(appointmentId);
  if (!appointment) throw new ReminderError(404, "APPOINTMENT_NOT_FOUND", "Agendamento não encontrado.");
  const row = database.prepare(`SELECT status, confirmed_at AS confirmedAt, source FROM appointment_presence WHERE appointment_reference = ?`).get(appointmentId);
  return {
    appointmentId,
    presenceStatus: row?.status || defaultPresenceStatus(appointment),
    confirmedAt: row?.confirmedAt || null,
    source: row?.source || null
  };
}

class ReminderWorker {
  constructor() {
    this.timer = null;
    this.retentionTimer = null;
    this.running = false;
    this.workerId = randomUUID();
  }

  start() {
    if (this.timer) return;
    const interval = Math.max(1000, parseNumber(process.env.REMINDER_WORKER_INTERVAL_MS, 30000));
    this.timer = setInterval(() => {
      this.process().catch((error) => console.error("Erro no worker de lembretes:", error.message));
    }, interval);
    this.timer.unref();
    this.retentionTimer = setInterval(() => {
      try { runRetention(); } catch (error) { console.error("Erro na retenção de lembretes:", error.message); }
    }, 60 * 60 * 1000);
    this.retentionTimer.unref();
    this.process().catch((error) => console.error("Erro no worker de lembretes:", error.message));
  }

  async process() {
    if (this.running) return;
    this.running = true;
    try {
      runRetention();
      await claimAndProcess(this.workerId);
    } finally {
      this.running = false;
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.retentionTimer) clearInterval(this.retentionTimer);
    this.timer = null;
    this.retentionTimer = null;
  }
}

const worker = new ReminderWorker();

module.exports = {
  ReminderError,
  cancelFutureJobs,
  claimJob,
  createAppointmentNotifications,
  recordNotificationFailure,
  defaultPresenceStatus,
  getConfig,
  getMetrics,
  getNotifications,
  getPresence,
  messageFor,
  migrateLegacyTokenPayloads,
  normalizeWebhookPayload,
  operationalRecipients,
  onAppointmentCanceled,
  processJob,
  processWebhook,
  runRetention,
  start: () => worker.start(),
  stop: () => worker.stop(),
  updateConfig,
  verifySignature
};
