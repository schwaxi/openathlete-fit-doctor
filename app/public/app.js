// FIT-Doctor – Oberflaeche (ohne Framework)
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const CH = { hr: "Puls", pow: "Leistung", cad: "Trittfrequenz", alt: "Höhe", spd: "Geschwindigkeit", d: "Distanz" };
const KIND = { range: "Unmöglicher Wert", spike: "Spitze", flat: "Wert steht still", surge: "Puls-Sprung", hrstep: "HF-Sprung ohne Tempowechsel", high: "Über Maximalpuls", jump: "Distanzsprung", gps: "GPS-Ausreißer" };
const ACTION = { interp: "wird interpoliert", invalid: "wird entfernt", gps: "Position + Distanz werden entfernt" };
const SPORTS = {
  RUNNING: "Laufen", TRAIL_RUNNING: "Trail", CYCLING: "Rad", SWIMMING: "Schwimmen", TRIATHLON: "Triathlon", DUATHLON: "Duathlon",
  E_BIKE_RIDE: "E-Bike", GRAVEL_RIDE: "Gravel", MOUNTAIN_BIKE_RIDE: "MTB", VIRTUAL_RIDE: "Virtual Ride", VIRTUAL_RUN: "Virtual Run",
  HIKING: "Wandern", WALK: "Gehen", WORKOUT: "Workout", STRENGTH: "Kraft", NORDIC_SKI: "Langlauf", ALPINE_SKI: "Ski", BACKCOUNTRY_SKI: "Skitour",
  ROWING: "Rudern", OTHER: "Sonstiges",
};

const S = { status: null, rows: [], details: {}, open: {}, timer: null, facets: { sports: [], kinds: [] }, kindsOn: null, focus: {} };
const KINDS_STORE = "fd.kinds.v1";
function loadKindPref() {
  try {
    const v = JSON.parse(localStorage.getItem(KINDS_STORE));
    S.kindsOn = Array.isArray(v) ? v : null;
  } catch {
    S.kindsOn = null;
  }
}
function saveKindPref() {
  try {
    if (S.kindsOn == null) localStorage.removeItem(KINDS_STORE);
    else localStorage.setItem(KINDS_STORE, JSON.stringify(S.kindsOn));
  } catch {
    /* egal */
  }
}

// ---------------------------------------------------------------------------
function fmtClock(t) {
  return new Date(t * 1000).toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}
function fmtDate(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return `${d.toLocaleDateString("de-AT")} ${d.toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}
function fmtDur(sec) {
  if (sec == null) return "";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}` : `${m} min`;
}
function fmtVal(ch, v) {
  if (v == null) return "–";
  if (ch === "d") return `${(v / 1000).toFixed(2)} km`;
  if (ch === "spd") return `${Number(v).toFixed(1)} km/h`;
  if (ch === "alt") return `${Math.round(v)} m`;
  if (ch === "pow") return `${Math.round(v)} W`;
  if (ch === "hr") return `${Math.round(v)} bpm`;
  return `${v} rpm`;
}
const fmtSport = (s) => SPORTS[s] || s || "";

// ---------------------------------------------------------------------------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* leer */
  }
  if (res.status === 401) {
    showLogin();
    throw new Error(data?.error || "Bitte anmelden");
  }
  if (!res.ok) throw new Error(data?.error || `Fehler ${res.status}`);
  return data;
}

function showLogin() {
  $("#app").hidden = true;
  $("#who").hidden = true;
  $("#login").hidden = false;
  if (S.timer) clearTimeout(S.timer);
}
function showApp() {
  $("#login").hidden = true;
  $("#app").hidden = false;
}

// ---------------------------------------------------------------------------
async function loadStatus() {
  let st;
  try {
    st = await api("GET", "/api/status");
  } catch {
    return;
  }
  S.status = st;
  if (!st.loggedIn) return showLogin();
  showApp();
  $("#who").hidden = false;
  $("#whoEmail").textContent = st.email || "";
  renderStatus();
  if (st.scan.running) S.timer = setTimeout(() => tickScan(), 1200);
}
async function tickScan() {
  const wasRunning = S.status?.scan?.running;
  await loadStatus();
  if (wasRunning && !S.status?.scan?.running) {
    await loadList(); // Scan fertig
  }
}

