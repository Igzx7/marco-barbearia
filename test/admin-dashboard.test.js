const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "pages", "admin-dashboard.html"), "utf8");
const siteStyles = fs.readFileSync(path.join(root, "styles", "site.css"), "utf8");
const adminStyles = fs.readFileSync(path.join(root, "styles", "admin.css"), "utf8");
const dashboardScript = fs.readFileSync(path.join(root, "scripts", "admin-dashboard.js"), "utf8");
const remindersScript = fs.readFileSync(path.join(root, "scripts", "admin-reminders.js"), "utf8");
const bookingConfig = require("../scripts/booking-config");

const config = {
  enabled: false,
  simulation: true,
  timezone: "America/Sao_Paulo",
  adminRecipientConfigured: false,
  tokenProtectionConfigured: true,
  confirmationEnabled: true,
  presenceConfirmationEnabled: true,
  whatsappCancellationEnabled: true,
  reminder24hEnabled: true,
  reminder1hEnabled: true,
  adminCancellationNotificationEnabled: true,
  reminder24hLeadMinutes: 1440,
  reminder1hLeadMinutes: 60,
  maxAttempts: 5,
  retryBaseSeconds: 30,
  maxMessagesPerMinute: 30,
  lateProcessingGraceMinutes: 15,
  maxPendingJobs: 10000
};

const metrics = {
  from: null,
  to: null,
  mode: null,
  professional: null,
  byType: {
    CONFIRMATION: { queued: 2, sent: 1, delivered: 0, read: 0, failed: 0 }
  },
  byStatus: { SENT: 1 },
  presenceConfirmed: 3,
  canceledByWhatsApp: 1,
  queuePressure: { pending: 25, capacity: 10000, utilization: 0.0025 }
};

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      return body;
    }
  };
}

function notification(id, status = "SENT", mode = "SIMULATED") {
  return {
    id,
    appointmentId: `appointment-${id}`,
    professional: "Marco",
    type: "REMINDER_24H",
    channel: "WHATSAPP",
    status,
    mode,
    scheduledFor: "2026-12-01T09:00:00-03:00",
    attempts: 1,
    sentAt: "2026-11-30T09:00:02-03:00",
    failureReason: null,
    deliveryInferred: false
  };
}

