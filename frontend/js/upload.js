async function handleUpload(inputId, endpoint, label, preview = false) {
    const fileInput = document.getElementById(inputId);
    const file = fileInput.files[0];

    if (!file) {
      showToast("Select a file");
      return;
    }

    // --- Basic validation
    const allowedTypes = [
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
      "application/csv",
      "text/plain",
      ""
    ];
    const allowedExtensions = [".csv", ".xls", ".xlsx"];
    const fileName = file.name.toLowerCase();

    if (!allowedTypes.includes(file.type) && !allowedExtensions.some(ext => fileName.endsWith(ext))) {
      showToast("Invalid file type");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      showToast("File too large (max 5MB)");
      return;
    }

    showToast(`${preview ? "Previewing" : "Uploading"} ${label}...`);
    setUploadStatus("info", `${preview ? "Checking" : "Uploading"} ${label}...`);

    const formData = new FormData();
    formData.append("file", file);
    const workingDate = document.getElementById("uploadWorkingDate")?.value;

    // 🔥 Disable button during upload
    toggleButtons(true);

    try {
      const params = new URLSearchParams();
      if (preview) params.set("preview", "true");
      if (workingDate) params.set("input_date", workingDate);
      const url = params.toString() ? `${endpoint}?${params.toString()}` : endpoint;
      const data = await apiCall(url, "POST", formData);

      if (data.error) {
        showToast(data.error);
        setUploadStatus("error", data.error, data.errors || []);
      } else {
        const skipped = data.rows_skipped ? `, ${data.rows_skipped} skipped` : "";
        const action = preview ? "preview" : "uploaded";
        showToast(`${label} ${action}: ${data.rows_inserted} rows${skipped}`);
        setUploadStatus(
          data.errors?.length ? "warning" : "success",
          `${label} ${action}: ${data.rows_inserted} rows${skipped}`,
          data.errors || []
        );
        if (!preview) fileInput.value = ""; // reset input
      }

    } catch (e) {
      console.error(e);
      showToast("Upload failed");
      setUploadStatus("error", "Upload failed. Check the file format and try again.");
    } finally {
      toggleButtons(false);
    }
  }

  function uploadVendor() {
    handleUpload("vendorFile", "/upload/vendor", "Vendor sales file");
  }

  function previewVendor() {
    handleUpload("vendorFile", "/upload/vendor", "Vendor sales file", true);
  }

  function uploadDealer() {
    handleUpload("dealerFile", "/upload/dealer", "Dealer purchase file");
  }

  function previewDealer() {
    handleUpload("dealerFile", "/upload/dealer", "Dealer purchase file", true);
  }

  function uploadPayment() {
    handleUpload("paymentFile", "/upload/payment", "Payment file");
  }

  function previewPayment() {
    handleUpload("paymentFile", "/upload/payment", "Payment file", true);
  }

  function uploadOpeningBalance() {
    handleUpload("openingBalanceFile", "/upload/opening-balance", "Opening balance file");
  }

  function previewOpeningBalance() {
    handleUpload("openingBalanceFile", "/upload/opening-balance", "Opening balance file", true);
  }

  function uploadOpeningStock() {
    handleUpload("openingStockFile", "/upload/opening-stock", "Opening stock file");
  }

  function previewOpeningStock() {
    handleUpload("openingStockFile", "/upload/opening-stock", "Opening stock file", true);
  }

  async function downloadTemplate(type) {
    try {
      const response = await fetchWithRetry(`${BASE_URL}/templates/${encodeURIComponent(type)}`, {
        headers: { "X-Auth-Token": getAuthToken() }
      });
      if (response.status === 401) return clearAuthState();
      if (!response.ok || !response.headers.get("content-type")?.includes("text/csv")) {
        throw new Error("Template unavailable");
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = `${type}_template.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      showToast("Template download failed");
    }
  }

let processLoadId = 0;

function matchesProcessCounts(data, date, rows) {
  return data?.date === date && data.processed && data.revision &&
    data.items?.length === rows.length && rows.every(row => {
      const saved = data.items.find(item => item.item === row.item_type);
      return saved?.actual_nag != null && saved.actual_stock != null &&
        saved.actual_nag === Number(row.actual_quantity) &&
        saved.actual_stock === Number(row.actual_weight);
    });
}

async function processDay() {
  const container = document.getElementById("actualStockRows");
  const dateField = document.getElementById("processDate");
  const date = dateField.value;
  const state = container.countState;
  if (container.saving) return;
  if (!state || state.date !== date || state.outlet !== getSelectedOutletId()) {
    return showToast("Reload counts for this outlet and date first");
  }
  const rows = Array.from(container.querySelectorAll(".actual-stock-row"), row => ({
    item_type: row.querySelector(".actualItem").value,
    actual_quantity: row.querySelector(".actualNag").value,
    actual_weight: row.querySelector(".actualWeight").value
  }));
  if (rows.length !== 5 || rows.some(row => {
    const nag = Number(row.actual_quantity);
    const kg = Number(row.actual_weight);
    return !row.actual_quantity || !row.actual_weight || !Number.isSafeInteger(nag) ||
      !Number.isFinite(kg) || nag < 0 || kg < 0 || (nag === 0) !== (kg === 0);
  })) {
    return showToast("Enter whole NAG and kg for all five types. For no stock enter 0 in both fields.");
  }
  const zero = rows.every(row => Number(row.actual_weight) === 0);
  const prompt = [
    state.processed ? "Replace existing counts? This also changes the next day's opening." : "",
    zero ? "All five counts are ZERO." : "",
    state.warning || "",
    ...rows.map(r => r.item_type + ": " + r.actual_quantity + " NAG, " + r.actual_weight + " kg")
  ].filter(Boolean);
  if (!window.confirm("Save live stock for " + formatProcessDayDisplayDate(date) + "?\n" + prompt.join("\n"))) return;

  const query = new URLSearchParams({ input_date: date, revision: state.revision,
    confirm_replace: state.processed, confirm_zero: zero });
  container.saving = true;
  const controls = [dateField, ...container.querySelectorAll("input"),
    document.getElementById("processSave"), document.getElementById("processReload")];
  controls.forEach(control => control.disabled = true);
  setProcessDaySummary("info", "Saving and verifying counts...");
  const active = () => container === document.getElementById("actualStockRows") &&
    dateField.value === date && state.outlet === getSelectedOutletId();
  try {
    const result = await apiCall("/process-day/items?" + query, "POST", JSON.stringify(rows),
      { "Content-Type": "application/json" });
    if (!active()) return;
    if (result?.error) {
      setProcessDaySummary("error", result.error);
      return;
    }
    if (result?.status !== "success" || result.date !== date || !result.revision) throw new Error();
    const saved = await apiCall("/process-day/items?input_date=" + date);
    if (!active()) return;
    if (saved?.revision !== result.revision || saved.outlet_id !== state.outlet_id ||
        !matchesProcessCounts(saved, date, rows)) throw new Error();
    container.countState = { ...saved, outlet: state.outlet };
    const money = value => value == null ? "N/A" : "₹" + value.toLocaleString("en-IN", {maximumFractionDigits: 2});
    const label = "Verified all five counts for " + formatProcessDayDisplayDate(date);
    showToast(label);
    setProcessDaySummary("success", label, [
      "Expected: " + formatProcessMetric(result.total_expected_stock, "kg") + " " + formatProcessMetricInline(result.total_expected_nag, "NAG"),
      "Actual: " + formatProcessMetric(result.total_actual_stock, "kg") + " " + formatProcessMetricInline(result.total_actual_nag, "NAG"),
      "Variance (+ short, − surplus): " + formatProcessMetric(result.total_leakage, "kg") + " " + formatProcessMetricInline(result.total_quantity_leakage, "NAG"),
      "Gross profit: " + money(result.gross_profit) + " · Variance at cost: " + money(result.short_amount),
      "Adjusted profit: " + money(result.adjusted_profit),
      ...(result.warning ? [result.warning] : [])
    ]);
  } catch {
    if (active()) setProcessDaySummary("error", "Save unverified. Reload counts and compare before retrying.");
  } finally {
    clearApiCache();
    container.saving = false;
    controls.forEach(control => control.disabled = false);
  }
}

  function formatProcessDayDisplayDate(date) {
    if (!date) return "";
    const parsed = new Date(`${date}T00:00:00`);
    return parsed.toLocaleDateString("en-GB");
  }

  function formatProcessMetric(value, suffix) {
    if (value === null || value === undefined || value === "") return "N/A";
    return `${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${suffix}`;
  }

  function formatProcessMetricInline(value, suffix) {
    if (value === null || value === undefined || value === "") return "";
    return `| ${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${suffix}`;
  }

  function setProcessDaySummary(type, message, details = []) {
    const summary = document.getElementById("processDaySummary");
    if (!summary) return;

    summary.style.display = "";
    summary.className = `notice upload-status ${type}`;
    summary.innerHTML = "";

    const title = document.createElement("strong");
    title.innerText = message;
    summary.appendChild(title);

    if (details.length) {
      const list = document.createElement("ul");
      details.forEach(detail => {
        const item = document.createElement("li");
        item.innerText = detail;
        list.appendChild(item);
      });
      summary.appendChild(list);
    }
  }

  function toggleButtons(disable) {
    document.querySelectorAll("button").forEach(btn => {
      btn.disabled = disable;
      btn.classList.toggle("is-loading", disable);
    });
  }

function initManualEntryRows() {
  if (document.getElementById("dealerEntryRows")?.children.length === 0) addDealerEntryRow();
  if (document.getElementById("vendorEntryRows")?.children.length === 0) addVendorEntryRow();
  if (document.getElementById("paymentEntryRows")?.children.length === 0) addPaymentEntryRow();
  if (document.getElementById("mortalityEntryRows")?.children.length === 0) addMortalityEntryRow();
  if (document.getElementById("openingBalanceEntryRows")?.children.length === 0) addOpeningBalanceEntryRow();
  if (document.getElementById("openingStockEntryRows")?.children.length === 0) addOpeningStockEntryRow();
  upgradeManualWhatsappActions();
  loadTrackedActualStockRows();
}

function upgradeManualWhatsappActions() {
  document.querySelectorAll("#dealerEntryRows .manual-entry-row").forEach(row => {
    if (row.querySelector(".manual-row-actions")) return;
    const removeButton = row.querySelector(".row-remove-button");
    if (!removeButton) return;
    const actionWrap = document.createElement("div");
    actionWrap.className = "manual-row-actions";
    actionWrap.innerHTML = `
      <button type="button" class="button-secondary manual-whatsapp-button" onclick="sendDealerEntryOnWhatsApp(this)">Send on WhatsApp</button>
    `;
    actionWrap.appendChild(removeButton);
    row.appendChild(actionWrap);
  });

  document.querySelectorAll("#vendorEntryRows .manual-entry-row").forEach(row => {
    if (row.querySelector(".manual-row-actions")) return;
    const removeButton = row.querySelector(".row-remove-button");
    if (!removeButton) return;
    const actionWrap = document.createElement("div");
    actionWrap.className = "manual-row-actions";
    actionWrap.innerHTML = `
      <button type="button" class="button-secondary manual-whatsapp-button" onclick="sendVendorEntryOnWhatsApp(this)">Send on WhatsApp</button>
    `;
    actionWrap.appendChild(removeButton);
    row.appendChild(actionWrap);
  });
}

async function loadTrackedActualStockRows() {
  const container = document.getElementById("actualStockRows");
  if (!container || container.saving) return;
  const date = document.getElementById("processDate").value;
  const outlet = getSelectedOutletId();
  const id = ++processLoadId;
  container.countState = null;
  container.replaceChildren();
  setProcessDaySummary("info", "Loading counts...");
  const active = () => id === processLoadId && container === document.getElementById("actualStockRows");
  try {
    const data = await apiCall("/process-day/items?input_date=" + date);
    if (!active()) return;
    if (data?.date !== date || !data.revision || data.items?.length !== 5 ||
        (outlet && data.outlet_id !== outlet) ||
        outlet !== getSelectedOutletId()) throw new Error();
    for (const item of data.items) {
      const row = document.createElement("div");
      row.className = "upload-box actual-stock-row";
      row.innerHTML = `
        <input class="actualItem" readonly aria-label="Hen type">
        <input type="number" class="actualNag" placeholder="Actual NAG" min="0" step="1" required>
        <input type="number" class="actualWeight" placeholder="Actual kg" min="0" step="any" required>`;
      row.querySelector(".actualItem").value = item.item;
      const nag = row.querySelector(".actualNag");
      const kg = row.querySelector(".actualWeight");
      nag.value = item.actual_nag ?? "";
      kg.value = item.actual_stock ?? "";
      nag.setAttribute("aria-label", item.item + " actual NAG");
      kg.setAttribute("aria-label", item.item + " actual kg");
      container.appendChild(row);
    }
    container.countState = { ...data, outlet };
    setProcessDaySummary("info", data.processed ? "Saved counts loaded. Review before replacing." :
      "Enter all five counts. Enter 0 for both fields when a type is absent.", [data.warning].filter(Boolean));
  } catch {
    if (active()) setProcessDaySummary("error", "Cannot load counts. Select one outlet and a valid date, then reload.");
  }
}

function escapeHtmlAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function initPartyDirectory() {
  loadPartyDirectory();
  const nameInput = document.getElementById("directoryPartyName");
  if (!nameInput) return;

  nameInput.addEventListener("input", () => {
    resetDirectoryLinkedFieldsIfNameChanged();
  });
  nameInput.addEventListener("input", suggestDirectoryParties);
  nameInput.addEventListener("focus", suggestDirectoryParties);
  nameInput.addEventListener("change", () => hydrateDirectoryPartyForm(nameInput.value));
  nameInput.addEventListener("blur", () => hydrateDirectoryPartyForm(nameInput.value));
  nameInput.addEventListener("blur", () => scheduleUploadPartySuggestionHide(document.getElementById("directoryPartySuggestBox")));
}

function rememberDirectoryLinkedParty(party) {
  const nameInput = document.getElementById("directoryPartyName");
  if (!nameInput) return;
  nameInput.dataset.linkedPartyName = normalizeUploadPartyLookup(party?.name || "");
}

function clearDirectoryLinkedParty() {
  const nameInput = document.getElementById("directoryPartyName");
  if (nameInput) delete nameInput.dataset.linkedPartyName;
}

function resetDirectoryLinkedFieldsIfNameChanged() {
  const nameInput = document.getElementById("directoryPartyName");
  if (!nameInput) return;

  const linkedName = nameInput.dataset.linkedPartyName || "";
  const currentName = normalizeUploadPartyLookup(nameInput.value);
  if (!linkedName || linkedName === currentName) return;

  const partyId = document.getElementById("directoryPartyId");
  const phone = document.getElementById("directoryPartyPhone");
  const address = document.getElementById("directoryPartyAddress");
  const type = document.getElementById("directoryPartyType");
  if (partyId) partyId.value = "";
  if (phone) phone.value = "";
  if (address) address.value = "";
  if (type) type.value = "BOTH";
  clearDirectoryLinkedParty();
}

function createManualRow(containerId, html, rowClass = "") {
  const container = document.getElementById(containerId);
  if (!container) return;
  const row = document.createElement("div");
  row.className = `upload-box manual-entry-row ${rowClass}`.trim();
  row.innerHTML = html;
  container.appendChild(row);
}

function removeManualEntryRow(button) {
  const row = button.closest(".manual-entry-row");
  const container = row?.parentElement;
  row?.remove();
  if (container && container.children.length === 0) {
    const addMap = {
      dealerEntryRows: addDealerEntryRow,
      vendorEntryRows: addVendorEntryRow,
      paymentEntryRows: addPaymentEntryRow,
      mortalityEntryRows: addMortalityEntryRow,
      openingBalanceEntryRows: addOpeningBalanceEntryRow,
      openingStockEntryRows: addOpeningStockEntryRow
    };
    addMap[container.id]?.();
  }
}

function addDealerEntryRow() {
  createManualRow("dealerEntryRows", `
    <div class="form-field"><span>Dealer</span><div class="typeahead-field">
        <input type="text" class="dealerParty" placeholder="Dealer name" autocomplete="off" oninput="suggestManualParties(this)" onfocus="suggestManualParties(this)" onblur="scheduleUploadPartySuggestionHide(this.parentElement.querySelector('.manual-party-suggest-box'))">
        <div class="typeahead-box manual-party-suggest-box"></div>
      </div></div>
    <label class="form-field"><span>Bill no.</span><input type="text" class="dealerBillNo" placeholder="Optional"></label>
    <label class="form-field"><span>Hen type</span><input type="text" class="dealerItem" placeholder="BB, CB..." list="itemSuggestions" autocomplete="off" oninput="suggestItems(this)"></label>
    <label class="form-field"><span>NAG</span><input type="number" class="dealerNag" placeholder="0" min="0" step="1"></label>
    <label class="form-field"><span>Weight (kg)</span><input type="number" class="dealerWeight" placeholder="0" min="0" step="0.01"></label>
    <label class="form-field"><span>Rate / kg</span><input type="number" class="dealerRate" placeholder="0" min="0" step="0.01"></label>
    <label class="form-field"><span>Transport NAG</span><input type="number" class="dealerTransportMortalityNag" placeholder="0" min="0" step="1"></label>
    <label class="form-field"><span>Transport kg</span><input type="number" class="dealerTransportMortalityWeight" placeholder="0" min="0" step="0.01"></label>
    <div class="manual-row-actions">
      <button type="button" class="button-secondary manual-whatsapp-button" onclick="sendDealerEntryOnWhatsApp(this)">Send on WhatsApp</button>
      <button type="button" class="row-remove-button" onclick="removeManualEntryRow(this)">Remove</button>
    </div>
  `, "dealer-entry-row");
}

function addVendorEntryRow() {
  createManualRow("vendorEntryRows", `
    <div class="form-field"><span>Vendor</span><div class="typeahead-field">
        <input type="text" class="vendorParty" placeholder="Vendor name" autocomplete="off" oninput="suggestManualParties(this)" onfocus="suggestManualParties(this)" onblur="scheduleUploadPartySuggestionHide(this.parentElement.querySelector('.manual-party-suggest-box'))">
        <div class="typeahead-box manual-party-suggest-box"></div>
      </div></div>
    <label class="form-field"><span>Category</span><input type="text" class="vendorCategory" placeholder="Optional"></label>
    <label class="form-field"><span>Hen type</span><input type="text" class="vendorItem" placeholder="BB, CB..." list="itemSuggestions" autocomplete="off" oninput="suggestItems(this)"></label>
    <label class="form-field"><span>NAG</span><input type="number" class="vendorNag" placeholder="0" min="0" step="1"></label>
    <label class="form-field"><span>Weight (kg)</span><input type="number" class="vendorWeight" placeholder="0" min="0" step="0.01"></label>
    <label class="form-field"><span>Rate / kg</span><input type="number" class="vendorRate" placeholder="0" min="0" step="0.01"></label>
    <div class="manual-row-actions">
      <button type="button" class="button-secondary manual-whatsapp-button" onclick="sendVendorEntryOnWhatsApp(this)">Send on WhatsApp</button>
      <button type="button" class="row-remove-button" onclick="removeManualEntryRow(this)">Remove</button>
    </div>
  `, "vendor-entry-row");
}

function addPaymentEntryRow() {
  createManualRow("paymentEntryRows", `
    <div class="form-field"><span>Party</span><div class="typeahead-field">
        <input type="text" class="paymentParty" placeholder="Party name" autocomplete="off" oninput="suggestManualParties(this)" onfocus="suggestManualParties(this)" onblur="scheduleUploadPartySuggestionHide(this.parentElement.querySelector('.manual-party-suggest-box'))">
        <div class="typeahead-box manual-party-suggest-box"></div>
      </div></div>
    <label class="form-field"><span>Amount</span><input type="number" class="paymentAmount" placeholder="0" min="0" step="0.01"></label>
    <label class="form-field"><span>Mode</span><select class="paymentMode">
        <option value="Cash">Cash</option>
        <option value="Online">Online</option>
        <option value="Bank">Bank</option>
        <option value="Credit">Credit</option>
      </select></label>
    <label class="form-field"><span>Direction</span><select class="paymentDirection">
        <option value="RECEIVED">Received</option>
        <option value="PAID">Paid</option>
      </select></label>
    <button type="button" class="row-remove-button" onclick="removeManualEntryRow(this)">Remove</button>
  `, "payment-entry-row");
}

function addMortalityEntryRow() {
  createManualRow("mortalityEntryRows", `
    <label class="form-field"><span>Hen type</span><input type="text" class="mortalityItem" placeholder="BB, CB..." list="itemSuggestions" autocomplete="off" oninput="suggestItems(this)"></label>
    <label class="form-field"><span>NAG</span><input type="number" class="mortalityNag" placeholder="Optional" min="0" step="1"></label>
    <label class="form-field"><span>Weight (kg)</span><input type="number" class="mortalityWeight" placeholder="Optional" min="0" step="0.01"></label>
    <button type="button" class="row-remove-button" onclick="removeManualEntryRow(this)">Remove</button>
  `, "mortality-entry-row");
}

function addOpeningBalanceEntryRow() {
  createManualRow("openingBalanceEntryRows", `
    <div class="form-field"><span>Party</span><div class="typeahead-field">
        <input type="text" class="openingBalanceParty" placeholder="Party name" autocomplete="off" oninput="suggestManualParties(this)" onfocus="suggestManualParties(this)" onblur="scheduleUploadPartySuggestionHide(this.parentElement.querySelector('.manual-party-suggest-box'))">
        <div class="typeahead-box manual-party-suggest-box"></div>
      </div></div>
    <label class="form-field"><span>Opening balance</span><input type="number" class="openingBalanceAmount" placeholder="0" min="0" step="0.01"></label>
    <label class="form-field"><span>Balance type</span><select class="openingBalanceType">
        <option value="RECEIVABLE">Receivable</option>
        <option value="PAYABLE">Payable</option>
      </select></label>
    <button type="button" class="row-remove-button" onclick="removeManualEntryRow(this)">Remove</button>
  `, "opening-balance-entry-row");
}

function addOpeningStockEntryRow() {
  createManualRow("openingStockEntryRows", `
    <label class="form-field"><span>Hen type</span><input type="text" class="openingStockItem" placeholder="BB, CB..." list="itemSuggestions" autocomplete="off" oninput="suggestItems(this)"></label>
    <label class="form-field"><span>Opening NAG</span><input type="number" class="openingStockNag" placeholder="0" min="0" step="1"></label>
    <label class="form-field"><span>Opening kg</span><input type="number" class="openingStockWeight" placeholder="0" min="0" step="0.01"></label>
    <button type="button" class="row-remove-button" onclick="removeManualEntryRow(this)">Remove</button>
  `, "opening-stock-entry-row");
}

function sanitizeWhatsAppPhoneNumber(value) {
  return String(value || "").replace(/\D/g, "");
}

function formatManualEntryValue(value, fallback = "-") {
  const text = String(value ?? "").trim();
  return text || fallback;
}

function formatManualCurrency(value) {
  return Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function calculateManualRowAmount(weight, rate) {
  const qty = Number(weight || 0);
  const price = Number(rate || 0);
  if (!Number.isFinite(qty) || !Number.isFinite(price)) return 0;
  return qty * price;
}

async function fetchUploadPartyDetails(name) {
  const query = String(name || "").trim();
  if (!query) return { phone: "", balance: 0, receivable: 0, payable: 0 };

  try {
    const data = await optionalApiCall(`/party/profile?name=${encodeURIComponent(query)}`, null, "GET", null, { cache: false });
    const party = data?.party || {};
    return {
      phone: sanitizeWhatsAppPhoneNumber(data?.party?.phone || data?.phone || ""),
      balance: Number(party.balance_after || data?.balance_after || 0),
      receivable: Number(party.receivable_balance || data?.balances?.receivable || 0),
      payable: Number(party.payable_balance || data?.balances?.payable || 0)
    };
  } catch (error) {
    console.error(error);
    return { phone: "", balance: 0, receivable: 0, payable: 0 };
  }
}

function openUploadWhatsApp(phone, message) {
  const target = phone
    ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;
  window.open(target, "_blank", "noopener,noreferrer");
}

function buildDealerWhatsAppMessage(row, workingDate, oldBalance = 0) {
  const amount = calculateManualRowAmount(row.kgs, row.rate_per_kg);
  return [
    `Dealer Purchase - ${formatProcessDayDisplayDate(workingDate)}`,
    `Dealer: ${formatManualEntryValue(row.dealer)}`,
    `Bill No: ${formatManualEntryValue(row.bill_no)}`,
    `Hen Type: ${formatManualEntryValue(row.hen_type)}`,
    `NAG: ${formatManualEntryValue(row.nag, "0")}`,
    `Kgs: ${formatManualEntryValue(row.kgs, "0")}`,
    `Rate/kg: ${formatManualEntryValue(row.rate_per_kg, "0")}`,
    `Amount: Rs ${formatManualCurrency(amount)}`,
    `Balance: Rs ${formatManualCurrency(oldBalance)}`,
    `Transport NAG: ${formatManualEntryValue(row.transport_mortality_nag, "0")}`,
    `Transport KG: ${formatManualEntryValue(row.transport_mortality_weight, "0")}`
  ].join("\n");
}

function buildVendorWhatsAppMessage(row, workingDate, oldBalance = 0) {
  const amount = calculateManualRowAmount(row.kgs, row.rate_per_kg);
  return [
    `Vendor Sale - ${formatProcessDayDisplayDate(workingDate)}`,
    `Vendor: ${formatManualEntryValue(row.vendor)}`,
    `Old Balance: Rs ${formatManualCurrency(oldBalance)}`,
    `Category: ${formatManualEntryValue(row.category)}`,
    `Hen Type: ${formatManualEntryValue(row.hen_type)}`,
    `NAG: ${formatManualEntryValue(row.nag, "0")}`,
    `Kgs: ${formatManualEntryValue(row.kgs, "0")}`,
    `Rate/kg: ${formatManualEntryValue(row.rate_per_kg, "0")}`,
    `Amount: Rs ${formatManualCurrency(amount)}`
  ].join("\n");
}

async function sendDealerEntryOnWhatsApp(button) {
  const workingDate = document.getElementById("uploadWorkingDate")?.value;
  const row = button?.closest(".manual-entry-row");
  if (!workingDate || !row) {
    showToast("Select working date first");
    return;
  }

  const payload = {
    dealer: row.querySelector(".dealerParty")?.value.trim(),
    bill_no: row.querySelector(".dealerBillNo")?.value.trim(),
    hen_type: row.querySelector(".dealerItem")?.value.trim(),
    nag: row.querySelector(".dealerNag")?.value,
    kgs: row.querySelector(".dealerWeight")?.value,
    rate_per_kg: row.querySelector(".dealerRate")?.value,
    transport_mortality_nag: row.querySelector(".dealerTransportMortalityNag")?.value,
    transport_mortality_weight: row.querySelector(".dealerTransportMortalityWeight")?.value
  };

  if (!payload.dealer) {
    showToast("Enter dealer name first");
    return;
  }

  const party = await fetchUploadPartyDetails(payload.dealer);
  if (!party.phone) {
    showToast("Dealer phone number not found");
    return;
  }

  openUploadWhatsApp(party.phone, buildDealerWhatsAppMessage(payload, workingDate, party.balance));
  showToast("WhatsApp opened for dealer");
}

async function sendVendorEntryOnWhatsApp(button) {
  const workingDate = document.getElementById("uploadWorkingDate")?.value;
  const row = button?.closest(".manual-entry-row");
  if (!workingDate || !row) {
    showToast("Select working date first");
    return;
  }

  const payload = {
    vendor: row.querySelector(".vendorParty")?.value.trim(),
    category: row.querySelector(".vendorCategory")?.value.trim(),
    hen_type: row.querySelector(".vendorItem")?.value.trim(),
    nag: row.querySelector(".vendorNag")?.value,
    kgs: row.querySelector(".vendorWeight")?.value,
    rate_per_kg: row.querySelector(".vendorRate")?.value
  };

  if (!payload.vendor) {
    showToast("Enter vendor name first");
    return;
  }

  const party = await fetchUploadPartyDetails(payload.vendor);
  if (!party.phone) {
    showToast("Vendor phone number not found");
    return;
  }

  openUploadWhatsApp(party.phone, buildVendorWhatsAppMessage(payload, workingDate, party.balance));
  showToast("WhatsApp opened for vendor");
}

async function submitManualEntries(endpoint, rows, label) {
  const workingDate = document.getElementById("uploadWorkingDate")?.value;
  if (!workingDate) {
    showToast("Select working date");
    return;
  }

  if (!rows.length) {
    showToast(`Add at least one ${label.toLowerCase()} row`);
    return;
  }

  toggleButtons(true);
  setUploadStatus("info", `Saving ${label.toLowerCase()}...`);

  try {
    const data = await apiCall(
      `${endpoint}?input_date=${encodeURIComponent(workingDate)}`,
      "POST",
      JSON.stringify({ rows }),
      { "Content-Type": "application/json" }
    );

    if (data.error) {
      showToast(data.error);
      setUploadStatus("error", data.error, data.errors || []);
      return;
    }

    const skipped = data.rows_skipped ? `, ${data.rows_skipped} skipped` : "";
    showToast(`${label}: ${data.rows_inserted} rows${skipped}`);
    setUploadStatus(data.errors?.length ? "warning" : "success", `${label}: ${data.rows_inserted} rows${skipped}`, data.errors || []);
    if (typeof clearOperationalCaches === "function") {
      clearOperationalCaches();
    }
  } catch (e) {
    console.error(e);
    showToast(`${label} failed`);
    setUploadStatus("error", `${label} failed. Check the entered values and try again.`);
  } finally {
    toggleButtons(false);
  }
}

function submitDealerEntries() {
  const rows = Array.from(document.querySelectorAll("#dealerEntryRows .manual-entry-row"))
    .map(row => ({
      dealer: row.querySelector(".dealerParty")?.value.trim(),
      bill_no: row.querySelector(".dealerBillNo")?.value.trim(),
      hen_type: row.querySelector(".dealerItem")?.value.trim(),
      nag: row.querySelector(".dealerNag")?.value,
      kgs: row.querySelector(".dealerWeight")?.value,
      rate_per_kg: row.querySelector(".dealerRate")?.value,
      transport_mortality_nag: row.querySelector(".dealerTransportMortalityNag")?.value,
      transport_mortality_weight: row.querySelector(".dealerTransportMortalityWeight")?.value
    }))
    .filter(row => row.dealer || row.hen_type || row.kgs || row.rate_per_kg || row.transport_mortality_nag || row.transport_mortality_weight);
  submitManualEntries("/entries/dealer", rows, "Dealer entries saved");
}

function submitVendorEntries() {
  const rows = Array.from(document.querySelectorAll("#vendorEntryRows .manual-entry-row"))
    .map(row => ({
      vendor: row.querySelector(".vendorParty")?.value.trim(),
      category: row.querySelector(".vendorCategory")?.value.trim(),
      hen_type: row.querySelector(".vendorItem")?.value.trim(),
      nag: row.querySelector(".vendorNag")?.value,
      kgs: row.querySelector(".vendorWeight")?.value,
      rate_per_kg: row.querySelector(".vendorRate")?.value
    }))
    .filter(row => row.vendor || row.hen_type || row.kgs || row.rate_per_kg);
  submitManualEntries("/entries/vendor", rows, "Vendor entries saved");
}

function submitPaymentEntries() {
  const rows = Array.from(document.querySelectorAll("#paymentEntryRows .manual-entry-row"))
    .map(row => ({
      party: row.querySelector(".paymentParty")?.value.trim(),
      amount: row.querySelector(".paymentAmount")?.value,
      payment_mode: row.querySelector(".paymentMode")?.value,
      direction: row.querySelector(".paymentDirection")?.value
    }))
    .filter(row => row.party || row.amount);
  submitManualEntries("/entries/payment", rows, "Payments saved");
}

function submitMortalityEntries() {
  const rows = Array.from(document.querySelectorAll("#mortalityEntryRows .manual-entry-row"))
    .map(row => ({
      hen_type: row.querySelector(".mortalityItem")?.value.trim(),
      nag: row.querySelector(".mortalityNag")?.value,
      weight: row.querySelector(".mortalityWeight")?.value
    }))
    .filter(row => row.hen_type || row.nag || row.weight);
  submitManualEntries("/entries/mortality", rows, "Mortality saved");
}

function submitOpeningBalanceEntries() {
  const rows = Array.from(document.querySelectorAll("#openingBalanceEntryRows .manual-entry-row"))
    .map(row => ({
      party: row.querySelector(".openingBalanceParty")?.value.trim(),
      opening_balance: row.querySelector(".openingBalanceAmount")?.value,
      balance_type: row.querySelector(".openingBalanceType")?.value
    }))
    .filter(row => row.party || row.opening_balance);
  submitManualEntries("/entries/opening-balance", rows, "Opening balances saved");
}

function submitOpeningStockEntries() {
  const rows = Array.from(document.querySelectorAll("#openingStockEntryRows .manual-entry-row"))
    .map(row => ({
      hen_type: row.querySelector(".openingStockItem")?.value.trim(),
      opening_nag: row.querySelector(".openingStockNag")?.value,
      opening_kgs: row.querySelector(".openingStockWeight")?.value
    }))
    .filter(row => row.hen_type || row.opening_kgs);
  submitManualEntries("/entries/opening-stock", rows, "Opening stock saved");
}

let itemSuggestTimer = null;
let manualPartySuggestTimer = null;
let uploadPartySuggestHideTimer = null;

function normalizeUploadPartyName(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function dedupeUploadPartyResults(parties) {
  const merged = new Map();
  (parties || []).forEach(party => {
    const key = normalizeUploadPartyName(party?.name);
    if (!key) return;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...party });
      return;
    }
    merged.set(key, {
      ...existing,
      ...party,
      phone: existing.phone || party.phone || "",
      address: existing.address || party.address || "",
      type: existing.type || party.type || ""
    });
  });
  return Array.from(merged.values()).sort((a, b) => String(a?.name || "").localeCompare(String(b?.name || "")));
}

function hideUploadPartySuggestionBox(box) {
  if (!box) return;
  box.innerHTML = "";
  box.style.display = "none";
}

function scheduleUploadPartySuggestionHide(box) {
  clearTimeout(uploadPartySuggestHideTimer);
  uploadPartySuggestHideTimer = setTimeout(() => hideUploadPartySuggestionBox(box), 220);
}

function renderUploadPartySuggestionBox(box, parties, onPick) {
  if (!box) return;
  box.innerHTML = "";

  if (!parties.length) {
    box.style.display = "none";
    return;
  }

  parties.forEach(party => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "typeahead-option";
    button.innerHTML = `
      <strong>${party.name}</strong>
      ${party.phone ? `<span>${party.phone}</span>` : ""}
    `;
    button.onmousedown = event => {
      event.preventDefault();
      onPick(party);
    };
    box.appendChild(button);
  });

  box.style.display = "block";
}

async function suggestItems(input) {
  const suggestions = document.getElementById("itemSuggestions");
  const query = input?.value.trim() || "";

  if (!suggestions) return;

  clearTimeout(itemSuggestTimer);

  if (query.length < 1) {
    suggestions.innerHTML = "";
    return;
  }

  itemSuggestTimer = setTimeout(async () => {
    try {
      const data = await optionalApiCall(`/items/search?q=${encodeURIComponent(query)}`, { results: [] });
      suggestions.innerHTML = "";

      (data.results || []).forEach(item => {
        const option = document.createElement("option");
        option.value = item;
        suggestions.appendChild(option);
      });
    } catch (e) {
      console.error(e);
      suggestions.innerHTML = "";
    }
  }, 200);
}

async function suggestManualParties(input) {
  const suggestions = document.getElementById("manualPartySuggestions");
  const query = input?.value.trim() || "";
  const box = input?.parentElement?.querySelector(".manual-party-suggest-box");

  if (!suggestions) return;

  clearTimeout(manualPartySuggestTimer);

  if (query.length < 2) {
    suggestions.innerHTML = "";
    hideUploadPartySuggestionBox(box);
    return;
  }

  manualPartySuggestTimer = setTimeout(async () => {
    try {
      const data = await optionalApiCall(`/party/search?name=${encodeURIComponent(query)}`, { results: [] });
      suggestions.innerHTML = "";
      const results = dedupeUploadPartyResults(data.results || []);
      results.forEach(party => {
        const option = document.createElement("option");
        option.value = party.name;
        suggestions.appendChild(option);
      });
      renderUploadPartySuggestionBox(box, results, party => {
        if (input) input.value = party.name;
        hideUploadPartySuggestionBox(box);
      });
    } catch (e) {
      console.error(e);
      suggestions.innerHTML = "";
      hideUploadPartySuggestionBox(box);
    }
  }, 200);
}

async function suggestDirectoryParties() {
  const input = document.getElementById("directoryPartyName");
  const suggestions = document.getElementById("manualPartySuggestions");
  const box = document.getElementById("directoryPartySuggestBox");
  const query = input?.value.trim() || "";

  if (!input || !suggestions) return;

  clearTimeout(manualPartySuggestTimer);

  if (query.length < 2) {
    suggestions.innerHTML = "";
    hideUploadPartySuggestionBox(box);
    return;
  }

  manualPartySuggestTimer = setTimeout(async () => {
    try {
      const data = await optionalApiCall(`/party/search?name=${encodeURIComponent(query)}`, { results: [] });
      suggestions.innerHTML = "";
      const results = dedupeUploadPartyResults(data.results || []);
      results.forEach(party => {
        const option = document.createElement("option");
        option.value = party.name;
        suggestions.appendChild(option);
      });
      renderUploadPartySuggestionBox(box, results, async party => {
        input.value = party.name;
        hideUploadPartySuggestionBox(box);
        await hydrateDirectoryPartyForm(party.name);
      });
    } catch (e) {
      console.error(e);
      suggestions.innerHTML = "";
      hideUploadPartySuggestionBox(box);
    }
  }, 200);
}

async function hydrateDirectoryPartyForm(name) {
  const query = String(name || "").trim();
  if (query.length < 2) {
    const partyIdInput = document.getElementById("directoryPartyId");
    if (partyIdInput) partyIdInput.value = "";
    return;
  }

  try {
    const data = await optionalApiCall(`/party/profile?name=${encodeURIComponent(query)}`, null, "GET", null, { cache: false });
    const party = data?.party;
    if (!party) return;

    const partyIdInput = document.getElementById("directoryPartyId");
    const phoneInput = document.getElementById("directoryPartyPhone");
    const addressInput = document.getElementById("directoryPartyAddress");
    const typeInput = document.getElementById("directoryPartyType");
    if (partyIdInput) partyIdInput.value = party.id || "";
    if (phoneInput) phoneInput.value = party.phone || "";
    if (addressInput) addressInput.value = party.address || "";
    if (typeInput) typeInput.value = party.type || "BOTH";
    rememberDirectoryLinkedParty(party);
  } catch (e) {
    console.error(e);
  }
}

async function selectDirectoryParty(name) {
  if (!name) {
    resetDirectoryPartyForm(false);
    return;
  }
  const select = document.getElementById("directoryPartySelect");
  const nameInput = document.getElementById("directoryPartyName");
  const partyIdInput = document.getElementById("directoryPartyId");
  if (nameInput) nameInput.value = name;
  if (partyIdInput && select?.selectedOptions?.[0]) {
    partyIdInput.value = select.selectedOptions[0].dataset.partyId || "";
  }
  await hydrateDirectoryPartyForm(name);
}

async function savePartyDirectoryEntry() {
  const partyId = document.getElementById("directoryPartyId")?.value.trim() || "";
  const name = document.getElementById("directoryPartyName")?.value.trim();
  const phone = document.getElementById("directoryPartyPhone")?.value.trim() || "";
  const address = document.getElementById("directoryPartyAddress")?.value.trim() || "";
  const type = document.getElementById("directoryPartyType")?.value || "BOTH";

  if (!name) {
    showToast("Enter party name");
    return;
  }

  toggleButtons(true);
  setUploadStatus("info", "Saving party...");

  try {
    const data = await apiCall(
      "/party-directory",
      "POST",
      JSON.stringify({ rows: [{ party_id: partyId, name, phone, address, type }] }),
      { "Content-Type": "application/json" }
    );

    if (data.error) {
      showToast(data.error);
      setUploadStatus("error", data.error);
      return;
    }

    showToast("Party saved");
    setUploadStatus("success", `Party saved. ${data.rows_inserted || 0} added, ${data.rows_updated || 0} updated.`);
    resetDirectoryPartyForm();
    if (typeof clearCachedResponse === "function") {
      clearCachedResponse("/party-directory");
      clearCachedResponsesByPrefix?.("/party/profile?name=");
      clearCachedResponsesByPrefix?.("/party/search?name=");
    }
    await loadPartyDirectory();
  } catch (e) {
    console.error(e);
    showToast("Party save failed");
    setUploadStatus("error", "Party save failed. Check the entered details and try again.");
  } finally {
    toggleButtons(false);
  }
}

async function loadPartyDirectory() {
  const select = document.getElementById("directoryPartySelect");
  if (!select) return;

  if (select) {
    select.innerHTML = `<option value="">Loading saved parties...</option>`;
  }

  try {
    const data = await optionalApiCall("/party-directory", { results: [] }, "GET", null, { cache: true });
    const results = data.results || [];
    if (select) {
      select.innerHTML = `<option value="">Select saved party</option>`;
      results.forEach(party => {
        const option = document.createElement("option");
        option.value = party.name || "";
        option.textContent = party.phone ? `${party.name} - ${party.phone}` : party.name;
        option.dataset.partyId = party.id || "";
        select.appendChild(option);
      });
    }
    if (!results.length) {
      return;
    }
  } catch (e) {
    console.error(e);
    if (select) {
      select.innerHTML = `<option value="">Saved parties failed to load</option>`;
    }
  }
}

function resetDirectoryPartyForm(resetSelect = true) {
  const select = document.getElementById("directoryPartySelect");
  const partyId = document.getElementById("directoryPartyId");
  const name = document.getElementById("directoryPartyName");
  const phone = document.getElementById("directoryPartyPhone");
  const address = document.getElementById("directoryPartyAddress");
  const type = document.getElementById("directoryPartyType");

  if (resetSelect && select) select.value = "";
  if (partyId) partyId.value = "";
  if (name) name.value = "";
  if (phone) phone.value = "";
  if (address) address.value = "";
  if (type) type.value = "BOTH";
  clearDirectoryLinkedParty();
}

function setUploadStatus(type, message, errors = []) {
  const status = document.getElementById("uploadStatus");
  if (!status) return;

  status.className = `notice ${type}`;
  status.innerHTML = "";

  const title = document.createElement("strong");
  title.innerText = message;
  status.appendChild(title);

  if (errors.length) {
    const list = document.createElement("ul");
    errors.slice(0, 5).forEach(error => {
      const item = document.createElement("li");
      item.innerText = `Row ${error.row}: ${error.error}`;
      list.appendChild(item);
    });
    status.appendChild(list);
  }
}
