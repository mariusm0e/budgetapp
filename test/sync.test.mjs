import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { FakeGitHub } from './fake-github.mjs';
import { GitHub, blobSha } from '../docs/js/github.js';
import { MemoryBackend, Store, serialize } from '../docs/js/store.js';
import { sync } from '../docs/js/sync.js';

const B = 'budgets/b1.json', E1 = 'expenses/2026-12/e1.json', E2 = 'expenses/2026-12/e2.json';
const budget = { name: 'Essen', start: '2026-10', targets: { '2026-10': 50000 }, archived: null };
const expense = (o = {}) => ({ budget: 'b1', amount: 1000, name: 'Migros', date: '2026-12-01', category: '', comment: '', by: 'A', ...o });

async function device(gh, author) {
  const store = await new Store(new MemoryBackend()).open();
  await store.setMeta({ author });
  const github = new GitHub({ repo: 'o/r', token: 'ok', fetch: gh.fetch });
  return {
    store, github,
    sync: () => sync(store, github, { delay: 0 }),
    get: (path) => { const e = store.entries.get(path); return e?.local ? JSON.parse(e.local) : null; },
  };
}
async function pair() {
  const gh = new FakeGitHub();
  const a = await device(gh, 'A'), b = await device(gh, 'B');
  await a.store.save(B, budget);
  await a.store.save(E1, expense());
  await a.sync(); await b.sync();
  return { gh, a, b };
}
const clean = (...ds) => { for (const d of ds) { const s = d.store.snapshot(); assert.equal(s.pending, 0); assert.equal(s.conflicts.length, 0); } };

test('Blob-SHA entspricht git', async () => {
  const text = 'Zürich ’\n';
  assert.equal(await blobSha(text), execFileSync('git', ['hash-object', '--stdin'], { input: text }).toString().trim());
});

test('gleichzeitig neue Ausgaben: kein Konflikt', async () => {
  const { gh, a, b } = await pair();
  await a.store.save(E2, expense({ name: 'Coop' }));
  await b.store.save('expenses/2026-12/e3.json', expense({ name: 'Café Zürich' }));
  await a.sync(); await b.sync(); await a.sync();
  clean(a, b);
  assert.equal(a.store.snapshot().expenses.length, 3);
  assert.deepEqual(a.store.snapshot().expenses.map((e) => e.name), b.store.snapshot().expenses.map((e) => e.name));
  assert.equal(gh.tip.message, 'B: Café Zürich 10.00');
});

test('jemand ist während des Sendens schneller: Wiederholung', async () => {
  const { gh, a, b } = await pair();
  await a.store.save(E2, expense());
  await b.store.save('expenses/2026-12/e3.json', expense());
  gh.beforeCommit = () => b.sync();
  await a.sync(); await b.sync();
  clean(a, b);
  assert.equal(b.store.snapshot().expenses.length, 3);
});

test('verschiedene Felder derselben Ausgabe werden zusammengeführt', async () => {
  const { a, b } = await pair();
  await a.store.save(E1, { amount: 2000 });
  await b.store.save(E1, { comment: 'Znacht' });
  await a.sync(); await b.sync(); await a.sync();
  clean(a, b);
  assert.deepEqual(a.get(E1), expense({ amount: 2000, comment: 'Znacht' }));
  assert.deepEqual(b.get(E1), a.get(E1));
});

test('Ziele verschiedener Monate werden zusammengeführt', async () => {
  const { a, b } = await pair();
  await a.store.save(B, { targets: { '2026-11': 1 } });
  await b.store.save(B, { targets: { '2026-12': 2 } });
  await a.sync(); await b.sync(); await a.sync();
  clean(a, b);
  assert.deepEqual(a.get(B).targets, { '2026-10': 50000, '2026-11': 1, '2026-12': 2 });
});

for (const first of ['bearbeiten', 'löschen']) {
  test(`Bearbeiten gewinnt gegen Löschen (zuerst: ${first})`, async () => {
    const { a, b } = await pair();
    await a.store.save(E1, { amount: 2000 });
    await b.store.remove(E1);
    const [x, y] = first === 'bearbeiten' ? [a, b] : [b, a];
    await x.sync(); await y.sync(); await x.sync();
    clean(a, b);
    assert.equal(a.get(E1).amount, 2000);
    assert.equal(b.get(E1).amount, 2000);
  });
}

