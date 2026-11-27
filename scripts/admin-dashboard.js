const { units, timeOptions } = window.BOOKING_CONFIG;
const unitSelect = document.querySelector("#admin-unit");
const blockTimeSelect = document.querySelector("#block-time");
const agendaDate = document.querySelector("#agenda-date");
const agendaProfessional = document.querySelector("#agenda-professional");
const agendaList = document.querySelector("#agenda-list");
const blockedList = document.querySelector("#blocked-list");
let adminMode = false;
let currentSessionProfessional = "";
let remindersController = null;
let financialController = null;
let agendaRenderRequest = 0;
let blocksRenderRequest = 0;

timeOptions.forEach((time) => blockTimeSelect.add(new Option(time, time)));

const today = new Date();
const localToday = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().split("T")[0];
agendaDate.value = localToday;
document.querySelector("#block-date").value = localToday;
document.querySelector("#block-time-date").value = localToday;
agendaDate.min = localToday;
document.querySelector("#block-date").min = localToday;
document.querySelector("#block-time-date").min = localToday;

async function apiRequest(url, options = {}) {
  const requestBody = options.body && typeof options.body !== "string"
    ? JSON.stringify(options.body)
    : options.body;
  const response = await fetch(url, {
    ...options,
    body: requestBody,
    headers: {
      ...(requestBody ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  let result;
  try {
    result = await response.json();
  } catch {
    const error = new Error(response.ok
      ? "A API retornou uma resposta inválida."
      : "A solicitação não foi concluída.");
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    if (response.status === 401) window.location.href = "admin.html";
    const errorData = result && typeof result === "object" && !Array.isArray(result) ? result : {};
    const error = new Error(errorData.error || "A solicitação não foi concluída.");
    error.status = response.status;
    error.code = errorData.code;
    error.field = errorData.field;
    throw error;
  }
  return result;
}

function showError(container, error) {
  console.error(error);
  const message = document.createElement("p");
  message.className = "times-message";
  message.textContent = error.message;
  container.replaceChildren(message);
}

function addTextElement(parent, tagName, text) {
  const element = document.createElement(tagName);
  element.textContent = text;
  parent.append(element);
  return element;
}

function getPresenceDescription(appointment) {
  const status = remindersController.presenceLabel(appointment.presenceStatus);
  const details = [status];
  if (appointment.presenceStatus === "CONFIRMED" && typeof appointment.presenceConfirmedAt === "string") {
    const confirmedAt = new Date(appointment.presenceConfirmedAt);
    if (Number.isFinite(confirmedAt.getTime())) {
      details.push(`confirmada em ${new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "America/Sao_Paulo"
      }).format(confirmedAt)}`);
    }
  }
  const sourceLabels = { WHATSAPP: "WhatsApp", SITE: "site" };
  if (Object.hasOwn(sourceLabels, appointment.presenceSource)) {
    details.push(`origem: ${sourceLabels[appointment.presenceSource]}`);
  }
  return details.join(" · ");
}

async function getAppointments() {
  const params = new URLSearchParams({
    date: agendaDate.value,
    unit: unitSelect.value,
    professional: adminMode ? agendaProfessional.value : currentSessionProfessional
  });
  const result = await apiRequest(`/api/admin/appointments?${params}`);
  return result.appointments;
}

async function getBlocks() {
  const params = new URLSearchParams({
    unit: unitSelect.value,
    professional: adminMode ? agendaProfessional.value : currentSessionProfessional
  });
  const result = await apiRequest(`/api/admin/blocks?${params}`);
  return result.blocks;
}

function closeFinancialOverlays() {
  document.querySelectorAll("#finance-operation-dialog, #finance-form-dialog").forEach((dialog) => { if (dialog.open) dialog.close(); });
  const side = document.querySelector("#finance-context-side-panel");
  side?.classList.remove("is-open");
  side?.setAttribute("aria-hidden", "true");
}

document.addEventListener("click", (event) => {
  if (event.target.closest("[data-finance-dialog-close], [data-finance-form-close]")) {
    closeFinancialOverlays();
  } else if (event.target.closest("[data-finance-side-close]")) {
    const side = document.querySelector("#finance-context-side-panel");
    side?.classList.remove("is-open");
    side?.setAttribute("aria-hidden", "true");
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeFinancialOverlays();
});

function showApp(session) {
  currentSessionProfessional = session.professional;
  document.querySelector("#admin-greeting").textContent = `Olá, ${session.professional}`;
  document.querySelector("#admin-role").textContent = session.professional === "Administrador"
    ? "Visão geral da barbearia"
    : "Painel do barbeiro";

  adminMode = session.professional === "Administrador";
  const reelsTab = document.querySelector("#reels-tab");
  if (reelsTab) reelsTab.hidden = !adminMode;
  document.querySelector("#reminders-tab").hidden = !adminMode;
  document.querySelector("#finance-tab").hidden = !window.FinancialDashboard;
  document.querySelector("#finance-sidebar-menu").hidden = !window.FinancialDashboard;
  const professionalFinanceSections = new Set(["overview", "operations", "revenues", "receivables", "commissions", "cash", "inventory"]);
  document.querySelectorAll("[data-finance-section]").forEach((button) => { button.hidden = !adminMode && !professionalFinanceSections.has(button.dataset.financeSection); });
  remindersController = window.AdminReminders.createController({
    apiRequest,
    isAdmin: () => adminMode
  });
  financialController = window.FinancialDashboard
    ? window.FinancialDashboard.controller({ apiRequest, units, professionalName: session.professional, isAdmin: () => adminMode })
    : null;
  if (window.FinancialUX) window.FinancialUX.attach({ apiRequest, units, isAdmin: () => adminMode });
  if (window.FinancialWorkspace) window.FinancialWorkspace.attach({ apiRequest, units, isAdmin: () => adminMode });
  if (window.FinancialOperationsController) window.FinancialOperationsController.attach({ apiRequest, units, isAdmin: () => adminMode });
  const availableUnits = units.filter((unit) =>
    adminMode || unit.professionals.includes(session.professional)
  );
  unitSelect.replaceChildren(...availableUnits.map((unit) => new Option(unit.label, unit.id)));
  unitSelect.value = availableUnits[0].id;
  updateAgendaProfessionals();
}

function updateAgendaProfessionals() {
  const selected = agendaProfessional.value;
  const unit = units.find((item) => item.id === unitSelect.value);
  const options = unit.professionals.map((professional) => new Option(professional, professional));
  if (adminMode) options.unshift(new Option("Todos os profissionais", "Todos"));
  agendaProfessional.replaceChildren(...options);
  agendaProfessional.value = options.some((option) => option.value === selected)
    ? selected
    : (adminMode ? "Todos" : unit.professionals[0]);
}

async function renderAgenda() {
  const requestId = ++agendaRenderRequest;
  agendaList.replaceChildren();
  try {
    const [appointments, blocks] = await Promise.all([getAppointments(), getBlocks()]);
    if (requestId !== agendaRenderRequest) return;
    const unit = units.find((item) => item.id === unitSelect.value);
    const selectedProfessionals = agendaProfessional.value === "Todos"
      ? unit.professionals
      : [agendaProfessional.value];
    timeOptions.forEach((time) => selectedProfessionals.forEach((professional) => {
      const appointment = appointments.find((item) =>
        item.time === time && item.professional === professional
      );
      const blocked = blocks.some((block) =>
        block.date === agendaDate.value &&
        block.professional === professional &&
        (!block.time || block.time === time)
      );
      const slot = document.createElement("article");
      slot.className = "agenda-slot";
      const slotTime = addTextElement(slot, "div", time);
      slotTime.className = "agenda-slot-time";
      const info = document.createElement("div");
      info.className = "agenda-slot-info";
      slot.append(info);

      if (appointment) {
        addTextElement(info, "strong", appointment.name);
        addTextElement(
          info,
          "span",
          `${appointment.service} · R$ ${Number(appointment.price).toFixed(2).replace(".", ",")} · ${appointment.professional}`
        );
        if (typeof appointment.presenceStatus === "string") {
          const description = getPresenceDescription(appointment);
          const presence = addTextElement(info, "span", description);
          presence.className = "appointment-presence";
          presence.setAttribute("aria-label", description);
        }
        addTextElement(info, "span", appointment.phone ? `WhatsApp: +${appointment.phone}` : "Telefone não informado");
        const cancel = addTextElement(info, "button", "Cancelar agendamento");
        cancel.className = "cancel-appointment";
        cancel.type = "button";
        cancel.addEventListener("click", async () => {
          try {
            await apiRequest(`/api/admin/appointments/${appointment.id}`, { method: "DELETE" });
            await renderAgenda();
          } catch (error) {
            showError(agendaList, error);
          }
        });
      } else if (blocked) {
        slot.classList.add("is-blocked");
        addTextElement(info, "strong", "Indisponível");
        addTextElement(info, "span", `Horário bloqueado · ${professional}`);
      } else {
        slot.classList.add("is-free");
        addTextElement(info, "strong", "Disponível");
        addTextElement(info, "span", professional);
      }

      agendaList.append(slot);
    }));
  } catch (error) {
    if (requestId === agendaRenderRequest) showError(agendaList, error);
  }
}

function currentProfessional() {
  return agendaProfessional.value;
}

async function createBlock(date, time) {
  const professional = currentProfessional();
  if (professional === "Todos") {
    showError(blockedList, new Error("Selecione um profissional para criar um bloqueio."));
    return;
  }

  try {
    await apiRequest("/api/admin/blocks", {
      method: "POST",
      body: JSON.stringify({
        date,
        time,
        unit: unitSelect.value,
        professional
      })
    });
    await Promise.all([renderBlocks(), renderAgenda()]);
  } catch (error) {
    showError(blockedList, error);
  }
}

async function renderBlocks() {
  const requestId = ++blocksRenderRequest;
  blockedList.replaceChildren();
  try {
    const blocks = await getBlocks();
    if (requestId !== blocksRenderRequest) return;
    if (!blocks.length) {
      addTextElement(blockedList, "p", "Nenhum bloqueio ativo.").className = "times-message";
      return;
    }

    blocks.forEach((block) => {
      const date = new Date(`${block.date}T12:00:00`).toLocaleDateString("pt-BR");
      const item = document.createElement("div");
      item.className = "blocked-item";
      const label = document.createElement("span");
      label.textContent = `${block.professional} · ${date} · ${block.time || "Dia inteiro"} · ${block.unit}`;
      const remove = addTextElement(item, "button", "Remover");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/admin/blocks/${block.id}`, { method: "DELETE" });
          await Promise.all([renderBlocks(), renderAgenda()]);
        } catch (error) {
          showError(blockedList, error);
        }
      });
      item.prepend(label);
      blockedList.append(item);
    });
  } catch (error) {
    if (requestId === blocksRenderRequest) showError(blockedList, error);
  }
}

document.querySelector("#admin-logout").addEventListener("click", async () => {
  try {
    await apiRequest("/api/admin/logout", { method: "POST" });
    window.location.href = "admin.html";
  } catch (error) {
    showError(agendaList, error);
  }
});

const adminTabs = [...document.querySelectorAll("[data-admin-view]")];

const mobileMenuToggle = document.querySelector("#mobile-menu-toggle");
const adminNavigation = document.querySelector("#admin-navigation");
mobileMenuToggle?.addEventListener("click", () => {
  const open = !adminNavigation.classList.contains("is-open");
  adminNavigation.classList.toggle("is-open", open);
  mobileMenuToggle.setAttribute("aria-expanded", String(open));
});
adminNavigation?.addEventListener("click", (event) => {
  if (event.target.closest("button") && !event.target.closest(".finance-nav-toggle") && (window.matchMedia?.("(max-width: 900px)")?.matches ?? false)) {
    adminNavigation.classList.remove("is-open");
    mobileMenuToggle?.setAttribute("aria-expanded", "false");
  }
});

function activateAdminView(button, focus = false) {
  if (!button || button.hidden) return;
  adminTabs.forEach((tab) => {
    const selected = tab === button;
    tab.classList.toggle("is-active", selected);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.querySelector(`#${tab.getAttribute("aria-controls")}`).hidden = !selected;
  });
  if (focus) button.focus();
  if (button.dataset.adminView === "reels" && adminMode) window.AdminReels?.load(apiRequest);
  if (button.dataset.adminView === "reminders" && adminMode) remindersController.load();
  if (button.dataset.adminView === "finance" && financialController) financialController.load();
}

adminTabs.forEach((button) => {
  button.addEventListener("click", () => activateAdminView(button));
});

document.querySelector('[role="tablist"]').addEventListener("keydown", (event) => {
  const tabs = adminTabs.filter((tab) => !tab.hidden);
  const currentIndex = tabs.indexOf(document.activeElement);
  if (currentIndex < 0) return;

  let nextIndex;
  if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
  else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = tabs.length - 1;
  else return;

  event.preventDefault();
  activateAdminView(tabs[nextIndex], true);
});

agendaDate.addEventListener("change", renderAgenda);
agendaProfessional.addEventListener("change", () => {
  renderAgenda();
  renderBlocks();
});
unitSelect.addEventListener("change", () => {
  updateAgendaProfessionals();
  renderAgenda();
  renderBlocks();
});

document.querySelector("#block-full-day").addEventListener("click", () => {
  createBlock(document.querySelector("#block-date").value, null);
});
document.querySelector("#block-specific-time").addEventListener("click", () => {
  createBlock(
    document.querySelector("#block-time-date").value,
    document.querySelector("#block-time").value
  );
});

apiRequest("/api/admin/session")
  .then(async (session) => {
    showApp(session);
    await Promise.all([renderAgenda(), renderBlocks()]);
  })
  .catch((error) => {
    if (!window.location.pathname.endsWith("/admin.html")) {
      console.error(error);
      window.location.href = "admin.html";
    }
  });
