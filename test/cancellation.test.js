const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "pages", "cancelamento.html"), "utf8");
const cancellationScript = fs.readFileSync(path.join(root, "scripts", "cancellation.js"), "utf8");

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      return body;
    }
  };
}

function createPage(cancellationResponse) {
  const dom = new JSDOM(html, {
    url: "http://localhost/cancelamento?token=test-token",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const { window } = dom;
  const calls = [];
  window.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (url.startsWith("/api/appointments/cancellation?")) {
      return jsonResponse(200, {
        appointment: {
          name: "Cliente de teste",
          service: "Corte",
          unit: "Vinhedos",
          professional: "Marco",
          date: "2026-12-01",
          time: "13:00"
        },
        canCancel: true
      });
    }
    if (url === "/api/appointments/cancellation" && options.method === "POST") {
      return cancellationResponse;
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  window.eval(cancellationScript);

  return {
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

async function waitFor(assertion, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (assertion()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(assertion(), "Timed out waiting for cancellation state");
}

test("confirmed cancellation stays successful when its administrative notification fails", async (t) => {
  const page = createPage(jsonResponse(200, {
    ok: true,
    notification: {
      status: "SKIPPED",
      state: "SKIPPED",
      mode: "SIMULATED",
      reason: "REMINDER_QUEUE_CAPACITY"
    }
  }));
  t.after(() => page.close());
  const button = page.document.querySelector("#cancel-appointment");
  await waitFor(() => button.hidden === false);

  click(page.window, button);
  await waitFor(() => button.hidden === true);

  assert.match(page.document.querySelector("#cancellation-status").textContent,
    /Cancelamento confirmado.*Não foi possível notificar a equipe.*horário está cancelado/);
  assert.equal(page.calls.filter(({ url, options }) =>
    url === "/api/appointments/cancellation" && options.method === "POST").length, 1);
});

test("a confirmed cancellation reports queued notifications without claiming they were sent", async (t) => {
  const page = createPage(jsonResponse(200, {
    ok: true,
    notification: {
      status: "PENDING",
      state: "PENDING",
      mode: "REAL",
      type: "ADMIN_CANCELLATION"
    }
  }));
  t.after(() => page.close());
  const button = page.document.querySelector("#cancel-appointment");
  await waitFor(() => button.hidden === false);

  click(page.window, button);
  await waitFor(() => button.hidden === true);

  assert.match(page.document.querySelector("#cancellation-status").textContent,
    /Cancelamento confirmado.*está na fila e ainda não foi enviado/);
  assert.doesNotMatch(page.document.querySelector("#cancellation-status").textContent, /foi enviada|foi entregue/);
});

test("an unsuccessful cancellation response is not presented as a completed cancellation", async (t) => {
  const page = createPage(jsonResponse(200, {
    ok: false,
    error: "Não foi possível cancelar o agendamento."
  }));
  t.after(() => page.close());
  const button = page.document.querySelector("#cancel-appointment");
  await waitFor(() => button.hidden === false);

  click(page.window, button);
  await waitFor(() => page.document.querySelector("#cancellation-status").textContent.includes("Não foi possível cancelar"));

  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.match(page.document.querySelector("#cancellation-status").textContent, /Não foi possível cancelar/);
});
