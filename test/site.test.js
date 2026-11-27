const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "pages", "index.html"), "utf8");
const siteStyles = fs.readFileSync(path.join(root, "styles", "site.css"), "utf8");
const siteScript = fs.readFileSync(path.join(root, "scripts", "site.js"), "utf8");
const bookingConfig = require("../scripts/booking-config");

function dateAfter(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  while (date.getDay() === 0) date.setDate(date.getDate() + 1);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function shiftDate(value, days) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const publicMinDate = dateAfter(2);
const publicConfig = {
  maxAdvanceDays: 60,
  minDate: publicMinDate,
  maxDate: shiftDate(publicMinDate, 60),
  timezone: "America/Sao_Paulo"
};

function jsonResponse(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        return headers[name] || headers[name.toLowerCase()] || null;
      }
    },
    async json() {
      return body;
    }
  };
}

function createPage({ configResponse, appointmentResponse } = {}) {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const { window } = dom;
  const calls = [];

  window.BOOKING_CONFIG = bookingConfig;
  window.Element.prototype.getClientRects = function getClientRects() {
    return this.hidden ? [] : [{}];
  };
  window.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === "/api/booking/config") {
      return typeof configResponse === "function"
        ? configResponse()
        : configResponse || jsonResponse(200, publicConfig);
    }
    if (String(url).startsWith("/api/availability?")) {
      return jsonResponse(200, { appointments: [], blocks: [] });
    }
    if (url === "/api/appointments") {
      return typeof appointmentResponse === "function"
        ? appointmentResponse(url, options)
        : appointmentResponse || jsonResponse(201, {
          ok: true,
          cancellationToken: "test-token",
          notification: {
            status: "PENDING",
            mode: "SIMULATED",
            state: "PENDING",
            notificationId: "test-notification",
            type: "CONFIRMATION",
            scheduledFor: "2026-11-24T20:59:32.325-03:00"
          }
        });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  window.eval(siteScript);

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

async function openBooking(page) {
  click(page.window, page.document.querySelector("[data-open-booking]"));
  await waitFor(() => !page.document.querySelector("#booking-date").disabled ||
    page.document.querySelector("#booking-feedback").classList.contains("is-error"));
}

async function prepareBooking(page) {
  await openBooking(page);
  const { document, window } = page;
  const name = document.querySelector("#booking-name");
  const phone = document.querySelector("#booking-phone");
  const unit = document.querySelector("#booking-unit");
  const service = document.querySelector("#booking-service");
  const professional = document.querySelector("#booking-professional");
  const date = document.querySelector("#booking-date");

  name.value = "Cliente de teste";
  phone.value = "(34) 99999-1234";
  unit.value = "Vinhedos";
  unit.dispatchEvent(new window.Event("change", { bubbles: true }));
  service.value = "Corte";
  professional.value = "Marco";
  date.value = publicConfig.minDate;
  date.dispatchEvent(new window.Event("change", { bubbles: true }));
  await waitFor(() => document.querySelector(".time-option:not([disabled])"));
  click(window, document.querySelector(".time-option:not([disabled])"));
}

function bookingCalls(page) {
  return page.calls.filter(({ url }) => url === "/api/appointments");
}

function closePageAfter(page, t) {
  t.after(() => page.close());
}

test("booking config sets server-provided date bounds", async (t) => {
  const page = createPage();
  closePageAfter(page, t);

  assert.equal(page.document.querySelector("#booking-date").disabled, true);
  await openBooking(page);

  const date = page.document.querySelector("#booking-date");
  assert.equal(date.min, publicConfig.minDate);
  assert.equal(date.max, publicConfig.maxDate);
  assert.equal(date.disabled, false);
  date.value = shiftDate(publicConfig.minDate, -1);
  assert.equal(date.validity.rangeUnderflow, true);
  date.value = shiftDate(publicConfig.maxDate, 1);
  assert.equal(date.validity.rangeOverflow, true);
  assert.equal(page.calls.filter(({ url }) => url === "/api/booking/config").length, 1);
});

test("unavailable booking config leaves date disabled and prevents submission", async (t) => {
  for (const configResponse of [
    jsonResponse(503, { error: "Unavailable" }),
    () => {
      throw new TypeError("Network unavailable");
    }
  ]) {
    const page = createPage({ configResponse });
    closePageAfter(page, t);

    await openBooking(page);
    const date = page.document.querySelector("#booking-date");
    assert.equal(date.disabled, true);
    assert.equal(date.hasAttribute("min"), false);
    assert.equal(date.hasAttribute("max"), false);

    submit(page.window, page.document.querySelector("#booking-form"));
    assert.match(page.document.querySelector("#booking-feedback").textContent, /Não foi possível carregar as datas/);
    assert.equal(bookingCalls(page).length, 0);
  }
});

test("invalid or non-JSON booking config is reported without guessed date limits", async (t) => {
  const invalidConfig = jsonResponse(200, {
    maxAdvanceDays: 60,
    minDate: "2030-02-30",
    maxDate: "2030-03-03",
    timezone: "America/Sao_Paulo"
  });
  const nonJsonConfig = {
    status: 200,
    ok: true,
    async json() {
      throw new SyntaxError("Unexpected token");
    }
  };
  const invalidConfigFields = [
    { ...publicConfig, maxAdvanceDays: "60" },
    { ...publicConfig, maxAdvanceDays: 1.5 },
    { ...publicConfig, maxDate: shiftDate(publicConfig.minDate, 59) },
    { ...publicConfig, timezone: "UTC" }
  ].map((config) => jsonResponse(200, config));

  for (const configResponse of [invalidConfig, nonJsonConfig, ...invalidConfigFields]) {
    const page = createPage({ configResponse });
    closePageAfter(page, t);
    await openBooking(page);

    const date = page.document.querySelector("#booking-date");
    assert.equal(date.disabled, true);
    assert.equal(date.hasAttribute("min"), false);
    assert.equal(date.hasAttribute("max"), false);
    assert.match(page.document.querySelector("#booking-feedback").textContent, /Não foi possível carregar as datas/);
  }
});

test("modal opens, traps keyboard focus, closes, and restores the opener focus", async (t) => {
  const page = createPage();
  closePageAfter(page, t);

  const opener = page.document.querySelector("[data-open-booking]");
  click(page.window, opener);
  await waitFor(() => !page.document.querySelector("#booking-date").disabled);
  await new Promise((resolve) => setTimeout(resolve, 60));

  const modal = page.document.querySelector("#booking-modal");
  const closeButton = page.document.querySelector(".booking-close");
  const submitButton = page.document.querySelector(".booking-submit");
  assert.equal(modal.hidden, false);
  assert.equal(page.document.activeElement.id, "booking-name");

  closeButton.focus();
  page.document.dispatchEvent(new page.window.KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: true,
    bubbles: true,
    cancelable: true
  }));
  assert.equal(page.document.activeElement, submitButton);

  submitButton.focus();
  page.document.dispatchEvent(new page.window.KeyboardEvent("keydown", {
    key: "Tab",
    bubbles: true,
    cancelable: true
  }));
  assert.equal(page.document.activeElement, closeButton);

  page.document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(modal.hidden, true);
  assert.equal(page.document.body.classList.contains("modal-open"), false);
  assert.equal(page.document.activeElement, opener);

  click(page.window, opener);
  await waitFor(() => !page.document.querySelector("#booking-date").disabled);
  click(page.window, closeButton);
  assert.equal(modal.hidden, true);
  assert.equal(page.document.activeElement, opener);
});

