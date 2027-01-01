import {
  addMonths, categories, expensesOf, formatAmount, formatChf, formatDate, formatMonth, formatSigned,
  idOf, isBudgetPath, konto, monthOf, newId, parseAmount, suggestNames, sum, today,
} from './model.js';
import { IdbBackend, Store } from './store.js';
import { GitHub } from './github.js';
import { sync } from './sync.js';

const app = document.getElementById('app');
let store;
let status = { state: 'idle', message: '' };

// ---- DOM-Helfer: Inhalte werden nur als Text eingefügt, nie als HTML ----

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const link = (href, props, ...children) =>
  h('a', { href, ...props, onclick: (e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); go(href); } } }, ...children);

// ---- Navigation ----

let depth = 0;

function go(hash) {
  history.pushState(null, '', hash);
  depth++;
  render();
}
function back() {
  if (depth > 0) history.back();
  else { history.replaceState(null, '', '#/'); render(); }
}
addEventListener('popstate', () => { depth = Math.max(0, depth - 1); render(); });

const routes = {
  '': overview, neu: newExpense, ausgabe: editExpense, budget: budgetPage, 'budget-neu': newBudget,
  'budget-bearbeiten': editBudget, konflikte: conflictsPage, einstellungen: settingsPage,
};
// Formulare werden bei einem Abgleich im Hintergrund nicht neu gezeichnet.
const live = new Set([overview, budgetPage, conflictsPage]);
let page = overview;

function parseHash() {
  try {
    return location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  } catch { return ['']; } // unvollständiger Link, z. B. "#/%"
}

function build() {
  const [name, ...args] = parseHash();
  page = !store.meta.author ? settingsPage : Object.hasOwn(routes, name) ? routes[name] : overview;
  const next = document.createElement('div');
  try {
    next.append(...[page(store.snapshot(), ...args)].flat().filter(Boolean));
  } catch (err) {
    // Ein Anzeigefehler darf den Abgleich nicht verhindern: Vielleicht bringt gerade der die Korrektur.
    console.error(err);
    next.replaceChildren(...errorPage());
  }
  return next;
}

const errorPage = () => [
  h('header', {}, h('h1', {}, 'Budget')),
  h('main', {},
    h('p', { class: 'banner' }, 'Diese Seite konnte nicht angezeigt werden. Deine Eingaben sind auf diesem Gerät gespeichert.'),
    link('#/', { class: 'quiet' }, 'Zur Übersicht'),
    link('#/einstellungen', { class: 'quiet' }, 'Einstellungen')),
];

function render() {
  app.replaceChildren(...build().childNodes);
  scrollTo(0, 0);
  app.querySelector('[autofocus]')?.focus();
}

/** Nach einem Abgleich: nur neu zeichnen, wenn sich etwas geändert hat, sonst gehen Tipper verloren. */
function refresh() {
  app.querySelector('.status')?.replaceWith(statusLine(store.snapshot()));
  if (!live.has(page)) return;
  const next = build();
  if (next.innerHTML === app.innerHTML) return;
  const y = scrollY;
  const focused = document.activeElement?.id;
  app.replaceChildren(...next.childNodes);
  scrollTo(0, y);
  if (focused) document.getElementById(focused)?.focus();
}

// ---- Abgleich ----

let running = null, again = false;
let verified = null; // Repo, das seit dem Start als privat bestätigt wurde

/** Abgleich, Repo-Wechsel und Löschen laufen nie gleichzeitig, auch nicht in mehreren Tabs. */
const exclusive = (fn) => navigator.locks.request('budget-sync', fn);

const configured = () => Boolean(store.meta.repo && store.meta.token);

async function runSync() {
  if (!configured()) return;
  if (running) { again = true; return running; }
  setStatus('busy');
  running = (async () => {
    do {
      again = false;
      try {
        await exclusive(async () => {
          await store.loadIfStale();
          if (!configured()) return;
          const { repo, token } = store.meta;
          const github = new GitHub({ repo, token });
          if (verified !== repo) {
            await github.assertPrivate();
            verified = repo;
          }
          await sync(store, github);
        });
        setStatus('ok');
      } catch (err) {
        if (!err.kind) console.error(err);
        setStatus(err.kind === 'offline' ? 'offline' : 'error', err.kind ? err.message : 'Abgleich fehlgeschlagen');
      }
    } while (again);
  })();
  try { await running; } finally { running = null; }
}

