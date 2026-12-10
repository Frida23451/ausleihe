const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { createApp, createDatabase } = require("../server");

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "ausleihe-test-"));
const db = createDatabase(path.join(tempDirectory, "test.sqlite"));
const password = "test-password-for-admin";
const app = createApp({
  db,
  publicBaseUrl: "https://example.test",
  adminPassword: password
});
let server;
let baseUrl;
let token;
const adminAuthorization = `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const result = db.prepare(`
    INSERT INTO devices (name, asset_tag, qr_token, created_at)
    VALUES (?, ?, ?, ?)
  `).run("Testkamera", "CAM-1", crypto.randomBytes(32).toString("base64url"), new Date().toISOString());
  token = db.prepare("SELECT qr_token FROM devices WHERE id = ?").get(result.lastInsertRowid).qr_token;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  db.close();
  fs.rmSync(tempDirectory, { recursive: true, force: true });
});

async function api(url, options = {}) {
  return fetch(`${baseUrl}${url}`, options);
}

test("admin endpoints require authentication and create unique device QR links", async () => {
  const denied = await api("/api/admin/devices");
  assert.equal(denied.status, 401);

  const created = await api("/api/admin/devices", {
    method: "POST",
    headers: { Authorization: adminAuthorization, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Mikrofon", assetTag: "MIC-2" })
  });
  assert.equal(created.status, 201);

  const response = await api("/api/admin/devices", {
    headers: { Authorization: adminAuthorization }
  });
  const { devices } = await response.json();
  assert.equal(devices.length, 2);
  assert.match(devices[0].url, /^https:\/\/example\.test\/g\//);
  assert.match(devices[0].qrCode, /^data:image\/png;base64,/);
});

test("one device can be checked out once, handed over with confirmation, and returned", async () => {
  const dueDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const checkout = await api(`/api/device/${token}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ borrowerName: "Anna Beispiel", dueDate })
  });
  assert.equal(checkout.status, 201);

  const publicLoanView = await api(`/api/device/${token}`);
  const publicLoanData = await publicLoanView.json();
  assert.equal(Object.hasOwn(publicLoanData.loan, "borrowerName"), false);

  const duplicate = await api(`/api/device/${token}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ borrowerName: "Max Beispiel", dueDate })
  });
  assert.equal(duplicate.status, 409);

  const request = await api(`/api/device/${token}/handoff/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fromName: "Anna Beispiel", toName: "Max Beispiel" })
  });
  assert.equal(request.status, 201);

  const mismatchedAcceptance = await api(`/api/device/${token}/handoff/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientName: "Someone Else" })
  });
  assert.equal(mismatchedAcceptance.status, 400);

  const accepted = await api(`/api/device/${token}/handoff/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientName: "Max Beispiel" })
  });
  assert.equal(accepted.status, 200);

  const returned = await api(`/api/device/${token}/return`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ borrowerName: "Max Beispiel", condition: "Einwandfrei" })
  });
  assert.equal(returned.status, 200);

  const available = await api(`/api/device/${token}`);
  assert.equal((await available.json()).loan, null);

  const history = await api("/api/admin/history", {
    headers: { Authorization: adminAuthorization }
  });
  const recorded = await history.json();
  assert.equal(recorded.loans.length, 1);
  assert.ok(recorded.loans[0].returned_at);
  assert.equal(recorded.handoffs[0].status, "accepted");
});

test("invalid dates and unknown QR tokens are rejected", async () => {
  const badDate = await api(`/api/device/${token}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ borrowerName: "Anna", dueDate: "2026-02-31" })
  });
  assert.equal(badDate.status, 400);
  const unknown = await api("/api/device/not-a-real-token");
  assert.equal(unknown.status, 404);
});
