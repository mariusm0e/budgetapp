// Pure Rechenlogik: Monate, Beträge, Monatsziele und Konto. Kein DOM, kein Speicher.
// Beträge sind immer ganze Rappen, Monate "YYYY-MM", Daten "YYYY-MM-DD".

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli',
  'August', 'September', 'Oktober', 'November', 'Dezember'];

export const pad = (n) => String(n).padStart(2, '0');

/** Heutiges Datum in der Zeitzone des Geräts. */
export const today = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const monthOf = (date) => date.slice(0, 7);

export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
}

export function formatMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

export function formatDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return `${d}. ${MONTH_NAMES[m - 1]} ${y}`;
}

/** "12.50", "12,5", "1'200" → Rappen. Ungültige Eingabe → null. */
export function parseAmount(input) {
  const s = String(input).replace(/[\s'’]/g, '').replace(/^CHF/i, '');
  const m = /^(\d{1,8})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** Rappen → "1’234.50" (Vorzeichen nur bei negativen Beträgen). */
export function formatAmount(rappen) {
  const abs = Math.abs(rappen);
  const francs = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+$)/g, '’');
  return `${rappen < 0 ? '−' : ''}${francs}.${pad(abs % 100)}`;
}

export const formatChf = (rappen) =>
  `${rappen < 0 ? '−' : ''}CHF ${formatAmount(Math.abs(rappen))}`;

export const formatSigned = (rappen) => (rappen > 0 ? '+' : '') + formatChf(rappen);

/** Monatsziel, das in diesem Monat gilt: der letzte Eintrag, der nicht später beginnt. */
export function targetFor(budget, month) {
  if (month < budget.start || (budget.archived && month > budget.archived)) return 0;
  let best = null;
  for (const from of Object.keys(budget.targets)) {
    if (from <= month && (best === null || from > best)) best = from;
  }
  return best === null ? 0 : budget.targets[best];
}

export const expensesOf = (expenses, budgetId, month) =>
  expenses.filter((e) => e.budget === budgetId && (!month || monthOf(e.date) === month));

export const sum = (expenses) => expenses.reduce((s, e) => s + e.amount, 0);

/**
 * Konto eines Budgets. Wird immer berechnet, nie gespeichert.
 * rows: abgeschlossene Monate (älteste zuerst); current: laufender Monat, noch nicht verbucht.
 */
export function konto(budget, expenses, currentMonth) {
  const spent = new Map();
  for (const e of expensesOf(expenses, budget.id)) {
    const m = monthOf(e.date);
    spent.set(m, (spent.get(m) ?? 0) + e.amount);
  }
  // Ausgaben ausserhalb der Laufzeit (z. B. nach dem Archivieren offline erfasst)
  // zählen mit Ziel 0, damit kein Geld unbemerkt verschwindet.
  let first = budget.start;
  for (const m of spent.keys()) if (m < first) first = m;

  const row = (month) => {
    const target = targetFor(budget, month);
    const s = spent.get(month) ?? 0;
    return { month, target, spent: s, diff: target - s };
  };
  const rows = [];
  let balance = 0;
  for (let m = first; m < currentMonth; m = addMonths(m, 1)) {
    if (budget.archived && m > budget.archived && !spent.has(m)) continue;
    const r = row(m);
    balance += r.diff;
    rows.push({ ...r, balance });
  }
  const current = row(currentMonth);
  return { rows, balance, current, forecast: balance + current.diff };
}

/** Häufig benutzte Namen (dieses Budget zuerst), mit der zuletzt dazu benutzten Kategorie. */
export function suggestNames(expenses, budgetId, query = '', limit = 6) {
  const q = query.trim().toLowerCase();
  const seen = new Map();
  for (const e of [...expenses].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))) {
    const key = e.name.toLowerCase();
    if (!key.includes(q) || key === q) continue;
    const s = seen.get(key) ?? { name: e.name, category: e.category, score: 0 };
    s.score += e.budget === budgetId ? 1000 : 1;
    seen.set(key, s);
  }
  return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Alle benutzten Kategorien, alphabetisch. "essen" und "Essen" gelten als dieselbe. */
export function categories(expenses) {
  const seen = new Map();
  for (const { category } of expenses) {
    if (category && !seen.has(category.toLowerCase())) seen.set(category.toLowerCase(), category);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'de'));
}

// ---- Dateien im Daten-Repo ----

const isInt = Number.isSafeInteger;
// test() wandelt um: Ohne typeof ginge auch ["2026-12"] als Monat durch.
const isMonth = (v) => typeof v === 'string' && MONTH.test(v);
const isDate = (v) => typeof v === 'string' && DATE.test(v);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const isBudgetPath = (path) => path.startsWith('budgets/');
export const idOf = (path) => path.slice(path.lastIndexOf('/') + 1, -'.json'.length);
export const isDataPath = (path) =>
  /^(budgets|expenses\/\d{4}-\d{2})\/[A-Za-z0-9_-]+\.json$/.test(path);

/** Zeitlich sortierbare, zufällige ID. */
export function newId(now = Date.now()) {
  const rnd = crypto.getRandomValues(new Uint8Array(10));
  return now.toString(36).padStart(9, '0') +
    Array.from(rnd, (b) => (b % 36).toString(36)).join('');
}

/** Dateiinhalt → Objekt mit id und path, oder null, wenn die Datei unbrauchbar ist. */
export function readDoc(path, text) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!isObject(d) || typeof d.name !== 'string') return null;
  if (isBudgetPath(path)) {
    const ok = isMonth(d.start) && isObject(d.targets) &&
      Object.entries(d.targets).every(([m, v]) => isMonth(m) && isInt(v)) &&
      (d.archived == null || isMonth(d.archived));
    if (!ok) return null;
  } else {
    if (typeof d.budget !== 'string' || !isInt(d.amount) || !isDate(d.date)) return null;
    for (const k of ['category', 'comment', 'by']) if (typeof d[k] !== 'string') d[k] = '';
  }
  return { ...d, id: idOf(path), path };
}