function setStatus(state, message = '') {
  status = { state, message, at: state === 'ok' ? new Date() : status.at };
  refresh();
}

function statusLine({ pending }) {
  const open = pending ? `${pending} noch nicht synchronisiert` : '';
  let text;
  if (!configured()) text = 'Nur auf diesem Gerät. Abgleich einrichten';
  else if (status.state === 'busy' || status.state === 'idle') text = 'Wird synchronisiert …';
  else if (status.state === 'offline') text = ['Offline', open].filter(Boolean).join(' · ');
  else if (status.state === 'error') text = [status.message, open].filter(Boolean).join(' · ');
  else text = open || `Synchronisiert ${status.at.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })}`;
  return h('button', {
    id: 'status', type: 'button', class: `status ${configured() ? status.state : ''}`,
    title: configured() ? 'Jetzt synchronisieren' : undefined,
    onclick: () => (configured() && !['Token', 'Repo'].some((w) => status.message.includes(w)) ? runSync() : go('#/einstellungen')),
  }, text);
}

/** Speichern, zurück zur vorherigen Seite, dann im Hintergrund abgleichen. */
async function commit(action) {
  try {
    await action();
  } catch (err) {
    console.error(err);
    alert('Konnte auf diesem Gerät nicht gespeichert werden. Bitte nochmals versuchen.');
    return;
  }
  back();
  runSync();
}

// ---- Bausteine ----

const header = (title, ...right) =>
  h('header', {}, h('button', { type: 'button', class: 'icon', 'aria-label': 'Zurück', onclick: back }, '‹'),
    h('h1', {}, title), ...right);

const field = (label, input, hint) =>
  h('label', { class: 'field' }, h('span', {}, label), input, hint && h('small', {}, hint));

const tone = (n) => (n < 0 ? 'neg' : n > 0 ? 'pos' : '');

function meter(spent, target) {
  const over = spent > target;
  const fill = h('div', {});
  fill.style.width = `${target > 0 ? Math.min(100, (spent / target) * 100) : over ? 100 : 0}%`;
  return h('div', { class: `meter${over ? ' over' : ''}`, 'aria-hidden': 'true' }, fill);
}

const remaining = (diff) =>
  h('strong', { class: `remaining ${diff < 0 ? 'neg' : ''}` }, formatChf(Math.abs(diff)),
    h('span', {}, diff < 0 ? ' überzogen' : ' übrig'));

function onSubmit(fn) {
  let busy = false;
  return async (e) => {
    e.preventDefault();
    if (busy) return; // Doppeltippen soll keine zweite Ausgabe anlegen
    busy = true;
    try { await fn(); } finally { busy = false; }
  };
}

/** Meldung direkt am Feld; verschwindet beim Weitertippen. */
function invalid(input, message) {
  input.setCustomValidity(message);
  input.addEventListener('input', () => input.setCustomValidity(''), { once: true });
  input.reportValidity();
}

// ---- Übersicht ----

const isOpen = (b) => !b.archived;