function renderStatus() {
  const st = S.status;
  if (!st) return;
  const c = st.cache;
  $("#statusLine").textContent = `${c.activities} Aktivitäten im Cache (${c.withData} mit Aufzeichnung) · ${c.flagged} auffällig, davon ${c.serious} 🔴${c.dismissed ? ` · ${c.dismissed} ✅ geprüft (kein Fehler)` : ""} · zuletzt gescannt: ${fmtDate(c.updatedAt)}`;
  const sc = st.scan;
  $("#btnScanNew").hidden = sc.running;
  $("#btnScanAll").hidden = sc.running;
  $("#btnScanStop").hidden = !sc.running;
  const prog = $("#progress");
  if (sc.running) {
    prog.hidden = false;
    const pct = sc.total ? Math.min(100, Math.round((sc.done / sc.total) * 100)) : 2;
    $("#progressBar").style.width = `${pct}%`;
    $("#scanLine").textContent =
      sc.phase === "list"
        ? "Lade Aktivitäten …"
        : `Scan läuft: ${sc.done} / ${sc.total} · ${sc.flagged} auffällig · ${sc.skipped} ohne Daten${sc.waiting || sc.waited ? ` · ${sc.waited}× gewartet (API-Limit)` : ""} · gerade: ${sc.current || "…"}` +
          (sc.lastError ? ` · zuletzt: ${sc.lastError}` : "");
  } else {
    prog.hidden = true;
    $("#scanLine").textContent = sc.finishedAt
      ? sc.error
        ? `Letzter Scan: Fehler – ${sc.error}`
        : `Letzter Scan: ${fmtDate(sc.finishedAt)} · ${sc.scanned} geprüft, ${sc.flagged} auffällig, ${sc.skipped} ohne Daten` + (sc.waited ? `, ${sc.waited}× API-Limit` : "")
      : "";
  }
  const el = $("#cfgHrMax");
  if (document.activeElement !== el) el.value = st.cfg.hrMax ?? 0;
}

// ---------------------------------------------------------------------------
async function loadList() {
  const level = $("#filter").value;
  const q = $("#search").value.trim();
  const sport = $("#sport").value;
  const ps = new URLSearchParams({ level, q, sport });
  const minHr = $("#hrMin")?.value?.trim() || "";
  if (minHr) ps.set("minHr", minHr);
  if (S.kindsOn) ps.set("kinds", S.kindsOn.join(",")); // null = alle Fehlerarten
  let data;
  try {
    data = await api("GET", `/api/activities?${ps.toString()}`);
  } catch {
    return;
  }
  S.facets = data.facets || { sports: [], kinds: [] };
  S.rows = data.activities;
  renderFacets();
  const shown = data.shown ?? S.rows.length;
  $("#listCount").textContent = `${data.total} Aktivität(en)` + (shown < data.total ? ` · angezeigt: ${shown} – Suche/Filter eingrenzen` : "");
  renderList();
}

function renderFacets() {
  // Sportarten
  const sel = $("#sport");
  const cur = sel.value;
  const totalSports = S.facets.sports.reduce((n, x) => n + x.count, 0);
  sel.innerHTML = [`<option value="">alle Sportarten (${totalSports})</option>`]
    .concat(S.facets.sports.map((s) => `<option value="${esc(s.sport)}">${esc(fmtSport(s.sport) || "ohne")} (${s.count})</option>`))
    .join("");
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  // Fehlerarten
  const box = $("#kinds");
  const allKinds = S.facets.kinds.map((k) => k.kind);
  const active = new Set(S.kindsOn == null ? allKinds : S.kindsOn.filter((k) => allKinds.includes(k)));
  box.innerHTML =
    `<span class="kinds-label">Fehlerarten:</span>` +
    S.facets.kinds
      .map((k) => `<button class="chip ${active.has(k.kind) ? "on" : "off"}" data-kind="${esc(k.kind)}" title="ein-/ausblenden">${esc(KIND[k.kind] || k.kind)} <span class="cnt">${k.count}</span></button>`)
      .join("") +
    `<button class="btn small ghost" data-kind-all="1">alle</button>`;
}

