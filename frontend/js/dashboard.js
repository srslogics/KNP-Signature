const dashboardCharts = {
  trend: null,
  profit: null,
  billingSplit: null
};

let dashboardRequestToken = 0;

async function loadDashboard() {
  const requestToken = ++dashboardRequestToken;
  const date = document.getElementById("dashboardDate").value;

  if (!date) return showToast("Select date");

  try {
    showPendingBilling();
    loadDailyBillCheck(date, requestToken);
    const data = await apiCall(`/dashboard?date=${date}`);
    if (!isActivePage("dashboard") || requestToken !== dashboardRequestToken) return;
    if (data.error) {
      showToast(data.error);
      return;
    }

    setValue("sales", data.sales);
    setValue("purchase", data.purchase);
    setValue("profit", data.profit);
    setValue("adjustedProfit", data.adjusted_profit);
    setKgValue("leakage", data.leakage);
    setValue("receivable", data.receivable);
    setValue("payable", data.payable);
    setValue("outstanding", data.total_outstanding);
    setValue("unclassifiedBalance", data.unclassified_balance);
    const unclassifiedCard = document.getElementById("unclassifiedBalanceCard");
    if (unclassifiedCard) unclassifiedCard.hidden = !data.unclassified_party_count;
    setValue("dashboardRetailSales", data.retail_sales);
    setValue("dashboardDressedSales", data.dressed_sales_amount);
    setValue("dashboardPaymentsReceived", data.payments_received);
    setValue("dashboardPaymentsPaid", data.payments_paid);
    setKgValue("dashboardMortality", data.mortality_weight);
    setTextValue("dashboardMortalityNag", `${Number(data.mortality_quantity || 0).toLocaleString()} NAG`);
    setTextValue(
      "dashboardProcessStatus",
      data.process_status || (Number(data.processed_items_count || 0) > 0 ? "Processed" : "Pending")
    );
    setTextValue(
      "dashboardProcessMeta",
      data.process_meta ||
        (Number(data.processed_items_count || 0) > 0
          ? `${Number(data.processed_items_count || 0).toLocaleString()} item rows processed`
          : "No item rows processed")
    );

    // --- Date range (last 7 days)
    const today = parseDateInput(date);
    const start = new Date(today);
    start.setDate(start.getDate() - 6);

    const startStr = formatDateInput(start);

    drawCanvasMessage("trendChart", "Loading...");
    drawCanvasMessage("profitChart", "Loading...");
    drawCanvasMessage("leakageChart", "Loading...");

    const trendUrl = `/analytics/trend?start_date=${startStr}&end_date=${date}`;
    const inventoryUrl = `/inventory/by-item?date=${date}`;

    const cachedTrend = getCachedResponse(trendUrl);
    const cachedInventory = getCachedResponse(inventoryUrl);
    if (cachedTrend) {
      renderCharts(cachedTrend);
      generateInsights(data, cachedTrend);
    }
    if (cachedInventory) renderInventory(cachedInventory.inventory || []);

    optionalApiCall(trendUrl, [], "GET", null, { loader: false, cache: true }).then(trend => {
      if (!isActivePage("dashboard") || requestToken !== dashboardRequestToken) return;
      renderCharts(trend);
      generateInsights(data, trend);
    });
    optionalApiCall(inventoryUrl, { inventory: [] }, "GET", null, { loader: false, cache: true }).then(inventory => {
      if (!isActivePage("dashboard") || requestToken !== dashboardRequestToken) return;
      renderInventory(inventory.inventory || []);
    });

  } catch (e) {
    console.error(e);
    showToast("Dashboard failed to load");
  }
}

function setValue(id, value) {
  const element = document.getElementById(id);
  if (!element) return;
  element.innerText = value == null ? "N/A" : "₹ " + Number(value).toLocaleString();
}

function setKgValue(id, value) {
  const element = document.getElementById(id);
  if (!element) return;
  element.innerText = value == null ? "N/A" : Number(value).toLocaleString() + " kg";
}

function setTextValue(id, value) {
  const element = document.getElementById(id);
  if (!element) return;
  element.innerText = value ?? "";
}