function overview(s) {
  const month = monthOf(today());
  const budgets = s.budgets.filter(isOpen);
  return [
    h('header', {}, h('h1', {}, formatMonth(month)),
      link('#/einstellungen', { class: 'icon', 'aria-label': 'Einstellungen' }, '⚙︎')),
    statusLine(s),
    s.conflicts.length > 0 && link('#/konflikte', { class: 'banner' },
      s.conflicts.length === 1 ? '1 Konflikt: Version wählen' : `${s.conflicts.length} Konflikte: Versionen wählen`),
    s.broken > 0 && h('p', { class: 'banner' },
      `${s.broken} ${s.broken === 1 ? 'Datei im Daten-Repo ist' : 'Dateien im Daten-Repo sind'} unlesbar oder ohne Budget und ${s.broken === 1 ? 'wird' : 'werden'} nicht mitgezählt.`),
    h('main', { class: 'cards' },
      budgets.map((b) => {
        const k = konto(b, s.expenses, month);
        return h('article', { class: 'card' },
          link(`#/budget/${b.id}`, { class: 'card-main' },
            h('h2', {}, b.name),
            remaining(k.current.diff),
            meter(k.current.spent, k.current.target),
            h('p', { class: 'muted' }, `${formatAmount(k.current.spent)} von ${formatChf(k.current.target)} ausgegeben`),
            h('p', { class: 'konto' }, 'Konto ', h('b', { class: tone(k.balance) }, formatSigned(k.balance)))),
          link(`#/neu/${b.id}`, { class: 'add', 'aria-label': `Ausgabe für ${b.name}` }, '+'));
      }),
      !budgets.length && h('p', { class: 'empty' }, 'Noch kein Budget. Lege das erste an, zum Beispiel «Essen» mit CHF 600 pro Monat.'),
      link('#/budget-neu', { class: budgets.length ? 'quiet' : 'primary' }, 'Neues Budget')),
    budgets.length > 0 && h('footer', {}, link('#/neu', { class: 'primary' }, '+ Ausgabe')),
  ];
}

// ---- Ausgabe ----

function newExpense(s, budgetId) {
  const open = s.budgets.filter(isOpen);
  if (!open.length) return newBudget(s);
  const last = localStorage.getItem('lastBudget');
  const budget = open.find((b) => b.id === budgetId) ?? open.find((b) => b.id === last) ?? open[0];
  return expenseForm(s, null, { budget: budget.id, amount: null, name: '', date: today(), category: '', comment: '' }, open);
}

function editExpense(s, id) {
  const e = s.expenses.find((x) => x.id === id);
  if (!e) return overviewFallback(s);
  return expenseForm(s, e, e, s.budgets.filter((b) => isOpen(b) || b.id === e.budget));
}

function overviewFallback(s) {
  page = overview;
  history.replaceState(null, '', '#/');
  return overview(s);
}