function rowHtml(a) {
  const lamp = a.dismissed ? "✅" : a.level === 3 ? "🔴" : a.level === 2 ? "🟡" : "🟢";
  const counts = (a.counts || []).map((c) => `${CH[c.ch] || c.ch}: ${c.count}× ${KIND[c.kind] || c.kind}`).join(" · ") || (a.noData ? "keine Aufzeichnung" : "");
  const meta = [a.distance != null ? `${(a.distance / 1000).toFixed(2)} km` : null, a.movingTime ? fmtDur(a.movingTime) : null].filter(Boolean).join(" · ");
  const flags = [];
  if (a.dismissed) flags.push(`<span class="flag ok">kein Fehler</span>`);
  if (a.marked) flags.push(`<span class="flag marked">markiert</span>`);
  if (a.excluded) flags.push(`<span class="flag excluded">aus Rekorden ausgeschlossen</span>`);
  if (a.replaced) flags.push(`<span class="flag replaced">ersetzt</span>`);
  const roDone = a.rollout ? Object.keys(a.rollout).length : 0;
  if ((a.replaced || roDone > 0) && roDone < ROLLOUT.length) flags.push(`<span class="flag marked">Rollout ${roDone}/${ROLLOUT.length}</span>`);
  if (a.archive) flags.push(`<span class="flag ok">Archiv</span>`);
  if (a.hrMaxSeen != null) flags.push(`<span class="flag" title="höchster Puls in der Aufzeichnung">HF max ${a.hrMaxSeen}</span>`);
  return `<div class="act" data-id="${a.eventId}">
    <div class="act-head" data-a="toggle">
      <span class="lamp">${lamp}</span>
      <span class="date">${esc(fmtDate(a.startDate))}</span>
      <span class="aname">#${a.eventId} ${esc(a.name || "")}</span>
      <span class="sport">${esc(fmtSport(a.sport))}</span>
      ${meta ? `<span class="smeta">${esc(meta)}</span>` : ""}
      <span class="counts">${esc(counts)}</span>
      ${flags.join("")}
    </div>
    <div class="act-body" hidden></div>
  </div>`;
}

function renderList() {
  const box = $("#list");
  if (!S.rows.length) {
    box.innerHTML = `<p class="hint" style="padding:14px 2px">Nichts anzuzeigen. Noch nicht gescannt? Dann oben „Nur neue prüfen“ klicken.</p>`;
    return;
  }
  box.innerHTML = S.rows.map(rowHtml).join("");
  for (const id of Object.keys(S.open)) {
    if (!S.open[id]) continue;
    const el = box.querySelector(`.act[data-id="${id}"]`);
    if (el && S.details[id]) renderDetailInto(el);
  }
}

function chartHref(id, ch) {
  const ps = new URLSearchParams({ fit: `/api/activity/${id}/fit` });
  const d = S.details[id];
  if (d?.name) ps.set("name", d.name);
  if (ch) ps.set("ch", ch);
  return `/werkstatt/?${ps.toString()}`;
}
const FIND_PAD = 30; // Sekunden links/rechts um das Befund-Fenster
const ROLLOUT = [
  ["garmin", "Garmin Connect: alte Aktivität gelöscht, reparierte FIT importiert"],
  ["strava", "Strava: alte Kopie gelöscht"],
  ["runalyze", "Runalyze: alte Kopie gelöscht"],
  ["intervals", "intervals.icu: alte Kopie gelöscht"],
  ["openathlete", "OpenAthlete: erledigt (löschen + importieren oder Sync abwarten)"],
];
function focusFinding(id) {
  const d = S.details[id];
  if (!d || !d.findings || !d.findings.length) return null;
  const k = Math.min(Math.max(0, S.focus[id] ?? 0), d.findings.length - 1);
  return { k, f: d.findings[k] };
}
function findView(id) {
  const ff = focusFinding(id);
  if (!ff) return null;
  return { ch: ff.f.ch, t0: Math.round(ff.f.t0 - FIND_PAD), t1: Math.round(ff.f.t1 + FIND_PAD) };
}
function postView(id) {
  const el = $(`#list .act[data-id="${id}"]`);
  const fr = el?.querySelector("iframe.ww");
  const v = findView(id);
  if (!fr || !fr.contentWindow || !v) return;
  fr.contentWindow.postMessage({ type: "fd-view", ...v }, location.origin);
}