function renderCharts(trend) {
    if (!isActivePage("dashboard")) return;
    destroyDashboardCharts();

    trend = Array.isArray(trend) ? trend : [];

    if (typeof Chart === "undefined") {
      drawCanvasMessage("trendChart", "Charts are unavailable. Check internet connection.");
      drawCanvasMessage("profitChart", "Charts are unavailable. Check internet connection.");
      drawCanvasMessage("leakageChart", "Charts are unavailable. Check internet connection.");
      return;
    }

    const dates = trend.map(d => d.date);
    const sales = trend.map(d => d.sales || 0);
    const purchase = trend.map(d => d.purchase || 0);
    const profit = trend.map(d => d.profit ?? null);
    const regularBilling = trend.map(d => d.regular_billing || 0);
    const dressedBilling = trend.map(d => d.dressed_billing || 0);

    if (!trend || trend.length === 0) {
      console.warn("No trend data");
      drawCanvasMessage("trendChart", "No sales or purchase data");
      drawCanvasMessage("profitChart", "No profit data");
      drawCanvasMessage("leakageChart", "No billing split data");
      return;
    }

    const trendCanvas = document.getElementById("trendChart");
    const profitCanvas = document.getElementById("profitChart");
    const leakageCanvas = document.getElementById("leakageChart");
    if (!trendCanvas || !profitCanvas || !leakageCanvas) return;

    dashboardCharts.trend = new Chart(trendCanvas, {
      type: "line",
      data: {
        labels: dates,
        datasets: [
          { label: "Sales", data: sales, borderColor: "#2f7f96", backgroundColor: "rgb(47 127 150 / 0.12)", tension: 0.35 },
          { label: "Purchase", data: purchase, borderColor: "#b86f20", backgroundColor: "rgb(184 111 32 / 0.12)", tension: 0.35 }
        ]
      }
    });

    dashboardCharts.profit = new Chart(profitCanvas, {
      type: "line",
      data: {
        labels: dates,
        datasets: [
          {
            label: "Adjusted Profit",
            data: trend.map(d => d.adjusted_profit ?? null),
            borderColor: "#b7791f",
            borderDash: [5, 4]
          }, {
            label: "Gross Profit",
            data: profit,
            borderColor: "#23785b",
            backgroundColor: "rgb(35 120 91 / 0.12)",
            fill: true,
            tension: 0.35
          }
        ]
      }
    });

    if (regularBilling.some(value => value > 0) || dressedBilling.some(value => value > 0)) {
      dashboardCharts.billingSplit = new Chart(leakageCanvas, {
        type: "bar",
        data: {
          labels: dates,
          datasets: [
            {
              label: "Regular Billing",
              data: regularBilling,
              backgroundColor: "rgb(47 127 150 / 0.72)",
              borderColor: "#2f7f96",
              borderWidth: 1
            },
            {
              label: "Dressed Billing",
              data: dressedBilling,
              backgroundColor: "rgb(35 120 91 / 0.72)",
              borderColor: "#23785b",
              borderWidth: 1
            }
          ]
        }
      });
    } else {
      drawCanvasMessage("leakageChart", "No regular or dressed billing data");
    }
  }

  function destroyDashboardCharts() {
    Object.keys(dashboardCharts).forEach(key => {
      if (dashboardCharts[key]) {
        dashboardCharts[key].destroy();
        dashboardCharts[key] = null;
      }
    });
  }

  function parseDateInput(value) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function generateInsights(today, trend) {
    if (!isActivePage("dashboard")) return;

    const list = document.getElementById("insightsList");
    if (!list) return;

    list.innerHTML = "";

    if (!trend || trend.length < 2) {
      addInsight("Not enough data for insights");
      return;
    }

    const last = trend[trend.length - 1];
    const prev = trend[trend.length - 2];

    const profitToday = (last.sales || 0) - (last.purchase || 0);
    const profitPrev = (prev.sales || 0) - (prev.purchase || 0);

    if (profitToday > profitPrev) {
      addInsight("Sales minus purchases increased vs previous day");
    } else {
      addInsight("Sales minus purchases decreased vs previous day");
    }

    if ((today.leakage || 0) > 50) {
      addInsight("High leakage detected");
    }

    if ((today.mortality_weight || 0) > 0) {
      addInsight(`Mortality recorded: ${Number(today.mortality_weight || 0).toLocaleString()} kg`);
    }

    if ((today.total_outstanding || 0) > 100000) {
      addInsight("Outstanding is high. Review collections.");
    }

    if ((today.payments_received || 0) > (today.sales || 0)) {
      addInsight("Collections are stronger than today's billing.");
    }
  }

  function addInsight(text) {
    const li = document.createElement("li");
    li.innerText = text;
    document.getElementById("insightsList").appendChild(li);
  }

  function renderInventory(rows) {
    if (!isActivePage("dashboard")) return;
    const body = document.getElementById("inventoryBody");
    if (!body) return;

    rows = Array.isArray(rows) ? rows : [];
    body.innerHTML = "";

    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty">No inventory data</td></tr>`;
      return;
    }

    rows.forEach(row => {
      const tr = document.createElement("tr");
      appendDashboardCell(tr, row.item);
      appendDashboardCell(tr, row.opening_weight == null ? "N/A" : `${Number(row.opening_weight).toLocaleString()} kg`);
      appendDashboardCell(tr, `${Number(row.purchase_weight || 0).toLocaleString()} kg`);
      appendDashboardCell(tr, `${Number(row.sales_weight || 0).toLocaleString()} kg`);
      appendDashboardCell(tr, row.expected_closing_weight == null ? "N/A" : `${Number(row.expected_closing_weight).toLocaleString()} kg`);
      appendDashboardCell(tr, row.actual_closing_weight === null ? "-" : `${Number(row.actual_closing_weight || 0).toLocaleString()} kg`);
      appendDashboardCell(tr, row.leakage === null ? "-" : `${Number(row.leakage || 0).toLocaleString()} kg`);
      body.appendChild(tr);
    });
  }

  function appendDashboardCell(row, value) {
    const cell = document.createElement("td");
    cell.innerText = value ?? "";
    row.appendChild(cell);
  }

