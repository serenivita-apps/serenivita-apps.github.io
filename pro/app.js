import * as fb from "./fb.js";
import { T, LANGS } from "./i18n.js";
import {
  dayKey, dayKeyOf, dosesForDay, summarize, ALERT_STATUSES, buildReport, dayKeysBetween,
  personName, scheduleOf, pad
} from "./core.js";

// ---------- Langue ----------
function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch { return null; }
  return null;
}
let lang = store("svp_lang") || (navigator.language || "it").slice(0, 2);
if (!T[lang]) lang = "it";
const t = (k) => T[lang][k] ?? T.it[k] ?? k;
const locale = () => ({ it: "it-IT", fr: "fr-FR", en: "en-GB" }[lang]);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel) => document.querySelector(sel);
const root = () => $("#app");

// ---------- État ----------
const state = {
  user: null, me: null, patients: [], loading: false, error: "",
  seenAlerts: null, sound: store("svp_sound") !== "off", unsubs: [], toast: ""
};

function stopWatchers() {
  state.unsubs.forEach((u) => { try { u(); } catch {} });
  state.unsubs = [];
}

// ---------- Chargement des données ----------
async function loadAll() {
  stopWatchers();
  state.loading = true; state.error = ""; state.seenAlerts = null; render();
  try {
    const me = await fb.getUser(state.user.uid);
    if (!me || me.role !== "caregiver") {
      state.me = null; state.error = t("wrongRole"); state.loading = false; render(); return;
    }
    state.me = me;
    const ids = Array.isArray(me.linkedUsers) ? me.linkedUsers : [];
    const users = await Promise.all(ids.map((id) => fb.getUser(id).catch(() => null)));
    const patients = users.filter((u) => u && u.role === "patient");
    const since = new Date(Date.now() - 36 * 3600 * 1000);
    for (const p of patients) {
      p.name = personName(p) || "?";
      p.tz = p.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
      p.meds = await fb.getMeds(p.id).catch(() => []);
      p.logs = {};
      for (const med of p.meds) {
        p.logs[med.id] = {};
        const unsub = fb.watchLogs(med.id, since, (logs) => {
          const map = {};
          logs.forEach((l) => { map[l.id] = l; });
          p.logs[med.id] = map;
          scheduleRender();
        }, () => {});
        state.unsubs.push(unsub);
      }
    }
    patients.sort((a, b) => a.name.localeCompare(b.name));
    state.patients = patients;
  } catch (e) {
    console.error(e);
    state.error = String(e && e.message || e);
  }
  state.loading = false;
  render();
}

// ---------- Alertes ----------
function computeToday(p, now = new Date()) {
  const dk = dayKey(now, p.tz);
  return dosesForDay(p.meds, p.logs, dk, p.tz, now, { onlyActive: false });
}

function allAlerts(now = new Date()) {
  const list = [];
  for (const p of state.patients) {
    for (const d of computeToday(p, now)) {
      if (ALERT_STATUSES.has(d.status)) list.push({ p, d, key: `${p.id}|${d.med.id}|${d.dk}|${d.time}|${d.status}` });
    }
  }
  return list.sort((a, b) => b.d.time.localeCompare(a.d.time));
}

function checkNewAlerts(alerts) {
  const keys = new Set(alerts.map((a) => a.key));
  if (state.seenAlerts === null) { state.seenAlerts = keys; return; }
  const fresh = alerts.filter((a) => !state.seenAlerts.has(a.key));
  state.seenAlerts = keys;
  if (!fresh.length) return;
  const a = fresh[0];
  const msg = `${t("newAlert")} – ${a.p.name} – ${a.d.med.name} ${t("at")} ${a.d.time} (${t("st_" + a.d.status)})`;
  showToast(msg);
  if (state.sound) beep();
  try {
    if ("Notification" in window && Notification.permission === "granted") new Notification("Serenivita Pro", { body: msg });
  } catch {}
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((delay) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, ctx.currentTime + delay);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + delay + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + 0.2);
      o.start(ctx.currentTime + delay); o.stop(ctx.currentTime + delay + 0.22);
    });
  } catch {}
}

