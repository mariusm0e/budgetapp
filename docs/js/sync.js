// Abgleich: holen, zusammenführen, senden. Bei Überschneidung nochmals von vorn.
import { blobSha } from './github.js';
import { formatAmount, isBudgetPath, isDataPath, readDoc } from './model.js';
import { hasConflict, isDirty, reconcile } from './store.js';

const MAX_FILES = 200;
const MAX_TRIES = 6;

export async function pull(store, github) {
  const head = await github.head();
  if (head === store.meta.head) return head;
  const tree = await github.tree(head);

  const changed = [];
  for (const [path, sha] of tree) {
    if (isDataPath(path) && store.entries.get(path)?.seenSha !== sha) changed.push([path, sha]);
  }
  const texts = await github.blobs([...new Set(changed.map(([, sha]) => sha))]);
  const incoming = new Map(changed.map(([path, sha]) => [path, { text: texts.get(sha), sha }]));
  for (const e of store.entries.values()) {
    if (e.seenSha && !tree.has(e.path)) incoming.set(e.path, { text: null, sha: null });
  }

  await store.update([...incoming.keys()], (entry, path) => {
    const { text, sha } = incoming.get(path);
    return reconcile(entry, path, text, sha);
  });
  await store.setMeta({ head });
  return head;
}

function commitMessage(files, author) {
  const who = author || 'Budget';
  if (files.length > 1) return `${who}: ${files.length} Änderungen`;
  const [{ path, text, before }] = files;
  const doc = readDoc(path, text ?? before);
  const what = !doc ? path : isBudgetPath(path) ? `Budget ${doc.name}` : `${doc.name} ${formatAmount(doc.amount)}`;
  return `${who}: ${what}${text === null ? ' gelöscht' : ''}`;
}

/** Sendet offene Änderungen. Liefert den neuen Commit oder null, wenn es nichts zu senden gab. */
export async function push(store, github, parent) {
  const paths = [...store.entries.values()]
    .filter((e) => isDirty(e) && !hasConflict(e)).slice(0, MAX_FILES).map((e) => e.path);
  if (!paths.length) return null;
  await github.assertPrivate(); // jedes Mal: Das Repo kann inzwischen öffentlich geworden sein
  const files = [];
  // Vor dem Senden merken, was gesendet wird: Geht die Antwort verloren, entstehen keine Duplikate.
  await store.update(paths, (e, path) => {
    if (!e || !isDirty(e) || hasConflict(e)) return e;
    files.push({ path, text: e.local, before: e.base });
    return { ...e, sent: e.local };
  });
  if (!files.length) return null;

  const head = await github.commit({ parent, message: commitMessage(files, store.meta.author), files });
  const done = new Map();
  for (const f of files) done.set(f.path, { text: f.text, sha: f.text === null ? null : await blobSha(f.text) });
  await store.update([...done.keys()], (entry, path) => {
    const { text, sha } = done.get(path);
    const e = { ...entry, base: text, seenSha: sha };
    delete e.sent;
    return e.local === null && e.base === null ? undefined : e;
  });
  await store.setMeta({ head });
  return head;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sync(store, github, { delay = 300 } = {}) {
  for (let tries = 1; ; ) {
    try {
      let head = await pull(store, github);
      // Nach einem Push nicht gleich wieder holen: GitHub kann kurz noch den alten Stand liefern.
      while (head) head = await push(store, github, head);
      return;
    } catch (err) {
      if (err.kind !== 'stale' || ++tries > MAX_TRIES) throw err;
      await wait(delay * tries * Math.random());
    }
  }
}
