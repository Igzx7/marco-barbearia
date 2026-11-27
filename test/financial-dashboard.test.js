const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, rmSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const credentials = { Administrador: "dashboard-admin-test", Marco: "dashboard-marco-test", Rafael: "dashboard-rafael-test", Lucas: "dashboard-lucas-test", Bruno: "dashboard-bruno-test" };

test("painel financeiro expõe as operações críticas da continuação", () => {
  const frontend = readFileSync(path.join(root, "scripts/financial-dashboard.js"), "utf8");
  const api = readFileSync(path.join(root, "server/api.js"), "utf8");
  for (const action of ["commission-close", "commission-pay", "commission-settlement", "inventory-transfer", "inventory-return", "cash-permission"]) assert.match(frontend, new RegExp(action));
  for (const endpoint of ["commission-periods", "commission-settlements", "inventory/transfers", "inventory/returns", "cash-permissions"]) assert.match(api, new RegExp(endpoint.replace("/", "\\/")));
});

test("035K.1 centraliza a navegacao financeira e sincroniza menus duplicados", () => {
  const workspace = readFileSync(path.join(root, "scripts/financial-workspace.js"), "utf8");
  const styles = readFileSync(path.join(root, "styles/admin.css"), "utf8");
  assert.match(workspace, /financeNavigationBound/);
  assert.match(workspace, /closest\?\.\("\[data-finance-section\]"\)/);
  assert.match(workspace, /aria-current/);
  const tokens = readFileSync(path.join(root, "styles/obsidian-gold.css"), "utf8");
  assert.match(tokens, /--radius-button:\s*8px/);
  assert.match(tokens, /--radius-compact:\s*6px/);
  assert.match(styles, /--admin-radius-control:\s*var\(--radius-button\)/);
  assert.match(styles, /--admin-radius-compact:\s*var\(--radius-compact\)/);
  assert.match(styles, /\.finance-sidebar-menu button[^}]*border-radius: var\(--admin-radius-control\)/);
});

function start(port, databasePath) {
  const child = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...process.env, ADMIN_PASSWORD: credentials.Administrador, BARBER_PASSWORDS: JSON.stringify({ Marco: credentials.Marco, Rafael: credentials.Rafael, Lucas: credentials.Lucas, Bruno: credentials.Bruno }), DATABASE_PATH: databasePath, HOST: "127.0.0.1", PORT: String(port), WHATSAPP_REAL_SEND_ENABLED: "false", WHATSAPP_MODE: "simulated", REMINDER_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64") }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => { let output = ""; child.__output = () => output; const timer = setTimeout(() => reject(new Error(output)), 10000); child.stdout.on("data", (chunk) => { output += chunk; if (output.includes(`http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(child); } }); child.stderr.on("data", (chunk) => { output += chunk; }); child.once("error", reject); });
}

test("035H separa os onze módulos e o piloto operacional não expõe IDs", () => {
  const workspace = readFileSync(path.join(root, "scripts/financial-workspace.js"), "utf8");
  const page = readFileSync(path.join(root, "pages/admin-dashboard.html"), "utf8");
  for (const section of ["overview", "operations", "revenues", "expenses", "payables", "receivables", "commissions", "cash", "inventory", "reports", "settings"]) assert.match(page, new RegExp(`data-finance-section=\\"${section}\\"`));
  for (const column of ["Cliente", "Data/hora", "Serviços/produtos", "Profissional", "Unidade", "Valor total", "Atendimento", "Pagamento"]) assert.ok(workspace.includes(column));
  assert.match(workspace, /pageSize = 25/);
  assert.match(workspace, /finance-form-dialog/);
  assert.match(workspace, /completedValueCents/);
});

test("035H lista atendimentos com resumo agregado e filtros comerciais", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "marco-dashboard-035h-"));
  const port = 3500 + Math.floor(Math.random() * 100);
  let child;
  try {
    child = await start(port, path.join(directory, "dashboard.sqlite"));
    const cookie = await login(port, "Administrador", credentials.Administrador);
    const response = await fetch(`http://127.0.0.1:${port}/api/admin/financial/attendances?page=2&pageSize=25&q=Ana&paymentStatus=PAID&period=month`, { headers: { Cookie: cookie } });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(body.summary).sort(), ["completed", "completedValueCents", "open", "total"]);
    assert.equal(body.page, 2);
    assert.equal(body.pageSize, 25);
    assert.ok(Array.isArray(body.attendances));
  } finally {
    if (child) { child.kill(); await new Promise((resolve) => child.once("exit", resolve)); }
    rmSync(directory, { recursive: true, force: true });
  }
});

async function login(port, professional, password) {
  const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ professional, password }) });
  return response.headers.get("set-cookie").split(";", 1)[0];
}