let toastTimer;
function showToast(msg) {
  state.toast = msg;
  const el = $("#toast");
  if (el) { el.textContent = msg; el.hidden = false; }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.toast = ""; const e = $("#toast"); if (e) e.hidden = true; }, 8000);
}

// ---------- Rendu ----------
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  // Le rapport mensuel ne se redessine pas à chaque prise (il est chargé une fois).
  if (route().view === "report") { checkNewAlerts(allAlerts()); return; }
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const parts = h.split("/").filter(Boolean);
  if (parts[0] === "p" && parts[1]) return { view: "patient", id: parts[1] };
  if (parts[0] === "r" && parts[1]) return { view: "report", id: parts[1], month: parts[2] };
  return { view: "home" };
}

function render() {
  document.documentElement.lang = lang;
  if (!fb.isConfigured) return renderMessage(t("notConfigured"));
  if (state.user === undefined) return renderMessage(t("loading"));
  if (!state.user) return renderLogin();
  if (state.loading) return renderShell(`<div class="empty">${esc(t("loading"))}</div>`);
  if (state.error && !state.me) return renderShell(`<div class="card error">${esc(state.error)}</div>`);
  const r = route();
  if (r.view === "patient") return renderPatient(r.id);
  if (r.view === "report") return renderReport(r.id, r.month);
  return renderHome();
}

function langSelect() {
  return `<select id="lang" class="lang" aria-label="Language">${Object.entries(LANGS)
    .map(([k, v]) => `<option value="${k}" ${k === lang ? "selected" : ""}>${v}</option>`).join("")}</select>`;
}

function brand() {
  return `<a class="brand" href="#/"><img src="logo.png" alt=""><span><b>Serenivita</b> Pro</span></a>`;
}

function renderMessage(msg) {
  root().innerHTML = `<div class="login"><div class="login-card">${brand()}<p class="muted">${esc(msg)}</p></div></div>`;
}

function renderLogin(info = "", error = "") {
  root().innerHTML = `
  <div class="login">
    <form class="login-card" id="loginForm">
      <div class="row between">${brand()}${langSelect()}</div>
      <p class="sub">${esc(t("appSub"))}</p>
      <h1>${esc(t("loginTitle"))}</h1>
      <p class="muted">${esc(t("loginHint"))}</p>
      <label>${esc(t("email"))}<input type="email" id="email" autocomplete="username" required></label>
      <label>${esc(t("password"))}<input type="password" id="password" autocomplete="current-password" required></label>
      ${error ? `<div class="msg err">${esc(error)}</div>` : ""}
      ${info ? `<div class="msg ok">${esc(info)}</div>` : ""}
      <button class="btn primary" type="submit">${esc(t("signIn"))}</button>
      <button class="btn ghost" type="button" id="google">${esc(t("signInGoogle"))}</button>
      <button class="link" type="button" id="forgot">${esc(t("forgot"))}</button>
    </form>
  </div>`;
  bindLang();
  $("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    try { await fb.signInEmail($("#email").value.trim(), $("#password").value); }
    catch { renderLogin("", t("loginError")); }
  };
  $("#google").onclick = async () => {
    try { await fb.signInGoogle(); } catch (e) { if (!String(e.code).includes("popup-closed")) renderLogin("", t("loginError")); }
  };
  $("#forgot").onclick = async () => {
    const email = $("#email").value.trim();
    if (!email) { $("#email").focus(); return; }
    try { await fb.resetPassword(email); renderLogin(t("resetSent")); } catch { renderLogin("", t("loginError")); }
  };
}

function planLabel() {
  const me = state.me;
  if (!me || me.isPremium !== true) return `<span class="pill free">${esc(t("planFree"))}</span>`;
  if (me.premiumSource === "pro") return `<span class="pill pro">${esc(t("planPro"))}</span>`;
  return `<span class="pill plus">${esc(t("planPlus"))}</span>`;
}