function expenseForm(s, existing, values, budgets) {
  let budgetId = values.budget;
  const amount = h('input', {
    id: 'amount', class: 'amount', inputmode: 'decimal', enterkeyhint: 'next', autocomplete: 'off', placeholder: '0.00',
    required: true, autofocus: !existing, value: values.amount === null ? '' : formatAmount(values.amount),
  });
  const name = h('input', {
    id: 'name', enterkeyhint: 'done', autocomplete: 'off', maxlength: 100, required: true, value: values.name, oninput: () => showNames(),
  });
  // Kategorien stammen aus den vorhandenen Ausgaben; eine neue steht nach dem Speichern überall zur Auswahl.
  const NEW = '\n'; // kann kein Kategoriename sein
  const allCategories = categories(s.expenses);
  const known = (c) => allCategories.find((x) => x.toLowerCase() === c.toLowerCase()) ?? c;
  const category = h('select', { id: 'category', onchange: () => showNewCategory(true) },
    h('option', { value: '' }, 'Keine'),
    allCategories.map((c) => h('option', { value: c }, c)),
    h('option', { value: NEW }, '+ Neue Kategorie …'));
  category.value = known(values.category);
  const newCategory = h('input', { id: 'new-category', autocomplete: 'off', maxlength: 50 });
  const newCategoryField = field('Neue Kategorie', newCategory);
  const showNewCategory = (focus) => {
    newCategoryField.hidden = category.value !== NEW;
    if (focus && category.value === NEW) newCategory.focus();
  };
  showNewCategory(false);
  const comment = h('input', { id: 'comment', autocomplete: 'off', maxlength: 500, value: values.comment });
  const date = h('input', { id: 'date', type: 'date', required: true, value: values.date });

  const names = h('div', { class: 'chips' });
  const showNames = () => names.replaceChildren(...suggestNames(s.expenses, budgetId, name.value, 5).map((n) =>
    h('button', {
      type: 'button', class: 'chip', onclick: () => {
        name.value = n.name;
        name.setCustomValidity('');
        if (!category.value) category.value = known(n.category);
        showNames();
      },
    }, n.name)));

  showNames();

  const submit = onSubmit(async () => {
    const rappen = parseAmount(amount.value);
    if (!rappen) return invalid(amount, 'Bitte einen Betrag eingeben, zum Beispiel 12.50');
    if (!name.value.trim()) return invalid(name, 'Bitte einen Namen eingeben');
    const budget = budgets.find((b) => b.id === budgetId);
    if (!date.value) return invalid(date, 'Bitte ein Datum wählen');
    if (monthOf(date.value) < budget.start) {
      return invalid(date, `«${budget.name}» beginnt erst im ${formatMonth(budget.start)}`);
    }
    if (budget.archived && monthOf(date.value) > budget.archived) {
      return invalid(date, `«${budget.name}» ist seit ${formatMonth(budget.archived)} archiviert`);
    }
    if (category.value === NEW && !newCategory.value.trim()) {
      return invalid(newCategory, 'Bitte einen Namen für die Kategorie eingeben');
    }
    const chosen = category.value === NEW ? known(newCategory.value.trim()) : category.value;
    const next = {
      budget: budgetId, amount: rappen, name: name.value.trim(), date: date.value,
      category: chosen === known(values.category) ? values.category : chosen,
      comment: comment.value.trim(),
    };
    localStorage.setItem('lastBudget', budgetId);
    if (!existing) {
      const path = `expenses/${monthOf(today())}/${newId()}.json`;
      return commit(() => store.save(path, { ...next, by: store.meta.author }));
    }
    // Nur was hier wirklich geändert wurde, sonst überschreibt man Änderungen der anderen.
    const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== values[k]));
    const { id, path, ...original } = existing;
    return commit(() => store.save(path, patch, original));
  });

  return [
    header(existing ? 'Ausgabe bearbeiten' : 'Neue Ausgabe'),
    h('form', { novalidate: true, onsubmit: submit },
      budgets.length > 1 && h('fieldset', { class: 'chips' }, h('legend', {}, 'Budget'),
        budgets.map((b) => h('label', { class: 'chip choice' },
          h('input', {
            type: 'radio', name: 'budget', value: b.id, checked: b.id === budgetId,
            onchange: () => { budgetId = b.id; showNames(); },
          }), b.name))),
      h('label', { class: 'amount-row' }, h('span', {}, 'CHF'), amount),
      field('Name', name), names,
      field('Kategorie (optional)', category), newCategoryField,
      field('Kommentar (optional)', comment),
      field('Datum', date),
      existing?.by && h('p', { class: 'muted' }, `Erfasst von ${existing.by}`),
      existing && h('button', {
        type: 'button', class: 'danger', onclick: () => {
          if (confirm(`«${existing.name}» über ${formatChf(existing.amount)} löschen?`)) commit(() => store.remove(existing.path));
        },
      }, 'Ausgabe löschen'),
      h('footer', {}, h('button', { class: 'primary' }, 'Speichern'))),
  ];
}

// ---- Budget ----