function findHtml(f, id, k) {
  const span = f.min === f.max ? fmtVal(f.ch, f.min) : `${fmtVal(f.ch, f.min)}–${fmtVal(f.ch, f.max)}`;
  const time = f.n > 1 ? `${fmtClock(f.t0)}–${fmtClock(f.t1)}` : fmtClock(f.t0);
  const tail = `<span class="hint small">→ ${ACTION[f.action] || f.action}</span>`;
  if (id == null || k == null) return `<div class="find"><span class="fch">${CH[f.ch] || f.ch}</span> · ${KIND[f.kind] || f.kind} · ${time} · ${f.n > 1 ? `${f.n} Punkte · ` : ""}${span} ${tail}</div>`;
  const sel = (S.focus[id] ?? 0) === k;
  return `<div class="find${sel ? " sel" : ""}" data-a="focus" data-k="${k}" role="button" tabindex="0" title="Im Diagramm zeigen"><span class="fch">${CH[f.ch] || f.ch}</span> · ${KIND[f.kind] || f.kind} · ${time} · ${f.n > 1 ? `${f.n} Punkte · ` : ""}${span} ${tail} <span class="hint small">▸ Diagramm</span></div>`;
}

function repairHtml(r) {
  if (!r) return "";
  const os = r.opsSummary || {};
  const opsTxt = [`${os.interp || 0} interpoliert`, `${os.invalid || 0} entfernt`, ...(os.gps ? [`${os.gps} GPS-Ausreißer`] : [])].join(" · ");
  const chans = r.chans || Object.keys(r.before || {});
  const rows = chans
    .map((ch) => {
      const b = r.before[ch], a = r.after[ch];
      if (!b || !a) return "";
      return `<tr><td>${CH[ch] || ch}</td><td>${fmtVal(ch, b.avg)}</td><td>${fmtVal(ch, a.avg)}</td><td>${fmtVal(ch, b.max)}</td><td>${fmtVal(ch, a.max)}</td></tr>`;
    })
    .join("");
  const rest = (r.rest || []).length
    ? `<p class="hint small">Übrig nach der Reparatur: ${r.rest.map((f) => `${CH[f.ch] || f.ch} ${KIND[f.kind] || f.kind}`).join(", ")}</p>`
    : `<p class="ok" style="font-size:13px">Nach der Reparatur keine Auffälligkeit mehr übrig.</p>`;
  return `<div class="repair">
      <strong>Vorschau der Reparatur</strong>
      <p class="hint small">${r.changed} Messwerte geändert (${opsTxt}) · ${r.records} Messpunkte · ${Math.round(r.bytes / 1024)} KB</p>
      <table class="ba"><tr><th>Kanal</th><th>Ø vorher</th><th>Ø nachher</th><th>Max vorher</th><th>Max nachher</th></tr>${rows}</table>
      ${rest}
    </div>`;
}

