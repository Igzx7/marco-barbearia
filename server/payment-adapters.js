const { createHmac, randomUUID } = require("node:crypto");

const SIMULATED_PROVIDER = "simulated-demo";
const secret = () => process.env.SIMULATED_WEBHOOK_SECRET || "marco-barbearia-simulated-webhook";

function signature(payload) {
  return createHmac("sha256", secret()).update(typeof payload === "string" ? payload : JSON.stringify(payload)).digest("hex");
}

function simulated() {
  return {
    key: SIMULATED_PROVIDER,
    capabilities: ["PIX", "CREDIT_CARD", "DEBIT_CARD", "REFUND", "RECONCILE"],
    health: () => ({ provider: SIMULATED_PROVIDER, mode: "SIMULATED", healthy: true }),
    createPixCharge: ({ amountCents, expiresAt }) => ({ externalId: `sim-pix-${randomUUID()}`, status: "PENDING", qrCode: `SIMULATED|PIX|${amountCents}|${expiresAt}`, expiresAt }),
    createCardPayment: ({ method, amountCents }) => ({ externalId: `sim-card-${randomUUID()}`, status: "PENDING", terminalId: "terminal-demo-01", method, amountCents }),
    getTransaction: (externalId) => ({ externalId, status: "UNKNOWN" }),
    cancelTransaction: (externalId) => ({ externalId, status: "CANCELED" }),
    refund: ({ amountCents }) => ({ externalId: `sim-refund-${randomUUID()}`, status: "PENDING", amountCents }),
    reconcile: (externalId) => ({ externalId, status: "SETTLED" }),
    parseWebhook: (payload) => payload
  };
}

function getAdapter(provider = SIMULATED_PROVIDER) {
  if (provider !== SIMULATED_PROVIDER) throw new Error("PAYMENT_PROVIDER_UNAVAILABLE");
  return simulated();
}

module.exports = { SIMULATED_PROVIDER, getAdapter, signature };