function createPage({
  professional = "Administrador",
  configResponse = jsonResponse(200, config),
  metricsResponse = jsonResponse(200, metrics),
  notificationsResponse = jsonResponse(200, {
    items: [notification("default")],
    page: 1,
    pageSize: 50,
    total: 1
  }),
  appointmentResponse = jsonResponse(200, {
    appointments: [{
      id: "appointment-1",
      time: "09:00",
      name: "Cliente autorizado",
      service: "Corte",
      price: 55,
      professional: "Marco",
      phone: "5534999991234",
      presenceStatus: "CONFIRMED",
      presenceConfirmedAt: "2026-11-24T11:00:00-03:00",
      presenceSource: "WHATSAPP"
    }]
  }),
  requestOverride
} = {}) {
  const dom = new JSDOM(html, {
    url: "http://localhost/pages/admin-dashboard.html",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const { window } = dom;
  const style = window.document.createElement("style");
  style.textContent = `${siteStyles}\n${adminStyles}`;
  window.document.head.append(style);
  const calls = [];

  window.BOOKING_CONFIG = bookingConfig;
  const responseValue = (value, url, options) =>
    typeof value === "function" ? value(url, options) : value;
  window.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (requestOverride) return requestOverride(String(url), options);
    if (url === "/api/admin/session") return jsonResponse(200, { professional });
    if (String(url).startsWith("/api/admin/appointments?")) {
      return responseValue(appointmentResponse, String(url), options);
    }
    if (String(url).startsWith("/api/admin/blocks?")) return jsonResponse(200, { blocks: [] });
    if (url === "/api/admin/reminders/config" && options.method === "PUT") {
      return jsonResponse(200, { ...config, ...JSON.parse(options.body) });
    }
    if (url === "/api/admin/reminders/config") return responseValue(configResponse, String(url), options);
    if (String(url).startsWith("/api/admin/notifications/metrics")) {
      return responseValue(metricsResponse, String(url), options);
    }
    if (String(url).startsWith("/api/admin/notifications?")) {
      return responseValue(notificationsResponse, String(url), options);
    }
    if (url === "/api/admin/logout") return jsonResponse(200, {});
    throw new Error(`Unexpected request: ${url}`);
  };

  window.eval(remindersScript);
  window.eval(dashboardScript);

  return {
    dom,
    window,
    document: window.document,
    calls,
    close() {
      window.close();
    }
  };
}

function click(window, element) {
  element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
}

function submit(window, form) {
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
}

async function waitFor(assertion, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (assertion()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(assertion(), "Timed out waiting for frontend state");
}

function closePageAfter(page, t) {
  t.after(() => page.close());
}

async function openReminders(page) {
  await waitFor(() => page.document.querySelector("#admin-greeting").textContent === "Olá, Administrador");
  click(page.window, page.document.querySelector("#reminders-tab"));
  await waitFor(() => ["Configurações carregadas.", "A API de lembretes ainda não está disponível."]
    .includes(page.document.querySelector("#reminder-config-status").textContent));
  await waitFor(() => !page.document.querySelector("#notification-status").textContent.startsWith("Carregando"));
}

test("reminders are restricted to administrators and presence uses agenda data", async (t) => {
  const admin = createPage();
  closePageAfter(admin, t);
  await waitFor(() => admin.document.querySelector("#agenda-list .appointment-presence"));
  assert.equal(admin.document.querySelector("#reminders-tab").hidden, false);
  assert.match(admin.document.querySelector(".appointment-presence").textContent, /Presença confirmada/);
  assert.match(admin.document.querySelector(".appointment-presence").textContent, /confirmada em/);
  assert.match(admin.document.querySelector(".appointment-presence").textContent, /origem: WhatsApp/);
  assert.equal(admin.calls.some(({ url }) => url.includes("/presence")), false);

  const barber = createPage({ professional: "Marco" });
  closePageAfter(barber, t);
  await waitFor(() => barber.document.querySelector("#agenda-list .appointment-presence"));
  assert.equal(barber.document.querySelector("#reminders-tab").hidden, true);
  assert.equal(barber.calls.some(({ url }) => url.includes("/api/admin/reminders/") ||
    url.includes("/api/admin/notifications")), false);
  assert.match(barber.document.querySelector(".appointment-presence").textContent, /Presença confirmada/);
  click(barber.window, barber.document.querySelector("#reminders-tab"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(barber.document.querySelector("#reminders-view").hidden, true);
  assert.equal(barber.calls.some(({ url }) => url.includes("/api/admin/reminders/") ||
    url.includes("/api/admin/notifications")), false);
});

test("dashboard panels are visually exclusive and reminder details collapse for authorized admins", async (t) => {
  const admin = createPage();
  closePageAfter(admin, t);
  const display = (selector) => admin.window.getComputedStyle(admin.document.querySelector(selector)).display;
  await waitFor(() => admin.document.querySelector("#admin-greeting").textContent === "Olá, Administrador");

  assert.match(adminStyles, /^\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/m);
  assert.equal(admin.document.querySelector("#reminders-tab").textContent.trim(), "Lembretes");
  assert.equal(admin.document.querySelector("#agenda-view").hidden, false);
  assert.equal(admin.document.querySelector("#availability-view").hidden, true);
  assert.equal(admin.document.querySelector("#reminders-view").hidden, true);

  click(admin.window, admin.document.querySelector("#availability-tab"));
  assert.equal(admin.document.querySelector("#agenda-view").hidden, true);
  assert.equal(display("#availability-view"), "block");
  assert.equal(admin.document.querySelector("#reminders-view").hidden, true);

  click(admin.window, admin.document.querySelector("#reminders-tab"));
  await waitFor(() => admin.document.querySelector("#metrics-status").textContent === "Indicadores atualizados.");
  assert.equal(admin.document.querySelector("#agenda-view").hidden, true);
  assert.equal(admin.document.querySelector("#availability-view").hidden, true);
  assert.equal(display("#reminders-view"), "grid");
  assert.equal(admin.document.querySelector("#reminder-core-settings").disabled, false);
  assert.equal(admin.document.querySelector("#reminder-settings-card").open, false);
  assert.equal(admin.document.querySelector("#notification-history-card").open, false);
  assert.equal(admin.document.querySelector("#token-protection-status").closest("details"), null);
  assert.match(admin.document.querySelector("#token-protection-status").textContent, /Proteção de tokens configurada/);
  assert.match(admin.document.querySelector("#admin-recipient-note").textContent, /não configurado/);

  click(admin.window, admin.document.querySelector("#reminder-settings-card summary"));
  click(admin.window, admin.document.querySelector("#notification-history-card summary"));
  assert.equal(admin.document.querySelector("#reminder-settings-card").open, true);
  assert.equal(admin.document.querySelector("#notification-history-card").open, true);

  const barber = createPage({ professional: "Marco" });
  closePageAfter(barber, t);
  await waitFor(() => barber.document.querySelector("#admin-greeting").textContent === "Olá, Marco");
  assert.equal(barber.document.querySelector("#reminders-tab").hidden, true);
  assert.equal(barber.document.querySelector("#reminders-view").hidden, true);
  assert.equal(barber.calls.some(({ url }) => url.includes("/api/admin/reminders/") ||
    url.includes("/api/admin/notifications")), false);
});

test("legacy appointments without presence fields still render without extra API calls", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(200, {
      appointments: [{
        id: "legacy-appointment",
        time: "09:00",
        name: "Cliente autorizado",
        service: "Corte",
        price: 55,
        professional: "Marco",
        phone: "5534999991234"
      }]
    })
  });
  closePageAfter(page, t);
  await waitFor(() => page.document.querySelector("#agenda-list .agenda-slot"));

  assert.equal(page.document.querySelector(".appointment-presence"), null);
  assert.match(page.document.querySelector("#agenda-list").textContent, /Corte/);
  assert.equal(page.calls.some(({ url }) => url.includes("/presence")), false);
});

test("admin tab navigation supports arrows, Home, End, and accessible selection state", async (t) => {
  const page = createPage();
  closePageAfter(page, t);
  await waitFor(() => page.document.querySelector("#admin-greeting").textContent === "Olá, Administrador");

  const tablist = page.document.querySelector('[role="tablist"]');
  const agendaTab = page.document.querySelector("#agenda-tab");
  const availabilityTab = page.document.querySelector("#availability-tab");
  const remindersTab = page.document.querySelector("#reminders-tab");

  agendaTab.focus();
  tablist.dispatchEvent(new page.window.KeyboardEvent("keydown", {
    key: "ArrowRight",
    bubbles: true,
    cancelable: true
  }));
  assert.equal(page.document.activeElement, availabilityTab);
  assert.equal(availabilityTab.getAttribute("aria-selected"), "true");

  tablist.dispatchEvent(new page.window.KeyboardEvent("keydown", {
    key: "End",
    bubbles: true,
    cancelable: true
  }));
  assert.equal(page.document.activeElement, remindersTab);
  assert.equal(remindersTab.getAttribute("aria-selected"), "true");
  await waitFor(() => page.document.querySelector("#notification-status").textContent !== "");

  tablist.dispatchEvent(new page.window.KeyboardEvent("keydown", {
    key: "Home",
    bubbles: true,
    cancelable: true
  }));
  assert.equal(page.document.activeElement, agendaTab);
  assert.equal(page.document.querySelector("#agenda-view").hidden, false);
  assert.equal(page.document.querySelector("#reminders-view").hidden, true);
});

test("configuration loads, validates interval order, and saves once with a loading state", async (t) => {
  let resolveSave;
  const page = createPage({
    requestOverride(url, options) {
      if (url === "/api/admin/session") return jsonResponse(200, { professional: "Administrador" });
      if (url === "/api/admin/appointments?") return jsonResponse(200, { appointments: [] });
      if (url.startsWith("/api/admin/appointments?")) return jsonResponse(200, { appointments: [] });
      if (url.startsWith("/api/admin/blocks?")) return jsonResponse(200, { blocks: [] });
      if (url === "/api/admin/reminders/config" && options.method === "PUT") {
        return new Promise((resolve) => {
          resolveSave = resolve;
        });
      }
      if (url === "/api/admin/reminders/config") return jsonResponse(200, config);
      if (url.startsWith("/api/admin/notifications/metrics")) return jsonResponse(200, metrics);
      if (url.startsWith("/api/admin/notifications?")) {
        return jsonResponse(200, { items: [], page: 1, pageSize: 50, total: 0 });
      }
      throw new Error(`Unexpected request: ${url}`);
    }
  });
  closePageAfter(page, t);
  await openReminders(page);

  assert.equal(page.document.querySelector("#reminder-24h-lead").value, "1440");
  assert.equal(page.document.querySelector("#reminder-1h-lead").value, "60");
  assert.equal(page.document.querySelector("#reminder-max-pending-jobs").value, "10000");
  assert.match(page.document.querySelector("#reminder-mode").textContent, /SIMULADO/);
  assert.match(page.document.querySelector("#token-protection-status").textContent, /Proteção de tokens configurada/);
  assert.equal(page.document.querySelector('[name="tokenProtectionConfigured"]'), null);
  assert.equal(page.document.querySelector("#presence-confirmation-enabled").checked, true);
  assert.equal(page.document.querySelector("#whatsapp-cancellation-enabled").checked, true);
  assert.match(page.document.querySelector("#admin-recipient-note").textContent, /não configurado/);

  const form = page.document.querySelector("#reminder-settings-form");
  const firstLead = page.document.querySelector("#reminder-24h-lead");
  const secondLead = page.document.querySelector("#reminder-1h-lead");
  firstLead.value = "60";
  secondLead.value = "60";
  submit(page.window, form);
  assert.equal(page.calls.filter(({ url, options }) =>
    url === "/api/admin/reminders/config" && options.method === "PUT").length, 0);
  assert.match(page.document.querySelector("#reminder-config-status").textContent, /primeiro lembrete deve ocorrer antes/);

  firstLead.value = "1440";
  page.document.querySelector("#reminders-enabled").checked = true;
  page.document.querySelector("#presence-confirmation-enabled").checked = false;
  page.document.querySelector("#whatsapp-cancellation-enabled").checked = false;
  page.document.querySelector("#admin-cancellation-notification-enabled").checked = false;
  submit(page.window, form);
  const saveButton = page.document.querySelector("#save-reminder-settings");
  const spinner = page.document.querySelector("#save-reminder-spinner");
  assert.equal(saveButton.disabled, true);
  assert.equal(spinner.hidden, false);
  assert.equal(form.getAttribute("aria-busy"), "true");
  submit(page.window, form);
  assert.equal(page.calls.filter(({ url, options }) =>
    url === "/api/admin/reminders/config" && options.method === "PUT").length, 1);
  const sentConfig = JSON.parse(page.calls.find(({ url, options }) =>
    url === "/api/admin/reminders/config" && options.method === "PUT").options.body);
  assert.deepEqual(sentConfig, {
    enabled: true,
    confirmationEnabled: config.confirmationEnabled,
    presenceConfirmationEnabled: false,
    whatsappCancellationEnabled: false,
    reminder24hEnabled: config.reminder24hEnabled,
    reminder1hEnabled: config.reminder1hEnabled,
    adminCancellationNotificationEnabled: false,
    reminder24hLeadMinutes: config.reminder24hLeadMinutes,
    reminder1hLeadMinutes: config.reminder1hLeadMinutes,
    maxAttempts: config.maxAttempts,
    retryBaseSeconds: config.retryBaseSeconds,
    maxMessagesPerMinute: config.maxMessagesPerMinute,
    maxPendingJobs: config.maxPendingJobs,
    lateProcessingGraceMinutes: config.lateProcessingGraceMinutes
  });
  assert.equal(Object.hasOwn(sentConfig, "simulation"), false);
  assert.equal(Object.hasOwn(sentConfig, "timezone"), false);
  assert.equal(Object.hasOwn(sentConfig, "adminRecipientConfigured"), false);
  assert.equal(Object.hasOwn(sentConfig, "tokenProtectionConfigured"), false);

  resolveSave(jsonResponse(200, { ...config, ...sentConfig }));
  await waitFor(() => page.document.querySelector("#reminder-config-status").classList.contains("is-success"));
  assert.equal(saveButton.disabled, false);
  assert.equal(spinner.hidden, true);
  assert.equal(form.getAttribute("aria-busy"), "false");
});

test("unavailable token protection warns while bookings and simulation remain distinct", async (t) => {
  const page = createPage({
    configResponse: jsonResponse(200, { ...config, tokenProtectionConfigured: false })
  });
  closePageAfter(page, t);
  await openReminders(page);

  const warning = page.document.querySelector("#token-protection-status");
  assert.match(warning.textContent, /Proteção de tokens indisponível/);
  assert.match(warning.textContent, /agendamentos continuam funcionando/i);
  assert.equal(page.document.querySelector("#reminders-enabled").disabled, false);
  assert.match(page.document.querySelector("#reminder-mode").textContent, /SIMULADO/);
  assert.doesNotMatch(warning.textContent, /SIMULADO|REAL/);
});

test("missing or invalid token protection status is not treated as configured", async (t) => {
  const missingField = { ...config };
  delete missingField.tokenProtectionConfigured;
  const invalidField = { ...config, tokenProtectionConfigured: "true" };

  for (const invalidConfig of [missingField, invalidField]) {
    const page = createPage({ configResponse: jsonResponse(200, invalidConfig) });
    closePageAfter(page, t);
    await waitFor(() => page.document.querySelector("#admin-greeting").textContent === "Olá, Administrador");
    click(page.window, page.document.querySelector("#reminders-tab"));
    await waitFor(() => page.document.querySelector("#reminder-config-status").textContent.includes("inválida"));

    const warning = page.document.querySelector("#token-protection-status");
    assert.match(warning.textContent, /ausente ou inválido/);
    assert.match(warning.textContent, /agendamentos continuam funcionando/i);
    assert.doesNotMatch(warning.textContent, /Proteção de tokens configurada\./);
    assert.equal(page.document.querySelector("#reminder-core-settings").disabled, true);
    assert.match(page.document.querySelector("#reminder-mode").textContent, /indisponível/);
  }
});

test("configuration error returned by the API restores controls and displays its message", async (t) => {
  const page = createPage({
    requestOverride(url, options) {
      if (url === "/api/admin/session") return jsonResponse(200, { professional: "Administrador" });
      if (url.startsWith("/api/admin/appointments?")) return jsonResponse(200, { appointments: [] });
      if (url.startsWith("/api/admin/blocks?")) return jsonResponse(200, { blocks: [] });
      if (url === "/api/admin/reminders/config" && options.method === "PUT") {
        return jsonResponse(400, {
          error: "A configuração dos lembretes é inválida.",
          code: "CONFIGURATION_INVALID"
        });
      }
      if (url === "/api/admin/reminders/config") return jsonResponse(200, config);
      if (url.startsWith("/api/admin/notifications/metrics")) return jsonResponse(200, metrics);
      if (url.startsWith("/api/admin/notifications?")) {
        return jsonResponse(200, { items: [], page: 1, pageSize: 50, total: 0 });
      }
      throw new Error(`Unexpected request: ${url}`);
    }
  });
  closePageAfter(page, t);
  await openReminders(page);
  submit(page.window, page.document.querySelector("#reminder-settings-form"));

  await waitFor(() => page.document.querySelector("#reminder-config-status").classList.contains("is-error"));
  assert.match(page.document.querySelector("#reminder-config-status").textContent, /configuração dos lembretes é inválida/);
  assert.equal(page.document.querySelector("#save-reminder-settings").disabled, false);
  assert.equal(page.document.querySelector("#save-reminder-spinner").hidden, true);
  assert.equal(page.document.querySelector("#reminder-settings-form").getAttribute("aria-busy"), "false");
});

test("real mode cannot be enabled from the frontend", async (t) => {
  const realConfig = { ...config, simulation: false, enabled: false };
  const page = createPage({
    configResponse: jsonResponse(200, realConfig)
  });
  closePageAfter(page, t);
  await openReminders(page);

  const enabled = page.document.querySelector("#reminders-enabled");
  assert.equal(enabled.disabled, true);
  enabled.checked = true;
  submit(page.window, page.document.querySelector("#reminder-settings-form"));
  assert.equal(page.calls.filter(({ url, options }) =>
    url === "/api/admin/reminders/config" && options.method === "PUT").length, 0);
  assert.match(page.document.querySelector("#reminder-config-status").textContent, /não pode ser habilitado/);
});

test("filters and pagination use only supported API parameters", async (t) => {
  const page = createPage({
    notificationsResponse(url) {
      const params = new URL(url, "http://localhost").searchParams;
      return jsonResponse(200, {
        items: params.get("page") === "2" ? [] : [notification("filtered", "SENT", params.get("mode"))],
        page: Number(params.get("page")),
        pageSize: Number(params.get("pageSize")),
        total: 31
      });
    },
    metricsResponse(url) {
      const params = new URL(url, "http://localhost").searchParams;
      return jsonResponse(200, {
        ...metrics,
        presenceConfirmed: params.get("mode") === "REAL" ? 7 : metrics.presenceConfirmed,
        canceledByWhatsApp: params.get("mode") === "REAL" ? 4 : metrics.canceledByWhatsApp,
        byType: {
          ...metrics.byType,
          CONFIRMATION: {
            ...metrics.byType.CONFIRMATION,
            delivered: params.get("mode") === "REAL" ? 1 : 0
          }
        },
        from: params.get("from"),
        to: params.get("to"),
        mode: params.get("mode"),
        professional: params.get("professional")
      });
    }
  });
  closePageAfter(page, t);
  await openReminders(page);

  const pageSize = page.document.querySelector("#notification-page-size");
  pageSize.value = "25";
  pageSize.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  await waitFor(() => page.document.querySelector("#notification-page-status").textContent.includes("notificações"));

  page.document.querySelector("#notification-from").value = "2026-11-30T09:00";
  page.document.querySelector("#notification-to").value = "2026-12-01T09:00";
  page.document.querySelector("#notification-status-filter").value = "SENT";
  page.document.querySelector("#notification-type-filter").value = "REMINDER_24H";
  page.document.querySelector("#notification-professional-filter").value = "Marco";
  page.document.querySelector("#notification-mode-filter").value = "SIMULATED";
  submit(page.window, page.document.querySelector("#notification-filter-form"));
  await waitFor(() => page.document.querySelector("#notification-list").textContent.includes("Enviada"));

  const filteredCall = page.calls.filter(({ url }) => url.startsWith("/api/admin/notifications?"))
    .map(({ url }) => new URL(url, "http://localhost"))
    .find((url) => url.searchParams.get("status") === "SENT");
  assert.ok(filteredCall);
  assert.equal(filteredCall.searchParams.get("type"), "REMINDER_24H");
  assert.equal(filteredCall.searchParams.get("professional"), "Marco");
  assert.equal(filteredCall.searchParams.get("mode"), "SIMULATED");
  assert.equal(filteredCall.searchParams.get("from"), "2026-11-30T12:00:00.000Z");
  assert.equal(filteredCall.searchParams.get("to"), "2026-12-01T12:00:59.999Z");
  const metricsCall = page.calls.filter(({ url }) => url.startsWith("/api/admin/notifications/metrics?"))
    .map(({ url }) => new URL(url, "http://localhost"))
    .find((url) => url.searchParams.get("mode") === "SIMULATED");
  assert.ok(metricsCall);
  assert.equal(metricsCall.searchParams.get("professional"), "Marco");
  assert.equal(metricsCall.searchParams.get("from"), "2026-11-30T12:00:00.000Z");
  assert.equal(metricsCall.searchParams.get("to"), "2026-12-01T12:00:59.999Z");
  await waitFor(() => page.document.querySelector("#metric-sent-note").textContent.includes("simulação"));
  assert.equal(page.document.querySelector("#metric-delivered").textContent, "0");
  assert.match(page.document.querySelector("#metric-sent-note").textContent, /nenhuma mensagem real foi enviada/);

  page.document.querySelector("#notification-mode-filter").value = "REAL";
  submit(page.window, page.document.querySelector("#notification-filter-form"));
  await waitFor(() => page.document.querySelector("#metric-sent-note").textContent.includes("Aceitas pelo provedor"));
  assert.equal(page.document.querySelector("#metric-delivered").textContent, "1");
  assert.equal(page.document.querySelector("#metric-presences").textContent, "7");
  assert.equal(page.document.querySelector("#metric-whatsapp-cancellations").textContent, "4");
  assert.match(page.document.querySelector("#metric-presences").nextElementSibling.textContent,
    /Respeita os filtros selecionados/);
  assert.equal(page.document.querySelector("#queue-pressure-pending").textContent, "25");
  assert.equal(page.document.querySelector("#queue-pressure-capacity").textContent, "10.000");
  assert.equal(page.document.querySelector("#queue-pressure-utilization").textContent, "0,3%");
  assert.equal(page.document.querySelector("#queue-pressure-progress").hidden, false);
  assert.match(page.document.querySelector("#queue-pressure-state").textContent, /abaixo da capacidade/);
  assert.match(page.document.querySelector(".queue-pressure .metric-note").textContent, /não acompanha os filtros/);
  const realMetricsCall = page.calls.filter(({ url }) => url.startsWith("/api/admin/notifications/metrics?"))
    .map(({ url }) => new URL(url, "http://localhost"))
    .find((url) => url.searchParams.get("mode") === "REAL");
  assert.ok(realMetricsCall);
  assert.equal(realMetricsCall.searchParams.get("professional"), "Marco");
  await waitFor(() => page.document.querySelector("#notification-history-card").getAttribute("aria-busy") === "false");

  click(page.window, page.document.querySelector("#notification-next"));
  await waitFor(() => page.document.querySelector("#notification-page-status").textContent.startsWith("Página 2"));
  assert.equal(page.document.querySelector("#notification-next").disabled, true);

  page.document.querySelector("#notification-page-size").value = "100";
  page.document.querySelector("#notification-page-size").dispatchEvent(new page.window.Event("change", { bubbles: true }));
  await waitFor(() => page.calls.some(({ url }) =>
    url.startsWith("/api/admin/notifications?") &&
    new URL(url, "http://localhost").searchParams.get("pageSize") === "100"));
  const pageSizeRequest = page.calls.filter(({ url }) => url.startsWith("/api/admin/notifications?"))
    .map(({ url }) => new URL(url, "http://localhost"))
    .find((url) => url.searchParams.get("pageSize") === "100");
  assert.equal(pageSizeRequest.searchParams.get("page"), "1");
});

test("latest notification filters win when API responses arrive out of order", async (t) => {
  let resolveStale;
  let staleRequestCount = 0;
  const page = createPage({
    requestOverride(url, options) {
      if (url === "/api/admin/session") return jsonResponse(200, { professional: "Administrador" });
      if (url.startsWith("/api/admin/appointments?")) return jsonResponse(200, { appointments: [] });
      if (url.startsWith("/api/admin/blocks?")) return jsonResponse(200, { blocks: [] });
      if (url === "/api/admin/reminders/config") return jsonResponse(200, config);
      if (url.startsWith("/api/admin/notifications/metrics")) return jsonResponse(200, metrics);
      if (url.startsWith("/api/admin/notifications?")) {
        const status = new URL(url, "http://localhost").searchParams.get("status");
        if (status === "SENT") {
          staleRequestCount += 1;
          return new Promise((resolve) => {
            resolveStale = resolve;
          });
        }
        return jsonResponse(200, {
          items: [notification("latest", "DELIVERED", "REAL")],
          page: 1,
          pageSize: 50,
          total: 1
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }
  });
  closePageAfter(page, t);
  await openReminders(page);

  const statusFilter = page.document.querySelector("#notification-status-filter");
  const form = page.document.querySelector("#notification-filter-form");
  statusFilter.value = "SENT";
  submit(page.window, form);
  submit(page.window, form);
  assert.equal(staleRequestCount, 1);
  assert.equal(page.document.querySelector("#notification-history-card").getAttribute("aria-busy"), "true");

  statusFilter.value = "DELIVERED";
  submit(page.window, form);
  await waitFor(() => page.document.querySelector("#notification-list").textContent.includes("Entregue"));
  resolveStale(jsonResponse(200, {
    items: [notification("stale", "SENT")],
    page: 1,
    pageSize: 50,
    total: 1
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(page.document.querySelector("#notification-history-card").getAttribute("aria-busy"), "false");
  assert.match(page.document.querySelector("#notification-list").textContent, /Entregue/);
  assert.doesNotMatch(page.document.querySelector("#notification-list").textContent, /sem confirmação de entrega/);
});

test("notification states remain distinct, simulated, and do not invent customer details", async (t) => {
  const states = [
    ["PENDING", "Pendente"],
    ["PROCESSING", "Em processamento"],
    ["RETRY_WAIT", "Aguardando nova tentativa"],
    ["SENT", "Processada (simulação)"],
    ["DELIVERED", "Entregue"],
    ["READ", "Lida"],
    ["FAILED", "Falha confirmada"],
    ["AMBIGUOUS", "Resultado incerto"],
    ["CANCELED", "Cancelada"],
    ["SKIPPED", "Ignorada"]
  ];
  const page = createPage({
    notificationsResponse: jsonResponse(200, {
      items: states.map(([status], index) => notification(
        `state-${index}`,
        status,
        ["DELIVERED", "READ", "FAILED", "AMBIGUOUS"].includes(status) ? "REAL" : "SIMULATED"
      )),
      page: 1,
      pageSize: 50,
      total: states.length
    })
  });
  closePageAfter(page, t);
  await openReminders(page);

  const rows = [...page.document.querySelectorAll("#notification-list tr")];
  assert.equal(rows.length, states.length);
  states.forEach(([, label], index) => assert.ok(rows[index].textContent.includes(label)));
  assert.match(rows[0].textContent, /Não fornecido/);
  assert.match(rows[0].textContent, /Marco/);
  assert.match(page.document.querySelector("#notification-list .notification-mode").textContent, /Simulado/);
  assert.equal(page.document.querySelector("#metric-sent").textContent, "1");
  assert.equal(page.document.querySelector("#metric-presences").textContent, "3");
  assert.equal(page.document.querySelector("#metric-whatsapp-cancellations").textContent, "1");
});

test("histórico reconhece as respostas de presença e cancelamento", async (t) => {
  const page = createPage({
    notificationsResponse: jsonResponse(200, {
      items: [notification("presence", "SENT"), notification("cancel", "SENT")].map((item, index) => ({
        ...item,
        type: index === 0 ? "PRESENCE_CONFIRMED" : "CANCELLATION_RESPONSE"
      })),
      page: 1,
      pageSize: 50,
      total: 2
    })
  });
  closePageAfter(page, t);
  await openReminders(page);
  const rows = [...page.document.querySelectorAll("#notification-list tr")];
  assert.match(rows[0].textContent, /Resposta de presença confirmada/);
  assert.match(rows[1].textContent, /Resposta de cancelamento/);
  const typeValues = [...page.document.querySelectorAll("#notification-type-filter option")].map((option) => option.value);
  assert.ok(typeValues.includes("PRESENCE_CONFIRMED"));
  assert.ok(typeValues.includes("CANCELLATION_RESPONSE"));
});

test("unavailable configuration and invalid history responses are announced", async (t) => {
  const page = createPage({
    configResponse: {
      status: 404,
      ok: false,
      async json() {
        throw new SyntaxError("Not JSON");
      }
    },
    notificationsResponse: {
      status: 200,
      ok: true,
      async json() {
        return { items: "invalid" };
      }
    }
  });
  closePageAfter(page, t);
  await openReminders(page);

  assert.match(page.document.querySelector("#reminder-config-status").textContent, /API de lembretes ainda não está disponível/);
  assert.match(page.document.querySelector("#notification-status").textContent, /formato inválido/);
  assert.equal(page.document.querySelector("#save-reminder-settings").disabled, true);
});

test("empty notification history shows an explicit empty state", async (t) => {
  const page = createPage({
    notificationsResponse: jsonResponse(200, {
      items: [],
      page: 1,
      pageSize: 50,
      total: 0
    })
  });
  closePageAfter(page, t);
  await openReminders(page);

  assert.equal(page.document.querySelector("#notification-table-wrap").hidden, true);
  assert.equal(page.document.querySelector("#notification-empty").hidden, false);
  assert.match(page.document.querySelector("#notification-status").textContent, /Nenhuma notificação encontrada/);
});

test("maxPendingJobs accepts only the documented inclusive limits", async (t) => {
  for (const [value, valid] of [[100, true], [100000, true], [99, false], [100001, false]]) {
    const page = createPage({
      configResponse: jsonResponse(200, { ...config, maxPendingJobs: value })
    });
    closePageAfter(page, t);
    await waitFor(() => page.document.querySelector("#admin-greeting").textContent === "Olá, Administrador");
    click(page.window, page.document.querySelector("#reminders-tab"));
    await waitFor(() => {
      const status = page.document.querySelector("#reminder-config-status").textContent;
      return status === "Configurações carregadas." || /configuração.*inválida/i.test(status);
    });

    const capacity = page.document.querySelector("#reminder-max-pending-jobs");
    if (valid) {
      assert.equal(page.document.querySelector("#reminder-config-status").textContent, "Configurações carregadas.");
      assert.equal(capacity.value, String(value));
      assert.equal(page.document.querySelector("#reminder-advanced-settings").disabled, false);
    } else {
      assert.match(page.document.querySelector("#reminder-config-status").textContent, /configuração.*inválida/i);
      assert.equal(page.document.querySelector("#reminder-advanced-settings").disabled, true);
      assert.equal(page.document.querySelector("#save-reminder-settings").disabled, true);
    }
  }
});

test("invalid queue pressure is announced without presenting fabricated capacity data", async (t) => {
  const page = createPage({
    metricsResponse: jsonResponse(200, {
      ...metrics,
      queuePressure: { pending: 25, capacity: 99, utilization: 0.25 }
    })
  });
  closePageAfter(page, t);
  await openReminders(page);

  assert.match(page.document.querySelector("#metrics-status").textContent, /indicadores em formato inválido/);
  assert.equal(page.document.querySelector("#queue-pressure-pending").textContent, "—");
  assert.equal(page.document.querySelector("#queue-pressure-capacity").textContent, "—");
  assert.equal(page.document.querySelector("#queue-pressure-progress").hidden, true);
  assert.match(page.document.querySelector("#queue-pressure-state").textContent, /indisponível/);
});

test("queue pressure shows utilization above capacity while the progress bar stays capped", async (t) => {
  const page = createPage({
    metricsResponse: jsonResponse(200, {
      ...metrics,
      queuePressure: { pending: 102, capacity: 100, utilization: 1.02 }
    })
  });
  closePageAfter(page, t);
  await openReminders(page);

  const progress = page.document.querySelector("#queue-pressure-progress");
  assert.equal(page.document.querySelector("#queue-pressure-pending").textContent, "102");
  assert.equal(page.document.querySelector("#queue-pressure-capacity").textContent, "100");
  assert.equal(page.document.querySelector("#queue-pressure-utilization").textContent, "102%");
  assert.equal(progress.value, 100);
  assert.equal(progress.getAttribute("aria-valuetext"), "102% da capacidade global");
  assert.match(page.document.querySelector("#queue-pressure-state").textContent, /capacidade da fila atingida ou excedida/);
});

test("date filters use Sao Paulo time, normalize to UTC, and include the final selected minute", async (t) => {
  const page = createPage();
  closePageAfter(page, t);
  await openReminders(page);
  page.document.querySelector("#notification-from").value = "2026-11-30T09:00";
  page.document.querySelector("#notification-to").value = "2026-11-30T09:00";

  const originalTimezone = process.env.TZ;
  try {
    process.env.TZ = "Pacific/Honolulu";
    submit(page.window, page.document.querySelector("#notification-filter-form"));
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }

  await waitFor(() => page.document.querySelector("#notification-history-card").getAttribute("aria-busy") === "false");
  const filteredCall = page.calls.filter(({ url }) => url.startsWith("/api/admin/notifications?"))
    .map(({ url }) => new URL(url, "http://localhost"))
    .find((url) => url.searchParams.get("from") === "2026-11-30T12:00:00.000Z");
  assert.ok(filteredCall);
  assert.equal(filteredCall.searchParams.get("to"), "2026-11-30T12:00:59.999Z");
  assert.match(page.document.querySelector(".filter-timezone-note").textContent,
    /America\/Sao_Paulo.*minuto final.*incluído/);
});

test("invalid dates and inverted periods are rejected before filter requests", async (t) => {
  const page = createPage();
  closePageAfter(page, t);
  await openReminders(page);
  const before = page.calls.filter(({ url }) =>
    url.startsWith("/api/admin/notifications?") || url.startsWith("/api/admin/notifications/metrics")).length;
  const from = page.document.querySelector("#notification-from");
  const to = page.document.querySelector("#notification-to");
  from.value = "2026-12-01T10:00";
  to.value = "2026-12-01T09:00";
  submit(page.window, page.document.querySelector("#notification-filter-form"));
  assert.match(page.document.querySelector("#notification-status").textContent, /anterior ao fim/);
  assert.match(page.document.querySelector("#metrics-status").textContent, /anterior ao fim/);
  assert.equal(page.calls.filter(({ url }) =>
    url.startsWith("/api/admin/notifications?") || url.startsWith("/api/admin/notifications/metrics")).length, before);

  Object.defineProperty(from, "value", {
    configurable: true,
    get: () => "2026-02-30T09:00"
  });
  to.value = "";
  submit(page.window, page.document.querySelector("#notification-filter-form"));
  assert.match(page.document.querySelector("#notification-status").textContent, /datas e horários válidos/);
  assert.equal(page.calls.filter(({ url }) =>
    url.startsWith("/api/admin/notifications?") || url.startsWith("/api/admin/notifications/metrics")).length, before);
});

test("delivery inference is distinct from explicit provider confirmation and simulations", async (t) => {
  const inferred = notification("inferred", "READ", "REAL");
  inferred.deliveryInferred = true;
  const delivered = notification("delivered", "DELIVERED", "REAL");
  delivered.deliveryInferred = false;
  const simulated = notification("simulated-read", "READ", "SIMULATED");
  simulated.deliveryInferred = true;
  const page = createPage({
    notificationsResponse: jsonResponse(200, {
      items: [inferred, delivered, simulated],
      page: 1,
      pageSize: 50,
      total: 3
    })
  });
  closePageAfter(page, t);
  await openReminders(page);

  const rows = [...page.document.querySelectorAll("#notification-list tr")];
  assert.match(rows[0].textContent, /Entrega inferida pela leitura/);
  assert.doesNotMatch(rows[0].textContent, /Entrega confirmada pelo provedor/);
  assert.match(rows[1].textContent, /Entrega confirmada pelo provedor/);
  assert.match(rows[2].textContent, /Sem confirmação real \(simulação\)/);
});
