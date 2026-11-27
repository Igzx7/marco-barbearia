const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const { migrateFinancialDatabase } = require("./financial-migrations");

const databasePath = process.env.DATABASE_PATH
  ? path.resolve(process.env.DATABASE_PATH)
  : path.join(__dirname, "..", "data", "barbearia.sqlite");

fs.mkdirSync(path.dirname(databasePath), { recursive: true });

const database = new Database(databasePath);
database.pragma("journal_mode = WAL");
database.pragma("foreign_keys = ON");
database.exec(`
  CREATE TABLE IF NOT EXISTS appointments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    service TEXT NOT NULL,
    price REAL NOT NULL,
    professional TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    created_at TEXT NOT NULL,
    cancellation_token_hash TEXT,
    UNIQUE (date, time, unit, professional)
  );

  CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    time TEXT,
    unit TEXT NOT NULL,
    professional TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS blocks_specific_slot
    ON blocks (date, time, unit, professional)
    WHERE time IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS blocks_full_day
    ON blocks (date, unit, professional)
    WHERE time IS NULL;

  CREATE TABLE IF NOT EXISTS reminder_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_jobs (
    id TEXT PRIMARY KEY,
    appointment_id TEXT,
    appointment_reference TEXT NOT NULL,
    professional TEXT,
    type TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'WHATSAPP',
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    scheduled_for TEXT NOT NULL,
    schedule_version INTEGER NOT NULL DEFAULT 1,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    reserved_until TEXT,
    reserved_by TEXT,
    sent_at TEXT,
    delivered_at TEXT,
    read_at TEXT,
    provider_message_id TEXT,
    failure_reason TEXT,
    recipient_phone TEXT,
    payload_json TEXT,
    action_token_hash TEXT,
    action_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (appointment_reference, type, schedule_version)
  );

  CREATE INDEX IF NOT EXISTS notification_jobs_due
    ON notification_jobs (status, scheduled_for, next_attempt_at);
  CREATE INDEX IF NOT EXISTS notification_jobs_appointment
    ON notification_jobs (appointment_reference, type);
  CREATE INDEX IF NOT EXISTS notification_jobs_provider
    ON notification_jobs (provider_message_id);

  CREATE TABLE IF NOT EXISTS notification_send_slots (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE,
    reserved_until TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS notification_send_slots_expiry
    ON notification_send_slots (reserved_until);

  CREATE TABLE IF NOT EXISTS notification_failures (
    id TEXT PRIMARY KEY,
    appointment_reference TEXT,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS notification_failures_created
    ON notification_failures (created_at);

  CREATE TABLE IF NOT EXISTS notification_actions (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    appointment_reference TEXT NOT NULL,
    action TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    recipient_phone TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (job_id, action)
  );
  CREATE INDEX IF NOT EXISTS notification_actions_lookup
    ON notification_actions (token_hash, recipient_phone, expires_at, consumed_at);
  CREATE INDEX IF NOT EXISTS notification_actions_job
    ON notification_actions (job_id, consumed_at);

  CREATE TABLE IF NOT EXISTS appointment_presence (
    appointment_reference TEXT PRIMARY KEY,
    appointment_id TEXT,
    professional TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    confirmed_at TEXT,
    source TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS webhook_events (
    event_id TEXT PRIMARY KEY,
    provider_message_id TEXT,
    event_kind TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    occurred_at TEXT,
    received_at TEXT NOT NULL,
    processed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS webhook_events_provider_message
    ON webhook_events (provider_message_id)
    WHERE provider_message_id IS NOT NULL;
`);

// Migração não destrutiva do índice legado: eventos de entrega e leitura
// legítimos podem compartilhar o mesmo provider_message_id.
database.exec("DROP INDEX IF EXISTS webhook_events_provider_message");
database.exec("CREATE INDEX IF NOT EXISTS webhook_events_provider_message ON webhook_events (provider_message_id) WHERE provider_message_id IS NOT NULL");

const appointmentColumns = new Set(
  database.pragma("table_info(appointments)").map((column) => column.name)
);
if (!appointmentColumns.has("phone")) {
  database.exec("ALTER TABLE appointments ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
}
if (!appointmentColumns.has("cancellation_token_hash")) {
  database.exec("ALTER TABLE appointments ADD COLUMN cancellation_token_hash TEXT");
}
if (!appointmentColumns.has("messaging_consent")) {
  database.exec("ALTER TABLE appointments ADD COLUMN messaging_consent INTEGER NOT NULL DEFAULT 0");
}
if (!appointmentColumns.has("consent_policy_version")) {
  database.exec("ALTER TABLE appointments ADD COLUMN consent_policy_version TEXT");
}
if (!appointmentColumns.has("consent_granted_at")) {
  database.exec("ALTER TABLE appointments ADD COLUMN consent_granted_at TEXT");
}

const presenceColumns = new Set(
  database.pragma("table_info(appointment_presence)").map((column) => column.name)
);
if (!presenceColumns.has("mode")) {
  database.exec("ALTER TABLE appointment_presence ADD COLUMN mode TEXT NOT NULL DEFAULT 'NONE'");
}

const notificationColumns = new Set(
  database.pragma("table_info(notification_jobs)").map((column) => column.name)
);
if (!notificationColumns.has("last_provider_result")) {
  database.exec("ALTER TABLE notification_jobs ADD COLUMN last_provider_result TEXT");
}
if (!notificationColumns.has("delivery_inferred")) {
  database.exec("ALTER TABLE notification_jobs ADD COLUMN delivery_inferred INTEGER NOT NULL DEFAULT 0");
}

migrateFinancialDatabase(database);
require('./reels-migration')(database);

module.exports = database;
