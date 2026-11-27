(function () {
  function bind() {
    const panel = document.querySelector("#finance-section-panel");
    if (!panel || panel.dataset.currentSection !== "revenues" || !window.FinancialOperations?.open) return;
    const actions = panel.querySelector(".workspace-header-actions");
    if (!actions || actions.querySelector("[data-payment-reconciliation]")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "filter-reset workspace-secondary-action";
    button.textContent = "Conciliação simulada";
    button.dataset.paymentReconciliation = "true";
    button.addEventListener("click", () => window.FinancialOperations.open("revenues", "reconciliation"));
    actions.append(button);
  }
  new MutationObserver(bind).observe(document.documentElement, { childList: true, subtree: true });
  window.setInterval(bind, 300);
})();
