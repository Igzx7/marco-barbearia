const statusMessage = document.querySelector("#cancellation-status");
const details = document.querySelector("#cancellation-details");
const cancelButton = document.querySelector("#cancel-appointment");
const token = new URLSearchParams(window.location.search).get("token");

function showAppointment(appointment) {
  const date = new Date(`${appointment.date}T12:00:00`).toLocaleDateString("pt-BR");
  const summary = document.createElement("p");
  summary.textContent = `${appointment.name} · ${appointment.service} · ${appointment.unit} · ${appointment.professional} · ${date} às ${appointment.time}`;
  details.replaceChildren(summary);
}

function getCancellationMessage(notification) {
  if (!notification || typeof notification !== "object" || Array.isArray(notification)) {
    return "Cancelamento confirmado. Não foi possível confirmar se a equipe recebeu a notificação automática.";
  }

  const status = typeof notification.status === "string" ? notification.status : "";
  const state = status || (typeof notification.state === "string" ? notification.state : "");
  if (state === "PENDING" && notification.mode === "SIMULATED") {
    return "Cancelamento confirmado. O aviso à equipe está na fila simulada; nenhuma mensagem real foi enviada.";
  }
  if (state === "PENDING" && notification.mode === "REAL") {
    return "Cancelamento confirmado. O aviso à equipe está na fila e ainda não foi enviado.";
  }
  if (state === "SKIPPED" && notification.reason === "ADMIN_NOTIFICATION_DISABLED") {
    return "Cancelamento confirmado. Nenhuma notificação automática foi enviada à equipe.";
  }
  if (state === "SKIPPED" &&
      ["REMINDER_QUEUE_CAPACITY", "TOKEN_PROTECTION_UNAVAILABLE", "NOTIFICATION_UNAVAILABLE"]
        .includes(notification.reason)) {
    return "Cancelamento confirmado. Não foi possível notificar a equipe automaticamente, mas seu horário está cancelado.";
  }
  if (state === "SKIPPED") {
    return "Cancelamento confirmado. A notificação administrativa não foi enfileirada, mas seu horário está cancelado.";
  }
  return "Cancelamento confirmado. Não foi possível confirmar o estado da notificação administrativa; seu horário está cancelado.";
}

async function loadAppointment() {
  if (!token) throw new Error("O link está incompleto ou inválido.");
  const params = new URLSearchParams({ token });
  const response = await fetch(`/api/appointments/cancellation?${params}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Não foi possível localizar o agendamento.");

  showAppointment(result.appointment);
  if (result.canCancel) {
    statusMessage.textContent = "Confira os dados e confirme o cancelamento. O link é exclusivo deste agendamento.";
    cancelButton.hidden = false;
  } else {
    statusMessage.textContent = "O prazo para cancelar terminou. Entre em contato com a unidade para pedir ajuda.";
  }
}

cancelButton.addEventListener("click", async () => {
  cancelButton.disabled = true;
  statusMessage.textContent = "Cancelando...";
  try {
    const response = await fetch("/api/appointments/cancellation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token })
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("Não foi possível confirmar o resultado do cancelamento. Entre em contato com a unidade antes de tentar novamente.");
    }
    if (!response.ok) {
      throw new Error(result && typeof result.error === "string"
        ? result.error
        : "Não foi possível cancelar o agendamento.");
    }
    if (response.status !== 200 || !result || typeof result !== "object" || Array.isArray(result)) {
      throw new Error("Não foi possível confirmar o resultado do cancelamento. Entre em contato com a unidade antes de tentar novamente.");
    }
    if (result.ok !== true) {
      throw new Error(typeof result.error === "string"
        ? result.error
        : "Não foi possível confirmar o resultado do cancelamento. Entre em contato com a unidade antes de tentar novamente.");
    }
    statusMessage.textContent = getCancellationMessage(result.notification);
    cancelButton.hidden = true;
  } catch (error) {
    statusMessage.textContent = error.message;
    cancelButton.disabled = false;
  }
});

loadAppointment().catch((error) => {
  statusMessage.textContent = error.message;
});
