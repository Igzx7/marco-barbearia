/* Banco demonstrativo financeiro — determinístico e isolado.
 * Uso: $env:DATABASE_PATH='demo-data/financial-demo.sqlite'; node scripts/seed-financial-demo.js
 */
const path = require("node:path");
const fs = require("node:fs");

const configuredPath = process.env.DATABASE_PATH && path.resolve(process.env.DATABASE_PATH);
const expectedRoot = path.resolve(__dirname, "..", "demo-data");
if (!configuredPath || !configuredPath.toLowerCase().startsWith(`${expectedRoot.toLowerCase()}${path.sep}`)) {
  throw new Error(`DATABASE_PATH deve apontar para ${expectedRoot}; o banco principal nunca é aceito pelo seed.`);
}
fs.mkdirSync(path.dirname(configuredPath), { recursive: true });
const database = require("../server/database");
require("../server/financial-service").ensureCatalog();
const now = "2026-11-25T12:00:00.000Z";
const id = (value) => `demo-${value}`;
const unit = (code) => `unit-${code.toLowerCase()}`;
const professional = (name) => `professional-${name.toLowerCase()}`;
const service = (name) => `service-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
const customer = (value) => id(`customer-${value}`);
const cents = (value) => Math.round(value * 100);

const seed = database.transaction(() => {
  database.exec("CREATE TABLE IF NOT EXISTS demo_seed_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  if (database.prepare("SELECT value FROM demo_seed_meta WHERE key = 'version'").get()?.value === "3") return false;
  const insertCustomer = database.prepare("INSERT OR IGNORE INTO customers (id,name,phone_e164,email,active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)");
  const insertProduct = database.prepare("INSERT OR IGNORE INTO products (id,sku,name,description,category,barcode,unit_of_measure,active) VALUES (?,?,?,?,?,?,?,1)");
  const insertPrice = database.prepare("INSERT OR IGNORE INTO product_price_versions (id,product_id,unit_id,cost_cents,sale_price_cents,valid_from,valid_to) VALUES (?,?,?,?,?,?,?)");
  const insertLocation = database.prepare("INSERT OR IGNORE INTO inventory_locations (id,unit_id,name,active) VALUES (?,?,?,1)");
  const insertBalance = database.prepare("INSERT OR IGNORE INTO inventory_balances (product_id,location_id,quantity_on_hand,reserved_quantity,minimum_quantity,version,average_cost_cents) VALUES (?,?,?,?,?,?,?)");
  const insertRule = database.prepare("INSERT OR IGNORE INTO commission_rules (id,professional_id,unit_id,item_type,basis,rate_bps,fixed_cents,valid_from,valid_to,version,approved_by) VALUES (?,?,?,?,?,?,NULL,?,?,1,?)");
  const insertPeriod = database.prepare("INSERT OR IGNORE INTO commission_periods (id,unit_id,starts_on,ends_on,frequency,status) VALUES (?,?,?,?,?,'OPEN')");
  const products = [{ sku: "POM-001", name: "Pomada Matte", cost: 18, sale: 42 }, { sku: "OLE-001", name: "Óleo para barba", cost: 12, sale: 29 }, { sku: "SHA-001", name: "Shampoo Premium", cost: 22, sale: 49 }];
  for (const item of products) {
    const productId = id(`product-${item.sku}`);
    insertProduct.run(productId, item.sku, item.name, "Produto demonstrativo", "Cuidados", null, "UN");
    for (const code of ["Vinhedos", "Container", "Brooklin", "Ironbarber"]) insertPrice.run(id(`price-${item.sku}-${code}`), productId, unit(code), cents(item.cost), cents(item.sale), "2026-01-01", null);
  }
  for (const code of ["Vinhedos", "Container", "Brooklin", "Ironbarber"]) {
    const locationId = id(`location-${code}`);
    insertLocation.run(locationId, unit(code), "Estoque principal");
    products.forEach((item, index) => insertBalance.run(id(`product-${item.sku}`), locationId, 7 + index * 4, 0, 5 + index, 0, cents(item.cost)));
  }
  for (const name of ["Ana Souza", "Bruno Lima", "Carla Mendes", "Diego Alves", "Elisa Rocha"]) insertCustomer.run(customer(name.replace(/\s/g, "-")), name, `553499900${String(name.length).padStart(2, "0")}`, null, now, now);
  for (const code of ["Vinhedos", "Container", "Brooklin", "Ironbarber"]) for (const name of ["Marco", "Rafael", "Lucas", "Bruno"]) {
    if (database.prepare("SELECT 1 FROM unit_professionals WHERE unit_id=? AND professional_id=? LIMIT 1").get(unit(code), professional(name))) insertRule.run(id(`rule-${code}-${name}`), professional(name), unit(code), "SERVICE", "NET_SERVICE", 400, "2026-01-01", null, "Administrador");
  }
  const insertAttendance = database.prepare("INSERT OR IGNORE INTO attendances (id,customer_id,unit_id,professional_id,source,status,opened_at,completed_at,subtotal_cents,discount_cents,total_cents,created_at,updated_at) VALUES (?,?,?,?,?,'COMPLETED',?,?,?,?,?,?,?)");
  const insertItem = database.prepare("INSERT OR IGNORE INTO attendance_items (id,attendance_id,item_type,service_id,product_id,description_snapshot,quantity,unit_price_cents,gross_cents,discount_cents,net_cents,commission_base_cents,cost_cents_snapshot,commission_rule_snapshot_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const insertReceivable = database.prepare("INSERT OR IGNORE INTO receivables (id,attendance_id,customer_id,unit_id,amount_cents,due_at,status) VALUES (?,?,?,?,?,?,'PAID')");
  const insertPayment = database.prepare("INSERT OR IGNORE INTO payments (id,receivable_id,method,amount_cents,status,simulation_mode,received_at,created_by) VALUES (?,?,?,?, 'SETTLED',1,?,?)");
  const insertAllocation = database.prepare("INSERT OR IGNORE INTO payment_allocations (id,payment_id,attendance_item_id,amount_cents) VALUES (?,?,?,?)");
  const insertProvider = database.prepare("INSERT OR IGNORE INTO provider_transactions (id,payment_id,provider_key,external_id,operation,status,amount_cents,fee_cents,net_cents,confirmed_at,settled_at) VALUES (?,?,?,?, 'CAPTURE','SETTLED',?,?,?,?,?)");
  const people = [{ unit: "Vinhedos", pro: "Marco", name: "Ana Souza", day: "2026-11-05", method: "PIX", amount: 85 }, { unit: "Container", pro: "Lucas", name: "Bruno Lima", day: "2026-11-10", method: "CREDIT_CARD", amount: 129 }, { unit: "Brooklin", pro: "Bruno", name: "Carla Mendes", day: "2026-11-15", method: "DEBIT_CARD", amount: 55 }, { unit: "Ironbarber", pro: "Marco", name: "Diego Alves", day: "2026-11-20", method: "CASH", amount: 127 }, { unit: "Vinhedos", pro: "Rafael", name: "Elisa Rocha", day: "2026-10-18", method: "PIX", amount: 40 }];
  for (const [index, item] of people.entries()) {
    const attendanceId = id(`attendance-${index}`); const itemId = id(`attendance-item-${index}`); const receivableId = id(`receivable-${index}`); const paymentId = id(`payment-${index}`);
    const serviceName = item.amount >= 120 ? "Corte + Barba" : item.amount >= 80 ? "Visagismo" : item.amount >= 50 ? "Corte" : "Barba";
    const total = cents(item.amount); const serviceId = service(serviceName);
    insertAttendance.run(attendanceId, customer(item.name.replace(/\s/g, "-")), unit(item.unit), professional(item.pro), "WALK_IN", `${item.day}T14:00:00.000Z`, `${item.day}T14:35:00.000Z`, total, 0, total, `${item.day}T14:00:00.000Z`, `${item.day}T14:35:00.000Z`);
    insertItem.run(itemId, attendanceId, "SERVICE", serviceId, null, serviceName, 1, total, total, 0, total, total, 0, null);
    insertReceivable.run(receivableId, attendanceId, customer(item.name.replace(/\s/g, "-")), unit(item.unit), total, `${item.day}T14:35:00.000Z`);
    insertPayment.run(paymentId, receivableId, item.method, total, `${item.day}T15:00:00.000Z`, "Administrador");
    insertAllocation.run(id(`allocation-${index}`), paymentId, itemId, total);
    insertProvider.run(id(`provider-${index}`), paymentId, item.method, `demo-${index}`, Math.max(0, Math.round(total * .98)), Math.round(total * .02), Math.round(total * .98), `${item.day}T15:00:00.000Z`, `${item.day}T16:00:00.000Z`);
  }
  const categoryId = id("category-operacional"); database.prepare("INSERT OR IGNORE INTO expense_categories (id,name,kind) VALUES (?,?,?)").run(categoryId, "Operacional", "GENERAL");
  const insertPayable = database.prepare("INSERT OR IGNORE INTO payables (id,unit_id,category_id,description,supplier_snapshot,amount_cents,due_on,competence_on,status,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)");
  const insertInstallment = database.prepare("INSERT OR IGNORE INTO payable_installments (id,payable_id,sequence,due_on,amount_cents,status) VALUES (?,?,?,?,?,'PAID')");
  const insertExpensePayment = database.prepare("INSERT OR IGNORE INTO expense_payments (id,installment_id,method,amount_cents,paid_at,created_by) VALUES (?,?,?,?,?,?)");
  for (const [index, expense] of [["Vinhedos", 920, "2026-11-08"], ["Container", 680, "2026-11-12"], ["Brooklin", 535, "2026-11-16"], ["Ironbarber", 350, "2026-10-20"]].entries()) {
    const payableId = id(`payable-${index}`); const installmentId = id(`installment-${index}`); const amount = cents(expense[1]);
    insertPayable.run(payableId, unit(expense[0]), categoryId, "Despesa operacional demonstrativa", "Fornecedor sintético", amount, expense[2], expense[2], "PAID", "Administrador");
    insertInstallment.run(installmentId, payableId, 1, expense[2], amount); insertExpensePayment.run(id(`expense-payment-${index}`), installmentId, "PIX", amount, `${expense[2]}T13:00:00.000Z`, "Administrador");
  }
  for (const code of ["Vinhedos", "Container", "Brooklin", "Ironbarber"]) {
    const registerId = id(`register-${code}`); database.prepare("INSERT OR IGNORE INTO cash_registers (id,unit_id,name,active) VALUES (?,?,?,1)").run(registerId, unit(code), "Caixa principal");
    database.prepare("INSERT OR IGNORE INTO cash_sessions (id,register_id,opened_by,opened_at,opening_balance_cents,status) VALUES (?,?,?,?,?,'OPEN')").run(id(`cash-session-${code}`), registerId, "Administrador", now, cents(500));
  }
  for (const code of ["Vinhedos", "Container", "Brooklin", "Ironbarber"]) insertPeriod.run(id(`period-${code}`), unit(code), "2026-11-01", "2026-11-30", "MONTHLY");
  const commissionEntry = database.prepare("INSERT OR IGNORE INTO commission_entries (id,attendance_item_id,professional_id,rule_id,basis_cents,amount_cents,status,period_id,generated_at,payment_id) VALUES (?,?,?,?,? ,?,'PENDING',?,?,?)");
  for (const item of database.prepare("SELECT ai.id,ai.net_cents,a.professional_id,a.unit_id,a.completed_at,a.created_at FROM attendance_items ai JOIN attendances a ON a.id=ai.attendance_id WHERE ai.item_type='SERVICE'").all()) {
    const rule = database.prepare("SELECT id FROM commission_rules WHERE professional_id=? AND unit_id=? AND item_type='SERVICE' ORDER BY version DESC LIMIT 1").get(item.professional_id, item.unit_id); const period = database.prepare("SELECT id FROM commission_periods WHERE unit_id=? AND starts_on='2026-11-01'").get(item.unit_id); if (rule && period) commissionEntry.run(id(`commission-${item.id}`), item.id, item.professional_id, rule.id, item.net_cents, Math.round(item.net_cents * .4), period.id, item.completed_at || item.created_at, null);
  }
  database.prepare("UPDATE inventory_balances SET quantity_on_hand=2, minimum_quantity=5 WHERE product_id=? AND location_id=?").run(id("product-POM-001"), id("location-Vinhedos"));
  const productAttendance = id("attendance-product"); const productItem = id("item-product"); const productReceivable = id("receivable-product"); const productPayment = id("payment-product");
  database.prepare("INSERT OR IGNORE INTO attendances (id,customer_id,unit_id,professional_id,source,status,opened_at,completed_at,subtotal_cents,discount_cents,total_cents,created_at,updated_at) VALUES (?,?,?,?,?,'COMPLETED',?,?,?,?,?,?,?)").run(productAttendance, customer("Ana-Souza"), unit("Vinhedos"), professional("Marco"), "WALK_IN", "2026-11-22T14:00:00.000Z", "2026-11-22T14:20:00.000Z", 4200, 0, 4200, "2026-11-22T14:00:00.000Z", "2026-11-22T14:20:00.000Z");
  database.prepare("INSERT OR IGNORE INTO attendance_items (id,attendance_id,item_type,service_id,product_id,description_snapshot,quantity,unit_price_cents,gross_cents,discount_cents,net_cents,commission_base_cents,cost_cents_snapshot,commission_rule_snapshot_json) VALUES (?,?, 'PRODUCT',NULL,?,?,?,?,?,?,?,?,?,NULL)").run(productItem, productAttendance, id("product-POM-001"), "Pomada Matte", 1, 4200, 4200, 0, 4200, 4200, 1800);
  database.prepare("INSERT OR IGNORE INTO receivables (id,attendance_id,customer_id,unit_id,amount_cents,due_at,status) VALUES (?,?,?,?,?,'2026-11-22T14:20:00.000Z','PARTIALLY_PAID')").run(productReceivable, productAttendance, customer("Ana-Souza"), unit("Vinhedos"), 4200);
  database.prepare("INSERT OR IGNORE INTO payments (id,receivable_id,method,amount_cents,status,simulation_mode,received_at,created_by) VALUES (?,?, 'PIX',2000,'CONFIRMED',1,'2026-11-22T15:00:00.000Z','Administrador')").run(productPayment, productReceivable);
  database.prepare("INSERT OR IGNORE INTO payment_allocations (id,payment_id,attendance_item_id,amount_cents) VALUES (?,?,?,2000)").run(id("allocation-product"), productPayment, productItem);
  database.prepare("INSERT OR IGNORE INTO inventory_movements (id,product_id,location_id,type,quantity,unit_cost_cents,attendance_item_id,created_by,created_at,reason,origin_type,origin_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(id("sale-product"), id("product-POM-001"), id("location-Vinhedos"), "SALE", 1, 1800, productItem, "Administrador", "2026-11-22T14:20:00.000Z", "Venda demonstrativa", "SALE", productItem);
  database.prepare("UPDATE inventory_balances SET quantity_on_hand=1 WHERE product_id=? AND location_id=?").run(id("product-POM-001"), id("location-Vinhedos"));
  const productRule = id("rule-product-Vinhedos-Marco"); database.prepare("INSERT OR IGNORE INTO commission_rules (id,professional_id,unit_id,item_type,basis,rate_bps,valid_from,version,approved_by) VALUES (?,?,?,'PRODUCT','NET_PRODUCT',400,'2026-01-01',1,'Administrador')").run(productRule, professional("Marco"), unit("Vinhedos")); database.prepare("INSERT OR IGNORE INTO commission_entries (id,attendance_item_id,professional_id,rule_id,basis_cents,amount_cents,status,period_id,generated_at,payment_id) VALUES (?,?,?,?,?,?,'GENERATED',?,?,?)").run(id("commission-product"), productItem, professional("Marco"), productRule, 4200, 400, id("period-Vinhedos"), "2026-11-22T15:00:00.000Z", productPayment);
  const openAttendance = id("attendance-open-receivable"); const openItem = id("item-open-receivable"); database.prepare("INSERT OR IGNORE INTO attendances (id,customer_id,unit_id,professional_id,source,status,opened_at,completed_at,subtotal_cents,discount_cents,total_cents,created_at,updated_at) VALUES (?,?,?,?,?,'COMPLETED',?,?,?,?,?,?,?)").run(openAttendance, customer("Elisa-Rocha"), unit("Container"), professional("Lucas"), "WALK_IN", "2026-11-23T14:00:00.000Z", "2026-11-23T14:30:00.000Z", 7000, 0, 7000, "2026-11-23T14:00:00.000Z", "2026-11-23T14:30:00.000Z"); database.prepare("INSERT OR IGNORE INTO attendance_items (id,attendance_id,item_type,service_id,product_id,description_snapshot,quantity,unit_price_cents,gross_cents,discount_cents,net_cents,commission_base_cents,cost_cents_snapshot) VALUES (?,?, 'SERVICE',?,?,?,1,?,?,?,?,?,0)").run(openItem, openAttendance, service("Barba"), null, "Barba", 4000, 4000, 0, 4000, 4000); database.prepare("INSERT OR IGNORE INTO receivables (id,attendance_id,customer_id,unit_id,amount_cents,due_at,status) VALUES (?,?,?,?,?,'2026-11-23T14:30:00.000Z','OPEN')").run(id("receivable-open"), openAttendance, customer("Elisa-Rocha"), unit("Container"), 7000);
  const pendingPayable = id("payable-pending"); database.prepare("INSERT OR IGNORE INTO payables (id,unit_id,category_id,description,supplier_snapshot,amount_cents,due_on,competence_on,status,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)").run(pendingPayable, unit("Container"), categoryId, "Compra de insumos demonstrativa", "Fornecedor sintético", 12000, "2026-12-05", "2026-11-25", "OPEN", "Administrador"); database.prepare("INSERT OR IGNORE INTO payable_installments (id,payable_id,sequence,due_on,amount_cents,status) VALUES (?,?,?,?,?,'OPEN')").run(id("installment-pending"), pendingPayable, 1, "2026-12-05", 12000);
  database.prepare("INSERT INTO demo_seed_meta (key,value) VALUES ('version','3') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  return true;
})();
console.log(JSON.stringify({ databasePath: configuredPath, seeded: seed, integrity: database.pragma("integrity_check"), foreignKeys: database.pragma("foreign_key_check") }));
