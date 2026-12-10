const token = window.location.pathname.startsWith("/g/")
  ? window.location.pathname.slice(3)
  : "";
const content = document.querySelector("#content");
const toast = document.querySelector("#toast");

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function formatDate(value) {
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "long" }).format(new Date(`${value}T00:00:00`));
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  window.setTimeout(() => toast.classList.remove("visible"), 4500);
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

function field(label, name, type = "text", required = true, attributes = "") {
  return `<label class="field">${label}<input name="${name}" type="${type}" ${required ? "required" : ""} ${attributes}></label>`;
}

function renderAvailable(device) {
  const minimumDate = new Date().toISOString().slice(0, 10);
  content.innerHTML = `
    <div class="device-heading">
      <div>
        <p class="eyebrow">GERÄT</p>
        <h2>${escapeHtml(device.name)}</h2>
        ${device.assetTag ? `<p class="muted">Inventarnummer ${escapeHtml(device.assetTag)}</p>` : ""}
      </div>
      <span class="badge available">Verfügbar</span>
    </div>
    <p>Trage dich ein, wenn du das Gerät jetzt mitnimmst.</p>
    <form id="checkout-form">
      ${field("Dein Vor- und Nachname", "borrowerName", "text", true, 'autocomplete="name" maxlength="100"')}
      ${field("Voraussichtliches Rückgabedatum", "dueDate", "date", true, `min="${minimumDate}"`)}
      <button class="button primary" type="submit">Ausleihe eintragen</button>
    </form>`;
  document.querySelector("#checkout-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request(`/api/device/${encodeURIComponent(token)}/checkout`, {
        method: "POST",
        body: JSON.stringify({ borrowerName: form.get("borrowerName"), dueDate: form.get("dueDate") })
      });
      showToast("Ausleihe eingetragen.");
      await loadDevice();
    } catch (error) {
      showToast(error.message, true);
    }
  });
}

function renderLoaned(device, loan) {
  const pending = loan.pendingHandoff;
  content.innerHTML = `
    <div class="device-heading">
      <div>
        <p class="eyebrow">GERÄT</p>
        <h2>${escapeHtml(device.name)}</h2>
        ${device.assetTag ? `<p class="muted">Inventarnummer ${escapeHtml(device.assetTag)}</p>` : ""}
      </div>
      <span class="badge loaned">Ausgeliehen</span>
    </div>
    <dl class="details">
      <div><dt>Rückgabe fällig</dt><dd>${formatDate(loan.dueDate)}</dd></div>
    </dl>
    <p class="muted">Aus Datenschutzgründen werden Namen nur in der geschützten Verwaltung angezeigt.</p>
    ${pending ? renderPendingHandoff() : renderActions()}`;
  if (pending) attachAcceptHandler();
  else attachActionHandlers();
}

function renderActions() {
  return `
    <div class="action-grid">
      <button class="button secondary" id="show-handoff" type="button">Gerät weitergeben</button>
      <button class="button secondary" id="show-return" type="button">Gerät zurückgeben</button>
    </div>
    <form id="handoff-form" class="hidden">
      <h3>Übergabe an eine andere Person</h3>
      <p class="muted">Die neue Person scannt danach denselben QR-Code und bestätigt die Übernahme. Bis dahin bleibt das Gerät auf deinen Namen ausgeliehen.</p>
      ${field("Dein Name (aktuelle ausleihende Person)", "fromName", "text", true, 'autocomplete="name" maxlength="100"')}
      ${field("Name der übernehmenden Person", "toName", "text", true, 'autocomplete="name" maxlength="100"')}
      <button class="button primary" type="submit">Übergabe anfragen</button>
    </form>
    <form id="return-form" class="hidden">
      <h3>Rückgabe bestätigen</h3>
      <p class="muted">Der tatsächliche Rückgabezeitpunkt wird automatisch gespeichert.</p>
      ${field("Dein Name (aktuelle ausleihende Person)", "borrowerName", "text", true, 'autocomplete="name" maxlength="100"')}
      <label class="field">Zustand bei Rückgabe
        <select name="condition" required>
          <option value="">Bitte auswählen</option>
          <option>Einwandfrei</option>
          <option>Beschädigt</option>
          <option>Unvollständig</option>
        </select>
      </label>
      <button class="button primary" type="submit">Rückgabe eintragen</button>
    </form>`;
}

function renderPendingHandoff() {
  return `
    <div class="notice">
      <p class="eyebrow">ÜBERGABE ANGEFRAGT</p>
      <p>Dieses Gerät soll an eine andere Person übergeben werden. Die vorgesehene Person muss denselben QR-Code scannen und die Übernahme mit ihrem Namen bestätigen.</p>
      <p class="muted">Bis zur Bestätigung bleibt die bisherige Ausleihe aktiv. Die Rückgabefrist bleibt bestehen.</p>
    </div>
    <form id="accept-form">
      ${field("Dein Name (vorgesehene übernehmende Person)", "recipientName", "text", true, 'autocomplete="name" maxlength="100"')}
      <button class="button primary" type="submit">Gerät übernehmen</button>
    </form>
    <form id="cancel-form" class="inline-form">
      ${field("Abbrechen: dein Name (aktuelle ausleihende Person)", "fromName")}
      <button class="button text-button" type="submit">Übergabe abbrechen</button>
    </form>`;
}

function attachActionHandlers(loan) {
  document.querySelector("#show-handoff").addEventListener("click", () => {
    document.querySelector("#handoff-form").classList.toggle("hidden");
  });
  document.querySelector("#show-return").addEventListener("click", () => {
    document.querySelector("#return-form").classList.toggle("hidden");
  });
  document.querySelector("#handoff-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request(`/api/device/${encodeURIComponent(token)}/handoff/request`, {
        method: "POST",
        body: JSON.stringify({ fromName: form.get("fromName"), toName: form.get("toName") })
      });
      showToast("Anfrage gespeichert. Die andere Person muss die Übergabe noch bestätigen.");
      await loadDevice();
    } catch (error) {
      showToast(error.message, true);
    }
  });
  document.querySelector("#return-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request(`/api/device/${encodeURIComponent(token)}/return`, {
        method: "POST",
        body: JSON.stringify({ borrowerName: form.get("borrowerName"), condition: form.get("condition") })
      });
      showToast("Rückgabe gespeichert.");
      await loadDevice();
    } catch (error) {
      showToast(error.message, true);
    }
  });
}

function attachAcceptHandler() {
  document.querySelector("#accept-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request(`/api/device/${encodeURIComponent(token)}/handoff/accept`, {
        method: "POST",
        body: JSON.stringify({ recipientName: form.get("recipientName") })
      });
      showToast("Übergabe bestätigt.");
      await loadDevice();
    } catch (error) {
      showToast(error.message, true);
    }
  });
  document.querySelector("#cancel-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request(`/api/device/${encodeURIComponent(token)}/handoff/cancel`, {
        method: "POST",
        body: JSON.stringify({ fromName: form.get("fromName") })
      });
      showToast("Übergabe abgebrochen.");
      await loadDevice();
    } catch (error) {
      showToast(error.message, true);
    }
  });
}

async function loadDevice() {
  try {
    if (!token) throw new Error("Bitte den QR-Code am Gerät scannen.");
    const data = await request(`/api/device/${encodeURIComponent(token)}`);
    if (data.loan) renderLoaned(data.device, data.loan);
    else renderAvailable(data.device);
  } catch (error) {
    content.innerHTML = `<p class="error-copy">${escapeHtml(error.message)}</p>`;
  }
}

loadDevice();
