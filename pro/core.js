// Calculs sans interface : dates dans le fuseau du patient, statut des prises, rapports.
// Les identifiants de prise suivent l'appli Android : medications/{id}/logs/{yyyyMMdd}_{HH_mm}.

export const NO_REPLY_AFTER_MIN = 45; // délai avant « sans réponse » si l'appli n'a rien envoyé

const fmtCache = new Map();
function fmt(tz) {
  const key = tz || "local";
  if (!fmtCache.has(key)) {
    let f;
    try {
      f = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      });
    } catch {
      f = new Intl.DateTimeFormat("en-GB", {
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      });
    }
    fmtCache.set(key, f);
  }
  return fmtCache.get(key);
}

export function tzParts(date, tz) {
  const p = {};
  for (const { type, value } of fmt(tz).formatToParts(date)) p[type] = value;
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour % 24, mm: +p.minute };
}

export const pad = (n) => String(n).padStart(2, "0");
export const dayKeyOf = (y, m, d) => `${y}${pad(m)}${pad(d)}`;
export function dayKey(date, tz) {
  const p = tzParts(date, tz);
  return dayKeyOf(p.y, p.m, p.d);
}
export function minutesNow(date, tz) {
  const p = tzParts(date, tz);
  return p.hh * 60 + p.mm;
}
export function timeToMin(t) {
  const [h, m] = String(t).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}
export const logIdFor = (dk, time) => `${dk}_${String(time).replace(":", "_")}`;

/** "20261202_08_30" -> { dk: "20261202", time: "08:30" } */
export function parseLogId(id) {
  const m = /^(\d{8})_(\d{2})_(\d{2})$/.exec(id);
  return m ? { dk: m[1], time: `${m[2]}:${m[3]}` } : null;
}

export function scheduleOf(med) {
  return [...new Set((Array.isArray(med.schedule) ? med.schedule : []).filter((t) => /^\d{1,2}:\d{2}$/.test(t)))]
    .map((t) => (t.length === 4 ? "0" + t : t))
    .sort();
}

export function medStartsBy(med, dk, tz) {
  if (!(med.startDate instanceof Date)) return true;
  return dayKey(med.startDate, tz) <= dk;
}
export function medEndedBefore(med, dk, tz) {
  if (!(med.endDate instanceof Date)) return false;
  return dayKey(med.endDate, tz) < dk;
}

/** Statut d'une prise. */
export function doseStatus(log, time, { isToday, nowMin }) {
  if (log && ["taken", "skipped", "missed"].includes(log.status)) return log.status;
  if (!isToday) return "nodata";
  const t = timeToMin(time);
  if (nowMin < t) return "upcoming";
  if (nowMin - t < NO_REPLY_AFTER_MIN) return "due";
  return "noreply";
}

/** Prises d'un jour pour un patient : horaires actuels + horaires présents dans les prises enregistrées. */
export function dosesForDay(meds, logsByMed, dk, tz, now, { onlyActive = false } = {}) {
  const today = dayKey(now, tz);
  const ctx = { isToday: dk === today, nowMin: minutesNow(now, tz) };
  const out = [];
  for (const med of meds) {
    const logs = logsByMed[med.id] || {};
    const times = new Set();
    const planned = med.active !== false && medStartsBy(med, dk, tz) && !medEndedBefore(med, dk, tz);
    if (planned) scheduleOf(med).forEach((t) => times.add(t));
    if (!onlyActive || planned) {
      for (const id of Object.keys(logs)) {
        const p = parseLogId(id);
        if (p && p.dk === dk) times.add(p.time);
      }
    }
    for (const time of times) {
      const log = logs[logIdFor(dk, time)];
      out.push({ med, time, log, status: doseStatus(log, time, ctx), dk });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time) || String(a.med.name).localeCompare(String(b.med.name)));
}

export const ALERT_STATUSES = new Set(["missed", "noreply"]);

export function summarize(doses) {
  const s = { total: doses.length, taken: 0, skipped: 0, missed: 0, noreply: 0, due: 0, upcoming: 0, nodata: 0 };
  for (const d of doses) s[d.status] = (s[d.status] || 0) + 1;
  return s;
}

/** Jours (clés) entre deux dates incluses, dans le fuseau du patient. */
export function dayKeysBetween(from, to, tz) {
  const keys = [];
  const seen = new Set();
  // Pas de 6 h pour ne jamais sauter un jour lors des changements d'heure.
  for (let t = from.getTime(); t <= to.getTime() + 1; t += 6 * 3600 * 1000) {
    const k = dayKey(new Date(t), tz);
    if (!seen.has(k)) { seen.add(k); keys.push(k); }
  }
  const last = dayKey(to, tz);
  if (!seen.has(last)) keys.push(last);
  return keys;
}

/** Rapport sur une liste de jours. Le jour en cours ne compte que les prises déjà résolues. */
export function buildReport(meds, logsByMed, dks, tz, now) {
  const today = dayKey(now, tz);
  const days = [];
  const totals = { expected: 0, taken: 0, skipped: 0, missed: 0, nodata: 0 };
  for (const dk of dks) {
    if (dk > today) continue;
    let doses = dosesForDay(meds, logsByMed, dk, tz, now);
    if (dk === today) doses = doses.filter((d) => !["upcoming", "due"].includes(d.status));
    for (const d of doses) {
      const st = d.status === "noreply" ? "nodata" : d.status;
      d.reportStatus = st;
      totals.expected++;
      totals[st]++;
    }
    days.push({ dk, doses });
  }
  totals.rate = totals.expected ? Math.round((totals.taken / totals.expected) * 100) : null;
  return { days, totals };
}

export function personName(u) {
  if (!u) return "";
  const full = [u.firstName, u.lastName].filter(Boolean).join(" ").trim();
  return (u.displayName || full || u.email || "").trim();
}
