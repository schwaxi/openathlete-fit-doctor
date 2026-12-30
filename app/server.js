// OpenAthlete FIT-Doctor
// Kleiner Server ohne Zusatzpakete (nur Node.js >= 20 + @garmin/fitsdk).
// Meldet sich mit deinem OpenAthlete-Konto an der offiziellen API an, prueft alle
// Aktivitaeten mit den Regeln aus fit-werkstatt und kann Auffaelligkeiten reparieren.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { createOA, apiError } from "./oa.js";
import { createStore } from "./store.js";
import { createScanner } from "./scan.js";
import { repairFit } from "./findings.js";
import { readFit } from "./fit-io.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PUBLIC_DIR = path.join(__dirname, "public");
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

const oa = createOA(process.env.OA_API_URL || "http://api:3000");
const store = createStore(DATA_DIR);

// Garmin-Gateway (Aktivitaet in Garmin ersetzen: loeschen + reparierte FIT importieren)
const GATEWAY_URL = (process.env.GARMIN_GATEWAY_URL || "").replace(/\/+$/, "");
const GATEWAY_TOKEN = process.env.GARMIN_GATEWAY_TOKEN || "";
const GATEWAY_ACCOUNT = process.env.GARMIN_GATEWAY_ACCOUNT || "default";

// ---------------------------------------------------------------------------
// Sitzungen (nur im Speicher; nach Neustart neu anmelden)
// ---------------------------------------------------------------------------
const sessions = new Map(); // sid -> { accessToken, refreshToken, email, lastUsed }
setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of sessions) if (now - s.lastUsed > SESSION_IDLE_MS) sessions.delete(sid);
}, 60 * 60 * 1000).unref();

function getSession(req) {
  const cookie = req.headers.cookie || "";
  const m = cookie.match(/(?:^|;\s*)fd_sid=([a-f0-9]{64})/);
  if (!m) return null;
  const s = sessions.get(m[1]);
  if (!s) return null;
  s.lastUsed = Date.now();
  s.sid = m[1];
  return s;
}

async function refresh(session) {
  const r = await oa.request("POST", "/auth/refresh-token", { body: { refreshToken: session.refreshToken } });
  if (!r.ok || !r.data || !r.data.accessToken) return false;
  session.accessToken = r.data.accessToken;
  if (r.data.refreshToken) session.refreshToken = r.data.refreshToken;
  return true;
}

/** API-Aufruf mit Anmeldung; bei abgelaufenem Token einmal erneuern. */
async function authed(session, method, urlPath, opts = {}) {
  let r = await oa.request(method, urlPath, { ...opts, token: session.accessToken });
  if (r.status === 401 && (await refresh(session))) r = await oa.request(method, urlPath, { ...opts, token: session.accessToken });
  return r;
}

const scanner = createScanner({ authed, apiError, store, getHrMax: () => store.cfg.hrMax });

// ---------------------------------------------------------------------------
// Helfer
// ---------------------------------------------------------------------------
function send(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit = 1 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("Anfrage zu groß"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Ungültiges JSON"));
      }
    });
    req.on("error", reject);
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

function serveStatic(req, res, urlPath) {
  let rel = urlPath === "/" ? "/index.html" : urlPath;
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Nicht gefunden");
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(buf);
  });
}

function cacheSummary() {
  const acts = Object.values(store.scan.activities);
  const open = acts.filter((a) => !a.dismissed);
  return {
    activities: acts.length,
    withData: acts.filter((a) => !a.noData).length,
    flagged: open.filter((a) => a.level >= 2).length,
    serious: open.filter((a) => a.level === 3).length,
    dismissed: acts.filter((a) => a.dismissed).length,
    updatedAt: store.scan.updatedAt,
  };
}