test('Löschen kommt an; beide löschen ist kein Konflikt', async () => {
  const { gh, a, b } = await pair();
  await a.store.remove(E1);
  await b.store.remove(E1);
  await a.sync(); await b.sync();
  clean(a, b);
  assert.ok(!gh.tip.files.has(E1));
  assert.equal(b.store.entries.has(E1), false);
});

for (const side of ['mine', 'theirs']) {
  test(`echter Konflikt, gelöst mit "${side}"`, async () => {
    const { a, b } = await pair();
    await a.store.save(E1, { amount: 2000, comment: 'von A' });
    await b.store.save(E1, { amount: 3000 });
    await b.store.save(E2, expense({ name: 'Coop' }));
    await a.sync(); await b.sync(); await a.sync();
    // nur der eine Eintrag bleibt hängen, der Rest ist abgeglichen
    assert.equal(b.store.snapshot().conflicts.length, 1);
    assert.equal(b.store.snapshot().pending, 0);
    assert.ok(a.get(E2));
    assert.equal(a.get(E1).amount, 2000);
    const c = b.store.conflict(b.store.entries.get(E1));
    assert.deepEqual(c.conflicts, [{ field: ['amount'], mine: 3000, theirs: 2000 }]);

    await b.store.resolve(E1, side);
    await b.sync(); await a.sync();
    clean(a, b);
    const want = expense({ amount: side === 'mine' ? 3000 : 2000, comment: 'von A' });
    assert.deepEqual(a.get(E1), want);
    assert.deepEqual(b.get(E1), want);
  });
}

test('Konflikt löst sich, wenn man denselben Wert einträgt', async () => {
  const { a, b } = await pair();
  await a.store.save(E1, { amount: 2000 });
  await b.store.save(E1, { amount: 3000 });
  await a.sync(); await b.sync();
  await b.store.save(E1, { amount: 2000 });
  clean(b);
});

test('Antwort des Pushs verloren, danach weiter bearbeitet: kein Duplikat, kein Konflikt', async () => {
  const { gh, a, b } = await pair();
  await a.store.save(E2, expense());
  gh.loseNextCommitResponse = true;
  await assert.rejects(a.sync(), { kind: 'offline' });
  await a.store.save(E2, { amount: 4000 });
  await b.sync();
  await b.store.save(E2, { comment: 'gesehen' });
  await b.sync(); await a.sync(); await b.sync();
  clean(a, b);
  assert.deepEqual(b.get(E2), expense({ amount: 4000, comment: 'gesehen' }));
  assert.equal(b.store.snapshot().expenses.length, 2);
});

test('Antwort verloren, danach gelöscht: Ausgabe verschwindet überall', async () => {
  const { gh, a, b } = await pair();
  await a.store.save(E2, expense());
  gh.loseNextCommitResponse = true;
  await assert.rejects(a.sync(), { kind: 'offline' });
  await a.store.remove(E2);
  await a.sync(); await b.sync();
  clean(a, b);
  assert.ok(!gh.tip.files.has(E2));
});

test('Änderung während des Sendens geht nicht verloren', async () => {
  const { gh, a, b } = await pair();
  await a.store.save(E2, expense());
  gh.beforeCommit = () => a.store.save(E2, { amount: 7700 });
  await a.sync(); await b.sync();
  clean(a, b);
  assert.equal(b.get(E2).amount, 7700);
});

test('offline und abgelaufener Token: Eingaben bleiben erhalten', async () => {
  const { gh, a, b } = await pair();
  gh.offline = true;
  await a.store.save(E2, expense());
  await assert.rejects(a.sync(), { kind: 'offline' });
  gh.offline = false;
  gh.token = 'neu';
  await assert.rejects(a.sync(), { kind: 'auth' });
  assert.equal(a.store.snapshot().pending, 1);
  a.github.token = b.github.token = 'neu';
  await a.sync(); await b.sync();
  clean(a, b);
  assert.ok(b.get(E2));
});

test('ohne Neuigkeiten nur eine Anfrage; Zurücksetzen auf den alten Wert ist keine Änderung', async () => {
  const { gh, a } = await pair();
  await a.store.save(E1, { amount: 1 });
  await a.store.save(E1, { amount: 1000 });
  gh.requests = 0;
  await a.sync();
  assert.equal(gh.requests, 1);
});