function budgetPage(s, id, monthArg) {
  const b = s.budgets.find((x) => x.id === id);
  if (!b) return overviewFallback(s);
  const now = monthOf(today());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(monthArg ?? '') ? monthArg : now;
  const k = konto(b, s.expenses, now);
  const list = expensesOf(s.expenses, id, month);
  const { target, spent, diff } = konto(b, s.expenses, month).current;
  const step = (n) => () => { history.replaceState(null, '', `#/budget/${id}/${addMonths(month, n)}`); render(); };

  let lastDate = null;
  const items = list.flatMap((e) => {
    const day = e.date !== lastDate && h('h3', {}, formatDate(e.date));
    lastDate = e.date;
    return [day, link(`#/ausgabe/${e.id}`, { class: 'item' },
      h('span', {}, h('b', {}, e.name),
        h('small', {}, [e.category, e.comment, e.by].filter(Boolean).join(' · '))),
      h('span', { class: 'num' }, formatAmount(e.amount)))];
  });

  return [
    header(b.name, link(`#/budget-bearbeiten/${id}`, { class: 'text' }, 'Bearbeiten')),
    h('main', {},
      h('nav', { class: 'months' },
        h('button', { id: 'prev', type: 'button', class: 'icon', 'aria-label': 'Vorheriger Monat', disabled: month <= b.start && !(k.rows[0]?.month < month), onclick: step(-1) }, '‹'),
        h('h2', {}, formatMonth(month)),
        h('button', { id: 'next', type: 'button', class: 'icon', 'aria-label': 'Nächster Monat', disabled: month >= now && !s.expenses.some((e) => e.budget === id && monthOf(e.date) > month), onclick: step(1) }, '›')),
      h('section', { class: 'card pad' }, remaining(diff), meter(spent, target),
        h('p', { class: 'muted' }, `${formatAmount(spent)} von ${formatChf(target)} ausgegeben`)),
      h('section', { class: 'list' }, items.length ? items : h('p', { class: 'empty' }, 'Keine Ausgaben in diesem Monat.')),
      h('section', { class: 'card pad' },
        h('h2', {}, 'Konto'),
        h('strong', { class: `remaining ${tone(k.balance)}` }, formatSigned(k.balance)),
        !b.archived && h('p', { class: 'muted' }, `Ende ${formatMonth(now)} voraussichtlich ${formatSigned(k.forecast)}`),
        k.rows.length > 0 && h('div', { class: 'scroll' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Monat', 'Ziel', 'Ausgaben', 'Differenz', 'Konto'].map((t) => h('th', {}, t)))),
          h('tbody', {}, [...k.rows].reverse().map((r) => h('tr', {},
            h('td', {}, `${r.month.slice(5)}.${r.month.slice(0, 4)}`), h('td', {}, formatAmount(r.target)), h('td', {}, formatAmount(r.spent)),
            h('td', { class: tone(r.diff) }, (r.diff > 0 ? '+' : '') + formatAmount(r.diff)),
            h('td', {}, formatAmount(r.balance))))))))),
    isOpen(b) && h('footer', {}, link(`#/neu/${id}`, { class: 'primary' }, '+ Ausgabe')),
  ];
}

function newBudget(s) { return budgetForm(s, null); }

function editBudget(s, id) {
  const b = s.budgets.find((x) => x.id === id);
  return b ? budgetForm(s, b) : overviewFallback(s);
}

function budgetForm(s, b) {
  const now = monthOf(today());
  const current = b && konto(b, [], now).current.target;
  const name = h('input', { id: 'name', autocomplete: 'off', maxlength: 60, required: true, autofocus: !b, value: b?.name ?? '' });
  const target = h('input', {
    id: 'target', inputmode: 'decimal', autocomplete: 'off', placeholder: '600.00', required: true, value: b ? formatAmount(current) : '',
  });

  const submit = onSubmit(async () => {
    if (!name.value.trim()) return invalid(name, 'Bitte einen Namen eingeben');
    const rappen = parseAmount(target.value);
    if (rappen === null) return invalid(target, 'Bitte einen Betrag eingeben, zum Beispiel 600');
    if (!b) {
      return commit(() => store.save(`budgets/${newId()}.json`,
        { name: name.value.trim(), start: now, targets: { [now]: rappen }, archived: null }));
    }
    const patch = {};
    if (name.value.trim() !== b.name) patch.name = name.value.trim();
    if (!b.archived && rappen !== current) patch.targets = { [now]: rappen };
    const { id, path, ...original } = b;
    return commit(() => store.save(path, patch, original));
  });

  const archive = async () => {
    const text = b.archived
      ? `«${b.name}» wiederherstellen? Die Monate seit der Archivierung werden normal mit dem Monatsziel verbucht.`
      : `«${b.name}» archivieren? ${formatMonth(now)} wird noch verbucht, danach ändert sich das Konto nicht mehr.`;
    if (!confirm(text)) return;
    const { id, path, ...original } = b;
    commit(() => store.save(path, { archived: b.archived ? null : now }, original));
  };

  return [
    header(b ? 'Budget bearbeiten' : 'Neues Budget'),
    h('form', { novalidate: true, onsubmit: submit },
      field('Name', name),
      !b?.archived && field('Monatsziel in CHF', target,
        b ? `Gilt ab ${formatMonth(now)}. Frühere Monate bleiben unverändert.` : `Gilt ab ${formatMonth(now)}, für den ganzen Monat.`),
      b && Object.keys(b.targets).length > 1 && h('section', { class: 'card pad' }, h('h2', {}, 'Bisherige Ziele'),
        Object.keys(b.targets).sort().reverse().map((m) => h('p', { class: 'row' }, h('span', {}, `ab ${formatMonth(m)}`), h('span', { class: 'num' }, formatAmount(b.targets[m]))))),
      b && h('button', { type: 'button', class: b.archived ? 'quiet' : 'danger', onclick: archive }, b.archived ? 'Wiederherstellen' : 'Budget archivieren'),
      h('footer', {}, h('button', { class: 'primary' }, 'Speichern'))),
  ];
}