test("duplicate submissions are ignored while the loading state is active", async (t) => {
  let resolveResponse;
  const pendingResponse = new Promise((resolve) => {
    resolveResponse = resolve;
  });
  const page = createPage({ appointmentResponse: () => pendingResponse });
  closePageAfter(page, t);
  await prepareBooking(page);

  const form = page.document.querySelector("#booking-form");
  const button = page.document.querySelector(".booking-submit");
  const spinner = page.document.querySelector(".booking-spinner");
  submit(page.window, form);

  assert.equal(button.disabled, true);
  assert.equal(spinner.hidden, false);
  assert.equal(form.getAttribute("aria-busy"), "true");
  assert.match(page.document.querySelector("#booking-feedback").textContent, /Enviando/);

  submit(page.window, form);
  assert.equal(bookingCalls(page).length, 1);

  resolveResponse(jsonResponse(201, {
    ok: true,
    cancellationToken: "test-token",
    notification: {
      status: "PENDING",
      mode: "SIMULATED",
      state: "PENDING",
      notificationId: "test-notification",
      type: "CONFIRMATION",
      scheduledFor: "2026-11-24T20:59:32.325-03:00"
    }
  }));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-success"));
  assert.equal(button.disabled, false);
  assert.equal(spinner.hidden, true);
  assert.equal(form.hasAttribute("aria-busy"), false);
  assert.equal(bookingCalls(page).length, 1);
});

