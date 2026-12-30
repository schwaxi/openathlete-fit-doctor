// Pruefung und Reparatur einer FIT-Datei mit den Regeln aus fit-werkstatt.
// Ohne DOM, laeuft in Node.

import { cleanFromFit, CHANNELS, CHANNEL_ORDER, detect, applyOps, stats, buildClean } from "./clean-edit.js";
import { writeFit } from "./fit-io.js";

// Kinds, die als "Problem" (rot) gelten; die uebrigen sind Hinweise (gelb)
export const SERIOUS = new Set(["range", "high", "jump", "gps"]);

export const KIND_LABEL = {
  range: "unmöglicher Wert",
  spike: "Spitze",
  flat: "Wert steht still",
  surge: "Puls-Sprung",
  hrstep: "HF-Sprung ohne Tempowechsel",
  high: "über Maximalpuls",
  jump: "Distanzsprung",
  gps: "GPS-Ausreißer",
};

export const ACTION_LABEL = {
  interp: "interpoliert",
  invalid: "entfernt",
  gps: "Position + Distanz entfernt",
};

/** Kanaele, die die Datei wirklich hat (wie in der Werkstatt). */
export function channelsOf(recs) {
  const out = [];
  for (const ch of CHANNEL_ORDER) {
    const k = CHANNELS[ch].key;
    let n = 0;
    for (const r of recs) if (r[k] != null) n++;
    if (ch === "hr" ? n > 0 : n >= 20) out.push(ch);
  }
  return out.length ? out : ["hr"];
}

/** Rohe Analyse: Messpunkte, Kanaele und Befunde je Kanal. */
export function analyzeFit(fit, hrMax = 0) {
  const { recs } = cleanFromFit(fit);
  const chans = channelsOf(recs);
  const byCh = {};
  for (const ch of chans) {
    const vals = recs.map((r) => r[CHANNELS[ch].key] ?? null);
    byCh[ch] = detect(recs, vals, { ch, hrMax });
  }
  return { recs, chans, byCh };
}

/** Befunde mit Kanal, fuer den Scan-Cache. */
export function summarizeFindings(byCh) {
  const out = [];
  for (const ch of Object.keys(byCh))
    for (const f of byCh[ch])
      out.push({ ch, kind: f.kind, action: f.action, a: f.a, b: f.b, n: f.n, t0: f.t0, t1: f.t1, min: f.min, max: f.max });
  out.sort((p, q) => p.t0 - q.t0);
  return out;
}

export function levelOf(byCh) {
  let any = false, serious = false;
  for (const ch of Object.keys(byCh))
    for (const f of byCh[ch]) {
      any = true;
      if (SERIOUS.has(f.kind)) serious = true;
    }
  return serious ? 3 : any ? 2 : 1;
}

/** Vorschlaege: jede Auffaelligkeit mit der von der Werkstatt vorgeschlagenen Aktion. */
export function opsFromFindings(byCh) {
  const ops = [];
  for (const ch of Object.keys(byCh))
    for (const f of byCh[ch]) ops.push({ ch, a: f.a, b: f.b, mode: f.action });
  return ops;
}

/**
 * Reparatur rechnen: FIT -> reparierte FIT-Bytes, Vorher/Nachher-Kennzahlen je Kanal,
 * uebrig gebliebene Befunde. Aendert nichts an der Datei selbst.
 */
export function repairFit(fit, hrMax = 0) {
  const a = analyzeFit(fit, hrMax);
  const ops = opsFromFindings(a.byCh);
  const before = {}, after = {};
  const rest = [];
  let changed = 0;
  for (const ch of a.chans) {
    const vals = a.recs.map((r) => CHANNELS[ch] ? (r[CHANNELS[ch].key] ?? null) : null);
    const eff = applyOps(a.recs, ops, ch);
    before[ch] = stats(a.recs, vals);
    after[ch] = stats(a.recs, eff);
    let ch2 = 0;
    for (let i = 0; i < vals.length; i++) if (eff[i] !== vals[i]) ch2++;
    if (ch2) changed += ch2;
    for (const f of detect(a.recs, eff, { ch, hrMax })) rest.push({ ch, kind: f.kind, n: f.n, t0: f.t0, t1: f.t1 });
  }
  const { list } = buildClean(fit, a.recs, ops, { markNew: true });
  const bytes = writeFit(list);
  return {
    ops,
    before,
    after,
    rest,
    changed,
    bytes,
    findings: summarizeFindings(a.byCh),
    records: a.recs.length,
    chans: a.chans,
  };
}