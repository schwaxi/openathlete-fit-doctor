// Scan ueber alle Aktivitaeten: FIT holen, mit den Werkstatt-Regeln pruefen, Ergebnis in den Cache.
// Laeuft im Hintergrund; Fortschritt steht in job.

import { readFit } from "./fit-io.js";
import { analyzeFit, summarizeFindings, levelOf } from "./findings.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FIRST_YEAR = 2000;

export function createScanner({ authed, apiError, store, getHrMax }) {
  let job = {
    running: false,
    phase: null,
    total: 0,
    done: 0,
    scanned: 0,
    flagged: 0,
    skipped: 0,
    waited: 0,
    current: "",
    lastError: null,
    startedAt: null,
    finishedAt: null,
    error: null,
    mode: null,
  };
  let cancel = false;

  function snapshot() {
    return { ...job };
  }

  /** Alle Aktivitaeten (Typ ACTIVITY) ueber die Jahre, neueste zuerst. */
  async function listActivities(session) {
    const byId = new Map();
    const lastYear = new Date().getFullYear() + 1;
    for (let y = FIRST_YEAR; y <= lastYear; y++) {
      const from = `${y}-01-01T00:00:00.000Z`;
      const to = `${y + 1}-01-01T00:00:00.000Z`;
      const r = await authed(session, "GET", `/event?startDate=${encodeURIComponent(from)}&endDate=${encodeURIComponent(to)}`);
      if (!r.ok) throw new Error(`Aktivitäten nicht abrufbar: ${apiError(r)}`);
      for (const e of Array.isArray(r.data) ? r.data : []) {
        if (String(e.type).toLowerCase() !== "activity") continue;
        if (!byId.has(e.eventId)) byId.set(e.eventId, e);
      }
    }
    return [...byId.values()].sort((a, b) => new Date(b.startDate ?? b.start ?? 0) - new Date(a.startDate ?? a.start ?? 0));
  }

  async function fetchFit(session, eventId) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = await authed(session, "GET", `/event/${eventId}/fit`, { raw: true });
      if (r.status === 429 || (r.status >= 500 && r.status !== 502)) {
        job.waited++;
        await sleep(10000);
        continue;
      }
      if (!r.ok) return { error: `HTTP ${r.status}${r.data ? ` ${apiError(r)}` : ""}`, status: r.status };
      return { buffer: r.buffer };
    }
    return { error: "zu viele Anfragen (429)", status: 429 };
  }

  function meta(e) {
    return {
      eventId: e.eventId,
      eventActivityId: e.eventActivityId ?? e.activityId ?? null,
      name: e.name ?? "",
      startDate: e.startDate ?? e.start ?? null,
      sport: String(e.sport ?? "").toUpperCase(),
      distance: e.distance ?? null,
      movingTime: e.movingTime ?? null,
      elapsedTime: e.elapsedTime ?? null,
    };
  }

  /** Ein Durchlauf. Gibt ein Versprechen zurueck; der Fortschritt steht in job. */
  async function run(session, { mode = "new" } = {}) {
    if (job.running) return { started: false };
    cancel = false;
    job = { ...job, running: true, phase: "list", total: 0, done: 0, scanned: 0, flagged: 0, skipped: 0, waited: 0, current: "", lastError: null, startedAt: new Date().toISOString(), finishedAt: null, error: null, mode };
    try {
      const events = await listActivities(session);
      const todo = events.filter((e) => mode === "all" || !store.scan.activities[e.eventId]);
      job.total = todo.length;
      job.phase = "scan";
      const hrMax = getHrMax() || 0;
      for (const e of todo) {
        if (cancel) break;
        job.current = e.name || `#${e.eventId}`;
        const old = store.scan.activities[e.eventId] ?? {};
        const keep = old.marked ?? false;
        const keepExclusion = old.exclusion ?? null;
        const keepReplaced = old.replaced ?? null;
        const keepDismissed = old.dismissed ?? null;
        const keepRollout = old.rollout ?? null;
        const keepArchive = old.archive ?? null;
        const keepGarminReplaced = old.garminReplaced ?? null;
        const { buffer, error, status } = await fetchFit(session, e.eventId);
        if (!buffer) {
          job.done++;
          if (status === 429) {
            // nicht als "ohne Daten" ablegen, damit der naechste Lauf es nochmal versucht
            job.lastError = `${e.eventId}: ${error}`;
            continue;
          }
          store.scan.activities[e.eventId] = { ...meta(e), records: 0, findings: [], level: 1, noData: true, hrMaxSeen: null, note: error, scannedAt: new Date().toISOString(), marked: keep, exclusion: keepExclusion, replaced: keepReplaced, dismissed: keepDismissed, rollout: keepRollout, archive: keepArchive, garminReplaced: keepGarminReplaced };
          job.skipped++;
          job.done++;
          if (job.done % 15 === 0) store.saveScan();
          continue;
        }
        try {
          const fit = readFit(buffer);
          if ((fit.by.recordMesgs ?? []).length < 10) {
            store.scan.activities[e.eventId] = { ...meta(e), records: (fit.by.recordMesgs ?? []).length, findings: [], level: 1, noData: true, hrMaxSeen: null, note: "zu wenige Messpunkte", scannedAt: new Date().toISOString(), marked: keep, exclusion: keepExclusion, replaced: keepReplaced, dismissed: keepDismissed, rollout: keepRollout, archive: keepArchive, garminReplaced: keepGarminReplaced };
            job.skipped++;
          } else {
            const a = analyzeFit(fit, hrMax);
            const hrSeen = a.recs.reduce((m, r) => (r.hr != null && r.hr >= 30 && r.hr <= 230 && r.hr > m ? r.hr : m), 0) || null;
            const findings = summarizeFindings(a.byCh);
            const level = levelOf(a.byCh);
            store.scan.activities[e.eventId] = { ...meta(e), records: a.recs.length, chans: a.chans, findings, level, hrMaxSeen: hrSeen, scannedAt: new Date().toISOString(), marked: keep, exclusion: keepExclusion, replaced: keepReplaced, dismissed: keepDismissed, rollout: keepRollout, archive: keepArchive, garminReplaced: keepGarminReplaced };
            job.scanned++;
            if (level >= 2) job.flagged++;
          }
        } catch (err) {
          store.scan.activities[e.eventId] = { ...meta(e), records: 0, findings: [], level: 1, noData: true, hrMaxSeen: null, note: err.message, scannedAt: new Date().toISOString(), marked: keep, exclusion: keepExclusion, replaced: keepReplaced, dismissed: keepDismissed, rollout: keepRollout, archive: keepArchive, garminReplaced: keepGarminReplaced };
          job.skipped++;
          job.lastError = `${e.eventId}: ${err.message}`;
        }
        job.done++;
        if (job.done % 15 === 0) store.saveScan();
        await sleep(180); // schonend fuer die API
      }
      store.saveScan();
      job.phase = "done";
    } catch (err) {
      job.error = err.message || "Fehler beim Scan";
      job.phase = "error";
      try {
        store.saveScan();
      } catch {
        /* egal */
      }
    } finally {
      job.running = false;
      job.finishedAt = new Date().toISOString();
    }
    return { started: true };
  }

  function start(session, opts) {
    if (job.running) return { started: false };
    run(session, opts).catch((e) => console.error("Scan:", e));
    return { started: true };
  }

  function stop() {
    if (!job.running) return { stopped: false };
    cancel = true;
    return { stopped: true };
  }

  return { snapshot, start, stop };
}