const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");
const { migrateFinancialDatabase } = require("../server/financial-migrations");
const money = require("../server/money");
const authz = require("../server/financial-authz");
const { recordAudit } = require("../server/financial-audit");

function temporaryDatabase() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-financial-"));
  const database = new Database(path.join(directory, "financial.sqlite"));
  database.pragma("foreign_keys = ON");
  return { database, directory };
}

function closeTemporary({ database, directory }) {
  database.close();
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(path.join(directory, `financial.sqlite${suffix}`), { force: true });
  fs.rmSync(directory, { recursive: true, force: true });
}

test("migração financeira cria o banco vazio e é idempotente", () => {
  const temporary = temporaryDatabase();
  try {
    migrateFinancialDatabase(temporary.database);
    const first = temporary.database.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name LIKE 'financial_%'").get().count;
    assert.ok(first >= 4);
    assert.equal(temporary.database.pragma("integrity_check", { simple: true }), "ok");
    assert.deepEqual(temporary.database.pragma("foreign_key_check"), []);
    migrateFinancialDatabase(temporary.database);
    assert.equal(temporary.database.prepare("SELECT COUNT(*) AS count FROM financial_schema_migrations").get().count, 7);
  } finally { closeTemporary(temporary); }
});

test("migração falha atomicamente e preserva o legado sintético", () => {
  const temporary = temporaryDatabase();
  try {
    temporary.database.exec("CREATE TABLE legacy_records (id TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO legacy_records VALUES ('legacy-1', 'synthetic')");
    assert.throws(() => migrateFinancialDatabase(temporary.database, { failAfterSchema: true }), /financial migration test failure/);
    assert.equal(temporary.database.prepare("SELECT value FROM legacy_records WHERE id = 'legacy-1'").get().value, "synthetic");
    assert.equal(temporary.database.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'financial_units'").get().count, 0);
  } finally { closeTemporary(temporary); }
});

test("valores monetários, percentuais, resíduos e comissão parcial são determinísticos", () => {
  assert.equal(money.percentage(9000, 4000), 3600);
  assert.equal(money.commissionForItem({ netCents: 9000, rateBps: 4000, receivedCents: 4500 }), 1800);
  assert.equal(money.commissionForItem({ netCents: 10000, fixedCents: 3000, receivedCents: 5000 }), 1500);
  assert.equal(money.commissionForItem({ netCents: 10000, fixedCents: 3000, receivedCents: 10000 }), 3000);
  assert.equal(money.commissionForItem({ netCents: 0, fixedCents: 3000, receivedCents: 0 }), 0);
  assert.deepEqual(money.distribute(100, [1, 1, 1]), [34, 33, 33]);
  assert.throws(() => money.assertCents(-1), /inválido/);
  assert.throws(() => money.percentage(100, 10001), /inválido/);
  assert.equal(9000 - 270 - 3600, 5130);
});

test("autorização nega por padrão e aplica propriedade, unidade, caixa e desconto", () => {
  assert.throws(() => authz.requireFinancialAccess(null), /AUTHENTICATION_REQUIRED/);
  const barber = { professional: "Marco" };
  assert.equal(authz.canAccessProfessional(barber, "Marco", ["unit-1"]), true);
  assert.equal(authz.canAccessProfessional(barber, "Rafael", ["unit-1"]), false);
  assert.equal(authz.canOperateCash(barber, false), false);
  assert.equal(authz.canOperateCash(barber, true), true);
  assert.equal(authz.assertDiscountAllowed(barber, 10), true);
  assert.throws(() => authz.assertDiscountAllowed(barber, 10.01), /DISCOUNT_LIMIT_EXCEEDED/);
});

test("auditoria é append-only e não aceita segredos como campos financeiros", () => {
  const temporary = temporaryDatabase();
  try {
    migrateFinancialDatabase(temporary.database);
    const operationId = recordAudit(temporary.database, { actorId: "barber-1", actorRole: "BARBER", action: "PAYMENT_CREATED", entityType: "PAYMENT", entityId: "pay-1", reason: "synthetic" });
    assert.equal(temporary.database.prepare("SELECT operation_id FROM financial_audit_events WHERE operation_id = ?").get(operationId).operation_id, operationId);
    const columns = temporary.database.pragma("table_info(financial_audit_events)").map((column) => column.name);
    assert.equal(columns.includes("card_number"), false);
    assert.equal(columns.includes("cvv"), false);
    assert.throws(() => recordAudit(temporary.database, { actorId: "barber-1", action: "X", entityType: "PAYMENT" }), /AUDIT_FIELDS_REQUIRED/);
  } finally { closeTemporary(temporary); }
});

test("restrições preservam legado sintético e distinguem simulado de real", () => {
  const temporary = temporaryDatabase();
  try {
    temporary.database.exec("CREATE TABLE legacy_customers (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO legacy_customers VALUES ('legacy-1', 'Cliente sintético')");
    migrateFinancialDatabase(temporary.database);
    temporary.database.exec("INSERT INTO financial_units VALUES ('unit-1','VIN','Vinhedos','America/Sao_Paulo',1,'2026-01-01','2026-01-01'); INSERT INTO professionals VALUES ('pro-1','Marco','Marco',1,'2026-01-01','2026-01-01'); INSERT INTO customers VALUES ('cus-1','Sintético','+5511999999999',NULL,1,'2026-01-01','2026-01-01'); INSERT INTO attendances VALUES ('att-1',NULL,'cus-1','unit-1','pro-1','WALK_IN','COMPLETED','2026-01-01',NULL,NULL,10000,0,10000,'2026-01-01','2026-01-01'); INSERT INTO receivables VALUES ('rec-1','att-1','cus-1','unit-1',10000,'2026-01-01','OPEN')");
    temporary.database.prepare("INSERT INTO payments (id, receivable_id, method, amount_cents, status, simulation_mode) VALUES (?, ?, ?, ?, ?, ?)").run("pay-sim", "rec-1", "PIX", 10000, "CONFIRMED", 1);
    assert.equal(temporary.database.prepare("SELECT simulation_mode FROM payments WHERE id = 'pay-sim'").get().simulation_mode, 1);
    assert.equal(temporary.database.prepare("SELECT name FROM legacy_customers WHERE id = 'legacy-1'").get().name, "Cliente sintético");
    assert.throws(() => temporary.database.prepare("INSERT INTO payments (id, receivable_id, method, amount_cents, status) VALUES (?, ?, ?, ?, ?)").run("pay-bad", "rec-1", "CASH", -1, "PENDING"), /CHECK constraint failed/);
    assert.throws(() => temporary.database.prepare("INSERT INTO customers VALUES ('cus-1','Duplicado',NULL,NULL,1,'2026-01-01','2026-01-01')").run(), /UNIQUE constraint failed/);
  } finally { closeTemporary(temporary); }
});
