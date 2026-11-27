(function () {
  const envNumber = (name, fallback, minimum = 0) => {
    if (typeof process === "undefined") return fallback;
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value >= minimum ? value : fallback;
  };
  const openingHours = {
    open: "09:00",
    breakStart: "12:00",
    breakEnd: "13:00",
    close: "18:00",
    closedWeekdays: [0]
  };
  const slotMinutes = 30;
  const toMinutes = (time) => {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  };
  const toTime = (minutes) =>
    `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const timeOptions = [];

  for (const [start, end] of [
    [openingHours.open, openingHours.breakStart],
    [openingHours.breakEnd, openingHours.close]
  ]) {
    for (let time = toMinutes(start); time + slotMinutes <= toMinutes(end); time += slotMinutes) {
      timeOptions.push(toTime(time));
    }
  }

  const bookingConfig = Object.freeze({
    units: [
      { id: "Vinhedos", label: "Vinhedos — Uberlândia", professionals: ["Marco", "Rafael"] },
      { id: "Container", label: "Container — Uberlândia", professionals: ["Lucas"] },
      { id: "Brooklin", label: "Brooklin — São Paulo", professionals: ["Bruno"] },
      { id: "Ironbarber", label: "Ironbarber by Marco — São Paulo", professionals: ["Marco"] }
    ],
    services: [
      { name: "Corte", price: 55, durationMinutes: 30 },
      { name: "Corte + Barba", price: 85, durationMinutes: 30 },
      { name: "Barba", price: 40, durationMinutes: 30 },
      { name: "Visagismo", price: 90, durationMinutes: 30 }
    ],
    openingHours,
    timeOptions,
    slotMinutes,
    cancellationCutoffHours: 2,
    timezone: "America/Sao_Paulo",
    protection: Object.freeze({
      maxAdvanceDays: Math.floor(envNumber("BOOKING_MAX_ADVANCE_DAYS", 60, 1)),
      rateLimitWindowMs: envNumber("BOOKING_RATE_LIMIT_WINDOW_MS", 10 * 60 * 1000, 1000),
      rateLimitMaxRequests: envNumber("BOOKING_RATE_LIMIT_MAX_REQUESTS", 20, 1),
      rateLimitMaxRequestsByIp: envNumber(
        "BOOKING_RATE_LIMIT_MAX_REQUESTS_IP",
        envNumber("BOOKING_RATE_LIMIT_MAX_REQUESTS", 20, 1),
        1
      ),
      rateLimitMaxRequestsByPhone: envNumber(
        "BOOKING_RATE_LIMIT_MAX_REQUESTS_PHONE",
        envNumber("BOOKING_RATE_LIMIT_MAX_REQUESTS", 20, 1),
        1
      ),
      rateLimitMaxKeys: Math.floor(envNumber("BOOKING_RATE_LIMIT_MAX_KEYS", 10000, 1)),
      maxActiveAppointmentsPerPhone: envNumber("BOOKING_MAX_ACTIVE_PER_PHONE", 8, 1)
    })
  });

  if (typeof module !== "undefined") module.exports = bookingConfig;
  if (typeof window !== "undefined") window.BOOKING_CONFIG = bookingConfig;
})();