// ---- Konflikte ----

const FIELD_NAMES = {
  amount: 'Betrag', name: 'Name', date: 'Datum', category: 'Kategorie', comment: 'Kommentar',
  budget: 'Budget', by: 'Erfasst von', archived: 'Archiviert', start: 'Beginn',
};

function conflictsPage(s) {
  if (!s.conflicts.length) return overviewFallback(s);
  const show = ([key], v) => {
    if (v === undefined || v === null || v === '') return 'leer';
    if (['date', 'archived', 'start'].includes(key) && typeof v !== 'string') return JSON.stringify(v);
    if (key === 'amount' || key === 'targets') return formatChf(v);
    if (key === 'budget') return s.budgets.find((b) => b.id === v)?.name ?? 'unbekannt';
    if (key === 'date') return formatDate(v);
    if (key === 'archived' || key === 'start') return formatMonth(v);
    return String(v);
  };
  const label = ([key, sub]) => (key === 'targets' ? `Ziel ab ${formatMonth(sub)}` : FIELD_NAMES[key] ?? key);
  return [
    header('Konflikte'),
    h('main', {},
      h('p', { class: 'muted' }, 'Hier wurde dasselbe auf zwei Geräten verschieden geändert. Wähle, was gelten soll.'),
      s.conflicts.map((entry) => {
        const c = store.conflict(entry);
        const pick = (side) => async () => { await store.resolve(entry.path, side); runSync(); };
        return h('section', { class: 'card pad' },
          h('h2', {}, `${isBudgetPath(entry.path) ? 'Budget' : 'Ausgabe'} «${c.theirs.name}»`),
          h('table', { class: 'versions' },
            h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Meine'), h('th', {}, 'Andere'))),
            h('tbody', {}, c.conflicts.map((f) => h('tr', {},
              h('th', {}, label(f.field)), h('td', {}, show(f.field, f.mine)), h('td', {}, show(f.field, f.theirs)))))),
          h('div', { class: 'two' },
            h('button', { type: 'button', class: 'quiet', onclick: pick('mine') }, 'Meine'),
            h('button', { type: 'button', class: 'quiet', onclick: pick('theirs') }, 'Andere')));
      })),
  ];
}

// ---- Einstellungen ----

const SIGN_OUT = 'Abmelden und Daten löschen';

/** Was beim Löschen der Daten auf diesem Gerät verloren geht. */
function lossText() {
  const { pending, conflicts } = store.snapshot();
  const open = pending + conflicts.length;
  if (!open) return 'Im Daten-Repo bleibt alles erhalten.';
  return `ACHTUNG: ${open === 1 ? '1 Änderung ist' : `${open} Änderungen sind`} noch nicht synchronisiert und ${open === 1 ? 'geht' : 'gehen'} endgültig verloren.`;
}