test("HTTP 400 shows the API message and restores the submit button", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(400, { error: "A data selecionada é inválida." })
  });
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.equal(page.document.querySelector("#booking-feedback").textContent, "A data selecionada é inválida.");
  assert.equal(page.document.querySelector(".booking-submit").disabled, false);
  assert.equal(page.document.querySelector(".booking-spinner").hidden, true);
});

test("network failure restores the submit button and shows a connection message", async (t) => {
  let networkError;
  const page = createPage({
    appointmentResponse: () => {
      throw networkError;
    }
  });
  networkError = new page.window.TypeError("Network unavailable");
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /Verifique sua conexão/);
  assert.equal(page.document.querySelector(".booking-submit").disabled, false);
  assert.equal(page.document.querySelector(".booking-spinner").hidden, true);
});

test("HTTP 409 refreshes availability and asks the customer to choose another time", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(409, { error: "Conflito de horário." })
  });
  closePageAfter(page, t);
  await prepareBooking(page);
  const availabilityBefore = page.calls.filter(({ url }) => String(url).startsWith("/api/availability?")).length;

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.equal(page.document.querySelector("#booking-feedback").textContent, "Conflito de horário.");
  assert.equal(page.calls.filter(({ url }) => String(url).startsWith("/api/availability?")).length, availabilityBefore + 1);
  assert.equal(page.document.querySelector(".booking-submit").disabled, false);
});

test("HTTP 409 without a JSON body still refreshes availability", async (t) => {
  const page = createPage({
    appointmentResponse: {
      status: 409,
      ok: false,
      headers: { get: () => null },
      async json() {
        throw new SyntaxError("Unexpected token");
      }
    }
  });
  closePageAfter(page, t);
  await prepareBooking(page);
  const availabilityBefore = page.calls.filter(({ url }) => String(url).startsWith("/api/availability?")).length;

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /horário disponível/);
  assert.equal(page.calls.filter(({ url }) => String(url).startsWith("/api/availability?")).length, availabilityBefore + 1);
});

test("HTTP 429 explains the Retry-After wait without retrying automatically", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(429, {
      code: "RATE_LIMITED",
      error: "Muitas solicitações."
    }, { "Retry-After": "125" })
  });
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /3 minutos/);
  assert.equal(bookingCalls(page).length, 1);
  assert.equal(page.document.querySelector(".booking-submit").disabled, false);
});

test("HTTP 503 RATE_LIMIT_CAPACITY explains the wait and restores the submit button", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(503, {
      code: "RATE_LIMIT_CAPACITY",
      error: "A proteção contra solicitações atingiu sua capacidade temporária."
    }, { "Retry-After": "37" })
  });
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /temporariamente indisponível/);
  assert.match(page.document.querySelector("#booking-feedback").textContent, /37 segundos/);
  assert.equal(bookingCalls(page).length, 1);
  assert.equal(page.document.querySelector(".booking-submit").disabled, false);
  assert.equal(page.document.querySelector(".booking-spinner").hidden, true);
});

test("HTTP 409 ACTIVE_APPOINTMENT_LIMIT asks the customer to cancel an active appointment", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(409, {
      code: "ACTIVE_APPOINTMENT_LIMIT",
      error: "Este telefone atingiu o limite de agendamentos ativos."
    })
  });
  closePageAfter(page, t);
  await prepareBooking(page);
  const availabilityBefore = page.calls.filter(({ url }) => String(url).startsWith("/api/availability?")).length;

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /Cancele um agendamento existente/);
  assert.doesNotMatch(page.document.querySelector("#booking-feedback").textContent, /Aguarde|tentar novamente/);
  assert.equal(page.calls.filter(({ url }) => String(url).startsWith("/api/availability?")).length, availabilityBefore);
  assert.equal(bookingCalls(page).length, 1);
});

