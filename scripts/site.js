const menuToggle = document.querySelector(".menu-toggle");
const navLinks = document.querySelector(".nav-links");

menuToggle.addEventListener("click", () => {
  const isOpen = menuToggle.getAttribute("aria-expanded") === "true";
  menuToggle.setAttribute("aria-expanded", String(!isOpen));
  menuToggle.setAttribute("aria-label", isOpen ? "Abrir menu" : "Fechar menu");
  navLinks.classList.toggle("is-open", !isOpen);
});

navLinks.addEventListener("click", (event) => {
  if (event.target.closest("a")) {
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "Abrir menu");
    navLinks.classList.remove("is-open");
  }
});

document.querySelector("#year").textContent = new Date().getFullYear();

const { units, services, timeOptions, openingHours } = window.BOOKING_CONFIG;

const modal = document.querySelector("#booking-modal");
const dialog = modal.querySelector(".booking-dialog");
const form = document.querySelector("#booking-form");
const nameInput = document.querySelector("#booking-name");
const phoneInput = document.querySelector("#booking-phone");
const messagingConsentInput = document.querySelector("#booking-messaging-consent");
const unitSelect = document.querySelector("#booking-unit");
const serviceSelect = document.querySelector("#booking-service");
const professionalSelect = document.querySelector("#booking-professional");
const dateInput = document.querySelector("#booking-date");
const timesContainer = document.querySelector("#booking-times");
const summary = document.querySelector("#booking-summary");
const feedback = document.querySelector("#booking-feedback");
const submitButton = form.querySelector(".booking-submit");
const submitLabel = form.querySelector(".booking-submit-label");
const submitSpinner = form.querySelector(".booking-spinner");
const bookingConfigUrl = "/api/booking/config";
let selectedTime = "";
let isSubmitting = false;
let bookingOpener = null;
let bookingConfigPromise = null;
let bookingConfigLoaded = false;
let bookingTimezone = "";

dateInput.disabled = true;

function setBookingFeedback(message, type = "status") {
  feedback.textContent = message;
  feedback.hidden = !message;
  feedback.setAttribute("role", type === "error" ? "alert" : "status");
  feedback.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
  feedback.classList.toggle("is-error", type === "error");
  feedback.classList.toggle("is-success", type === "success");
}

services.forEach((service) => {
  const option = document.createElement("option");
  option.value = service.name;
  option.textContent = `${service.name} — R$ ${service.price.toFixed(2).replace(".", ",")} · ${service.durationMinutes} min`;
  serviceSelect.append(option);
});

function updateBookingProfessionals() {
  const selected = professionalSelect.value;
  const unit = units.find((item) => item.id === unitSelect.value);
  professionalSelect.replaceChildren(new Option("Selecione", ""));
  (unit?.professionals || []).forEach((professional) => {
    professionalSelect.add(new Option(professional, professional));
  });
  if (unit?.professionals.includes(selected)) professionalSelect.value = selected;
}

function updateBookingUnits() {
  const selected = unitSelect.value;
  unitSelect.replaceChildren(new Option("Selecione", ""));
  units.forEach((unit) => unitSelect.add(new Option(unit.label, unit.id)));
  if (units.some((unit) => unit.id === selected)) unitSelect.value = selected;
}

function isValidDateString(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidBookingConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  const isValid =
    Number.isInteger(config.maxAdvanceDays) &&
    config.maxAdvanceDays >= 1 &&
    isValidDateString(config.minDate) &&
    isValidDateString(config.maxDate) &&
    config.minDate <= config.maxDate &&
    config.timezone === "America/Sao_Paulo";
  if (!isValid) return false;

  const [year, month, day] = config.minDate.split("-").map(Number);
  const expectedMaxDate = new Date(Date.UTC(year, month - 1, day + config.maxAdvanceDays))
    .toISOString()
    .slice(0, 10);
  return config.maxDate === expectedMaxDate;
}