test("dashboard agrega indicadores e respeita o escopo do profissional", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "marco-dashboard-"));
  const port = 3400 + Math.floor(Math.random() * 100);
  let child;
  try {
    child = await start(port, path.join(directory, "dashboard.sqlite"));
    const adminCookie = await login(port, "Administrador", credentials.Administrador);
    const adminResponse = await fetch(`http://127.0.0.1:${port}/api/admin/financial/dashboard?period=month`, { headers: { Cookie: adminCookie } });
    const adminBody = await adminResponse.text();
    assert.equal(adminResponse.status, 200, `${adminBody} ${child.__output()}`);
    const dashboard = JSON.parse(adminBody);
    assert.equal(dashboard.simulation, true);
    assert.ok("grossRevenueCents" in dashboard.metrics);
    assert.ok(Array.isArray(dashboard.charts.revenue));
     assert.ok(Array.isArray(dashboard.charts.expenses));
     assert.ok(Array.isArray(dashboard.charts.commissions));
     assert.ok(Array.isArray(dashboard.charts.receiptsByMethod));
     assert.ok(Array.isArray(dashboard.charts.byUnit));
    const xlsxResponse = await fetch(`http://127.0.0.1:${port}/api/admin/financial/reports/revenue/export?format=xlsx&period=month`, { headers: { Cookie: adminCookie } });
    assert.equal(xlsxResponse.status, 200);
     const xlsxBytes = Buffer.from(await xlsxResponse.arrayBuffer());
     assert.equal(xlsxBytes.byteLength > 100, true);
     assert.equal(xlsxBytes.includes(Buffer.from("<f>")), false);
    assert.match(xlsxResponse.headers.get("content-type"), /spreadsheetml/);
    const pdfResponse = await fetch(`http://127.0.0.1:${port}/api/admin/financial/reports/revenue/export?format=pdf&period=month`, { headers: { Cookie: adminCookie } });
    assert.equal(pdfResponse.status, 200);
    assert.equal(Buffer.from(await pdfResponse.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    const barberCookie = await login(port, "Marco", credentials.Marco);
     const barberDashboard = await fetch(`http://127.0.0.1:${port}/api/admin/financial/dashboard?period=month`, { headers: { Cookie: barberCookie } });
     const barberBody = await barberDashboard.json();
     assert.equal(barberDashboard.status, 200);
     assert.equal("expensesIncurredCents" in barberBody.metrics, false);
     assert.equal("paymentFeesCents" in barberBody.metrics, false);
     assert.equal("inventoryValueCents" in barberBody.metrics, false);
    const barberResponse = await fetch(`http://127.0.0.1:${port}/api/admin/financial/dashboard?unit=Container`, { headers: { Cookie: barberCookie } });
    assert.equal(barberResponse.status, 403);
     const restrictedExport = await fetch(`http://127.0.0.1:${port}/api/admin/financial/reports/revenue/export?format=pdf&period=month`, { headers: { Cookie: barberCookie } });
     assert.equal(restrictedExport.status, 403);
  } finally {
    if (child) { child.kill(); await new Promise((resolve) => child.once("exit", resolve)); }
    rmSync(directory, { recursive: true, force: true });
  }
  t.after(() => {});
});
test("035F expõe operação contextual, seletores e consulta de pagamentos", () => {
  const ux = readFileSync(path.join(root, "scripts/financial-ux.js"), "utf8");
  const page = readFileSync(path.join(root, "pages/admin-dashboard.html"), "utf8");
  const api = readFileSync(path.join(root, "server/api.js"), "utf8");
  assert.match(ux, /finance-record-table/);
  assert.match(ux, /finance-operation-dialog/);
  assert.match(ux, /paymentId/);
  assert.match(page, /finance-operation-dialog/);
  assert.ok(api.includes("/api/admin/financial/payments"));
});
test("035G cria workspaces compartilhadas para os seis módulos financeiros", () => {
  const workspace = readFileSync(path.join(root, "scripts/financial-workspace.js"), "utf8");
  const page = readFileSync(path.join(root, "pages/admin-dashboard.html"), "utf8");
  for (const section of ["operations", "receivables", "expenses", "commissions", "cash", "inventory"]) assert.match(workspace, new RegExp(section));
  for (const feature of ["workspace-kpi-grid", "workspace-search", "workspace-status-filter", "workspace-table", "finance-operation-dialog"]) assert.ok(workspace.includes(feature) || page.includes(feature));
});
test("035H.1 isola resumo, indicadores e ações e protege operações contextuais", () => {
  const workspace = readFileSync(path.join(root, "scripts/financial-workspace.js"), "utf8");
  const page = readFileSync(path.join(root, "pages/admin-dashboard.html"), "utf8");
  const css = readFileSync(path.join(root, "styles/admin.css"), "utf8");
  assert.match(workspace, /finance-hero, \.finance-overview-content, \.quick-actions/);
  assert.match(workspace, /summary: \[\]/);
  assert.match(workspace, /Selecione a unidade/);
  assert.match(workspace, /unit\.professionals/);
  assert.match(workspace, /data-delivered-wrap/);
  assert.match(workspace, /record\.status === "OPEN"/);
  assert.match(workspace, /window\.confirm/);
  assert.match(page, /mobile-menu-toggle/);
  assert.match(css, /finance-side-panel/);
  assert.match(css, /@media \(max-width: 600px\)/);
});