function settingsPage(s) {
  const first = !store.meta.author;
  const owner = /^([^.]+)\.github\.io$/.exec(location.hostname)?.[1];
  const author = h('input', { id: 'author', autocomplete: 'off', maxlength: 40, required: true, autofocus: first, value: store.meta.author ?? '' });
  const repo = h('input', {
    id: 'repo', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'konto/budgetapp-data',
    value: store.meta.repo ?? (owner ? `${owner}/budgetapp-data` : ''),
  });
  const token = h('input', { id: 'token', type: 'password', autocomplete: 'off', placeholder: 'github_pat_…', value: store.meta.token ?? '' });
  const result = h('p', { class: 'banner', role: 'status', hidden: true });

  const submit = onSubmit(async () => {
    if (!author.value.trim()) return invalid(author, 'Bitte deinen Namen eingeben');
    const r = repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
    const t = token.value.trim();
    if (t && !/^[\w.-]+\/[\w.-]+$/.test(r)) return invalid(repo, 'Format: konto/repo');
    if (t && !/^[\x21-\x7e]+$/.test(t)) return invalid(token, 'Der Token enthält ungültige Zeichen');
    const meta = { author: author.value.trim(), repo: r, token: t };
    if (store.isForeign(r)) {
      // Sonst landeten offene Änderungen aus dem alten Repo im neuen.
      if (t) {
        result.hidden = false;
        result.textContent = 'Verbindung wird geprüft …';
        try {
          await new GitHub({ repo: r, token: t }).assertPrivate();
        } catch (err) {
          result.textContent = `${err.message}. Es wurde nichts geändert.`;
          return;
        }
        result.hidden = true;
      }
      if (!confirm(`Zu «${r}» wechseln? Die Daten aus «${store.source}» werden von diesem Gerät entfernt. ${lossText()}`)) return;
      await exclusive(() => store.reset(meta));
    } else {
      await store.setMeta({ ...meta, source: store.source });
    }
    verified = null;
    navigator.storage?.persist?.();
    if (t) {
      result.hidden = false;
      result.textContent = 'Verbindung wird geprüft …';
      await runSync();
      if (status.state !== 'ok') { result.textContent = `${status.message}. Die Angaben sind gespeichert.`; return; }
    }
    back();
  });

  const signOut = async (e) => {
    if (!confirm(`Token, Budgets und Ausgaben von diesem Gerät löschen? ${lossText()}`)) return;
    const button = e.target;
    button.disabled = true;
    button.textContent = 'Wird gelöscht …';
    try {
      await exclusive(() => store.reset());
    } catch (err) {
      console.error(err);
      alert('Konnte nicht gelöscht werden. Bitte nochmals versuchen.');
      button.disabled = false;
      button.textContent = SIGN_OUT;
      return;
    }
    localStorage.removeItem('lastBudget');
    history.replaceState(null, '', '#/');
    location.reload(); // auch im Arbeitsspeicher soll nichts übrig bleiben
  };

  const archived = s.budgets.filter((b) => b.archived);
  return [
    first ? h('header', {}, h('h1', {}, 'Willkommen')) : header('Einstellungen'),
    !first && statusLine(s),
    h('form', { novalidate: true, onsubmit: submit },
      field('Dein Name', author, 'Steht bei den Ausgaben, die du erfasst.'),
      field('Daten-Repo auf GitHub', repo),
      field('Zugriffstoken', token, first ? 'Ohne Token bleibt alles nur auf diesem Gerät. Du kannst ihn später eintragen.' : 'Wird nur auf diesem Gerät gespeichert.'),
      result,
      archived.length > 0 && h('section', { class: 'list' }, h('h3', {}, 'Archivierte Budgets'),
        archived.map((b) => link(`#/budget/${b.id}`, { class: 'item' }, h('b', {}, b.name),
          h('span', { class: 'num' }, formatSigned(konto(b, s.expenses, monthOf(today())).balance))))),
      !first && h('button', { id: 'sign-out', type: 'button', class: 'danger', onclick: signOut }, SIGN_OUT),
      h('footer', {}, h('button', { class: 'primary' }, first ? 'Los gehts' : 'Speichern'))),
  ];
}

// ---- Start ----

async function start() {
  try {
    store = await new Store(await IdbBackend.open()).open({
      channel: new BroadcastChannel('budgetapp'), onReset: () => location.reload(),
    });
  } catch (err) {
    console.error(err);
    app.replaceChildren(h('p', { class: 'empty' }, 'Der Speicher dieses Browsers ist nicht verfügbar. Im privaten Modus funktioniert die App nicht.'));
    return;
  }
  store.onChange(refresh);
  render();
  runSync();

  let swRegistration;
  addEventListener('online', runSync);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refresh(); // der Monat kann inzwischen gewechselt haben
    runSync();
    swRegistration?.update().catch(() => {});
  });
  setInterval(() => { if (!document.hidden) runSync(); }, 60000);
  swRegistration = await navigator.serviceWorker?.register('sw.js').catch((err) => console.error(err));
}

start();