async function loadBookingConfig() {
  if (bookingConfigLoaded) return true;
  if (bookingConfigPromise) return bookingConfigPromise;

  dateInput.disabled = true;
  setBookingFeedback("Carregando as datas disponíveis.");
  bookingConfigPromise = (async () => {
    try {
      const response = await fetch(bookingConfigUrl);
      if (!response.ok) throw new Error("Não foi possível carregar a configuração de agendamento.");
      const config = await response.json();
      if (!isValidBookingConfig(config)) throw new Error("A configuração de agendamento recebida é inválida.");

      dateInput.min = config.minDate;
      dateInput.max = config.maxDate;
      bookingTimezone = config.timezone;
      bookingConfigLoaded = true;
      dateInput.disabled = false;
      setBookingFeedback("");
      renderTimes();
      return true;
    } catch {
      dateInput.disabled = true;
      dateInput.removeAttribute("min");
      dateInput.removeAttribute("max");
      timesContainer.innerHTML = "<p class=\"times-message\">Não foi possível carregar as datas disponíveis.</p>";
      setBookingFeedback("Não foi possível carregar as datas para o agendamento. Tente novamente mais tarde.", "error");
      bookingConfigPromise = null;
      return false;
    }
  })();

  return bookingConfigPromise;
}

function isSlotInPast(date, time) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: bookingTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const nowInBookingTimezone = `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`;
  return `${date}T${time}:00` <= nowInBookingTimezone;
}