test('über 200 offline erfasste Ausgaben', async () => {
  const { a, b } = await pair();
  for (let i = 0; i < 230; i++) await a.store.save(`expenses/2026-12/x${i}.json`, expense({ amount: i + 1 }));
  await a.sync(); await b.sync();
  clean(a, b);
  assert.equal(b.store.snapshot().expenses.length, 231);
});

test('kaputte Datei im Repo stört den Rest nicht', async () => {
  const { gh, a } = await pair();
  gh.put(E2, '{kaputt');
  gh.put(E1, serialize(expense({ amount: 5 })));
  await a.sync();
  const s = a.store.snapshot();
  assert.equal(s.broken, 1);
  assert.equal(s.expenses[0].amount, 5);
});

for (const key of ['__proto__', 'constructor']) {
  test(`Feld "${key}" im Repo verändert keine globalen Objekte und bleibt erhalten`, async (t) => {
    t.after(() => { delete Object.prototype.remote; delete Object.remote; });
    const { gh, a, b } = await pair();
    const text = JSON.stringify(expense({ amount: 5 })).replace(/}$/, `,"${key}":{"remote":"x"}}`);
    gh.put(E1, text);
    await a.sync();
    assert.equal({}.remote, undefined);
    assert.equal(Object.remote, undefined);
    clean(a);
    assert.equal(gh.tip.files.get(E1), text);

    await a.store.save(E2, expense());
    await a.store.save(E1, { comment: 'neu' });
    await a.sync(); await b.sync();
    clean(a, b);
    assert.ok(b.get(E2));
    assert.equal(b.get(E1).comment, 'neu');
    assert.deepEqual(Object.getOwnPropertyDescriptor(b.get(E1), key).value, { remote: 'x' });
  });
}

test('öffentliches Repo: nichts wird gesendet, die Eingaben bleiben', async () => {
  const { gh, a, b } = await pair();
  gh.private = false;
  await a.store.save(E2, expense());
  const commits = gh.commits.length;
  await assert.rejects(a.sync(), { kind: 'public' });
  assert.equal(gh.commits.length, commits);
  assert.equal(a.store.snapshot().pending, 1);
  gh.private = true;
  await a.sync(); await b.sync();
  clean(a, b);
  assert.ok(b.get(E2));
});

test('Repo-Wechsel: nichts aus dem alten Repo landet im neuen', async () => {
  const { a } = await pair();
  await a.store.setMeta({ repo: 'o/r', token: 'ok' });
  await a.store.save(E1, { comment: 'offen' });
  await a.store.save(E2, expense({ name: 'offen' }));
  const other = new FakeGitHub();
  other.put('budgets/b2.json', serialize({ ...budget, name: 'Neu' }));
  const commits = other.commits.length;

  assert.ok(a.store.isForeign('o/neu'));
  await a.store.reset({ author: 'A', repo: 'o/neu', token: 'ok' });
  await sync(a.store, new GitHub({ repo: 'o/neu', token: 'ok', fetch: other.fetch }), { delay: 0 });
  clean(a);
  assert.equal(other.commits.length, commits);
  assert.deepEqual([...a.store.entries.keys()], ['budgets/b2.json']);
  assert.equal(a.store.source, 'o/neu');
});

test('Herkunft der Daten', async () => {
  const { a } = await pair();
  await a.store.setMeta({ repo: 'o/r' });
  assert.equal(a.store.isForeign('O/R'), false);
  assert.equal(a.store.isForeign(''), false);
  // Repo zwischendurch leer gespeichert: Die Herkunft bleibt bekannt.
  await a.store.setMeta({ repo: '', source: a.store.source });
  assert.equal(a.store.isForeign('o/neu'), true);
  assert.equal(a.store.isForeign('o/r'), false);
  // Vor dem ersten Abgleich gehört alles noch niemandem und darf ins erste Repo.
  const fresh = await device(new FakeGitHub(), 'C');
  await fresh.store.setMeta({ repo: 'o/tippfehler' });
  assert.equal(fresh.store.isForeign('o/r'), false);
});

test('Zurücksetzen löscht Daten, Token und Name auch im Speicher', async () => {
  const { a } = await pair();
  await a.store.setMeta({ repo: 'o/r', token: 'ok' });
  await a.store.reset();
  assert.deepEqual(a.store.meta, {});
  assert.equal(a.store.entries.size, 0);
  const reopened = await new Store(a.store.backend).open();
  assert.deepEqual(reopened.meta, {});
  assert.equal(reopened.entries.size, 0);
});