test("HTTP 429 without Retry-After gives a wait instruction", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(429, {
      code: "RATE_LIMITED",
      error: "Muitas solicitações."
    })
  });
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /Aguarde alguns minutos/);
  assert.equal(bookingCalls(page).length, 1);
});

test("invalid and non-JSON booking responses restore the button with a clear error", async (t) => {
  for (const appointmentResponse of [
    jsonResponse(200, null),
    jsonResponse(201, {}),
    {
      status: 500,
      ok: false,
      headers: { get: () => null },
      async json() {
        throw new SyntaxError("Unexpected token");
      }
    }
  ]) {
    const page = createPage({ appointmentResponse });
    closePageAfter(page, t);
    await prepareBooking(page);

    submit(page.window, page.document.querySelector("#booking-form"));
    await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

    assert.match(page.document.querySelector("#booking-feedback").textContent,
      /Não foi possível confirmar o resultado|resposta inválida/);
    assert.equal(page.document.querySelector(".booking-submit").disabled, false);
    assert.equal(page.document.querySelector(".booking-spinner").hidden, true);
  }
});

test("HTTP 429 with a non-JSON response still uses Retry-After", async (t) => {
  const page = createPage({
    appointmentResponse: {
      status: 429,
      ok: false,
      headers: { get: (name) => name === "Retry-After" ? "30" : null },
      async json() {
        throw new SyntaxError("Unexpected token");
      }
    }
  });
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /30 segundos/);
  assert.equal(bookingCalls(page).length, 1);
});

test("WhatsApp consent is optional and only sends the documented consent fields", async (t) => {
  for (const granted of [false, true]) {
    let submittedAppointment;
    const page = createPage({
      appointmentResponse: (_url, options) => {
        submittedAppointment = JSON.parse(options.body);
        return jsonResponse(201, {
          ok: true,
          cancellationToken: "test-token",
          notification: granted
            ? {
              status: "PENDING",
              mode: "SIMULATED",
              state: "PENDING",
              notificationId: "test-notification",
              type: "CONFIRMATION",
              scheduledFor: "2026-11-24T20:59:32.325-03:00"
            }
            : {
              status: "SKIPPED",
              mode: "NONE",
              state: "SKIPPED",
              type: null,
              reason: "CONSENT_NOT_GRANTED"
            }
        });
      }
    });
    closePageAfter(page, t);
    await prepareBooking(page);

    const consent = page.document.querySelector("#booking-messaging-consent");
    assert.equal(consent.checked, false);
    consent.checked = granted;
    submit(page.window, page.document.querySelector("#booking-form"));
    await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-success"));

    if (!granted) {
      assert.equal(Object.hasOwn(submittedAppointment, "messagingConsent"), false);
      assert.match(page.document.querySelector("#booking-summary").textContent, /nenhuma mensagem foi enviada/i);
    } else {
      assert.deepEqual(submittedAppointment.messagingConsent, {
        granted: true,
        channels: ["WHATSAPP"],
        policyVersion: "v1"
      });
      assert.equal(consent.dataset.policyVersion, "v1");
      assert.equal(Object.hasOwn(submittedAppointment.messagingConsent, "grantedAt"), false);
      assert.match(page.document.querySelector("#booking-summary").textContent, /na fila/);
      assert.doesNotMatch(page.document.querySelector("#booking-summary").textContent, /foi entregue/);
    }
    assert.equal(bookingCalls(page).length, 1);
  }
});