function rowOf(a) {
  const agg = new Map();
  for (const f of a.findings ?? []) {
    const k = `${f.ch}|${f.kind}`;
    const g = agg.get(k) ?? { ch: f.ch, kind: f.kind, count: 0, points: 0 };
    g.count++;
    g.points += f.n;
    agg.set(k, g);
  }
  return {
    eventId: a.eventId,
    name: a.name,
    startDate: a.startDate,
    sport: a.sport,
    distance: a.distance,
    movingTime: a.movingTime,
    level: a.level,
    records: a.records,
    counts: [...agg.values()],
    kinds: [...new Set((a.findings ?? []).map((f) => f.kind))],
    marked: !!a.marked,
    dismissed: !!a.dismissed,
    excluded: !!a.exclusion,
    replaced: !!a.replaced,
    rollout: a.rollout ?? null,
    archive: !!a.archive,
    garminReplaced: a.garminReplaced ?? null,
    hrMaxSeen: a.hrMaxSeen ?? null,
    noData: !!a.noData,
  };
}

function safeFileName(s) {
  return String(s || "aktivitaet").replace(/[^\w.\- ()äöüÄÖÜß]/g, "_").trim().slice(0, 80) || "aktivitaet";
}

/** Reparatur rechnen und die neue FIT-Datei im Datenordner ablegen. */
async function computeRepair(session, eventId) {
  const fitRes = await authed(session, "GET", `/event/${eventId}/fit`, { raw: true });
  if (!fitRes.ok) return { error: `FIT nicht abrufbar: ${apiError(fitRes)}`, status: fitRes.status };
  let fit;
  try {
    fit = readFit(fitRes.buffer);
  } catch {
    return { error: "Die Datei ist keine gültige FIT-Datei" };
  }
  const rep = repairFit(fit, store.cfg.hrMax || 0);
  fs.writeFileSync(store.repairedPath(eventId), Buffer.from(rep.bytes));
  return { rep };
}

// --- Garmin-Gateway: Aktivität in Garmin Connect ersetzen (alte löschen, reparierte FIT importieren) ---
async function gateway(method, urlPath, { raw, body } = {}) {
  if (!GATEWAY_URL || !GATEWAY_TOKEN) return { ok: false, status: 0, error: "Garmin-Gateway nicht konfiguriert (GARMIN_GATEWAY_URL/GATEWAY_TOKEN fehlen)." };
  const headers = { Authorization: `Bearer ${GATEWAY_TOKEN}` };
  let payload;
  if (raw) {
    headers["Content-Type"] = "application/octet-stream";
    payload = raw;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  try {
    const res = await fetch(GATEWAY_URL + urlPath, { method, headers, body: payload });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { detail: text.slice(0, 300) }; }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, error: `Garmin-Gateway nicht erreichbar (${GATEWAY_URL}): ${e.message}` };
  }
}
function gwError(r) {
  if (r.error) return r.error;
  const d = r.data?.detail ?? r.data?.message ?? r.data;
  const msg = typeof d === "string" ? d : Array.isArray(d) ? d.map((x) => x?.msg || JSON.stringify(x)).join(", ") : d ? JSON.stringify(d) : "";
  return `Garmin-Gateway: ${msg || "Fehler " + r.status}`;
}
/** Startzeit einer Garmin-Aktivitaet als ms (startTimeGMT ist UTC). */
function parseGarminStart(a) {
  const s = a?.startTimeGMT ?? a?.startTime ?? a?.beginTimestamp;
  if (s == null) return null;
  if (typeof s === "number") return s < 1e12 ? s * 1000 : s;
  const str = String(s).trim();
  const t = str.includes("T") ? Date.parse(str) : Date.parse(str.replace(" ", "T") + "Z");
  return Number.isFinite(t) ? t : null;
}
/** Passende Garmin-Aktivitaeten zur OpenAthlete-Aktivitaet suchen (Startzeit +/- 10 Minuten). */
async function findGarminCandidates(rec) {
  const start = Date.parse(rec?.startDate || "");
  if (!Number.isFinite(start)) return { error: "Aktivität hat kein Startdatum." };
  const d0 = new Date(start - 36 * 3600 * 1000).toISOString().slice(0, 10);
  const d1 = new Date(start + 36 * 3600 * 1000).toISOString().slice(0, 10);
  const r = await gateway("GET", `/v1/accounts/${GATEWAY_ACCOUNT}/activities?startDate=${d0}&endDate=${d1}&limit=300`);
  if (!r.ok) return { error: gwError(r) };
  const list = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.activities) ? r.data.activities : [];
  const out = [];
  for (const a of list) {
    const gs = parseGarminStart(a);
    if (!gs) continue;
    const dt = Math.abs(gs - start) / 1000;
    if (dt > 600) continue;
    out.push({
      activityId: a.activityId ?? a.activityIdString ?? null,
      name: a.activityName ?? "",
      startGMT: a.startTimeGMT ?? null,
      dt: Math.round(dt),
      distance: a.distance ?? null,
      typeKey: a.activityType?.typeKey ?? null,
    });
  }
  out.sort((x, y) => x.dt - y.dt);
  return { candidates: out.slice(0, 5) };
}

