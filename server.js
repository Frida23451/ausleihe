const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const QRCode = require("qrcode");
const Database = require("better-sqlite3");

const publicDirectory = path.join(__dirname, "public");
const adminDirectory = path.join(__dirname, "admin");

function createDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new Database(databasePath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      asset_tag TEXT UNIQUE,
      qr_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      archived_at TEXT
    );

    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY,
      device_id INTEGER NOT NULL REFERENCES devices(id),
      borrower_name TEXT NOT NULL,
      borrowed_at TEXT NOT NULL,
      due_date TEXT NOT NULL,
      returned_at TEXT,
      returned_by TEXT,
      return_condition TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_active_loan_per_device
      ON loans(device_id) WHERE returned_at IS NULL;

    CREATE TABLE IF NOT EXISTS handoffs (
      id INTEGER PRIMARY KEY,
      loan_id INTEGER NOT NULL REFERENCES loans(id),
      from_name TEXT NOT NULL,
      to_name TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      accepted_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'cancelled'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_handoff_per_loan
      ON handoffs(loan_id) WHERE status = 'pending';
  `);
  const deviceColumns = db.pragma("table_info(devices)");
  if (!deviceColumns.some((column) => column.name === "archived_at")) {
      db.exec("ALTER TABLE devices ADD COLUMN archived_at TEXT");
  }
  return db;
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length
    && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function createApp({ db, publicBaseUrl, adminPassword, trustProxy = false }) {
  if (!db) throw new Error("A database connection is required.");
  if (!publicBaseUrl) throw new Error("PUBLIC_BASE_URL is required.");
  if (!adminPassword) throw new Error("ADMIN_PASSWORD is required.");

  const app = express();
  app.set("trust proxy", trustProxy);
  app.disable("x-powered-by");
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        styleSrc: ["'self'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"]
      }
    }
  }));
  app.use(express.json({ limit: "16kb" }));

  const requireAdmin = (req, res, next) => {
    const header = req.get("authorization") || "";
    const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header);
    if (match) {
      const credentials = Buffer.from(match[1], "base64").toString("utf8");
      const separator = credentials.indexOf(":");
      const username = separator < 0 ? "" : credentials.slice(0, separator);
      const password = separator < 0 ? "" : credentials.slice(separator + 1);
      if (username === "admin" && safeEqual(password, adminPassword)) {
        return next();
      }
    }
    res.set("WWW-Authenticate", 'Basic realm="Geraeteverwaltung", charset="UTF-8"');
    return res.status(401).send("Anmeldung erforderlich.");
  };

  const writes = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false
  });

  const getDevice = db.prepare(
    "SELECT * FROM devices WHERE qr_token = ? AND archived_at IS NULL"
  );
  const getActiveLoan = db.prepare(
    "SELECT * FROM loans WHERE device_id = ? AND returned_at IS NULL"
  );
  const getPendingHandoff = db.prepare(
    "SELECT * FROM handoffs WHERE loan_id = ? AND status = 'pending'"
  );

  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/g/:token", (req, res) => {
    res.sendFile(path.join(publicDirectory, "index.html"));
  });
  app.use(express.static(publicDirectory, { index: "index.html" }));
  app.use("/admin", requireAdmin, express.static(adminDirectory, { index: "index.html" }));

  app.get("/api/device/:token", (req, res) => {
    const device = getDevice.get(req.params.token);
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const loan = getActiveLoan.get(device.id);
    const pendingHandoff = loan ? getPendingHandoff.get(loan.id) : null;
    return res.json({
      device: { name: device.name, assetTag: device.asset_tag },
      loan: loan ? {
        borrowedAt: loan.borrowed_at,
        dueDate: loan.due_date,
        pendingHandoff: Boolean(pendingHandoff)
      } : null
    });
  });

  app.post("/api/device/:token/checkout", writes, (req, res) => {
    const device = getDevice.get(req.params.token);
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const borrowerName = cleanName(req.body.borrowerName);
    const dueDate = req.body.dueDate;
    if (!borrowerName || !isValidDate(dueDate) || dueDate < todayUtc()) {
      return res.status(400).json({ error: "Name und ein heutiges oder zukünftiges Rückgabedatum sind erforderlich." });
    }
    try {
      const result = db.prepare(`
        INSERT INTO loans (device_id, borrower_name, borrowed_at, due_date)
        SELECT id, ?, ?, ? FROM devices
        WHERE id = ? AND archived_at IS NULL
      `).run(borrowerName, new Date().toISOString(), dueDate, device.id);
      if (result.changes === 0) {
        return res.status(404).json({ error: "Gerät nicht gefunden." });
      }
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "Das Gerät ist bereits ausgeliehen." });
      }
      throw error;
    }
    return res.status(201).json({ message: "Ausleihe eingetragen." });
  });

  app.post("/api/device/:token/return", writes, (req, res) => {
    const device = getDevice.get(req.params.token);
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const loan = getActiveLoan.get(device.id);
    if (!loan) return res.status(409).json({ error: "Das Gerät ist nicht ausgeliehen." });
    const borrowerName = cleanName(req.body.borrowerName);
    const condition = cleanCondition(req.body.condition);
    if (!borrowerName || !sameName(borrowerName, loan.borrower_name) || !condition) {
      return res.status(400).json({ error: "Bitte den Namen der aktuellen ausleihenden Person bestätigen und den Gerätezustand angeben." });
    }
    const result = db.prepare(`
      UPDATE loans
      SET returned_at = ?, returned_by = ?, return_condition = ?
      WHERE id = ? AND returned_at IS NULL
    `).run(new Date().toISOString(), borrowerName, condition, loan.id);
    if (result.changes !== 1) {
      return res.status(409).json({ error: "Der Ausleihstatus hat sich geändert. Bitte Seite neu laden." });
    }
    return res.json({ message: "Rückgabe eingetragen. Das Gerät ist wieder verfügbar." });
  });

  app.post("/api/device/:token/handoff/request", writes, (req, res) => {
    const device = getDevice.get(req.params.token);
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const loan = getActiveLoan.get(device.id);
    if (!loan) return res.status(409).json({ error: "Das Gerät ist nicht ausgeliehen." });
    const fromName = cleanName(req.body.fromName);
    const toName = cleanName(req.body.toName);
    if (!fromName || !sameName(fromName, loan.borrower_name) || !toName
      || sameName(fromName, toName)) {
      return res.status(400).json({ error: "Bitte die aktuelle Person bestätigen und eine andere übernehmende Person eintragen." });
    }
    if (getPendingHandoff.get(loan.id)) {
      return res.status(409).json({ error: "Für dieses Gerät gibt es bereits eine offene Übergabe." });
    }
    db.prepare(`
      INSERT INTO handoffs (loan_id, from_name, to_name, requested_at, status)
      VALUES (?, ?, ?, ?, 'pending')
    `).run(loan.id, loan.borrower_name, toName, new Date().toISOString());
    return res.status(201).json({ message: "Übergabe angefragt. Die neue Person muss sie per QR-Scan bestätigen." });
  });

  app.post("/api/device/:token/handoff/accept", writes, (req, res) => {
    const device = getDevice.get(req.params.token);
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const loan = getActiveLoan.get(device.id);
    if (!loan) return res.status(409).json({ error: "Das Gerät ist nicht ausgeliehen." });
    const handoff = getPendingHandoff.get(loan.id);
    const recipientName = cleanName(req.body.recipientName);
    if (!handoff) return res.status(409).json({ error: "Es gibt keine offene Übergabe." });
    if (!recipientName || !sameName(recipientName, handoff.to_name)) {
      return res.status(400).json({ error: "Der Name muss mit der angefragten übernehmenden Person übereinstimmen." });
    }

    const accept = db.transaction(() => {
      const handoffResult = db.prepare(`
        UPDATE handoffs SET status = 'accepted', accepted_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(new Date().toISOString(), handoff.id);
      if (handoffResult.changes !== 1) return false;
      const loanResult = db.prepare(`
        UPDATE loans SET borrower_name = ? WHERE id = ? AND returned_at IS NULL
      `).run(recipientName, loan.id);
      return loanResult.changes === 1;
    });
    if (!accept()) return res.status(409).json({ error: "Die Übergabe konnte nicht bestätigt werden. Bitte Seite neu laden." });
    return res.json({ message: "Übergabe bestätigt. Die Rückgabefrist bleibt unverändert." });
  });

  app.post("/api/device/:token/handoff/cancel", writes, (req, res) => {
    const device = getDevice.get(req.params.token);
    if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
    const loan = getActiveLoan.get(device.id);
    if (!loan) return res.status(409).json({ error: "Das Gerät ist nicht ausgeliehen." });
    const fromName = cleanName(req.body.fromName);
    const pending = getPendingHandoff.get(loan.id);
    if (!pending || !fromName || !sameName(fromName, loan.borrower_name)) {
      return res.status(409).json({ error: "Die offene Übergabe konnte nicht abgebrochen werden." });
    }
    db.prepare("UPDATE handoffs SET status = 'cancelled' WHERE id = ?").run(pending.id);
    return res.json({ message: "Übergabe abgebrochen." });
  });

  app.get("/api/admin/devices", requireAdmin, async (_req, res, next) => {
    try {
      const rows = db.prepare(`
        SELECT d.id, d.name, d.asset_tag, d.qr_token, d.created_at,
          d.archived_at, l.borrower_name, l.due_date
        FROM devices d
        LEFT JOIN loans l ON l.device_id = d.id AND l.returned_at IS NULL
        ORDER BY d.name COLLATE NOCASE, d.id
      `).all();
      const activeRows = rows.filter((row) => !row.archived_at);
      const archivedRows = rows.filter((row) => row.archived_at);
      const toDevice = async (row, archived) => {
        const url = `${publicBaseUrl.replace(/\/+$/, "")}/g/${row.qr_token}`;
        return {
          id: row.id,
          name: row.name,
          assetTag: row.asset_tag,
          status: archived ? "Archiviert" : row.borrower_name ? "Ausgeliehen" : "Verfügbar",
          borrowerName: row.borrower_name,
          dueDate: row.due_date,
          archivedAt: row.archived_at,
          url,
          qrCode: archived
            ? null
            : await QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 240 })
        };
      };
      const devices = await Promise.all(activeRows.map((row) => toDevice(row, false)));
      const archivedDevices = await Promise.all(archivedRows.map((row) => toDevice(row, true)));
      return res.json({ devices, archivedDevices });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/api/admin/history", requireAdmin, (req, res) => {
    const loans = db.prepare(`
      SELECT l.id, d.name AS device_name, d.asset_tag, l.borrower_name,
        l.borrowed_at, l.due_date, l.returned_at, l.return_condition
      FROM loans l
      JOIN devices d ON d.id = l.device_id
      ORDER BY l.borrowed_at DESC, l.id DESC
      LIMIT 500
    `).all();
    const handoffs = db.prepare(`
      SELECT h.loan_id, h.from_name, h.to_name, h.requested_at,
        h.accepted_at, h.status
      FROM handoffs h
      ORDER BY h.requested_at DESC, h.id DESC
      LIMIT 1000
    `).all();
    return res.json({ loans, handoffs });
  });

  app.post("/api/admin/devices", requireAdmin, (req, res) => {
    const name = cleanName(req.body.name);
    const assetTag = req.body.assetTag === "" || req.body.assetTag == null
      ? null
      : cleanName(req.body.assetTag);
    if (!name || (req.body.assetTag != null && req.body.assetTag !== "" && !assetTag)) {
      return res.status(400).json({ error: "Bitte einen gültigen Gerätenamen angeben." });
    }
    const qrToken = crypto.randomBytes(32).toString("base64url");
    try {
      db.prepare(`
        INSERT INTO devices (name, asset_tag, qr_token, created_at)
        VALUES (?, ?, ?, ?)
      `).run(name, assetTag, qrToken, new Date().toISOString());
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "Diese Inventarnummer ist bereits vergeben." });
      }
      throw error;
    }
    return res.status(201).json({ message: "Gerät angelegt. Der QR-Code ist in der Geräteliste verfügbar." });
  });

  app.put("/api/admin/devices/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: "Ungültige Geräte-ID." });
    }
    const name = cleanName(req.body.name);
    const assetTag = req.body.assetTag === "" || req.body.assetTag == null
      ? null
      : cleanName(req.body.assetTag);
    if (!name || (req.body.assetTag != null && req.body.assetTag !== "" && !assetTag)) {
      return res.status(400).json({ error: "Bitte einen gültigen Gerätenamen angeben." });
    }
    try {
      const result = db.prepare(`
        UPDATE devices SET name = ?, asset_tag = ?
        WHERE id = ?
      `).run(name, assetTag, id);
      if (result.changes === 0) {
        return res.status(404).json({ error: "Gerät nicht gefunden." });
      }
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "Diese Inventarnummer ist bereits vergeben." });
      }
      throw error;
    }
    return res.json({ message: "Gerätedaten gespeichert." });
  });

  app.post("/api/admin/devices/:id/archive", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: "Ungültige Geräte-ID." });
    }
    const result = db.prepare(`
      UPDATE devices
      SET archived_at = ?
      WHERE id = ? AND archived_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM loans
          WHERE loans.device_id = devices.id AND loans.returned_at IS NULL
        )
    `).run(new Date().toISOString(), id);
    if (result.changes === 0) {
      const device = db.prepare("SELECT id, archived_at FROM devices WHERE id = ?").get(id);
      if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
      if (device.archived_at) return res.status(409).json({ error: "Das Gerät ist bereits archiviert." });
      return res.status(409).json({ error: "Ausgeliehene Geräte können nicht archiviert werden. Bitte zuerst die Rückgabe eintragen." });
    }
    return res.json({ message: "Gerät archiviert. Der Ausleihverlauf bleibt erhalten." });
  });

  app.post("/api/admin/devices/:id/restore", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: "Ungültige Geräte-ID." });
    }
    const result = db.prepare(`
      UPDATE devices SET archived_at = NULL
      WHERE id = ? AND archived_at IS NOT NULL
    `).run(id);
    if (result.changes === 0) {
      const device = db.prepare("SELECT id FROM devices WHERE id = ?").get(id);
      if (!device) return res.status(404).json({ error: "Gerät nicht gefunden." });
      return res.status(409).json({ error: "Das Gerät ist nicht archiviert." });
    }
    return res.json({ message: "Gerät wiederhergestellt." });
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    if (res.headersSent) return;
    return res.status(500).json({ error: "Interner Fehler. Bitte später erneut versuchen." });
  });
  return app;
}