function detailHtml(id) {
  const d = S.details[id];
  if (!d) return `<div class="hint">Lade …</div>`;
  const out = [];
  out.push(`<div class="hint small">${d.records} Messpunkte${d.chans?.length ? ` · Kanäle: ${d.chans.map((c) => CH[c] || c).join(", ")}` : ""}${d.noData ? ` · keine Aufzeichnung (${esc(d.note || "")})` : ""}</div>`);
  for (const [k, f] of (d.findings || []).entries()) out.push(findHtml(f, id, k));
  const flags = [];
  if (d.marked) flags.push("Name markiert");
  if (d.exclusion) flags.push(`aus Rekorden ausgeschlossen${d.exclusion.recordExclusionId ? ` (#${d.exclusion.recordExclusionId})` : ""}`);
  if (d.dismissed) flags.push(`als „kein Fehler“ geprüft am ${fmtDate(d.dismissed.at)}`);
  if (d.archive) flags.push(`Archiv gesichert am ${fmtDate(d.archive.at)}`);
  if (d.garminReplaced) flags.push(`in Garmin ersetzt am ${fmtDate(d.garminReplaced.at)} (alte #${d.garminReplaced.oldId}${d.garminReplaced.newId ? ` → neue #${d.garminReplaced.newId}` : ""})`);
  if (d.replaced) flags.push(`ersetzt am ${fmtDate(d.replaced.at)}${d.replaced.newEventId ? ` → Aktivität #${d.replaced.newEventId}` : ""}`);
  if (flags.length) out.push(`<p class="hint small">Status: ${esc(flags.join(" · "))}</p>`);
  if (d.findings?.length) {
    out.push(`<div class="rollout">
      <b>Rollout nach dem Ersetzen</b> <span class="hint small">Garmin ist die Quelle – reparierte FIT dort einspielen; Strava, Runalyze und intervals.icu ziehen von Garmin nach (alte Kopien dort löschen, Garmin-Löschungen werden nicht weitergegeben).</span>
      ${ROLLOUT.map(([k, label]) => `<label class="ro"><input type="checkbox" data-a="rollout" data-step="${k}" ${d.rollout?.[k] ? "checked" : ""}/> <span>${esc(label)}</span></label>`).join("")}
    </div>`);
  }
  if (d.replaced) {
    const bits = [];
    if (d.archive) bits.push(`<a class="btn ghost" href="/api/activity/${id}/archive.fit?kind=original">Archiv: Original</a>${d.archive.repaired ? `<a class="btn ghost" href="/api/activity/${id}/archive.fit?kind=repaired">Archiv: repariert</a>` : ""}`);
    if (S.status?.gateway?.configured) bits.push(`<button class="btn ghost" data-a="garmin" title="In Garmin Connect: alte Aktivität löschen und die reparierte FIT hochladen (Import ohne Weitergabe an Dritte)">In Garmin ersetzen (löschen + importieren)</button>`);
    if (bits.length) out.push(`<div class="row" style="margin-top:8px">${bits.join("")}</div>`);
    return out.join("");
  }
  if (d.findings?.length) {
    out.push(`<div class="row" style="margin-top:10px">
      <button class="btn" data-a="repair">Reparieren (Vorschau)</button>
      ${d.dismissed
        ? `<button class="btn ghost" data-a="undismiss">„Kein Fehler“ zurücknehmen</button>`
        : `<button class="btn" data-a="dismiss">✅ Kein Fehler – passt so</button>`}
      <a class="btn ghost" target="_blank" rel="noopener" href="${chartHref(id)}">In neuem Tab öffnen</a>
      ${d.repairedOnDisk || d.repair ? `<a class="btn ghost" data-a="download" href="/api/activity/${id}/repaired.fit">Reparierte FIT herunterladen</a>` : ""}
      ${d.archive?.original
        ? `<a class="btn ghost" href="/api/activity/${id}/archive.fit?kind=original" title="Archiv-Kopie des Originals">Archiv: Original</a>${d.archive.repaired ? ` <a class="btn ghost" href="/api/activity/${id}/archive.fit?kind=repaired">Archiv: repariert</a>` : ""}`
        : `<button class="btn ghost" data-a="archive" title="Original (und reparierte) FIT nach data/archiv sichern">Original ins Archiv</button>`}
    </div>`);
    const v = findView(id);
    const wps = new URLSearchParams({ embed: "1", fit: `/api/activity/${id}/fit` });
    if (d.name) wps.set("name", d.name);
    if (v) { wps.set("ch", v.ch); wps.set("t0", String(v.t0)); wps.set("t1", String(v.t1)); }
    out.push(`<div class="ww-wrap"><iframe class="ww" title="Diagramm (Werkstatt)" src="/werkstatt/?${wps.toString()}"></iframe></div>`);
    out.push(`<p class="hint small">Diagramm wie in der FIT-Werkstatt. Klick auf einen Befund oben springt auf dessen Zeitfenster; im Diagramm kannst du auch selbst Bereiche markieren – geändert wird hier aber nichts, dafür sind „Reparieren“ und die Knöpfe unten da.</p>`);
    out.push(repairHtml(d.repair));
  }
  out.push(`<div class="danger-zone">
      <button class="btn small ghost" data-a="mark">${d.marked ? "Markierung entfernen" : "Original markieren"}</button>
      ${d.exclusion ? `<button class="btn small ghost" data-a="unexclude">Ausschluss aufheben</button>` : `<button class="btn small ghost" data-a="exclude">Aus Rekorden ausschließen</button>`}
      ${d.findings?.length ? `<button class="btn small danger" data-a="replace">Original löschen &amp; reparierte FIT importieren</button>` : ""}
      ${S.status?.gateway?.configured ? `<button class="btn small danger" data-a="garmin" title="In Garmin Connect: alte Aktivität löschen und die reparierte FIT hochladen (Import ohne Weitergabe an Dritte); passende Garmin-Aktivität wird über die Startzeit gesucht">In Garmin ersetzen (löschen + importieren)</button>` : ""}
    </div>
    <p class="hint small">„Markieren“ setzt „⚠ Datenfehler – “ vor den Namen. „Ausschließen“ nimmt die Aktivität aus den Bestwerten/Rekorden (Aktivität bleibt). „Ersetzen“ löscht die Aktivität in OpenAthlete und importiert die reparierte FIT – nur bei Aktivitäten ohne Garmin-Rück-Sync. „Kein Fehler – passt so“ markiert die Aktivität als geprüft (Fehlalarm): nichts wird geändert, sie zählt nicht mehr als auffällig und ist unter Filter „✅ geprüft: kein Fehler“ wieder aufhebbar. „In Garmin ersetzen“ macht dasselbe in Garmin Connect (alte Aktivität löschen, reparierte FIT importieren – über das Gateway als Import ohne Weitergabe an Dritte); die passende Garmin-Aktivität wird über die Startzeit gesucht.</p>`);
  return out.join("");
}

function renderDetailInto(el) {
  const id = el.dataset.id;
  const body = el.querySelector(".act-body");
  body.innerHTML = detailHtml(id);
  body.hidden = !S.open[id];
  if (!body.hidden) wireEmbed(el);
}

/** Eingebettetes Werkstatt-Diagramm: Hoehe mitwachsen lassen und Ansicht nachfuehren. */
function wireEmbed(el) {
  const fr = el.querySelector("iframe.ww");
  if (!fr || fr._wired) return;
  fr._wired = true;
  const sync = () => {
    if (!fr.isConnected) {
      clearInterval(fr._t);
      return;
    }
    try {
      const doc = fr.contentDocument;
      if (doc && doc.documentElement) fr.style.height = `${Math.max(420, doc.documentElement.scrollHeight + 8)}px`;
    } catch {
      /* egal */
    }
  };
  fr.addEventListener("load", () => {
    sync();
    setTimeout(sync, 500);
    setTimeout(sync, 1500);
    setTimeout(() => postView(el.dataset.id), 250);
  });
  fr._t = setInterval(sync, 1000);
  sync();
}

async function toggleDetail(id) {
  const el = $(`#list .act[data-id="${id}"]`);
  if (!el) return;
  S.open[id] = !S.open[id];
  if (!S.open[id]) {
    renderDetailInto(el);
    return;
  }
  renderDetailInto(el);
  if (!S.details[id]) {
    try {
      S.details[id] = await api("GET", `/api/activity/${id}`);
    } catch (e) {
      S.details[id] = { findings: [], records: 0, note: e.message, noData: true };
    }
    renderDetailInto(el);
  }
}

async function refreshDetail(id) {
  S.details[id] = await api("GET", `/api/activity/${id}`);
  const el = $(`#list .act[data-id="${id}"]`);
  if (el) renderDetailInto(el);
}

// ---------------------------------------------------------------------------
async function onDetailClick(ev, id) {
  const t = ev.target.closest("[data-a]");
  if (!t) return;
  const a = t.dataset.a;
  const el = $(`#list .act[data-id="${id}"]`);
  const head = el?.querySelector(".act-head");
  try {
    if (a === "focus") {
      S.focus[id] = Number(t.dataset.k) || 0;
      if (el) el.querySelectorAll(".find[data-a=focus]").forEach((x) => x.classList.toggle("sel", Number(x.dataset.k) === S.focus[id]));
      postView(id);
      return;
    }
    if (a === "rollout") {
      const step = t.dataset.step;
      const on = !!t.checked;
      const r = await api("POST", `/api/activity/${id}/rollout`, { step, on });
      const dd = S.details[id];
      if (dd) dd.rollout = r.rollout;
      return;
    }
    if (a === "archive") {
      t.disabled = true;
      t.textContent = "Sichere …";
      const r = await api("POST", `/api/activity/${id}/archive`, {});
      const dd = S.details[id];
      if (dd) dd.archive = { at: r.at, original: r.original, repaired: r.repaired };
      renderDetailInto(el);
      return;
    }
    if (a === "garmin") {
      t.disabled = true;
      let r;
      try {
        r = await api("GET", `/api/activity/${id}/garmin-match`);
      } finally {
        t.disabled = false;
      }
      if (r.error) { alert(r.error); return; }
      const c = r.candidates?.[0];
      let gid = null;
      if (c) {
        const info = `${c.distance != null ? (c.distance / 1000).toFixed(2) + " km · " : ""}Start ${c.startGMT || "?"} UTC · Δ ${c.dt} s`;
        if (!confirm(`In Garmin ersetzen:\n\nAlte Garmin-Aktivität #${c.activityId} „${c.name}“ (${info}) wird GELÖSCHT und die reparierte FIT hochgeladen (Import ohne Weitergabe an Dritte).\n\nFortfahren?`)) return;
        gid = c.activityId;
      } else {
        const man = prompt("Keine passende Garmin-Aktivität gefunden. Garmin-Activity-ID manuell eingeben (leer = abbrechen):");
        if (!man) return;
        if (!/^\d+$/.test(man.trim())) { alert("Ungültige Garmin-ID."); return; }
        gid = Number(man.trim());
        if (!confirm(`Garmin-Aktivität #${gid} LÖSCHEN und die reparierte FIT hochladen?\n\nFortfahren?`)) return;
      }
      t.disabled = true;
      t.textContent = "Ersetze in Garmin …";
      const rr = await api("POST", `/api/activity/${id}/garmin-replace`, { garminId: gid });
      const dd = S.details[id];
      if (dd) { dd.garminReplaced = rr.garminReplaced; dd.rollout = { ...(dd.rollout || {}), garmin: rr.garminReplaced.at }; }
      alert(rr.garminReplaced?.newId ? `In Garmin ersetzt: alte #${rr.garminReplaced.oldId} gelöscht, neue #${rr.garminReplaced.newId} hochgeladen.` : `In Garmin ersetzt: alte #${rr.garminReplaced?.oldId} gelöscht, reparierte FIT hochgeladen.`);
      renderDetailInto(el);
      await loadList();
      return;
    }
    if (a === "dismiss" || a === "undismiss") {
      const on = a === "dismiss";
      await api("POST", `/api/activity/${id}/dismiss`, { on });
      const dd = S.details[id];
      if (dd) dd.dismissed = on ? { at: new Date().toISOString() } : null;
      await loadStatus();
      await loadList();
      return;
    }
    if (a === "repair") {
      t.disabled = true;
      t.textContent = "Rechne …";
      const r = await api("POST", `/api/activity/${id}/repair`, {});
      S.details[id].repair = r;
      S.details[id].repairedOnDisk = true;
      renderDetailInto(el);
    } else if (a === "mark") {
      const d = S.details[id];
      const r = await api("POST", `/api/activity/${id}/mark`, { on: !d.marked });
      d.marked = r.marked;
      d.name = r.name;
      if (head) head.querySelector(".aname").textContent = `#${id} ${r.name}`;
      renderDetailInto(el);
      await loadList();
    } else if (a === "exclude") {
      const r = await api("POST", `/api/activity/${id}/exclude`, {});
      S.details[id].exclusion = { recordExclusionId: r.exclusion?.recordExclusionId ?? null, type: null, at: new Date().toISOString() };
      renderDetailInto(el);
      await loadList();
    } else if (a === "unexclude") {
      await api("DELETE", `/api/activity/${id}/exclude`);
      S.details[id].exclusion = null;
      renderDetailInto(el);
      await loadList();
    } else if (a === "replace") {
      if (!confirm("Aktivität in OpenAthlete LÖSCHEN und die reparierte FIT importieren?\n\nDas Original wird dabei aus OpenAthlete entfernt (bei Garmin-synchronisierten Aktivitäten kann der nächste Sync es wiederbringen).")) return;
      t.disabled = true;
      t.textContent = "Ersetze …";
      const r = await api("POST", `/api/activity/${id}/replace`, { confirm: true });
      alert(r.newEventId ? `Erledigt. Neue Aktivität #${r.newEventId} importiert.` : "Erledigt – reparierte FIT wurde importiert.");
      await refreshDetail(id);
      await loadList();
    }
  } catch (e) {
    alert(e.message || "Fehler");
    if (a === "repair" && el) {
      t.disabled = false;
      t.textContent = "Reparieren (Vorschau)";
    }
    if (a === "archive") {
      t.disabled = false;
      t.textContent = "Original ins Archiv";
    }
    if (a === "rollout") t.checked = !t.checked;
    if (a === "garmin") {
      t.disabled = false;
      t.textContent = "In Garmin ersetzen (löschen + importieren)";
    }
  }
}

// ---------------------------------------------------------------------------
function bind() {
  $("#loginForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    $("#loginErr").textContent = "";
    try {
      await api("POST", "/api/login", { email: $("#loginEmail").value.trim(), password: $("#loginPass").value });
      $("#loginPass").value = "";
      await loadStatus();
      await loadList();
    } catch (e) {
      $("#loginErr").textContent = e.message;
    }
  });
  $("#logout").addEventListener("click", async () => {
    try {
      await api("POST", "/api/logout", {});
    } catch {
      /* egal */
    }
    showLogin();
  });
  $("#btnScanNew").addEventListener("click", () => startScan("new"));
  $("#btnScanAll").addEventListener("click", () => {
    if (confirm("Alle Aktivitäten neu prüfen? (dauert je nach Anzahl einige Minuten)")) startScan("all");
  });
  $("#btnScanStop").addEventListener("click", async () => {
    try {
      await api("POST", "/api/scan/stop", {});
    } catch {
      /* egal */
    }
  });
  $("#btnSaveCfg").addEventListener("click", async () => {
    try {
      const before = S.status?.cfg?.hrMax ?? 0;
      const val = Number($("#cfgHrMax").value || 0);
      await api("PUT", "/api/config", { hrMax: val });
      await loadStatus();
      const line = $("#scanLine");
      if (val !== before && val > 0) {
        line.textContent = `Maximalpuls ${val} gespeichert.`;
        if (confirm(`Maximalpuls ${val} gespeichert.\n\nJetzt alle Aktivitäten neu prüfen, damit die Regel „Über Maximalpuls“ greift? (dauert je nach Anzahl einige Minuten)`)) startScan("all");
      } else if (val !== before) {
        line.textContent = "Maximalpuls aus (0) – die Regel „Über Maximalpuls“ greift erst wieder mit einem neuen Scan („Alles neu prüfen“).";
      } else {
        line.textContent = "Gespeichert.";
      }
    } catch (e) {
      alert(e.message);
    }
  });
  $("#filter").addEventListener("change", () => loadList());
  $("#sport").addEventListener("change", () => loadList());
  $("#kinds").addEventListener("click", (ev) => {
    if (ev.target.closest("[data-kind-all]")) {
      S.kindsOn = null;
      saveKindPref();
      renderFacets();
      loadList();
      return;
    }
    const chip = ev.target.closest(".chip[data-kind]");
    if (!chip) return;
    const allKinds = S.facets.kinds.map((k) => k.kind);
    const active = new Set(S.kindsOn == null ? allKinds : S.kindsOn);
    const kind = chip.dataset.kind;
    if (active.has(kind)) active.delete(kind);
    else active.add(kind);
    S.kindsOn = active.size === allKinds.length ? null : allKinds.filter((k) => active.has(k));
    saveKindPref();
    renderFacets();
    loadList();
  });
  let t = null;
  $("#search").addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(() => loadList(), 250);
  });
  let thr = null;
  $("#hrMin")?.addEventListener("input", () => {
    clearTimeout(thr);
    thr = setTimeout(() => loadList(), 250);
  });
  $("#list").addEventListener("click", (ev) => {
    const act = ev.target.closest(".act");
    const id = act?.dataset.id;
    if (!id) return;
    const t2 = ev.target.closest("[data-a]");
    if (t2 && t2.dataset.a === "toggle") return toggleDetail(id);
    if (t2) return onDetailClick(ev, id);
  });
}

async function startScan(mode) {
  try {
    await api("POST", "/api/scan", { mode });
    await loadStatus();
  } catch (e) {
    alert(e.message);
  }
}

bind();
loadKindPref();
loadStatus().then(async () => {
  if (S.status?.loggedIn) await loadList();
});