// Rollout-Checkliste: Garmin ist die Quelle, Strava/Runalyze/intervals.icu ziehen von dort nach
const ROLLOUT_STEPS = ["garmin", "strava", "runalyze", "intervals", "openathlete"];
function rolloutOpen(a) {
  const done = Object.keys(a?.rollout ?? {}).length;
  if (done >= ROLLOUT_STEPS.length) return false;
  return done > 0 || !!a?.replaced;
}

function archiveNames(rec, eventId) {
  const date = (rec?.startDate || "").slice(0, 10) || "aktivitaet";
  const base = `${eventId}-${date}-${safeFileName(rec?.name || "aktivitaet")}`;
  return { original: `${base}-original.fit`, repaired: `${base}-repariert.fit` };
}

/**
 * Original-FIT (und, falls vorhanden, die reparierte) ins Archiv legen.
 * Wird vor jedem Ersetzen aufgerufen und kann auch von Hand angestossen werden.
 */
async function archiveActivity(session, eventId, rec) {
  const names = archiveNames(rec, eventId);
  const originalPath = path.join(store.archiveDir, names.original);
  let wroteOriginal = false;
  if (!fs.existsSync(originalPath)) {
    const r = await authed(session, "GET", `/event/${eventId}/fit`, { raw: true });
    if (!r.ok) return { ok: false, error: `Original-FIT nicht abrufbar: ${apiError(r)}` };
    fs.writeFileSync(originalPath, Buffer.from(r.buffer));
    wroteOriginal = true;
  }
  let repairedFile = rec?.archive?.repaired ?? null;
  if (fs.existsSync(store.repairedPath(eventId))) {
    fs.copyFileSync(store.repairedPath(eventId), path.join(store.archiveDir, names.repaired));
    repairedFile = names.repaired;
  }
  const archive = { ...(rec?.archive ?? {}), at: new Date().toISOString(), original: names.original, repaired: repairedFile };
  if (rec) {
    rec.archive = archive;
    store.saveScan();
  }
  if (wroteOriginal || repairedFile) {
    store.log({ konto: session.email, aktion: "archiviert", eventId, name: rec?.name, startDate: rec?.startDate, original: names.original, repaired: repairedFile });
  }
  return { ok: true, ...archive };
}