function cleanName(value) {
  if (typeof value !== "string") return "";
  const name = value.trim().replace(/\s+/g, " ");
  return name.length > 0 && name.length <= 100 ? name : "";
}

function cleanCondition(value) {
  if (typeof value !== "string") return "";
  const condition = value.trim();
  return ["Einwandfrei", "Beschädigt", "Unvollständig"].includes(condition)
    ? condition
    : "";
}

function sameName(left, right) {
  return left.localeCompare(right, "de", { sensitivity: "base" }) === 0;
}

function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function resolvePublicBaseUrl(environment = process.env) {
  return environment.PUBLIC_BASE_URL || environment.RENDER_EXTERNAL_URL || "";
}

if (require.main === module) {
  const publicBaseUrl = resolvePublicBaseUrl();
  const adminPassword = process.env.ADMIN_PASSWORD;
  const port = Number(process.env.PORT || 3000);
  const databaseDirectory = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
  if (!publicBaseUrl || !adminPassword || adminPassword.length < 16) {
    throw new Error("Set PUBLIC_BASE_URL (or run on Render) and ADMIN_PASSWORD (at least 16 characters) before starting.");
  }
  if (process.env.NODE_ENV === "production" && !publicBaseUrl.startsWith("https://")) {
    throw new Error("PUBLIC_BASE_URL must use HTTPS in production.");
  }
  const db = createDatabase(path.join(databaseDirectory, "ausleihe.sqlite"));
  const app = createApp({
    db,
    publicBaseUrl,
    adminPassword,
    trustProxy: process.env.TRUST_PROXY === "true" ? 1 : false
  });
  app.listen(port, "0.0.0.0", () => {
    console.log(`Ausleihe-App läuft auf Port ${port}.`);
  });
}

module.exports = { createApp, createDatabase, resolvePublicBaseUrl };
