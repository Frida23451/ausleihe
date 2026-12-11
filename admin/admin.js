const deviceList = document.querySelector("#devices");
const archivedDeviceList = document.querySelector("#archived-devices");
const message = document.querySelector("#message");

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Die Anfrage ist fehlgeschlagen.");
  return body;
}

async function loadDevices() {
  deviceList.innerHTML = "<p>Lade Bestand …</p>";
  try {
    const { devices, archivedDevices = [] } = await request("/api/admin/devices");
    if (devices.length === 0) {
      deviceList.innerHTML = "<p>Noch keine Geräte erfasst.</p>";
    } else {
      deviceList.innerHTML = devices.map((device, index) => `
        <article class="device-card">
          <div>
            <h3>${escapeHtml(device.name)}</h3>
            ${device.assetTag ? `<p class="device-meta">Inventarnummer ${escapeHtml(device.assetTag)}</p>` : ""}
            <p class="status">${escapeHtml(device.status)}</p>
            ${device.borrowerName ? `<p class="device-meta">Bei ${escapeHtml(device.borrowerName)}</p><p class="device-meta">Fällig: ${escapeHtml(device.dueDate)}</p>` : ""}
            <a class="download-link" download="qr-${escapeHtml(device.id)}.png" href="${device.qrCode}">QR-Code herunterladen</a>
            <div class="device-actions">
              <button class="button secondary" type="button" data-action="edit" data-device-id="${escapeHtml(device.id)}">Bearbeiten</button>
              <button class="button danger-button" type="button" data-action="archive" data-device-id="${escapeHtml(device.id)}">Archivieren</button>
            </div>
          </div>
          <img src="${device.qrCode}" alt="QR-Code für ${escapeHtml(device.name)}">
          <form class="edit-device-form hidden" id="edit-device-${escapeHtml(device.id)}" data-device-id="${escapeHtml(device.id)}">
            <h3>Gerätedaten bearbeiten</h3>
            <label class="field">Gerätename<input name="name" maxlength="100" required value="${escapeHtml(device.name)}"></label>
            <label class="field">Inventarnummer (optional)<input name="assetTag" maxlength="100" value="${escapeHtml(device.assetTag || "")}"></label>
            <button class="button primary" type="submit">Änderungen speichern</button>
          </form>
        </article>
      `).join("");
    }
    document.querySelector("#archived-section").classList.toggle("hidden", archivedDevices.length === 0);
    archivedDeviceList.innerHTML = archivedDevices.map((device) => `
      <article class="device-card archived-card">
        <div>
          <h3>${escapeHtml(device.name)}</h3>
          ${device.assetTag ? `<p class="device-meta">Inventarnummer ${escapeHtml(device.assetTag)}</p>` : ""}
          <p class="status">${escapeHtml(device.status)}</p>
          <p class="device-meta">Archiviert am ${escapeHtml(formatDateTime(device.archivedAt))}</p>
          <div class="device-actions">
            <button class="button secondary" type="button" data-action="restore" data-device-id="${escapeHtml(device.id)}">Wiederherstellen</button>
          </div>
        </div>
      </article>
    `).join("");
  } catch (error) {
    deviceList.innerHTML = `<p class="error-copy">${escapeHtml(error.message)}</p>`;
  }
}

async function handleDeviceAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const { action, deviceId } = button.dataset;
  if (action === "edit") {
    document.querySelector(`#edit-device-${CSS.escape(deviceId)}`).classList.toggle("hidden");
    return;
  }
  if (action === "archive" && !window.confirm("Gerät aus dem aktiven Bestand entfernen? Der QR-Code wird deaktiviert, der Ausleihverlauf bleibt erhalten.")) {
    return;
  }
  try {
    const result = await request(`/api/admin/devices/${encodeURIComponent(deviceId)}/${action}`, {
      method: "POST"
    });
    showMessage(result.message);
    await loadDevices();
  } catch (error) {
    showMessage(error.message, true);
  }
}

function showMessage(text, isError = false) {
  message.textContent = text;
  message.classList.toggle("error", isError);
}

function formatDateTime(value) {
  if (!value) return "Noch offen";
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

async function loadHistory() {
  const historyList = document.querySelector("#history");
  historyList.innerHTML = "<p>Lade Verlauf …</p>";
  try {
    const { loans, handoffs } = await request("/api/admin/history");
    if (loans.length === 0) {
      historyList.innerHTML = "<p>Noch keine Ausleihen erfasst.</p>";
      return;
    }
    const handoffsByLoan = new Map();
    for (const handoff of handoffs) {
      const entries = handoffsByLoan.get(handoff.loan_id) || [];
      entries.push(handoff);
      handoffsByLoan.set(handoff.loan_id, entries);
    }
    historyList.innerHTML = loans.map((loan) => {
      const events = handoffsByLoan.get(loan.id) || [];
      const handoffLog = events.length
        ? `<ul class="handoff-log">${events.map((event) => `
            <li>${escapeHtml(event.from_name)} → ${escapeHtml(event.to_name)} · ${event.status === "accepted" ? `bestätigt ${escapeHtml(formatDateTime(event.accepted_at))}` : event.status === "cancelled" ? "abgebrochen" : "offen"}</li>
          `).join("")}</ul>`
        : "";
      return `
        <article class="history-card">
          <h3>${escapeHtml(loan.device_name)}${loan.asset_tag ? ` · ${escapeHtml(loan.asset_tag)}` : ""}</h3>
          <p><strong>Zuletzt verantwortlich:</strong> ${escapeHtml(loan.borrower_name)}</p>
          <p class="device-meta">Ausgeliehen: ${escapeHtml(formatDateTime(loan.borrowed_at))} · Fällig: ${escapeHtml(loan.due_date)}</p>
          <p class="device-meta">Zurückgegeben: ${escapeHtml(formatDateTime(loan.returned_at))}${loan.return_condition ? ` · Zustand: ${escapeHtml(loan.return_condition)}` : ""}</p>
          ${handoffLog}
        </article>`;
    }).join("");
  } catch (error) {
    historyList.innerHTML = `<p class="error-copy">${escapeHtml(error.message)}</p>`;
  }
}

document.querySelector("#device-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  showMessage("");
  const form = new FormData(formElement);
  try {
    await request("/api/admin/devices", {
      method: "POST",
      body: JSON.stringify({ name: form.get("name"), assetTag: form.get("assetTag") })
    });
    formElement.reset();
    showMessage("Gerät erfasst. Der QR-Code ist unten in der Geräteliste verfügbar.");
    await Promise.all([loadDevices(), loadHistory()]);
  } catch (error) {
    showMessage(error.message, true);
  }
});

deviceList.addEventListener("click", handleDeviceAction);
archivedDeviceList.addEventListener("click", handleDeviceAction);
deviceList.addEventListener("submit", async (event) => {
  const formElement = event.target.closest(".edit-device-form");
  if (!formElement) return;
  event.preventDefault();
  const form = new FormData(formElement);
  try {
    const result = await request(`/api/admin/devices/${encodeURIComponent(formElement.dataset.deviceId)}`, {
      method: "PUT",
      body: JSON.stringify({ name: form.get("name"), assetTag: form.get("assetTag") })
    });
    showMessage(result.message);
    await Promise.all([loadDevices(), loadHistory()]);
  } catch (error) {
    showMessage(error.message, true);
  }
});

document.querySelector("#refresh").addEventListener("click", loadDevices);
document.querySelector("#refresh-history").addEventListener("click", loadHistory);
loadDevices();
loadHistory();
