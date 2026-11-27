(function (window, document) {
  const statusLabels = {
    PENDING: "Pendente",
    PROCESSING: "Em processamento",
    RETRY_WAIT: "Aguardando nova tentativa",
    SENT: "Enviada — sem confirmação de entrega",
    DELIVERED: "Entregue",
    READ: "Lida",
    FAILED: "Falha confirmada",
    AMBIGUOUS: "Resultado incerto",
    CANCELED: "Cancelada",
    SKIPPED: "Ignorada"
  };
  const typeLabels = {
    CONFIRMATION: "Confirmação",
    REMINDER_24H: "Lembrete de 24 horas",
    REMINDER_1H: "Lembrete de 2 horas",
    PRESENCE_CONFIRMED: "Resposta de presença confirmada",
    CANCELLATION_RESPONSE: "Resposta de cancelamento",
    ADMIN_CANCELLATION: "Cancelamento ao administrador"
  };
  const presenceLabels = {
    PENDING: "Aguardando confirmação de presença",
    CONFIRMED: "Presença confirmada",
    CANCELED: "Presença cancelada",
    EXPIRED: "Confirmação de presença expirada"
  };
  const pageSizeDefault = 50;
  const reminderTimezone = "America/Sao_Paulo";

  function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function isCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function isIntegerInRange(value, minimum, maximum) {
    return Number.isInteger(value) && value >= minimum && value <= maximum;
  }

  function isValidConfig(config) {
    return isRecord(config) &&
      typeof config.enabled === "boolean" &&
      typeof config.simulation === "boolean" &&
      config.timezone === reminderTimezone &&
      typeof config.adminRecipientConfigured === "boolean" &&
      typeof config.tokenProtectionConfigured === "boolean" &&
      typeof config.confirmationEnabled === "boolean" &&
      typeof config.presenceConfirmationEnabled === "boolean" &&
      typeof config.whatsappCancellationEnabled === "boolean" &&
      typeof config.reminder24hEnabled === "boolean" &&
      typeof config.reminder1hEnabled === "boolean" &&
      typeof config.adminCancellationNotificationEnabled === "boolean" &&
      isIntegerInRange(config.reminder24hLeadMinutes, 60, 2880) &&
      isIntegerInRange(config.reminder1hLeadMinutes, 15, 720) &&
      config.reminder24hLeadMinutes > config.reminder1hLeadMinutes &&
      isIntegerInRange(config.maxAttempts, 1, 10) &&
      isIntegerInRange(config.retryBaseSeconds, 5, 3600) &&
      isIntegerInRange(config.maxMessagesPerMinute, 1, 120) &&
      isIntegerInRange(config.lateProcessingGraceMinutes, 0, 60) &&
      isIntegerInRange(config.maxPendingJobs, 100, 100000);
  }

  function createController({ apiRequest, isAdmin }) {
    const configStatus = document.querySelector("#reminder-config-status");
    const metricsStatus = document.querySelector("#metrics-status");
    const notificationStatus = document.querySelector("#notification-status");
    const settingsForm = document.querySelector("#reminder-settings-form");
    const coreSettings = document.querySelector("#reminder-core-settings");
    const advancedSettings = document.querySelector("#reminder-advanced-settings");
    const saveButton = document.querySelector("#save-reminder-settings");
    const saveLabel = document.querySelector("#save-reminder-label");
    const saveSpinner = document.querySelector("#save-reminder-spinner");
    const modeLabel = document.querySelector("#reminder-mode");
    const tokenProtectionStatus = document.querySelector("#token-protection-status");
    const notificationForm = document.querySelector("#notification-filter-form");
    const notificationHistory = document.querySelector("#notification-history-card");
    const notificationList = document.querySelector("#notification-list");
    const notificationTable = document.querySelector("#notification-table-wrap");
    const notificationEmpty = document.querySelector("#notification-empty");
    const previousButton = document.querySelector("#notification-previous");
    const nextButton = document.querySelector("#notification-next");
    const pageStatus = document.querySelector("#notification-page-status");
    const pageSizeSelect = document.querySelector("#notification-page-size");
    const configInputs = {
      enabled: document.querySelector("#reminders-enabled"),
      confirmationEnabled: document.querySelector("#confirmation-enabled"),
      presenceConfirmationEnabled: document.querySelector("#presence-confirmation-enabled"),
      whatsappCancellationEnabled: document.querySelector("#whatsapp-cancellation-enabled"),
      reminder24hEnabled: document.querySelector("#reminder-24h-enabled"),
      reminder1hEnabled: document.querySelector("#reminder-1h-enabled"),
      adminCancellationNotificationEnabled: document.querySelector("#admin-cancellation-notification-enabled"),
      reminder24hLeadMinutes: document.querySelector("#reminder-24h-lead"),
      reminder1hLeadMinutes: document.querySelector("#reminder-1h-lead"),
      maxAttempts: document.querySelector("#reminder-max-attempts"),
      retryBaseSeconds: document.querySelector("#reminder-retry-base"),
      maxMessagesPerMinute: document.querySelector("#reminder-max-per-minute"),
      maxPendingJobs: document.querySelector("#reminder-max-pending-jobs"),
      lateProcessingGraceMinutes: document.querySelector("#reminder-late-grace")
    };
    const editableConfigFields = Object.keys(configInputs);
    const metricElements = {
      sent: document.querySelector("#metric-sent"),
      delivered: document.querySelector("#metric-delivered"),
      pending: document.querySelector("#metric-pending"),
      failed: document.querySelector("#metric-failed"),
      presences: document.querySelector("#metric-presences"),
      cancellations: document.querySelector("#metric-whatsapp-cancellations")
    };
    const queuePressureElements = {
      pending: document.querySelector("#queue-pressure-pending"),
      capacity: document.querySelector("#queue-pressure-capacity"),
      utilization: document.querySelector("#queue-pressure-utilization"),
      progress: document.querySelector("#queue-pressure-progress"),
      state: document.querySelector("#queue-pressure-state")
    };
    let currentConfig = null;
    let configPromise = null;
    let dashboardPromise = null;
    let isSaving = false;
    let notificationPage = 1;
    let notificationTotal = 0;
    let notificationRequestId = 0;
    let metricsRequestId = 0;
    let notificationPageSize = pageSizeDefault;
    let activeNotificationRequest = null;
    let activeMetricsRequest = null;

    function setStatus(element, message, type = "status") {
      element.textContent = message;
      element.classList.toggle("is-error", type === "error");
      element.classList.toggle("is-success", type === "success");
    }

    function setConfigControlsDisabled(disabled) {
      coreSettings.disabled = disabled;
      advancedSettings.disabled = disabled;
      saveButton.disabled = disabled || isSaving;
      if (!disabled && currentConfig) {
        configInputs.enabled.disabled = !currentConfig.simulation && !currentConfig.enabled;
      }
    }

    function populateProfessionalFilter() {
      const select = document.querySelector("#notification-professional-filter");
      const units = window.BOOKING_CONFIG && window.BOOKING_CONFIG.units;
      if (!Array.isArray(units)) throw new Error("A lista de profissionais não está disponível.");
      const professionals = [...new Set(units.flatMap((unit) =>
        Array.isArray(unit.professionals) ? unit.professionals : []
      ))];
      select.replaceChildren(new Option("Todos os profissionais", ""));
      professionals.forEach((professional) => {
        select.add(new Option(professional, professional));
      });
    }

    function updateModeLabel(config) {
      modeLabel.classList.toggle("is-simulated", config.simulation);
      modeLabel.classList.toggle("is-real", !config.simulation);
      modeLabel.textContent = config.simulation
        ? "Modo de envio: SIMULADO. Nenhuma mensagem real será enviada."
        : "Modo de envio: REAL, conforme configuração validada pelo servidor.";
      document.querySelector("#reminder-timezone").textContent = config.timezone;
      const admin = config.adminRecipientConfigured ? "administrador configurado" : "administrador não configurado";
      const operational = config.operationalRecipientsConfigured ? "destinatário operacional válido disponível" : "nenhum destinatário operacional válido disponível";
      document.querySelector("#admin-recipient-note").textContent = `${admin}; ${operational}. O frontend não recebe nem altera esses telefones.`;
    }

    function updateTokenProtectionStatus(configured) {
      tokenProtectionStatus.classList.remove("is-warning", "is-success");
      if (typeof configured !== "boolean") {
        tokenProtectionStatus.textContent = "O estado da proteção de tokens está ausente ou inválido. Os agendamentos continuam funcionando, mas não foi possível confirmar essa proteção.";
        tokenProtectionStatus.classList.add("is-warning");
        return;
      }
      if (configured) {
        tokenProtectionStatus.textContent = "Proteção de tokens configurada.";
        tokenProtectionStatus.classList.add("is-success");
        return;
      }
      tokenProtectionStatus.textContent = "Proteção de tokens indisponível. Os agendamentos continuam funcionando; notificações que dependem dessa proteção não poderão ser enfileiradas.";
      tokenProtectionStatus.classList.add("is-warning");
    }

    function fillSettings(config) {
      Object.entries(configInputs).forEach(([key, input]) => {
        input.checked = typeof config[key] === "boolean" ? config[key] : input.checked;
        if (typeof config[key] === "number") input.value = String(config[key]);
      });
      currentConfig = config;
      updateModeLabel(config);
      updateTokenProtectionStatus(config.tokenProtectionConfigured);
      setConfigControlsDisabled(false);
    }

    function configErrorMessage(error) {
      if (error.status === 404) return "A API de lembretes ainda não está disponível.";
      return error.message || "Não foi possível carregar as configurações.";
    }

    async function loadConfig() {
      if (!isAdmin()) return;
      if (configPromise) return configPromise;

      setConfigControlsDisabled(true);
      modeLabel.classList.remove("is-real", "is-simulated");
      modeLabel.textContent = "Modo de envio: carregando";
      tokenProtectionStatus.textContent = "Verificando a proteção de tokens.";
      tokenProtectionStatus.classList.remove("is-warning", "is-success");
      setStatus(configStatus, "Carregando configurações.");
      let configurationReceived = false;
      configPromise = (async () => {
        try {
          const config = await apiRequest("/api/admin/reminders/config");
          configurationReceived = true;
          updateTokenProtectionStatus(
            isRecord(config) && typeof config.tokenProtectionConfigured === "boolean"
              ? config.tokenProtectionConfigured
              : null
          );
          if (!isValidConfig(config)) throw new Error("A API retornou uma configuração de lembretes inválida.");
          fillSettings(config);
          setStatus(configStatus, "Configurações carregadas.");
        } catch (error) {
          if (!configurationReceived) updateTokenProtectionStatus(null);
          currentConfig = null;
          setConfigControlsDisabled(true);
          modeLabel.classList.remove("is-real", "is-simulated");
          modeLabel.textContent = "Modo de envio: indisponível";
          setStatus(configStatus, configErrorMessage(error), "error");
        }
      })().finally(() => {
        configPromise = null;
      });
      return configPromise;
    }

    function metricCount(metrics, key, status) {
      if (!isRecord(metrics)) return null;
      if (isRecord(metrics.byType)) {
        const groups = Object.values(metrics.byType);
        const counts = groups.filter((group) => isRecord(group) && isCount(group[key]));
        if (counts.length) return counts.reduce((total, group) => total + group[key], 0);
      }
      if (isRecord(metrics.byStatus) && Object.hasOwn(metrics.byStatus, status) &&
          isCount(metrics.byStatus[status])) return metrics.byStatus[status];
      if (isRecord(metrics.byType) && Object.keys(metrics.byType).length === 0) return 0;
      return null;
    }

    function renderMetrics(metrics, selectedMode) {
      const values = {
        sent: metricCount(metrics, "sent", "SENT"),
        delivered: selectedMode === "SIMULATED" ? 0 : metricCount(metrics, "delivered", "DELIVERED"),
        pending: metricCount(metrics, "queued", "PENDING"),
        failed: metricCount(metrics, "failed", "FAILED"),
        presences: metrics.presenceConfirmed,
        cancellations: metrics.canceledByWhatsApp
      };
      Object.entries(metricElements).forEach(([key, element]) => {
        const value = values[key];
        element.textContent = value === null ? "—" : value.toLocaleString("pt-BR");
        element.setAttribute("aria-label", value === null ? "Métrica não fornecida pela API" : String(value));
      });
      document.querySelector("#metric-sent-note").textContent = selectedMode === "SIMULATED"
        ? "Registros processados em simulação; nenhuma mensagem real foi enviada."
        : selectedMode === "REAL"
          ? "Aceitas pelo provedor; isso não significa que foram entregues."
          : "Inclui registros simulados; SENT não comprova envio externo.";
    }

    function isValidQueuePressure(queuePressure) {
      return isRecord(queuePressure) &&
        isCount(queuePressure.pending) &&
        isIntegerInRange(queuePressure.capacity, 100, 100000) &&
        typeof queuePressure.utilization === "number" &&
        Number.isFinite(queuePressure.utilization) &&
        queuePressure.utilization >= 0;
    }

    function renderQueuePressure(queuePressure) {
      const percent = queuePressure.utilization * 100;
      queuePressureElements.pending.textContent = queuePressure.pending.toLocaleString("pt-BR");
      queuePressureElements.capacity.textContent = queuePressure.capacity.toLocaleString("pt-BR");
      queuePressureElements.utilization.textContent =
        `${percent.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
      queuePressureElements.progress.value = Math.min(100, percent);
      queuePressureElements.progress.setAttribute("aria-valuetext",
        `${percent.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% da capacidade global`);
      queuePressureElements.progress.hidden = false;
      queuePressureElements.state.textContent = queuePressure.pending >= queuePressure.capacity
        ? "Estado operacional: capacidade da fila atingida ou excedida."
        : "Estado operacional: fila abaixo da capacidade configurada.";
      queuePressureElements.state.classList.remove("is-error");
    }

    function clearQueuePressure(message = "Estado operacional da fila indisponível.") {
      queuePressureElements.pending.textContent = "—";
      queuePressureElements.capacity.textContent = "—";
      queuePressureElements.utilization.textContent = "—";
      queuePressureElements.progress.hidden = true;
      queuePressureElements.progress.removeAttribute("aria-valuetext");
      queuePressureElements.state.textContent = message;
      queuePressureElements.state.classList.add("is-error");
    }

    function currentFilters() {
      return {
        professional: document.querySelector("#notification-professional-filter").value,
        mode: document.querySelector("#notification-mode-filter").value
      };
    }

    function parseLocalDateTime(value) {
      const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
      if (!match) throw new Error("Informe datas e horários válidos para o período.");
      const [, yearText, monthText, dayText, hourText, minuteText] = match;
      const fields = {
        year: Number(yearText),
        month: Number(monthText),
        day: Number(dayText),
        hour: Number(hourText),
        minute: Number(minuteText)
      };
      const date = new Date(0);
      date.setUTCFullYear(fields.year, fields.month - 1, fields.day);
      date.setUTCHours(0, 0, 0, 0);
      if (date.getUTCFullYear() !== fields.year ||
          date.getUTCMonth() !== fields.month - 1 ||
          date.getUTCDate() !== fields.day ||
          fields.hour > 23 || fields.minute > 59) {
        throw new Error("Informe datas e horários válidos para o período.");
      }
      return fields;
    }

    function utcTimestamp(year, month, day, hour, minute, second) {
      const date = new Date(0);
      date.setUTCFullYear(year, month - 1, day);
      date.setUTCHours(hour, minute, second, 0);
      return date.getTime();
    }

    function zonedParts(timestamp) {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: reminderTimezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
      }).formatToParts(new Date(timestamp));
      return Object.fromEntries(parts
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, Number(part.value)]));
    }

    function localDateTimeToUtc(fields, finalMinute = false) {
      const second = finalMinute ? 59 : 0;
      const millisecond = finalMinute ? 999 : 0;
      const target = utcTimestamp(
        fields.year, fields.month, fields.day, fields.hour, fields.minute, second
      ) + millisecond;
      let timestamp = target;

      for (let attempt = 0; attempt < 4; attempt += 1) {
        const parts = zonedParts(timestamp);
        const wallTime = utcTimestamp(
          parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second
        );
        const offset = wallTime - Math.floor(timestamp / 1000) * 1000;
        const adjusted = target - offset;
        if (adjusted === timestamp) break;
        timestamp = adjusted;
      }

      const actual = zonedParts(timestamp);
      const actualWallTime = utcTimestamp(
        actual.year, actual.month, actual.day, actual.hour, actual.minute, actual.second
      );
      const expectedWallTime = utcTimestamp(
        fields.year, fields.month, fields.day, fields.hour, fields.minute, second
      );
      if (actualWallTime !== expectedWallTime ||
          new Date(timestamp).getUTCMilliseconds() !== millisecond) {
        throw new Error("O horário selecionado não existe no fuso America/Sao_Paulo.");
      }
      return new Date(timestamp).toISOString();
    }

    function getDateRange() {
      const fromInput = document.querySelector("#notification-from").value;
      const toInput = document.querySelector("#notification-to").value;
      const fromFields = fromInput ? parseLocalDateTime(fromInput) : null;
      const toFields = toInput ? parseLocalDateTime(toInput) : null;
      if (fromInput && toInput && fromInput > toInput) {
        throw new Error("O início do período deve ser anterior ao fim.");
      }
      return {
        from: fromFields ? localDateTimeToUtc(fromFields) : "",
        to: toFields ? localDateTimeToUtc(toFields, true) : ""
      };
    }

    async function loadMetrics() {
      if (!isAdmin()) return;
      let range;
      try {
        range = getDateRange();
      } catch (error) {
        metricsRequestId += 1;
        Object.values(metricElements).forEach((element) => {
          element.textContent = "—";
          element.setAttribute("aria-label", "Métrica indisponível para o período");
        });
        clearQueuePressure();
        setStatus(metricsStatus, error.message, "error");
        return;
      }
      const params = new URLSearchParams();
      if (range.from) params.set("from", range.from);
      if (range.to) params.set("to", range.to);
      const filters = currentFilters();
      if (filters.mode) params.set("mode", filters.mode);
      if (filters.professional) params.set("professional", filters.professional);
      const query = params.toString();
      if (activeMetricsRequest && activeMetricsRequest.id === metricsRequestId &&
          activeMetricsRequest.query === query) {
        return activeMetricsRequest.promise;
      }
      const requestId = ++metricsRequestId;
      setStatus(metricsStatus, "Carregando indicadores.");
      const request = (async () => {
        try {
          const url = `/api/admin/notifications/metrics${query ? `?${query}` : ""}`;
          const metrics = await apiRequest(url);
          if (requestId !== metricsRequestId) return;
          if (!isRecord(metrics) || !isRecord(metrics.byType) || !isRecord(metrics.byStatus) ||
              !isCount(metrics.presenceConfirmed) || !isCount(metrics.canceledByWhatsApp) ||
              !isValidQueuePressure(metrics.queuePressure) ||
              metrics.from !== (range.from || null) || metrics.to !== (range.to || null) ||
              metrics.mode !== (filters.mode || null) ||
              metrics.professional !== (filters.professional || null)) {
            throw new Error("A API retornou indicadores em formato inválido.");
          }
          renderMetrics(metrics, filters.mode);
          renderQueuePressure(metrics.queuePressure);
          setStatus(metricsStatus, "Indicadores atualizados.");
        } catch (error) {
          if (requestId !== metricsRequestId) return;
          Object.values(metricElements).forEach((element) => {
            element.textContent = "—";
            element.setAttribute("aria-label", "Métrica indisponível");
          });
          clearQueuePressure();
          setStatus(metricsStatus, error.message || "Não foi possível carregar os indicadores.", "error");
        }
      })().finally(() => {
        if (activeMetricsRequest && activeMetricsRequest.id === requestId) activeMetricsRequest = null;
      });
      activeMetricsRequest = { id: requestId, query, promise: request };
      return request;
    }

    function buildNotificationParams() {
      const range = getDateRange();
      const params = new URLSearchParams({
        page: String(notificationPage),
        pageSize: String(notificationPageSize)
      });
      const status = document.querySelector("#notification-status-filter").value;
      const type = document.querySelector("#notification-type-filter").value;
      const { professional, mode } = currentFilters();
      if (range.from) params.set("from", range.from);
      if (range.to) params.set("to", range.to);
      if (status) params.set("status", status);
      if (type) params.set("type", type);
      if (professional) params.set("professional", professional);
      if (mode) params.set("mode", mode);
      return params;
    }

    function formatTimestamp(value) {
      if (typeof value !== "string" || !value) return "—";
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return "Data inválida";
      return new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "America/Sao_Paulo"
      }).format(date);
    }

    function appendCell(row, value, className = "") {
      const cell = document.createElement("td");
      if (className) cell.className = className;
      cell.textContent = value;
      row.append(cell);
      return cell;
    }

    function badge(value, label, baseClass, modifier) {
      const element = document.createElement("span");
      element.className = `${baseClass}${modifier ? ` is-${modifier}` : ""}`;
      element.textContent = label;
      return element;
    }

    function deliveryConfirmation(notification) {
      if (notification.mode === "SIMULATED") {
        return { label: "Sem confirmação real (simulação)", modifier: "simulated" };
      }
      if (notification.deliveryInferred === true || notification.deliveryInferred === 1) {
        return { label: "Entrega inferida pela leitura", modifier: "inferred" };
      }
      if (notification.deliveryInferred === false || notification.deliveryInferred === 0) {
        if (notification.status === "DELIVERED") {
          return { label: "Entrega confirmada pelo provedor", modifier: "confirmed" };
        }
        if (notification.status === "READ") {
          return { label: "Leitura confirmada pelo provedor", modifier: "confirmed" };
        }
        return { label: "Ainda não confirmada", modifier: "" };
      }
      return { label: "Não informada pela API", modifier: "unknown" };
    }

    function renderNotificationRow(notification) {
      const row = document.createElement("tr");
      const unavailableCell = appendCell(row, "Não fornecido");
      unavailableCell.title = "O contrato da API não fornece este dado.";
      const unavailableProfessional = appendCell(row,
        typeof notification.professional === "string" && notification.professional
          ? notification.professional
          : "Não fornecido");
      if (unavailableProfessional.textContent === "Não fornecido") {
        unavailableProfessional.title = "O contrato da API não forneceu este dado.";
      }

      const typeCell = document.createElement("td");
      const typeLabel = typeLabels[notification.type] || "Tipo não reconhecido";
      typeCell.textContent = `${typeLabel} · ${notification.channel === "WHATSAPP" ? "WhatsApp" : "Canal não reconhecido"}`;
      row.append(typeCell);

      appendCell(row, formatTimestamp(notification.scheduledFor));
      appendCell(row, formatTimestamp(notification.sentAt));

      const stateCell = document.createElement("td");
      const simulatedDelivery = notification.mode === "SIMULATED" &&
        ["DELIVERED", "READ"].includes(notification.status);
      const simulatedSent = notification.mode === "SIMULATED" && notification.status === "SENT";
      const statusLabel = simulatedDelivery
        ? "Sem confirmação real (simulação)"
        : simulatedSent
          ? "Processada (simulação)"
          : statusLabels[notification.status] || "Estado não reconhecido";
      const statusModifier = Object.hasOwn(statusLabels, notification.status)
        ? notification.status.toLowerCase().replaceAll("_", "-")
        : "unknown";
      stateCell.append(badge(notification.status, statusLabel, "notification-status", statusModifier));
      row.append(stateCell);

      const deliveryCell = document.createElement("td");
      const delivery = deliveryConfirmation(notification);
      deliveryCell.append(badge("", delivery.label, "notification-delivery", delivery.modifier));
      row.append(deliveryCell);

      const modeCell = document.createElement("td");
      const modeLabels = { SIMULATED: "Simulado", REAL: "Real" };
      const modeLabel = modeLabels[notification.mode] || "Modo não reconhecido";
      const modeModifier = modeLabels[notification.mode] ? notification.mode.toLowerCase() : "unknown";
      modeCell.append(badge(notification.mode, modeLabel, "notification-mode", modeModifier));
      row.append(modeCell);

      appendCell(row, isCount(notification.attempts) ? String(notification.attempts) : "—");
      appendCell(row, typeof notification.failureReason === "string" && notification.failureReason
        ? notification.failureReason
        : "—");
      return row;
    }

    function updatePagination(page, pageSize, total) {
      notificationPage = page;
      notificationPageSize = pageSize;
      notificationTotal = total;
      const pageCount = Math.max(1, Math.ceil(total / pageSize));
      pageStatus.textContent = `Página ${page} de ${pageCount} · ${total.toLocaleString("pt-BR")} notificações`;
      previousButton.disabled = page <= 1;
      nextButton.disabled = page >= pageCount;
      pageSizeSelect.value = String(pageSize);
    }

    async function loadNotifications() {
      if (!isAdmin()) return;
      let params;
      try {
        params = buildNotificationParams();
      } catch (error) {
        notificationRequestId += 1;
        notificationHistory.setAttribute("aria-busy", "false");
        notificationList.replaceChildren();
        notificationTable.hidden = true;
        notificationEmpty.hidden = true;
        previousButton.disabled = true;
        nextButton.disabled = true;
        setStatus(notificationStatus, error.message, "error");
        return;
      }
      const query = params.toString();
      if (activeNotificationRequest && activeNotificationRequest.id === notificationRequestId &&
          activeNotificationRequest.query === query) {
        return activeNotificationRequest.promise;
      }
      const requestId = ++notificationRequestId;
      notificationHistory.setAttribute("aria-busy", "true");
      notificationTable.hidden = true;
      notificationEmpty.hidden = true;
      previousButton.disabled = true;
      nextButton.disabled = true;
      setStatus(notificationStatus, "Carregando histórico de notificações.");
      const request = (async () => {
        try {
          const result = await apiRequest(`/api/admin/notifications?${query}`);
          if (requestId !== notificationRequestId) return;
          if (!isRecord(result) || !Array.isArray(result.items) ||
              !Number.isInteger(result.page) || result.page < 1 ||
              !isIntegerInRange(result.pageSize, 1, 100) ||
              !isCount(result.total) ||
              result.items.some((item) => !isRecord(item))) {
            throw new Error("A API retornou o histórico em formato inválido.");
          }
          notificationList.replaceChildren(...result.items.map(renderNotificationRow));
          notificationTable.hidden = result.items.length === 0;
          notificationEmpty.hidden = result.items.length !== 0;
          updatePagination(result.page, result.pageSize, result.total);
          setStatus(notificationStatus, result.items.length
            ? "Histórico atualizado."
            : "Nenhuma notificação encontrada para estes filtros.");
        } catch (error) {
          if (requestId !== notificationRequestId) return;
          notificationList.replaceChildren();
          notificationTable.hidden = true;
          notificationEmpty.hidden = true;
          setStatus(notificationStatus, error.message || "Não foi possível carregar o histórico.", "error");
          previousButton.disabled = true;
          nextButton.disabled = true;
        }
      })().finally(() => {
        if (activeNotificationRequest && activeNotificationRequest.id === requestId) {
          activeNotificationRequest = null;
        }
        if (requestId === notificationRequestId) notificationHistory.setAttribute("aria-busy", "false");
      });
      activeNotificationRequest = { id: requestId, query, promise: request };
      return request;
    }

    async function loadDashboard() {
      if (!isAdmin()) return;
      if (dashboardPromise) return dashboardPromise;
      dashboardPromise = Promise.all([loadConfig(), loadMetrics(), loadNotifications()])
        .finally(() => {
          dashboardPromise = null;
        });
      return dashboardPromise;
    }

    function collectConfig() {
      const values = {};
      Object.entries(configInputs).forEach(([key, input]) => {
        values[key] = input.type === "checkbox" ? input.checked : input.valueAsNumber;
      });
      return { ...currentConfig, ...values };
    }

    function configUpdatePayload(config) {
      return Object.fromEntries(editableConfigFields.map((key) => [key, config[key]]));
    }

    function focusInvalidField(field) {
      const fieldIds = {
        enabled: "reminders-enabled",
        confirmationEnabled: "confirmation-enabled",
        presenceConfirmationEnabled: "presence-confirmation-enabled",
        whatsappCancellationEnabled: "whatsapp-cancellation-enabled",
        reminder24hEnabled: "reminder-24h-enabled",
        reminder1hEnabled: "reminder-1h-enabled",
        adminCancellationNotificationEnabled: "admin-cancellation-notification-enabled",
        reminder24hLeadMinutes: "reminder-24h-lead",
        reminder1hLeadMinutes: "reminder-1h-lead",
        maxAttempts: "reminder-max-attempts",
        retryBaseSeconds: "reminder-retry-base",
        maxMessagesPerMinute: "reminder-max-per-minute",
        maxPendingJobs: "reminder-max-pending-jobs",
        lateProcessingGraceMinutes: "reminder-late-grace"
      };
      if (fieldIds[field]) document.querySelector(`#${fieldIds[field]}`).focus();
    }

    async function saveConfig(event) {
      event.preventDefault();
      if (!isAdmin() || isSaving || !currentConfig) return;
      if (!settingsForm.reportValidity()) return;

      const nextConfig = collectConfig();
      if (!isValidConfig(nextConfig)) {
        const validLeadOrder = nextConfig.reminder24hLeadMinutes > nextConfig.reminder1hLeadMinutes;
        const validQueueCapacity = isIntegerInRange(nextConfig.maxPendingJobs, 100, 100000);
        const message = !validQueueCapacity
          ? "A capacidade máxima da fila deve ser um número inteiro entre 100 e 100000."
          : validLeadOrder
            ? "Revise os valores das configurações de lembretes."
            : "Revise os intervalos: o primeiro lembrete deve ocorrer antes do segundo.";
        setStatus(configStatus, message, "error");
        if (!validQueueCapacity) focusInvalidField("maxPendingJobs");
        return;
      }
      if (!currentConfig.simulation && !currentConfig.enabled && nextConfig.enabled) {
        setStatus(configStatus, "O envio real não pode ser habilitado pela interface.", "error");
        return;
      }

      isSaving = true;
      settingsForm.setAttribute("aria-busy", "true");
      saveButton.disabled = true;
      saveLabel.textContent = "Salvando...";
      saveSpinner.hidden = false;
      setStatus(configStatus, "Salvando configurações.");
      try {
        const savedConfig = await apiRequest("/api/admin/reminders/config", {
          method: "PUT",
          body: JSON.stringify(configUpdatePayload(nextConfig))
        });
        if (!isValidConfig(savedConfig)) throw new Error("A API retornou uma configuração inválida após salvar.");
        fillSettings(savedConfig);
        setStatus(configStatus, "Configurações salvas.", "success");
      } catch (error) {
        setStatus(configStatus, error.message || "Não foi possível salvar as configurações.", "error");
        focusInvalidField(error.field);
      } finally {
        isSaving = false;
        settingsForm.setAttribute("aria-busy", "false");
        saveLabel.textContent = "Salvar configurações";
        saveSpinner.hidden = true;
        setConfigControlsDisabled(!currentConfig);
      }
    }

    populateProfessionalFilter();
    settingsForm.addEventListener("submit", saveConfig);
    document.querySelector("#refresh-reminders").addEventListener("click", loadDashboard);
    notificationForm.addEventListener("submit", (event) => {
      event.preventDefault();
      notificationPage = 1;
      loadMetrics();
      loadNotifications();
    });
    document.querySelector("#reset-notification-filters").addEventListener("click", () => {
      notificationForm.reset();
      notificationPage = 1;
      notificationPageSize = pageSizeDefault;
      loadMetrics();
      loadNotifications();
    });
    previousButton.addEventListener("click", () => {
      if (notificationPage > 1) {
        notificationPage -= 1;
        loadNotifications();
      }
    });
    nextButton.addEventListener("click", () => {
      const pageCount = Math.ceil(notificationTotal / notificationPageSize);
      if (notificationPage < pageCount) {
        notificationPage += 1;
        loadNotifications();
      }
    });
    pageSizeSelect.addEventListener("change", () => {
      const selectedPageSize = Number(pageSizeSelect.value);
      if (!isIntegerInRange(selectedPageSize, 1, 100)) return;
      notificationPageSize = selectedPageSize;
      notificationPage = 1;
      loadNotifications();
    });

    return {
      load: loadDashboard,
      presenceLabel(status) {
        return presenceLabels[status] || "Presença não informada pela API";
      }
    };
  }

  window.AdminReminders = Object.freeze({ createController });
})(window, document);
