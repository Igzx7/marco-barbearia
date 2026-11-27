(function () {
  const money = (cents) => cents === null || cents === undefined ? "—" : `R$ ${(Number(cents || 0) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
  const statuses = { OPEN: "Em aberto", PAID: "Pago", PENDING: "Pendente", CONFIRMED: "Confirmado", SETTLED: "Liquidado", CLOSED: "Fechado", GENERATED: "Gerado", COMPLETED: "Concluído", CANCELED: "Cancelado", EXPIRED: "Expirado", WALK_IN: "Avulso", APPOINTMENT: "Agendamento", PARTIALLY_PAID: "Parcialmente pago", PARTIALLY_REFUNDED: "Estornado parcialmente", REFUNDED: "Estornado" };
  const sources = {
    attendanceId: ["/api/admin/financial/attendances", "attendances", (x) => `${x.id} · ${x.unit || ""} · ${money(x.totalCents)}`],
    paymentId: ["/api/admin/financial/payments", "payments", (x) => `${x.id} · ${x.method || ""} · ${money(x.amountCents)}`],
    payableId: ["/api/admin/financial/payables", "payables", (x) => `${x.id} · ${x.description || "Conta"} · ${money(x.amountCents)}`],
    productId: ["/api/admin/financial/inventory", "inventory", (x) => `${x.productId || x.id} · ${x.productName || x.name || "Produto"} · Qtd. ${x.quantityOnHand ?? 0}`],
    periodId: ["/api/admin/financial/commission-periods", "periods", (x) => `${x.id} · ${x.startsOn} a ${x.endsOn}`],
    settlementId: ["/api/admin/financial/commission-settlements", "settlements", (x) => `${x.id} · ${x.professional || "Acerto"} · ${money(x.amountCents)}`],
    sessionId: ["/api/admin/financial/cash-sessions", "sessions", (x) => `${x.id} · ${x.unit || "Caixa"} · ${statuses[x.status] || x.status}`],
    categoryId: ["/api/admin/financial/expense-categories", "categories", (x) => `${x.id} · ${x.name}`],
    referenceId: ["/api/admin/financial/attendances", "attendances", (x) => `${x.id} · atendimento ${statuses[x.status] || x.status}`]
  };
  function attach({ apiRequest }) {
    const panel = document.querySelector("#finance-section-panel");
    if (!panel) return;
    let currentSection = "";
    const query = () => {
      const params = new URLSearchParams(); const period = document.querySelector("#finance-period")?.value; const unit = document.querySelector("#finance-unit")?.value; const professional = document.querySelector("#finance-professional")?.value;
      if (period) params.set("period", period);
      if (unit) params.set("unit", unit); if (professional) params.set("professional", professional); params.set("pageSize", "100"); return params;
    };
    async function decorateCharts() {
      if (window.FinancialDashboard) return;
      try {
        const data = await apiRequest(`/api/admin/financial/dashboard?${query()}`); const rows = data.charts?.receiptsByMethod || []; const total = rows.reduce((sum, row) => sum + Number(row.cents || 0), 0); const colors = ["var(--chart-main)", "var(--chart-series-2)", "var(--chart-series-3)", "var(--chart-series-4)"]; let offset = 0; const gradient = rows.map((row, index) => { const start = offset; offset += total ? Number(row.cents || 0) / total * 100 : 0; return `${colors[index % colors.length]} ${start}% ${offset}%`; }).join(", "); const donut = document.querySelector("#finance-donut-chart"); if (donut && gradient) donut.style.background = `conic-gradient(${gradient})`;
        const svg = document.querySelector("#finance-line-chart"); if (!svg || !data.charts?.revenue?.length) return; svg.querySelectorAll(".finance-money-axis").forEach((node) => node.remove()); const values = [...(data.charts.revenue || []), ...(data.charts.expenses || [])].map((row) => Number(row.cents || 0)); const max = Math.max(...values, 1); [0, .25, .5, .75, 1].forEach((ratio) => { const text = document.createElementNS("http://www.w3.org/2000/svg", "text"); text.setAttribute("x", "5"); text.setAttribute("y", String(235 - ratio * 190)); text.setAttribute("class", "chart-axis-label finance-money-axis"); text.textContent = money(max * ratio); svg.append(text); });
      } catch (_) { /* o dashboard principal continua funcional mesmo sem a decoração opcional */ }
    }
    const endpoints = { operations: ["/api/admin/financial/attendances", "attendances"], receivables: ["/api/admin/financial/receivables", "receivables"], expenses: ["/api/admin/financial/payables", "payables"], commissions: ["/api/admin/financial/commissions", "commissions"], cash: ["/api/admin/financial/cash-sessions", "sessions"], inventory: ["/api/admin/financial/inventory", "inventory"] };
    const label = (key) => key.replace(/([A-Z])/g, " $1").replace(/^./, (x) => x.toUpperCase());
    const details = (record) => {
      const dialog = document.querySelector("#finance-operation-dialog"); const content = document.querySelector("#finance-dialog-content"); if (!dialog || !content) return;
      const dl = document.createElement("dl"); Object.entries(record).filter(([key]) => !["items", "receivable"].includes(key)).slice(0, 24).forEach(([key, value]) => { const dt = document.createElement("dt"); dt.textContent = label(key); const dd = document.createElement("dd"); dd.textContent = /Cents$/.test(key) && value != null ? money(value) : statuses[value] || String(value ?? "—"); dl.append(dt, dd); }); content.replaceChildren(dl); document.querySelector("#finance-dialog-title").textContent = "Detalhes do registro"; dialog.showModal?.();
    };
    function displayValue(record) { const moneyKey = Object.keys(record).find((key) => /amountCents|totalCents|balanceCents|valueCents/.test(key) && record[key] != null); if (moneyKey) return money(record[moneyKey]); if (record.quantityOnHand != null) return `Qtd. ${record.quantityOnHand}`; if (record.status) return statuses[record.status] || record.status; return record.unit || record.id || "Registro"; }
    async function enhanceTable(section) {
      if (window.FinancialWorkspace) return;
      const source = endpoints[section]; if (!source) return;
      try {
        const result = await apiRequest(`${source[0]}?${query()}`); const values = result[source[1]] || [];
        const list = document.querySelector("#finance-panel-list"); if (!list) return; list.replaceChildren();
        if (!values.length) { list.textContent = "Nenhum registro no período."; return; }
        const table = document.createElement("table"); table.className = "finance-record-table"; table.innerHTML = "<thead><tr><th>Registro</th><th>Status / valor</th><th>Unidade</th><th>Ações</th></tr></thead>";
        const body = document.createElement("tbody"); values.slice(0, 100).forEach((record) => { const tr = document.createElement("tr"); const name = record.description || record.productName || record.name || record.id; const unit = record.unit || record.professional || "—"; tr.innerHTML = `<td>${name}</td><td class="record-status">${displayValue(record)}</td><td>${unit}</td><td class="record-actions"></td>`; const button = document.createElement("button"); button.type = "button"; button.className = "finance-context-action"; button.textContent = "Ver detalhes"; button.addEventListener("click", () => details(record)); tr.lastElementChild.append(button); body.append(tr); }); table.append(body); list.append(table);
      } catch (error) { /* O painel original mantém a mensagem da API. */ }
    }
    async function hydrateForms() {
      const fields = [...panel.querySelectorAll("input[name]")].filter((field) => field.type !== "hidden" && sources[field.name] && !field.dataset.hydrated);
      await Promise.all(fields.map(async (field) => { const source = sources[field.name]; try { const result = await apiRequest(`${source[0]}?${query()}`); const values = result[source[1]] || []; const select = document.createElement("select"); select.name = field.name; select.required = field.required; select.dataset.hydrated = "true"; select.append(new Option("Selecione um registro", "")); values.slice(0, 100).forEach((value) => select.append(new Option(source[2](value), value.id || value.productId))); field.replaceWith(select); } catch (_) { field.dataset.hydrated = "true"; } }));
    }
    const observe = new MutationObserver((mutations) => { if (panel.dataset.workspaceManaged === "true") return; const panelChanged = mutations.some((mutation) => !mutation.target.closest("#finance-panel-list")); if (panelChanged) { hydrateForms(); if (currentSection) enhanceTable(currentSection); } }); observe.observe(panel, { childList: true, subtree: true });
    document.querySelectorAll("[data-finance-section]").forEach((button) => button.addEventListener("click", () => { currentSection = button.dataset.financeSection; window.setTimeout(() => { hydrateForms(); enhanceTable(currentSection); }, 80); }));
    ["#finance-period", "#finance-unit", "#finance-professional", "#finance-from", "#finance-to", "#finance-refresh"].forEach((selector) => document.querySelector(selector)?.addEventListener("change", () => window.setTimeout(decorateCharts, 160)));
    document.querySelector("#finance-refresh")?.addEventListener("click", () => window.setTimeout(decorateCharts, 160));
    window.setTimeout(decorateCharts, 220);
    document.querySelectorAll("[data-finance-dialog-close]").forEach((button) => button.addEventListener("click", () => document.querySelector("#finance-operation-dialog")?.close()));
  }
  window.FinancialUX = { attach };
})();

// Selectores de registros usam datalist para permitir busca por texto sem enviar o rótulo ao backend.
(function enableSearchableRecordSelectors() {
  function convert(root) {
    root.querySelectorAll?.('select[data-hydrated="true"]:not([data-search-converted])').forEach((select) => {
      const listId = `finance-options-${Math.random().toString(36).slice(2)}`; const datalist = document.createElement("datalist"); datalist.id = listId;
      const values = [...select.options].slice(1); values.forEach((option) => datalist.append(new Option(option.textContent, option.textContent)));
      const input = document.createElement("input"); input.type = "search"; input.setAttribute("list", listId); input.placeholder = "Digite para buscar…"; input.setAttribute("aria-label", select.name); input.required = select.required;
      const hidden = document.createElement("input"); hidden.type = "hidden"; hidden.name = select.name;
      input.addEventListener("input", () => { const option = values.find((item) => item.textContent === input.value); hidden.value = option?.value || ""; });
      select.dataset.searchConverted = "true"; select.replaceWith(input, hidden, datalist);
    });
  }
  const observer = new MutationObserver(() => convert(document)); observer.observe(document.documentElement, { childList: true, subtree: true });
  window.setTimeout(() => convert(document), 0);
})();