function renderShell(body) {
  const me = state.me;
  root().innerHTML = `
  <header class="top">
    ${brand()}
    <div class="top-right">
      ${me ? `<span class="org">${esc(personName(me))}</span>${planLabel()}` : ""}
      <button class="icon-btn" id="sound" title="${esc(state.sound ? t("soundOn") : t("soundOff"))}">${state.sound ? "🔔" : "🔕"}</button>
      ${langSelect()}
      <button class="btn small ghost" id="logout">${esc(t("signOut"))}</button>
    </div>
  </header>
  <main class="wrap">${body}</main>
  <div id="toast" class="toast" role="status" ${state.toast ? "" : "hidden"}>${esc(state.toast)}</div>`;
  bindLang();
  $("#logout").onclick = () => { stopWatchers(); fb.signOut(); };
  $("#sound").onclick = () => {
    state.sound = !state.sound; store("svp_sound", state.sound ? "on" : "off");
    if (state.sound) beep();
    try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch {}
    render();
  };
}

function bindLang() {
  const s = $("#lang");
  if (s) s.onchange = () => { lang = s.value; store("svp_lang", lang); render(); };
}

function statusChip(st, label) {
  return `<span class="chip st-${st}">${esc(label ?? t("st_" + st))}</span>`;
}

function timeFmt(date) {
  return date instanceof Date ? date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : "";
}
function dateTimeFmt(date) {
  return date instanceof Date ? date.toLocaleString(locale(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
}

function lowStock(p) {
  return p.meds.filter((m) => m.active !== false && typeof m.stock === "number" && typeof m.lowStockThreshold === "number" && m.stock <= m.lowStockThreshold);
}

function lastUpdate(p) {
  let last = null;
  for (const logs of Object.values(p.logs)) for (const l of Object.values(logs)) {
    if (l.timestamp instanceof Date && (!last || l.timestamp > last)) last = l.timestamp;
  }
  return last;
}

function renderHome() {
  const now = new Date();
  const alerts = allAlerts(now);
  checkNewAlerts(alerts);
  let taken = 0, total = 0, upcoming = 0;
  const rows = state.patients.map((p) => {
    const doses = computeToday(p, now);
    const s = summarize(doses);
    taken += s.taken; total += s.total; upcoming += s.upcoming + s.due;
    const next = doses.find((d) => d.status === "upcoming" || d.status === "due");
    const low = lowStock(p);
    const hasAlert = s.missed + s.noreply > 0;
    return `
    <tr class="${hasAlert ? "alert-row" : ""}" data-id="${esc(p.id)}">
      <td><a href="#/p/${encodeURIComponent(p.id)}" class="pname">${esc(p.name)}</a></td>
      <td>
        <div class="progress"><span style="width:${s.total ? Math.round((s.taken / s.total) * 100) : 0}%"></span></div>
        <div class="dots">${doses.map((d) => `<i class="dot st-${d.status}" title="${esc(d.time + " · " + d.med.name + " · " + t("st_" + d.status))}"></i>`).join("")}</div>
        <small class="muted">${s.taken}/${s.total}</small>
      </td>
      <td>${next ? `${esc(next.time)} <small class="muted">${esc(next.med.name)}</small>` : esc(t("none"))}</td>
      <td>${low.length ? `<span class="chip warn">${esc(t("stockLow"))}</span> <small class="muted">${low.map((m) => esc(`${m.name} (${m.stock})`)).join(", ")}</small>` : `<span class="muted">${esc(t("stockOk"))}</span>`}</td>
      <td class="muted">${esc(dateTimeFmt(lastUpdate(p)) || t("none"))}</td>
      <td><a class="btn small ghost" href="#/p/${encodeURIComponent(p.id)}">${esc(t("details"))}</a></td>
    </tr>`;
  }).join("");

  const alertList = alerts.length
    ? alerts.map((a) => `
      <li class="alert-item">
        ${statusChip(a.d.status)}
        <div><a href="#/p/${encodeURIComponent(a.p.id)}"><b>${esc(a.p.name)}</b></a><br>
        <span class="muted">${esc(a.d.time)} · ${esc(a.d.med.name)}${a.d.med.dosage ? " · " + esc(a.d.med.dosage) : ""}</span></div>
      </li>`).join("")
    : `<li class="muted">${esc(t("noAlerts"))}</li>`;

  renderShell(`
    <section class="kpis">
      <div class="kpi"><span>${esc(t("kPatients"))}</span><b>${state.patients.length}</b></div>
      <div class="kpi"><span>${esc(t("kTaken"))}</span><b>${taken}<small>/${total}</small></b></div>
      <div class="kpi ${alerts.length ? "bad" : ""}"><span>${esc(t("kAlerts"))}</span><b>${alerts.length}</b></div>
      <div class="kpi"><span>${esc(t("kUpcoming"))}</span><b>${upcoming}</b></div>
    </section>
    <section class="grid">
      <div class="card">
        <div class="row between"><h2>${esc(t("patients"))}</h2><button class="btn primary small" id="add">+ ${esc(t("addPatient"))}</button></div>
        ${state.patients.length ? `
        <div class="table-wrap"><table class="ptable">
          <thead><tr><th>${esc(t("colPatient"))}</th><th>${esc(t("colToday"))}</th><th>${esc(t("colNext"))}</th><th>${esc(t("colStock"))}</th><th>${esc(t("colLast"))}</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>` : `<div class="empty">${esc(t("noPatients"))}</div>`}
      </div>
      <aside class="card">
        <h2>${esc(t("alerts"))}</h2>
        <ul class="alerts">${alertList}</ul>
        <p class="muted tiny">${esc(t("updated"))} ${esc(timeFmt(now))}</p>
      </aside>
    </section>`);
  $("#add").onclick = openAddDialog;
}

async function renderPatient(id) {
  const p = state.patients.find((x) => x.id === id);
  if (!p) { location.hash = "#/"; return; }
  const now = new Date();
  checkNewAlerts(allAlerts(now));
  const doses = computeToday(p, now);
  const meds = p.meds.filter((m) => m.active !== false);
  const medCards = meds.length ? meds.map((m) => {
    const ds = doses.filter((d) => d.med.id === m.id);
    const low = typeof m.stock === "number" && typeof m.lowStockThreshold === "number" && m.stock <= m.lowStockThreshold;
    return `<div class="med">
      <div class="row between"><b>${esc(m.name)}</b>${low ? `<span class="chip warn">${esc(t("stockLow"))}</span>` : ""}</div>
      <div class="muted">${m.dosage ? `${esc(t("dosage"))} : ${esc(m.dosage)} · ` : ""}${typeof m.stock === "number" ? `${esc(t("stock"))} : ${m.stock}` : ""}</div>
      ${m.instructions ? `<div class="muted tiny">${esc(m.instructions)}</div>` : ""}
      <div class="times">${(ds.length ? ds : scheduleOf(m).map((time) => ({ time, status: "upcoming" })))
        .map((d) => `<span class="chip st-${d.status}">${esc(d.time)} · ${esc(t("st_" + d.status))}</span>`).join("")}</div>
    </div>`;
  }).join("") : `<div class="empty">${esc(t("noMeds"))}</div>`;

  const thisMonth = `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}`;
  renderShell(`
    <a class="back" href="#/">← ${esc(t("back"))}</a>
    <section class="card">
      <div class="row between wrap-gap">
        <div><h1 class="pt">${esc(p.name)}</h1><span class="muted">${esc(p.email || "")}</span></div>
        <div class="row wrap-gap">
          <div class="kpi mini"><span>${esc(t("adherence30"))}</span><b id="adh">…</b></div>
          <a class="btn primary" href="#/r/${encodeURIComponent(p.id)}/${thisMonth}">${esc(t("report"))}</a>
        </div>
      </div>
    </section>
    <section class="card"><h2>${esc(t("medications"))} · ${esc(t("schedule"))}</h2><div class="meds">${medCards}</div></section>`);

  // Taux sur 30 jours (hors aujourd'hui), recalculé au plus toutes les 10 minutes.
  const showAdh = (v) => { const el = $("#adh"); if (el && route().id === id) el.textContent = v; };
  if (p._adh && Date.now() - p._adh.at < 600000) { showAdh(p._adh.value); return; }
  try {
    const end = new Date(); end.setHours(0, 0, 0, 0);
    const start = new Date(end.getTime() - 30 * 86400000);
    const logsByMed = await fetchLogs(p, new Date(start.getTime() - 86400000), new Date(end.getTime() + 86400000));
    const keys = dayKeysBetween(start, new Date(end.getTime() - 1), p.tz).filter((k) => k < dayKey(now, p.tz));
    const { totals } = buildReport(p.meds, logsByMed, keys, p.tz, now);
    const value = totals.rate === null ? t("none") : `${totals.rate} %`;
    p._adh = { value, at: Date.now() };
    showAdh(value);
  } catch (e) { showAdh(t("none")); }
}

async function fetchLogs(p, from, to) {
  const out = {};
  await Promise.all(p.meds.map(async (m) => {
    const logs = await fb.getLogs(m.id, from, to).catch(() => []);
    out[m.id] = {};
    logs.forEach((l) => { out[m.id][l.id] = l; });
  }));
  return out;
}

async function renderReport(id, monthStr) {
  const p = state.patients.find((x) => x.id === id);
  if (!p) { location.hash = "#/"; return; }
  const now = new Date();
  const [y, m] = (monthStr && /^\d{4}-\d{2}$/.test(monthStr) ? monthStr : `${now.getFullYear()}-${pad(now.getMonth() + 1)}`).split("-").map(Number);
  const months = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  }
  const monthName = (ym) => {
    const [yy, mm] = ym.split("-").map(Number);
    return new Date(yy, mm - 1, 1).toLocaleDateString(locale(), { month: "long", year: "numeric" });
  };
  const ym = `${y}-${pad(m)}`;
  renderShell(`
    <div class="no-print row between wrap-gap">
      <a class="back" href="#/p/${encodeURIComponent(p.id)}">← ${esc(t("back"))}</a>
      <div class="row wrap-gap">
        <label class="inline">${esc(t("month"))}
          <select id="month">${months.map((x) => `<option value="${x}" ${x === ym ? "selected" : ""}>${esc(monthName(x))}</option>`).join("")}</select>
        </label>
        <button class="btn primary" id="print">${esc(t("print"))}</button>
      </div>
    </div>
    <article class="report card" id="report"><div class="empty">${esc(t("loading"))}</div></article>`);
  $("#month").onchange = (e) => { location.hash = `#/r/${encodeURIComponent(p.id)}/${e.target.value}`; };
  $("#print").onclick = () => window.print();

  const from = new Date(y, m - 1, 1);
  const to = new Date(y, m, 1);
  const logsByMed = await fetchLogs(p, new Date(from.getTime() - 86400000), new Date(to.getTime() + 2 * 86400000));
  const daysIn = new Date(y, m, 0).getDate();
  const keys = Array.from({ length: daysIn }, (_, i) => dayKeyOf(y, m, i + 1));
  const { days, totals } = buildReport(p.meds, logsByMed, keys, p.tz, now);
  const el = $("#report");
  if (!el || route().view !== "report") return;
  const sym = { taken: "✓", skipped: "✗", missed: "!", nodata: "?" };
  const dayLabel = (dk) => new Date(+dk.slice(0, 4), +dk.slice(4, 6) - 1, +dk.slice(6, 8))
    .toLocaleDateString(locale(), { weekday: "short", day: "2-digit", month: "2-digit" });
  el.innerHTML = `
    <header class="r-head">
      <div>${brand()}<h1>${esc(t("rTitle"))}</h1></div>
      <dl>
        <dt>${esc(t("rPatient"))}</dt><dd>${esc(p.name)}</dd>
        <dt>${esc(t("rPeriod"))}</dt><dd>${esc(monthName(ym))}</dd>
        <dt>${esc(t("rBy"))}</dt><dd>${esc(personName(state.me))}</dd>
        <dt>${esc(t("rGenerated"))}</dt><dd>${esc(now.toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }))}</dd>
      </dl>
    </header>
    <section class="r-totals">
      <div><span>${esc(t("rRate"))}</span><b>${totals.rate === null ? t("none") : totals.rate + " %"}</b></div>
      <div><span>${esc(t("rExpected"))}</span><b>${totals.expected}</b></div>
      <div class="st-taken"><span>${esc(t("rTaken"))}</span><b>${totals.taken}</b></div>
      <div class="st-skipped"><span>${esc(t("rSkipped"))}</span><b>${totals.skipped}</b></div>
      <div class="st-missed"><span>${esc(t("rMissed"))}</span><b>${totals.missed}</b></div>
      <div class="st-nodata"><span>${esc(t("rNoData"))}</span><b>${totals.nodata}</b></div>
    </section>
    <table class="r-table">
      <thead><tr><th>${esc(t("rDay"))}</th><th></th></tr></thead>
      <tbody>${days.filter((d) => d.doses.length).map((d) => `
        <tr><td class="nowrap">${esc(dayLabel(d.dk))}</td>
        <td>${d.doses.map((x) => `<span class="r-dose st-${x.reportStatus}"><b>${sym[x.reportStatus]}</b> ${esc(x.time)} ${esc(x.med.name)}</span>`).join("")}</td></tr>`).join("")
        || `<tr><td colspan="2" class="muted">${esc(t("none"))}</td></tr>`}
      </tbody>
    </table>
    <p class="legend">✓ ${esc(t("rTaken"))} · ✗ ${esc(t("rSkipped"))} · ! ${esc(t("rMissed"))} · ? ${esc(t("rNoData"))}</p>
    <p class="tiny muted">${esc(t("rNoDataNote"))}</p>
    <p class="tiny muted">${esc(t("rDisclaimer"))}</p>`;
}

// ---------- Ajout d'un patient ----------
function openAddDialog() {
  const dlg = document.createElement("dialog");
  dlg.className = "dlg";
  dlg.innerHTML = `
    <form method="dialog" id="addForm">
      <h2>${esc(t("addTitle"))}</h2>
      <p class="muted">${esc(t("addHint"))}</p>
      <label>${esc(t("code"))}<input id="code" autocomplete="off" required style="text-transform:uppercase"></label>
      <div id="addMsg"></div>
      <div class="row end">
        <button class="btn ghost" value="cancel" type="button" id="cancel">${esc(t("cancel"))}</button>
        <button class="btn primary" type="submit" id="doLink">${esc(t("link"))}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  dlg.showModal();
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector("#cancel").onclick = close;
  dlg.querySelector("#addForm").onsubmit = async (e) => {
    e.preventDefault();
    const msg = dlg.querySelector("#addMsg");
    const btn = dlg.querySelector("#doLink");
    const code = dlg.querySelector("#code").value.trim().toUpperCase();
    const fail = (k) => { msg.innerHTML = `<div class="msg err">${esc(t(k))}</div>`; btn.disabled = false; };
    btn.disabled = true;
    try {
      const inv = await fb.getInviteCode(code);
      if (!inv) return fail("eNotFound");
      const created = inv.createdAt instanceof Date ? inv.createdAt.getTime() : 0;
      if (!created || Date.now() > created + 4 * 86400000) return fail("eExpired");
      const patientUid = inv.patientId || inv.patientUid;
      if (!patientUid) return fail("eNotFound");
      if (patientUid === state.user.uid) return fail("eOwn");
      const links = Array.isArray(state.me.linkedUsers) ? state.me.linkedUsers : [];
      if (links.includes(patientUid)) return fail("eAlready");
      const unlimited = state.me.isPremium === true && state.me.premiumProductId !== "serenivita_duo";
      if (!unlimited && links.length >= 1) return fail("eLimit");
      await fb.linkPatient(state.user.uid, patientUid, code);
      close();
      showToast(t("linked"));
      await loadAll();
    } catch (err) {
      console.error(err);
      fail("eLink");
    }
  };
}

// ---------- Démarrage ----------
state.user = undefined;
window.addEventListener("hashchange", () => { window.scrollTo(0, 0); render(); });
setInterval(() => { if (state.user && !state.loading && route().view !== "report") render(); }, 60000);
render();
if (fb.isConfigured) {
  fb.onAuth((u) => {
    state.user = u;
    state.seenAlerts = null;
    if (u) loadAll(); else { stopWatchers(); state.me = null; state.patients = []; render(); }
  });
}