function showPendingBilling() {
  const box = document.getElementById("pendingBilling");
  if (!box) return;
  const outlet = getSelectedOutletId();
  const all = allPendingRetailBills();
  const pending = all.filter(b => outlet === "ALL" || b.outlet_id === outlet);
  const unassigned = all.filter(b => !b.outlet_id).length;
  box.hidden = !pending.length && !unassigned && !pendingReadError;
  box.querySelector("span").textContent = pendingNotice(pending) +
    (unassigned ? " Unassigned bills: " + unassigned : "");
}

async function loadDailyBillCheck(date, token) {
  const panel = document.getElementById("dailyBillCheck");
  if (!panel) return;
  const status = panel.querySelector("summary");
  const details = panel.querySelector("div");
  status.textContent = "Checking retail bills…";
  details.replaceChildren();
  try {
    const data = await apiCall("/retail-reconciliation?date=" + encodeURIComponent(date));
    if (token !== dashboardRequestToken) return;
    if (!Array.isArray(data?.issues) || data.date !== date) throw Error("Report unavailable");
    const count = data.issues.length;
    status.textContent = "Daily retail reconciliation · " + data.count + " bills · " +
      (count ? count + " exceptions" : "No discrepancies");
    panel.open = count > 0;
    const totals = document.createElement("p");
    totals.textContent = [
      ["Billed", data.billed], ["Ledger sales", data.sales],
      ["Paid on bills", data.received], ["Outstanding at billing", data.outstanding]
    ].map(([label, amount]) => label + " ₹" + formatBillMoney(amount)).join(" · ");
    details.appendChild(totals);
    for (const issue of data.issues) {
      const row = document.createElement("p");
      row.className = "notice warning";
      row.textContent = [issue.outlet, "Bill " + (issue.number || "unknown"),
        "₹" + formatBillMoney(issue.amount), issue.reason].join(" · ");
      details.appendChild(row);
    }
  } catch {
    if (token === dashboardRequestToken) status.textContent = "Retail reconciliation unavailable. Refresh to retry.";
  }
}

window.addEventListener("storage", showPendingBilling);