async function uploadRepaired(session, bytes, name, fileName) {
  const doSend = async () => {
    const form = new FormData();
    form.append("name", name);
    form.append("file", new Blob([bytes], { type: "application/octet-stream" }), fileName);
    const res = await fetch(`${oa.API}/activity-import/fit`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.accessToken}`, Accept: "application/json" },
      body: form,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text.slice(0, 300) };
    }
    return { status: res.status, ok: res.ok, data };
  };
  let r = await doSend();
  if (r.status === 401 && (await refresh(session))) r = await doSend();
  return r;
}

// ---------------------------------------------------------------------------
// Routen
// ---------------------------------------------------------------------------
async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;

  if (!p.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      return res.end();
    }
    return serveStatic(req, res, p);
  }

  // Nur gleiche Herkunft fuer schreibende Aufrufe
  if (req.method !== "GET") {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "Fremde Herkunft abgelehnt" });
  }

  // --- Anmeldung ----------------------------------------------------------
  if (p === "/api/login" && req.method === "POST") {
    const { email, password } = await readBody(req);
    if (!email || !password) return send(res, 400, { error: "E-Mail und Passwort angeben" });
    let r;
    try {
      r = await oa.request("POST", "/auth/login", { body: { email, password } });
    } catch (e) {
      return send(res, 502, { error: `OpenAthlete-API nicht erreichbar (${oa.API}): ${e.message}` });
    }
    if (!r.ok || !r.data || !r.data.accessToken) {
      return send(res, r.status === 401 ? 401 : 502, { error: r.status === 401 ? "E-Mail oder Passwort falsch" : apiError(r) });
    }
    const sid = crypto.randomBytes(32).toString("hex");
    sessions.set(sid, { accessToken: r.data.accessToken, refreshToken: r.data.refreshToken, email, lastUsed: Date.now() });
    return send(res, 200, { ok: true, email }, { "Set-Cookie": `fd_sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_IDLE_MS / 1000}` });
  }
  if (p === "/api/logout" && req.method === "POST") {
    const s = getSession(req);
    if (s) sessions.delete(s.sid);
    return send(res, 200, { ok: true }, { "Set-Cookie": "fd_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
  }

  const session = getSession(req);
  if (p === "/api/me") return send(res, 200, session ? { loggedIn: true, email: session.email } : { loggedIn: false });

  if (p === "/api/status" && req.method === "GET") {
    return send(res, 200, {
      loggedIn: !!session,
      email: session?.email ?? null,
      scan: scanner.snapshot(),
      cache: cacheSummary(),
      cfg: { hrMax: store.cfg.hrMax, markPrefix: store.cfg.markPrefix },
      gateway: { configured: !!(GATEWAY_URL && GATEWAY_TOKEN) },
    });
  }

  if (!session) return send(res, 401, { error: "Bitte anmelden" });

  // --- Konfiguration --------------------------------------------------------
  if (p === "/api/config" && req.method === "PUT") {
    const b = await readBody(req);
    const patch = {};
    if (b.hrMax !== undefined) {
      const v = Number(b.hrMax);
      if (!Number.isFinite(v) || v < 0 || v > 240) return send(res, 400, { error: "Maximalpuls zwischen 0 und 240 angeben (0 = Regel aus)" });
      patch.hrMax = Math.round(v);
    }
    if (typeof b.markPrefix === "string" && b.markPrefix.trim()) patch.markPrefix = b.markPrefix.trim().slice(0, 30) + (b.markPrefix.endsWith(" ") ? " " : "");
    return send(res, 200, { ok: true, cfg: store.saveCfg(patch) });
  }

  // --- Scan -----------------------------------------------------------------
  if (p === "/api/scan" && req.method === "POST") {
    const b = await readBody(req);
    const mode = b.mode === "all" ? "all" : "new";
    const r = scanner.start(session, { mode });
    if (!r.started) return send(res, 409, { error: "Es läuft schon ein Scan." });
    return send(res, 200, { ok: true, started: true, mode });
  }
  if (p === "/api/scan/stop" && req.method === "POST") {
    return send(res, 200, { ok: true, ...scanner.stop() });
  }

  // Fehlerliste fuer eigene Auswertungen / digitalen Zwilling
  if (p === "/api/export/flagged.json" && req.method === "GET") {
    const iso = (t) => (Number.isFinite(t) ? new Date(t * 1000).toISOString() : null);
    const acts = Object.values(store.scan.activities)
      .filter((a) => a.level >= 2 && !a.dismissed)
      .sort((x, y) => new Date(y.startDate || 0) - new Date(x.startDate || 0));
    const data = {
      generatedAt: new Date().toISOString(),
      source: "openathlete-fit-doctor",
      hinweis:
        "Aktivitaeten mit Datenfehlern (fit-doctor). Fuer Auswertungen (z. B. digitaler Zwilling): Aktivitaet auslassen oder die Fehlerfenster (t0/t1 Unix-Sekunden UTC, von/bis ISO) ausklammern. Kein offizieller OpenAthlete-Export.",
      count: acts.length,
      activities: acts.map((a) => ({
        eventId: a.eventId,
        startDate: a.startDate,
        name: a.name,
        sport: a.sport,
        level: a.level,
        kinds: [...new Set((a.findings ?? []).map((f) => f.kind))],
        findings: (a.findings ?? []).map((f) => ({
          ch: f.ch, kind: f.kind, action: f.action, n: f.n,
          t0: f.t0, t1: f.t1, von: iso(f.t0), bis: iso(f.t1), min: f.min, max: f.max,
        })),
      })),
    };
    try {
      fs.writeFileSync(path.join(store.dataDir, "flagged-export.json"), JSON.stringify(data, null, 2));
    } catch { /* egal */ }
    return send(res, 200, data);
  }

  // --- Aktivitaeten ---------------------------------------------------------
  if (p === "/api/activities" && req.method === "GET") {
    const level = url.searchParams.get("level") || "flagged"; // flagged | serious | all
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();
    const sport = (url.searchParams.get("sport") || "").trim().toUpperCase();
    const kindsParam = url.searchParams.get("kinds"); // kommagetrennt; fehlt = alle Fehlerarten
    const kinds = kindsParam == null ? null : kindsParam.split(",").filter(Boolean);
    const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get("limit") || 2000)));
    const all = Object.values(store.scan.activities);

    // Facetten ueber alle auffaelligen Aktivitaeten (unabhaengig von Sportart-/Arten-Filter)
    const sportFac = new Map(), kindFac = new Map();
    for (const a of all) {
      if (a.level < 2 || a.dismissed) continue;
      const sp = a.sport || "";
      sportFac.set(sp, (sportFac.get(sp) || 0) + 1);
      const seen = new Set();
      for (const f of a.findings ?? [])
        if (!seen.has(f.kind)) {
          seen.add(f.kind);
          kindFac.set(f.kind, (kindFac.get(f.kind) || 0) + 1);
        }
    }

    let acts = all;
    if (level === "flagged") acts = acts.filter((a) => a.level >= 2 && !a.dismissed);
    else if (level === "serious") acts = acts.filter((a) => a.level >= 3 && !a.dismissed);
    else if (level === "dismissed") acts = acts.filter((a) => !!a.dismissed);
    else if (level === "rollout") acts = acts.filter(rolloutOpen);
    else acts = acts.filter((a) => !a.noData);
    if (sport) acts = acts.filter((a) => String(a.sport || "").toUpperCase() === sport);
    if (kinds) {
      const set = new Set(kinds);
      acts = acts.filter((a) => (a.findings ?? []).some((f) => set.has(f.kind)));
    }
    const minHr = Number(url.searchParams.get("minHr") || 0);
    if (minHr > 0) acts = acts.filter((a) => a.hrMaxSeen != null && a.hrMaxSeen >= minHr);
    if (q) acts = acts.filter((a) => String(a.name || "").toLowerCase().includes(q) || String(a.startDate || "").includes(q));
    acts.sort((a, b) => new Date(b.startDate || 0) - new Date(a.startDate || 0));
    const rows = acts.slice(0, limit).map(rowOf);
    return send(res, 200, {
      total: acts.length,
      shown: rows.length,
      activities: rows,
      facets: {
        sports: [...sportFac.entries()].map(([sp, count]) => ({ sport: sp, count })).sort((x, y) => y.count - x.count),
        kinds: [...kindFac.entries()].map(([kind, count]) => ({ kind, count })).sort((x, y) => y.count - x.count),
      },
    });
  }

  const am = p.match(/^\/api\/activity\/(\d+)(?:\/(repair|repaired\.fit|replace|mark|exclude|dismiss|rollout|archive|archive\.fit|garmin-match|garmin-replace|fit))?$/);
  if (am) {
    const eventId = Number(am[1]);
    const action = am[2];
    const rec = store.scan.activities[eventId] ?? null;

    if (!action && req.method === "GET") {
      if (!rec) return send(res, 404, { error: "Aktivität nicht im Scan-Cache – erst scannen." });
      let repaired = false;
      try {
        repaired = fs.existsSync(store.repairedPath(eventId));
      } catch {
        /* egal */
      }
      return send(res, 200, { ...rec, repairedOnDisk: repaired });
    }

    if (action === "fit" && req.method === "GET") {
      // Original-FIT fuer die Diagramm-Ansicht (Werkstatt-Viewer)
      const r = await authed(session, "GET", `/event/${eventId}/fit`, { raw: true });
      if (!r.ok) return send(res, 502, { error: `FIT nicht abrufbar: ${apiError(r)}` });
      const date = (rec?.startDate || "").slice(0, 10) || "aktivitaet";
      const fileName = `${date}-${safeFileName(rec?.name || "aktivitaet")}.fit`;
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `inline; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Content-Length": r.buffer.length,
        "Cache-Control": "no-store",
      });
      return res.end(r.buffer);
    }

    // Garmin: passende Aktivitaet suchen (Startzeit in der Naehe)
    if (action === "garmin-match" && req.method === "GET") {
      if (!rec) return send(res, 404, { error: "Aktivität nicht im Scan-Cache." });
      if (!GATEWAY_URL || !GATEWAY_TOKEN) return send(res, 200, { configured: false, candidates: [], error: "Garmin-Gateway nicht konfiguriert (GARMIN_GATEWAY_URL/GATEWAY_TOKEN fehlen)." });
      const m = await findGarminCandidates(rec);
      return send(res, 200, { configured: true, candidates: m.candidates ?? [], error: m.error ?? null });
    }

    // Garmin: alte Aktivitaet loeschen + reparierte FIT hochladen (Import ohne Weitergabe an Dritte)
    if (action === "garmin-replace" && req.method === "POST") {
      if (!rec) return send(res, 404, { error: "Aktivität nicht im Scan-Cache." });
      if (!GATEWAY_URL || !GATEWAY_TOKEN) return send(res, 400, { error: "Garmin-Gateway nicht konfiguriert." });
      const b = await readBody(req);
      const gid = Number(b.garminId);
      if (!Number.isFinite(gid) || gid <= 0) return send(res, 400, { error: "Garmin-Activity-ID angeben." });
      const fitFile = store.repairedPath(eventId);
      if (!fs.existsSync(fitFile)) {
        const comp = await computeRepair(session, eventId);
        if (comp.error) return send(res, 502, { error: comp.error });
      }
      const bytes = fs.readFileSync(fitFile);
      const r = await gateway("POST", `/v1/accounts/${GATEWAY_ACCOUNT}/activities/${gid}/replace?mode=import`, { raw: bytes });
      if (!r.ok) {
        const err = gwError(r);
        store.log({ konto: session.email, aktion: "garmin-ersetzt", eventId, garminId: gid, ok: false, fehler: err });
        return send(res, 502, { error: err });
      }
      const at = new Date().toISOString();
      const gr = { at, oldId: gid, newId: r.data?.newActivityId ?? null, mode: "import" };
      rec.garminReplaced = gr;
      rec.rollout = { ...(rec.rollout ?? {}), garmin: at };
      store.saveScan();
      store.log({ konto: session.email, aktion: "garmin-ersetzt", eventId, garminId: gid, newId: gr.newId, ok: true });
      return send(res, 200, { ok: true, garminReplaced: gr });
    }

    // Rollout-Checkliste: Garmin ersetzt -> Strava/Runalyze/intervals.icu/OA abgehakt
    if (action === "rollout" && req.method === "POST") {
      if (!rec) return send(res, 404, { error: "Aktivität nicht im Scan-Cache." });
      const b = await readBody(req);
      const step = String(b.step || "");
      if (!ROLLOUT_STEPS.includes(step)) return send(res, 400, { error: "Unbekannter Rollout-Schritt." });
      const ro = { ...(rec.rollout ?? {}) };
      if (b.on !== false) ro[step] = new Date().toISOString();
      else delete ro[step];
      rec.rollout = Object.keys(ro).length ? ro : null;
      store.saveScan();
      return send(res, 200, { ok: true, rollout: rec.rollout });
    }

    // Original (und reparierte) FIT ins Archiv sichern
    if (action === "archive" && req.method === "POST") {
      if (!rec) return send(res, 404, { error: "Aktivität nicht im Scan-Cache." });
      const a = await archiveActivity(session, eventId, rec);
      if (!a.ok) return send(res, 502, { error: a.error });
      return send(res, 200, a);
    }

    // Datei aus dem Archiv herunterladen (?kind=original|repaired)
    if (action === "archive.fit" && req.method === "GET") {
      const kind = url.searchParams.get("kind") === "repaired" ? "repaired" : "original";
      const file = rec?.archive?.[kind];
      if (!file) return send(res, 404, { error: "Dazu liegt nichts im Archiv." });
      const fp = path.join(store.archiveDir, path.basename(file));
      if (!fs.existsSync(fp)) return send(res, 404, { error: "Archivdatei nicht gefunden." });
      const buf = fs.readFileSync(fp);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(path.basename(file))}"`,
        "Content-Length": buf.length,
        "Cache-Control": "no-store",
      });
      return res.end(buf);
    }

    // Geprueft: kein Fehler (Fehlalarm) – Aktivitaet bleibt unangetastet, zaehlt nicht mehr als auffaellig
    if (action === "dismiss" && req.method === "POST") {
      if (!rec) return send(res, 404, { error: "Aktivität nicht im Scan-Cache." });
      const b = await readBody(req);
      const on = b.on !== false;
      if (on) rec.dismissed = { at: new Date().toISOString(), by: session.email ?? "" };
      else delete rec.dismissed;
      store.saveScan();
      store.log({ konto: session.email, aktion: on ? "kein-fehler-markiert" : "kein-fehler-aufgehoben", eventId });
      return send(res, 200, { ok: true, dismissed: !!rec.dismissed });
    }

    if (action === "repair" && req.method === "POST") {
      const r = await computeRepair(session, eventId);
      if (r.error) return send(res, 502, { error: r.error });
      const rep = r.rep;
      const opsSummary = { interp: 0, invalid: 0, gps: 0 };
      for (const op of rep.ops) opsSummary[op.mode] = (opsSummary[op.mode] ?? 0) + 1;
      store.log({ konto: session.email, aktion: "reparatur-berechnet", eventId, ops: opsSummary });
      return send(res, 200, {
        ok: true,
        ops: rep.ops.length,
        opsSummary,
        before: rep.before,
        after: rep.after,
        rest: rep.rest,
        changed: rep.changed,
        records: rep.records,
        chans: rep.chans,
        bytes: rep.bytes.length,
      });
    }

    if (action === "repaired.fit" && req.method === "GET") {
      let file = store.repairedPath(eventId);
      if (!fs.existsSync(file)) {
        const r = await computeRepair(session, eventId);
        if (r.error) return send(res, 502, { error: r.error });
      }
      const buf = fs.readFileSync(file);
      const date = (rec?.startDate || "").slice(0, 10) || "aktivitaet";
      const fileName = `${date}-${safeFileName(rec?.name)}-repariert.fit`;
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Content-Length": buf.length,
        "Cache-Control": "no-store",
      });
      return res.end(buf);
    }

    if (action === "mark" && req.method === "POST") {
      const b = await readBody(req);
      const on = b.on !== false;
      const ev = await authed(session, "GET", `/event/${eventId}`);
      if (!ev.ok) return send(res, ev.status === 401 ? 401 : 502, { error: apiError(ev) });
      const prefix = store.cfg.markPrefix;
      let name = String(ev.data?.name ?? rec?.name ?? "");
      if (on && !name.startsWith(prefix)) name = (prefix + name).slice(0, 100);
      if (!on && name.startsWith(prefix)) name = name.slice(prefix.length).trim();
      const r = await authed(session, "PATCH", `/event/${eventId}`, { body: { type: "ACTIVITY", name } });
      store.log({ konto: session.email, aktion: on ? "markiert" : "markierung-entfernt", eventId, name, ok: r.ok, fehler: r.ok ? undefined : apiError(r) });
      if (!r.ok) return send(res, r.status === 401 ? 401 : 502, { error: apiError(r) });
      if (rec) {
        rec.marked = on;
        rec.name = name;
        store.saveScan();
      }
      return send(res, 200, { ok: true, marked: on, name });
    }

    // Aus den Bestwerten/Rekorden ausschliessen (ganze Aktivitaet oder ein Rekordtyp)
    if (action === "exclude" && req.method === "POST") {
      const b = await readBody(req);
      let activityId = rec?.eventActivityId ?? null;
      if (!activityId) {
        const ev = await authed(session, "GET", `/event/${eventId}`);
        if (!ev.ok) return send(res, ev.status === 401 ? 401 : 502, { error: apiError(ev) });
        activityId = ev.data?.eventActivityId ?? ev.data?.activityId ?? ev.data?.activity?.eventActivityId ?? ev.data?.activity?.activityId ?? null;
      }
      if (!activityId) return send(res, 400, { error: "Interne Activity-Id nicht gefunden – Ausschluss nicht möglich." });
      const body = { eventActivityId: Number(activityId) };
      if (typeof b.type === "string" && b.type) body.type = b.type;
      const r = await authed(session, "POST", "/record/exclusions", { body });
      store.log({ konto: session.email, aktion: "rekord-ausschluss", eventId, body, ok: r.ok, fehler: r.ok ? undefined : apiError(r), antwort: r.ok ? r.data : undefined });
      if (!r.ok) return send(res, r.status === 401 ? 401 : 502, { error: apiError(r) });
      if (rec) {
        rec.exclusion = { recordExclusionId: r.data?.recordExclusionId ?? null, type: body.type ?? null, at: new Date().toISOString() };
        store.saveScan();
      }
      return send(res, 200, { ok: true, exclusion: r.data ?? null });
    }

    if (action === "exclude" && req.method === "DELETE") {
      const id = rec?.exclusion?.recordExclusionId;
      if (!id) return send(res, 400, { error: "Kein Ausschluss gespeichert." });
      const r = await authed(session, "DELETE", `/record/exclusions/${id}`);
      store.log({ konto: session.email, aktion: "rekord-ausschluss-aufgehoben", eventId, exclusionId: id, ok: r.ok, fehler: r.ok ? undefined : apiError(r) });
      if (!r.ok) return send(res, r.status === 401 ? 401 : 502, { error: apiError(r) });
      if (rec) {
        rec.exclusion = null;
        store.saveScan();
      }
      return send(res, 200, { ok: true });
    }

    // Original in OpenAthlete loeschen und die reparierte FIT importieren
    if (action === "replace" && req.method === "POST") {
      const b = await readBody(req);
      if (b.confirm !== true) return send(res, 400, { error: "Bestätigung fehlt (confirm: true)." });
      const comp = await computeRepair(session, eventId);
      if (comp.error) return send(res, 502, { error: comp.error });
      const bytes = Buffer.from(comp.rep.bytes);
      const ev = await authed(session, "GET", `/event/${eventId}`);
      const name = String(ev.data?.name ?? rec?.name ?? "").slice(0, 100) || "Aktivität";
      const date = (rec?.startDate || "").slice(0, 10) || "aktivitaet";
      const arch = await archiveActivity(session, eventId, rec);
      if (!arch.ok) return send(res, 502, { error: `Archiv sichern fehlgeschlagen (nichts gelöscht): ${arch.error}` });
      const del = await authed(session, "DELETE", `/event/${eventId}`);
      if (!del.ok) return send(res, 502, { error: `Löschen des Originals fehlgeschlagen: ${apiError(del)} – nichts geändert.` });
      const up = await uploadRepaired(session, bytes, name, `${date}-${safeFileName(name)}.fit`);
      if (!up.ok) {
        store.log({ konto: session.email, aktion: "ersetzen", eventId, ok: false, fehler: apiError(up), hinweis: "Original geloescht, Import fehlgeschlagen" });
        return send(res, 502, {
          error: `Original gelöscht, aber Import fehlgeschlagen: ${apiError(up)}. Die reparierte Datei liegt bereit zum Herunterladen.`,
          repaired: `/api/activity/${eventId}/repaired.fit`,
        });
      }
      const newEventId = up.data?.eventId ?? null;
      if (rec) {
        rec.replaced = { at: new Date().toISOString(), oldEventId: eventId, newEventId };
        store.saveScan();
      }
      store.log({ konto: session.email, aktion: "ersetzen", eventId, newEventId, name, ok: true, antwort: up.data });
      return send(res, 200, { ok: true, newEventId, result: up.data ?? null });
    }
  }

  return send(res, 404, { error: "Unbekannter Pfad" });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message || "Interner Fehler" });
  });
});
server.listen(PORT, () => {
  console.log(`FIT-Doctor läuft auf Port ${PORT}, API: ${oa.API}, Daten: ${DATA_DIR}`);
});
server.requestTimeout = 0;