test("booking form keeps the consent checkbox compact and field content aligned", (t) => {
  const dom = new JSDOM(html, { pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const style = dom.window.document.createElement("style");
  style.textContent = siteStyles;
  dom.window.document.head.append(style);

  const { document } = dom.window;
  const checkbox = document.querySelector("#booking-messaging-consent");
  const checkboxStyle = dom.window.getComputedStyle(checkbox);
  const consentTextStyle = dom.window.getComputedStyle(document.querySelector(".booking-consent span"));
  const consentFieldStyle = dom.window.getComputedStyle(document.querySelector(".booking-consent-field"));
  const nameLabelStyle = dom.window.getComputedStyle(document.querySelector("#booking-name").closest("label"));

  assert.equal(checkboxStyle.width, "18px");
  assert.equal(checkboxStyle.height, "18px");
  assert.equal(checkboxStyle.minHeight, "18px");
  assert.equal(checkboxStyle.padding, "0px");
  assert.equal(consentTextStyle.minWidth, "0");
  assert.equal(consentFieldStyle.minWidth, "0");
  assert.equal(nameLabelStyle.alignContent, "start");
});

test("the public notification envelope uses status, state, mode, and reason without claiming delivery", async (t) => {
  for (const [status, mode, state, reason, expected] of [
    ["PENDING", "SIMULATED", undefined, undefined, /Simulação: a confirmação está na fila/],
    ["SKIPPED", "SIMULATED", "SKIPPED", "REMINDERS_DISABLED", /não foi enfileirada/],
    ["PENDING", "REAL", "PENDING", undefined, /fila de envio.*entrega ainda não foi confirmada/],
    ["SKIPPED", "SIMULATED", "PENDING", "REMINDERS_DISABLED", /não foi enfileirada/],
    ["SKIPPED", "SIMULATED", "SKIPPED", "REMINDER_QUEUE_CAPACITY", /temporariamente indisponível/],
    ["SKIPPED", "SIMULATED", "SKIPPED", "TOKEN_PROTECTION_UNAVAILABLE", /temporariamente indisponível/],
    ["SKIPPED", "SIMULATED", "SKIPPED", "NOTIFICATION_UNAVAILABLE", /temporariamente indisponível/]
  ]) {
    const page = createPage({
      appointmentResponse: jsonResponse(201, {
        ok: true,
        cancellationToken: "test-token",
        notification: {
          status,
          mode,
          state,
          reason,
          type: state === "PENDING" ? "CONFIRMATION" : null,
          notificationId: state === "PENDING" ? "test-notification" : null,
          scheduledFor: state === "PENDING" ? "2026-11-24T20:59:32.325-03:00" : null
        }
      })
    });
    closePageAfter(page, t);
    await prepareBooking(page);

    submit(page.window, page.document.querySelector("#booking-form"));
    await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-success"));

    const message = page.document.querySelector("#booking-summary").textContent;
    assert.match(message, expected);
    assert.doesNotMatch(message, /foi entregue|foi lida/);
    assert.match(page.document.querySelector("#booking-feedback").textContent, /Agendamento confirmado/);
    assert.equal(page.document.querySelector("#booking-feedback").classList.contains("is-success"), true);
    assert.match(page.document.querySelector("#booking-summary a").getAttribute("href"), /^\/cancelar\?token=/);
    assert.equal(bookingCalls(page).length, 1);
    if (["REMINDER_QUEUE_CAPACITY", "TOKEN_PROTECTION_UNAVAILABLE", "NOTIFICATION_UNAVAILABLE"].includes(reason)) {
      assert.match(message, /Não é necessário agendar novamente/);
      assert.doesNotMatch(message, /TOKEN_PROTECTION|REMINDER_QUEUE_CAPACITY|chave de proteção|capacidade da fila/i);
    }
  }
});

test("a successful HTTP status without ok true is not presented as a confirmed reservation", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(201, {
      ok: false,
      cancellationToken: "test-token",
      notification: { status: "SKIPPED", state: "SKIPPED", reason: "NOTIFICATION_UNAVAILABLE" }
    })
  });
  closePageAfter(page, t);
  await prepareBooking(page);

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.match(page.document.querySelector("#booking-feedback").textContent, /Não foi possível confirmar o resultado/);
  assert.equal(page.document.querySelector('#booking-summary a[href^="/cancelar"]'), null);
  assert.equal(bookingCalls(page).length, 1);
});

test("HTTP 400 CONSENT_INVALID presents the backend message and restores booking", async (t) => {
  const page = createPage({
    appointmentResponse: jsonResponse(400, {
      code: "CONSENT_INVALID",
      error: "O consentimento de mensagens é inválido."
    })
  });
  closePageAfter(page, t);
  await prepareBooking(page);
  page.document.querySelector("#booking-messaging-consent").checked = true;

  submit(page.window, page.document.querySelector("#booking-form"));
  await waitFor(() => page.document.querySelector("#booking-feedback").classList.contains("is-error"));

  assert.equal(page.document.querySelector("#booking-feedback").textContent, "O consentimento de mensagens é inválido.");
  assert.equal(page.document.querySelector(".booking-submit").disabled, false);
  assert.equal(page.document.querySelector(".booking-spinner").hidden, true);
});
