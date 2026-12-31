// Lokaler Speicher. Jede Datei des Daten-Repos ist ein Eintrag:
//   local   aktueller Inhalt auf diesem Gerät (null = gelöscht)
//   base    Inhalt beim letzten Abgleich (null = im Repo noch nicht vorhanden)
//   seenSha Blob-SHA, die zuletzt im Repo gesehen wurde
//   remote  nur bei Konflikt: der andere Inhalt aus dem Repo
//   sent    Inhalt eines Pushs, dessen Antwort noch aussteht
import { applyPatch, merge3, sameDoc } from './merge.js';
import { isBudgetPath, readDoc } from './model.js';

export const serialize = (doc) => (doc === null ? null : JSON.stringify(doc, null, 2) + '\n');

const parse = (text) => {
  if (text === null || text === undefined) return null;
  try {
    const d = JSON.parse(text);
    return d !== null && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch { return {}; }
};

export const isDirty = (e) => e.local !== e.base;
export const hasConflict = (e) => e.remote !== undefined;

/** Neuen Stand aus dem Repo in einen Eintrag einarbeiten. Liefert undefined, wenn nichts übrig bleibt. */
export function reconcile(entry, path, remote, sha) {
  const e = entry ? { ...entry } : { path, local: null, base: null };
  // Unser letzter Push ist angekommen, nur die Antwort ging verloren. IDs sind zufällig:
  // Existiert eine neue Datei im Repo, kann sie nur von uns stammen.
  if (e.sent !== undefined && (remote === e.sent || (e.base === null && remote !== null))) e.base = e.sent;

  const theirs = parse(remote);
  const m = merge3(parse(e.base), parse(e.local), theirs);
  e.seenSha = sha;
  delete e.sent;
  if (m.conflicts.length) {
    e.remote = remote;
    return e;
  }
  delete e.remote;
  e.base = remote;
  e.local = sameDoc(m.mine, theirs) ? remote : serialize(m.mine);
  return e.local === null && e.base === null ? undefined : e;
}

export class Store {
  entries = new Map();
  #docs = new Map();
  #listeners = new Set();
  #channel = null;

  constructor(backend) { this.backend = backend; }

  async open({ channel } = {}) {
    this.meta = await this.backend.allMeta();
    for (const e of await this.backend.allEntries()) this.entries.set(e.path, e);
    if (channel) {
      // Mehrere offene Tabs auf demselben Stand halten.
      this.#channel = channel;
      channel.onmessage = async () => {
        this.meta = await this.backend.allMeta();
        this.entries = new Map((await this.backend.allEntries()).map((e) => [e.path, e]));
        this.#emit();
      };
    }
    return this;
  }

  onChange(fn) { this.#listeners.add(fn); }
  #emit() { for (const fn of this.#listeners) fn(); }

  async setMeta(patch) {
    await this.backend.setMeta(patch);
    Object.assign(this.meta, patch);
    this.#channel?.postMessage('');
    this.#emit();
  }

  /** Einträge in einer Transaktion lesen, ändern und schreiben. fn(entry, path) → entry | undefined */
  async update(paths, fn) {
    if (!paths.length) return;
    for (const [path, e] of await this.backend.update(paths, fn)) {
      if (e) this.entries.set(path, e); else this.entries.delete(path);
    }
    this.#channel?.postMessage('');
    this.#emit();
  }

  /** Nur geänderte Felder speichern, damit gleichzeitige Änderungen anderer erhalten bleiben. */
  save(path, patch, original = {}) {
    return this.update([path], (entry) => {
      const e = entry ? { ...entry } : { path, local: null, base: null };
      const next = applyPatch(parse(e.local) ?? original, patch);
      e.local = sameDoc(next, parse(e.base)) ? e.base : serialize(next);
      return hasConflict(e) ? reconcile(e, path, e.remote, e.seenSha) : e;
    });
  }

  remove(path) {
    return this.update([path], (entry) => {
      if (!entry || (entry.base === null && entry.sent === undefined)) return undefined;
      const e = { ...entry, local: null };
      return hasConflict(e) ? reconcile(e, path, e.remote, e.seenSha) : e;
    });
  }

  conflict(entry) {
    return merge3(parse(entry.base), parse(entry.local), parse(entry.remote));
  }

  resolve(path, side) {
    return this.update([path], (entry) => {
      if (!entry || !hasConflict(entry)) return entry;
      const theirs = parse(entry.remote);
      const chosen = this.conflict(entry)[side];
      const e = { ...entry, base: entry.remote, local: sameDoc(chosen, theirs) ? entry.remote : serialize(chosen) };
      delete e.remote;
      return e;
    });
  }

  #doc(path, text) {
    const c = this.#docs.get(path);
    if (c?.text === text) return c.doc;
    const doc = readDoc(path, text);
    this.#docs.set(path, { text, doc });
    return doc;
  }

  snapshot() {
    const budgets = [], expenses = [], conflicts = [];
    let pending = 0, broken = 0;
    for (const e of this.entries.values()) {
      if (hasConflict(e)) conflicts.push(e);
      else if (isDirty(e)) pending++;
      if (e.local === null) continue;
      const doc = this.#doc(e.path, e.local);
      if (!doc) broken++;
      else (isBudgetPath(e.path) ? budgets : expenses).push(doc);
    }
    budgets.sort((a, b) => a.name.localeCompare(b.name, 'de') || (a.id < b.id ? -1 : 1));
    expenses.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.id < b.id ? 1 : -1));
    const ids = new Set(budgets.map((b) => b.id));
    broken += expenses.filter((e) => !ids.has(e.budget)).length;
    return { budgets, expenses, conflicts, pending, broken };
  }
}

// ---- Speicherorte ----

export class MemoryBackend {
  #entries = new Map();
  #meta = {};
  async allEntries() { return structuredClone([...this.#entries.values()]); }
  async allMeta() { return structuredClone(this.#meta); }
  async setMeta(patch) { Object.assign(this.#meta, structuredClone(patch)); }
  async update(paths, fn) {
    return paths.map((p) => {
      const e = fn(structuredClone(this.#entries.get(p)), p);
      if (e) this.#entries.set(p, structuredClone(e)); else this.#entries.delete(p);
      return [p, e];
    });
  }
}

export class IdbBackend {
  static open(name = 'budgetapp') {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('entries', { keyPath: 'path' });
        req.result.createObjectStore('meta');
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const b = new IdbBackend();
        b.db = req.result;
        resolve(b);
      };
    });
  }

  #tx(store, mode, run) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, mode);
      const result = run(tx.objectStore(store), tx);
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  async allEntries() {
    return (await this.#tx('entries', 'readonly', (s) => s.getAll())).result;
  }

  async allMeta() {
    const r = await this.#tx('meta', 'readonly', (s) => ({ k: s.getAllKeys(), v: s.getAll() }));
    return Object.fromEntries(r.k.result.map((k, i) => [k, r.v.result[i]]));
  }

  setMeta(patch) {
    return this.#tx('meta', 'readwrite', (s) => {
      for (const [k, v] of Object.entries(patch)) s.put(v, k);
    });
  }

  update(paths, fn) {
    return this.#tx('entries', 'readwrite', (s, tx) => {
      const out = [];
      for (const p of paths) {
        const get = s.get(p);
        get.onsuccess = () => {
          try {
            const e = fn(get.result, p);
            if (e) s.put(e); else s.delete(p);
            out.push([p, e]);
          } catch (err) { tx.abort(); throw err; }
        };
      }
      return out;
    });
  }
}
