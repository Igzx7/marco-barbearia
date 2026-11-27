const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const operations = fs.readFileSync(path.join(root, "scripts", "financial-operations.js"), "utf8");
const dashboard = fs.readFileSync(path.join(root, "pages", "admin-dashboard.html"), "utf8");

test("035I conecta os modais financeiros às APIs persistentes", () => {
  for (const endpoint of ["/financial/attendances/", "/financial/payables", "/financial/commission-rules", "/financial/cash-sessions", "/financial/products", "/financial/expense-categories", "/financial/payments/", "/financial/commission-periods", "/financial/inventory/movements", "/financial/cash-permissions"]) assert.match(operations, new RegExp(endpoint.replaceAll("/", "\\/")));
  assert.match(operations, /confirmationMode = "SIMULATED"/);
  assert.match(operations, /deliveredCents/);
  assert.match(operations, /installmentId/);
  assert.match(operations, /FinancialOperationsController/);
});

test("035J.2 conecta compras parceladas e renegociacao persistente", () => {
  for (const endpoint of ["/financial/inventory/purchases", "/financial/payables/", "/financial/discount-limits", "/financial/purchase-permissions"]) {
    assert.match(operations, new RegExp(endpoint.replaceAll("/", "\\/")));
  }
  assert.match(operations, /paymentTerm/);
  assert.match(operations, /installments/);
  assert.match(operations, /dueOn/);
  assert.match(operations, /renegotiate/);
});

test("035J.2 preserva controles administrativos de permissao e desconto", () => {
  assert.match(operations, /purchase-permission/);
  assert.match(operations, /discount-limit/);
  assert.match(operations, /maxPercent/);
  assert.match(operations, /canPurchase/);
});

test("035J.2 expone o ciclo administrativo de comissoes e acertos", () => {
  for (const action of ["commission-close", "commission-pay", "commission-reverse", "commission-resolve"]) assert.match(operations, new RegExp(action));
  assert.match(operations, /commission-periods\//);
  assert.match(operations, /commission-settlements\//);
});

test("035I carrega o controlador de operações no painel sem criar nova dependência", () => {
  assert.match(dashboard, /scripts\/financial-operations\.js/);
  assert.doesNotMatch(dashboard, /chart\.js|recharts|echarts/);
});

test("035J protege regressões de modal, caixa e acesso profissional", () => {
  const admin = fs.readFileSync(path.join(root, "scripts", "admin-dashboard.js"), "utf8");
  assert.match(admin, /data-finance-form-close/);
  assert.match(admin, /event\.key === "Escape"/);
  assert.match(admin, /professionalName: session\.professional/);
  assert.match(operations, /cash-close/);
  assert.match(operations, /countedBalanceCents/);
  assert.match(operations, /confirmationMode = "SIMULATED"/);
  assert.match(operations, /deliveredCents/);
});

test("035J.1 serializa objetos JSON antes de enviá-los pelo navegador", () => {
  const admin = fs.readFileSync(path.join(root, "scripts", "admin-dashboard.js"), "utf8");
  assert.match(admin, /JSON\.stringify\(options\.body\)/);
  assert.match(admin, /body: requestBody/);
});