function getRetryAfterWait(headerValue) {
  if (!headerValue) return "";
  const value = headerValue.trim();
  if (!/^\d+$/.test(value)) return "";
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds)) return "";
  if (seconds <= 0) return "alguns instantes";
  if (seconds < 60) return `${seconds} ${seconds === 1 ? "segundo" : "segundos"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
}

function getRateLimitMessage(response) {
  const wait = getRetryAfterWait(response.headers?.get("Retry-After"));
  return wait
    ? `Recebemos muitas solicitações em pouco tempo. Você poderá tentar novamente em ${wait}.`
    : "Recebemos muitas solicitações em pouco tempo. Aguarde alguns minutos antes de tentar novamente.";
}

function getRateLimitCapacityMessage(response) {
  const wait = getRetryAfterWait(response.headers?.get("Retry-After"));
  return wait
    ? `O serviço de agendamento está temporariamente indisponível. Tente novamente em ${wait}.`
    : "O serviço de agendamento está temporariamente indisponível. Tente novamente mais tarde.";
}

function getNotificationMessage(notification) {
  if (!notification || typeof notification !== "object" || Array.isArray(notification)) {
    return "Não foi possível confirmar o estado da notificação. O agendamento está confirmado.";
  }

  const mode = notification.mode;
  const state = typeof notification.status === "string" && notification.status
    ? notification.status
    : typeof notification.state === "string"
      ? notification.state
      : "";

  if (mode === "NONE" && notification.reason === "CONSENT_NOT_GRANTED") {
    return "Você não autorizou mensagens pelo WhatsApp; nenhuma mensagem foi enviada.";
  }
  if (state === "PENDING" && mode === "SIMULATED") {
    return "Simulação: a confirmação está na fila. Nenhuma mensagem real foi enviada.";
  }
  if (state === "PENDING" && mode === "REAL") {
    return "A confirmação está na fila de envio. A entrega ainda não foi confirmada.";
  }
  if (state === "SKIPPED" && notification.reason === "REMINDERS_DISABLED") {
    return "Seu agendamento está confirmado. A confirmação pelo WhatsApp não foi enfileirada porque o envio está desativado.";
  }
  if (state === "SKIPPED") {
    if (["REMINDER_QUEUE_CAPACITY", "TOKEN_PROTECTION_UNAVAILABLE", "NOTIFICATION_UNAVAILABLE"]
      .includes(notification.reason)) {
      return "Seu agendamento está confirmado, mas a confirmação pelo WhatsApp está temporariamente indisponível. Não é necessário agendar novamente; use o link abaixo para gerenciar seu horário.";
    }
    return "Seu agendamento está confirmado, mas a confirmação pelo WhatsApp não foi enfileirada. Não é necessário agendar novamente; use o link abaixo para gerenciar seu horário.";
  }
  if (mode === "SIMULATED" && ["DELIVERED", "READ"].includes(state)) {
    return "Simulação: nenhuma entrega ou leitura real foi confirmada.";
  }
  if (mode === "SIMULATED" && state === "SENT") {
    return "Simulação: o processamento foi registrado; nenhuma mensagem real foi enviada.";
  }

  const statusMessages = {
    PENDING: "A notificação está na fila e ainda não foi enviada.",
    PROCESSING: "A notificação está sendo processada; a entrega ainda não foi confirmada.",
    RETRY_WAIT: "A notificação aguarda uma nova tentativa; a entrega ainda não foi confirmada.",
    SENT: "A notificação foi enviada ao provedor; a entrega ainda não foi confirmada.",
    DELIVERED: "A notificação foi entregue pelo WhatsApp.",
    READ: "A notificação foi lida pelo destinatário.",
    FAILED: "Não foi possível enviar a notificação pelo WhatsApp.",
    AMBIGUOUS: "O resultado do envio é incerto; não foi possível confirmar a entrega.",
    CANCELED: "O envio da notificação foi cancelado.",
    SKIPPED: "Nenhuma notificação foi enviada para este agendamento."
  };
  const message = statusMessages[state] ||
    "Não foi possível interpretar o estado da notificação. O agendamento está confirmado.";

  if (mode === "SIMULATED") {
    return `Simulação: ${message} Nenhuma mensagem real foi enviada.`;
  }
  if (mode === "REAL") return `Envio real: ${message}`;
  return message;
}

function isClosedSunday() {
  if (!dateInput.value) return false;
  const date = new Date(`${dateInput.value}T12:00:00`);
  return openingHours.closedWeekdays.includes(date.getDay());
}

function updateSummary() {
  const service = services.find((item) => item.name === serviceSelect.value);
  if (!unitSelect.value || !service || !professionalSelect.value || !dateInput.value || !selectedTime) {
    summary.textContent = "Selecione unidade, serviço, profissional, data e horário.";
    return;
  }

  const date = new Date(`${dateInput.value}T12:00:00`).toLocaleDateString("pt-BR");
  summary.textContent = `${unitSelect.value} · ${professionalSelect.value} · ${service.name} (${service.durationMinutes} min) — R$ ${service.price.toFixed(2).replace(".", ",")} · ${date} às ${selectedTime}`;
}

let availabilityRequest = 0;
async function renderTimes() {
  const requestId = ++availabilityRequest;
  timesContainer.replaceChildren();
  selectedTime = "";

  if (!dateInput.value) {
    timesContainer.innerHTML = "<p class=\"times-message\">Escolha uma data para ver os horários.</p>";
    updateSummary();
    return;
  }

  if (isClosedSunday()) {
    timesContainer.textContent = "";
    const message = document.createElement("p");
    message.className = "times-message";
    message.textContent = "A unidade não atende neste dia.";
    timesContainer.append(message);
    updateSummary();
    return;
  }

  if (!unitSelect.value || !professionalSelect.value) {
    const message = document.createElement("p");
    message.className = "times-message";
    message.textContent = "Selecione unidade e profissional para ver os horários.";
    timesContainer.append(message);
    updateSummary();
    return;
  }

  const params = new URLSearchParams({
    date: dateInput.value,
    unit: unitSelect.value,
    professional: professionalSelect.value
  });

  try {
    const response = await fetch(`/api/availability?${params}`);
    const availability = await response.json();
    if (!response.ok) throw new Error(availability.error || "Não foi possível carregar os horários.");
    if (requestId !== availabilityRequest) return;

    timeOptions.forEach((time) => {
      const appointmentOccupied = availability.appointments.some((appointment) =>
        appointment.time === time && appointment.professional === professionalSelect.value
      );
      const blocked = availability.blocks.some((block) =>
        block.professional === professionalSelect.value && (!block.time || block.time === time)
      );
      const passed = isSlotInPast(dateInput.value, time);
      const occupied = appointmentOccupied || blocked || passed;

      const button = document.createElement("button");
      button.type = "button";
      button.className = "time-option";
      button.textContent = time;
      button.disabled = occupied;
      button.setAttribute("aria-pressed", "false");

      if (occupied) {
        button.setAttribute("aria-label", `${time}, horário ocupado`);
      } else {
        button.addEventListener("click", () => {
          timesContainer.querySelectorAll(".time-option").forEach((item) => {
            item.classList.remove("is-selected");
            item.setAttribute("aria-pressed", "false");
          });
          button.classList.add("is-selected");
          button.setAttribute("aria-pressed", "true");
          selectedTime = time;
          if (feedback.classList.contains("is-error")) setBookingFeedback("");
          updateSummary();
        });
      }

      timesContainer.append(button);
    });
    updateSummary();
  } catch {
    if (requestId !== availabilityRequest) return;
    timesContainer.innerHTML = "<p class=\"times-message\">Não foi possível carregar os horários. Tente novamente.</p>";
    setBookingFeedback("Não foi possível carregar os horários. Verifique sua conexão e tente novamente.", "error");
  }
}

function openBooking(event) {
  if (!modal.hidden) return;
  bookingOpener = event.currentTarget;
  modal.hidden = false;
  document.body.classList.add("modal-open");
  renderTimes();
  loadBookingConfig();
  setTimeout(() => nameInput.focus(), 50);
}

function closeBooking() {
  modal.hidden = true;
  document.body.classList.remove("modal-open");
  if (bookingOpener?.isConnected) bookingOpener.focus();
}

document.querySelectorAll("[data-open-booking]").forEach((button) => button.addEventListener("click", openBooking));
document.querySelectorAll("[data-close-booking]").forEach((element) => element.addEventListener("click", closeBooking));

[unitSelect, professionalSelect, serviceSelect].forEach((field) => field.addEventListener("change", () => {
  if (field === unitSelect) updateBookingProfessionals();
  renderTimes();
  updateSummary();
}));
dateInput.addEventListener("change", renderTimes);

document.addEventListener("keydown", (event) => {
  if (modal.hidden) return;

  if (event.key === "Escape") {
    closeBooking();
    return;
  }

  if (event.key !== "Tab") return;
  const focusable = [...dialog.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((element) => element.getClientRects().length > 0);

  if (!focusable.length) {
    event.preventDefault();
    dialog.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!focusable.includes(document.activeElement)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isSubmitting) return;

  if (!bookingConfigLoaded) {
    setBookingFeedback("Não foi possível carregar as datas para o agendamento. Tente novamente mais tarde.", "error");
    return;
  }
  if (!nameInput.value.trim()) {
    setBookingFeedback("Informe seu nome para continuar.", "error");
    nameInput.focus();
    return;
  }
  if (!selectedTime) {
    setBookingFeedback("Selecione um horário disponível para continuar.", "error");
    timesContainer.focus();
    return;
  }

  const appointment = {
    name: nameInput.value.trim(),
    unit: unitSelect.value,
    service: serviceSelect.value,
    professional: professionalSelect.value,
    phone: phoneInput.value.trim(),
    date: dateInput.value,
    time: selectedTime
  };
  if (messagingConsentInput.checked) {
    const policyVersion = messagingConsentInput.dataset.policyVersion;
    if (!policyVersion) {
      setBookingFeedback("Não foi possível registrar a versão do consentimento. Desmarque a opção para agendar sem mensagens.", "error");
      messagingConsentInput.focus();
      return;
    }
    appointment.messagingConsent = {
      granted: true,
      channels: ["WHATSAPP"],
      policyVersion
    };
  }

  isSubmitting = true;
  submitButton.disabled = true;
  submitButton.setAttribute("aria-label", "Enviando agendamento");
  submitLabel.textContent = "Enviando agendamento...";
  submitSpinner.hidden = false;
  form.setAttribute("aria-busy", "true");
  setBookingFeedback("Enviando seu agendamento. Aguarde a confirmação.");
  dialog.focus();

  try {
    const response = await fetch("/api/appointments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(appointment)
    });
    let result;
    try {
      result = await response.json();
    } catch {
      result = null;
    }
    const hasResponseObject = result && typeof result === "object" && !Array.isArray(result);
    const apiError = hasResponseObject && typeof result.error === "string" ? result.error : "";
    const apiCode = hasResponseObject && typeof result.code === "string" ? result.code : "";
    if (!response.ok) {
      if (response.status === 409 && apiCode === "ACTIVE_APPOINTMENT_LIMIT") {
        throw new Error("Este telefone já atingiu o limite de agendamentos ativos. Cancele um agendamento existente antes de fazer outro.");
      }
      if (response.status === 409) {
        await renderTimes();
        throw new Error(apiError || "Este horário acabou de ser reservado. Escolha outro horário disponível.");
      }
      if (response.status === 429) {
        if (apiCode && apiCode !== "RATE_LIMITED") {
          throw new Error("Não foi possível confirmar a limitação temporária. Tente novamente mais tarde.");
        }
        throw new Error(getRateLimitMessage(response));
      }
      if (response.status === 503 && apiCode === "RATE_LIMIT_CAPACITY") {
        throw new Error(getRateLimitCapacityMessage(response));
      }
      if (!hasResponseObject) {
        throw new Error("O servidor retornou uma resposta inválida. Tente novamente.");
      }
      throw new Error(apiError || "Não foi possível confirmar o agendamento.");
    }
    if (response.status !== 201 || !hasResponseObject || result.ok !== true ||
        typeof result.cancellationToken !== "string" || !result.cancellationToken) {
      throw new Error("Não foi possível confirmar o resultado do agendamento. Entre em contato com a unidade antes de enviar outra solicitação.");
    }

    const date = new Date(`${appointment.date}T12:00:00`).toLocaleDateString("pt-BR");
    form.reset();
    selectedTime = "";
    updateBookingUnits();
    updateBookingProfessionals();
    await renderTimes();
    const confirmation = document.createElement("div");
    const status = document.createElement("p");
    status.textContent = `Seu horário foi reservado para ${date} às ${appointment.time}, na unidade ${appointment.unit}, com ${appointment.professional}. Serviço: ${appointment.service}.`;
    confirmation.append(status);
    const delivery = document.createElement("p");
    delivery.textContent = getNotificationMessage(result.notification);
    confirmation.append(delivery);
    const cancellationLink = document.createElement("a");
    cancellationLink.href = `/cancelar?token=${encodeURIComponent(result.cancellationToken)}`;
    cancellationLink.textContent = "Gerenciar ou cancelar agendamento";
    confirmation.append(cancellationLink);
    summary.replaceChildren(confirmation);
    setBookingFeedback("Agendamento confirmado! Confira os detalhes e o link de gerenciamento abaixo.", "success");
  } catch (error) {
    const message = error instanceof TypeError
      ? "Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente."
      : error.message;
    setBookingFeedback(message, "error");
  } finally {
    isSubmitting = false;
    submitButton.disabled = false;
    submitButton.removeAttribute("aria-label");
    submitLabel.textContent = "Confirmar agendamento";
    submitSpinner.hidden = true;
    form.removeAttribute("aria-busy");
  }
});

updateBookingUnits();
updateBookingProfessionals();

updateBookingUnits();
