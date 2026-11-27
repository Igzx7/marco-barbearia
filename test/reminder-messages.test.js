const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");

const isolatedDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-reminder-messages-"));
const isolatedDatabasePath = path.join(isolatedDirectory, "test.sqlite");
const productionDatabasePath = path.resolve(__dirname, "..", "data", "barbearia.sqlite");
process.env.DATABASE_PATH = isolatedDatabasePath;
process.env.REMINDER_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");

let isolatedDatabase;

test.after(() => {
  if (isolatedDatabase && isolatedDatabase.open) isolatedDatabase.close();
  fs.rmSync(isolatedDirectory, { recursive: true, force: true });
});

test("mensagens aprovadas usam o conteúdo e os botões corretos", () => {
  assert.notEqual(path.resolve(process.env.DATABASE_PATH), productionDatabasePath);
  const appointment = {
    name: "João", unit: "Vinhedos", service: "Corte", professional: "Marco",
    date: "2026-12-01", time: "15:00"
  };
  const confirmation = require("../server/reminders").messageFor("CONFIRMATION", appointment);
  const first = require("../server/reminders").messageFor("REMINDER_24H", appointment, { leadMinutes: 1440 });
  const second = require("../server/reminders").messageFor("REMINDER_1H", appointment, { leadMinutes: 120 });
  isolatedDatabase = require("../server/database");
  assert.match(confirmation.text, /João|JoÃ£o/);
  assert.deepEqual(confirmation.buttons.map((button) => button.label), ["Cancelar agendamento"]);
  assert.match(first.text, /amanhã|amanhÃ£/);
  assert.deepEqual(first.buttons.map((button) => button.action), ["CONFIRM_PRESENCE", "CANCEL_APPOINTMENT"]);
  assert.match(second.text, /2 horas/);
  assert.deepEqual(second.buttons.map((button) => button.action), ["CANCEL_APPOINTMENT"]);
});

test("o default novo é 120 minutos e não inventa destinatários operacionais", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-message-config-"));
  const previous = { ...process.env };
  process.env.DATABASE_PATH = path.join(directory, "test.sqlite");
  process.env.REMINDER_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 4).toString("base64");
  process.env.WHATSAPP_ADMIN_PHONE = "";
  process.env.WHATSAPP_PROFESSIONAL_PHONES = "{}";
  delete require.cache[require.resolve("../server/database")];
  delete require.cache[require.resolve("../server/reminders")];
  const reminders = require("../server/reminders");
  const database = require("../server/database");
  const config = reminders.getConfig();
  assert.equal(config.reminder1hLeadMinutes, 120);
  assert.equal(config.operationalRecipientsConfigured, false);
  database.close();
  process.env = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

test("destinatários operacionais são normalizados e deduplicados", () => {
  const reminders = require("../server/reminders");
  process.env.WHATSAPP_ADMIN_PHONE = "(11) 99999-0000";
  process.env.WHATSAPP_PROFESSIONAL_PHONES = JSON.stringify({ Marco: "5511999990000" });
  assert.deepEqual(reminders.operationalRecipients("Marco"), [{ phone: "5511999990000", role: "Marco" }]);
});
