import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../docs/js/model.js';

const budget = (o = {}) => ({ id: 'b', name: 'Essen', start: '2026-10', targets: { '2026-10': 50000 }, archived: null, ...o });
const exp = (date, amount, o = {}) => ({ id: date + amount, budget: 'b', name: 'x', category: '', date, amount, ...o });

test('Beträge lesen', () => {
  for (const [s, v] of [['12.50', 1250], ['12,5', 1250], ['12', 1200], ["1'234.05", 123405], ['CHF 7', 700], [' 0.05 ', 5]]) {
    assert.equal(M.parseAmount(s), v, s);
  }
  for (const s of ['', 'abc', '-5', '1,234', '1.2.3', '.5', '12.']) assert.equal(M.parseAmount(s), null, s);
});

test('Beträge anzeigen', () => {
  assert.equal(M.formatChf(123456705), 'CHF 1’234’567.05');
  assert.equal(M.formatChf(-2000), '−CHF 20.00');
  assert.equal(M.formatSigned(8000), '+CHF 80.00');
  assert.equal(M.formatSigned(0), 'CHF 0.00');
  assert.equal(M.formatChf(99900), 'CHF 999.00');
});

test('Monate über den Jahreswechsel', () => {
  assert.equal(M.addMonths('2026-12', 1), '2027-01');
  assert.equal(M.addMonths('2027-01', -1), '2026-12');
  assert.equal(M.addMonths('2026-12', -12), '2025-12');
  assert.equal(M.today(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
});

test('Konto: unter und über Budget, laufender Monat nur als Vorschau', () => {
  const k = M.konto(budget(), [exp('2026-10-05', 40000), exp('2026-11-30', 57000), exp('2026-12-01', 10000)], '2026-12');
  assert.deepEqual(k.rows.map((r) => [r.month, r.diff, r.balance]), [['2026-10', 10000, 10000], ['2026-11', -7000, 3000]]);
  assert.equal(k.balance, 3000);
  assert.equal(k.current.diff, 40000);
  assert.equal(k.forecast, 43000);
});

test('Konto: Zieländerung lässt frühere Monate unverändert', () => {
  const b = budget({ targets: { '2026-10': 50000, '2026-12': 80000 } });
  const k = M.konto(b, [], '2027-02');
  assert.deepEqual(k.rows.map((r) => r.target), [50000, 50000, 80000, 80000]);
});

test('Konto: nachträgliche Ausgabe korrigiert alle folgenden Stände', () => {
  assert.equal(M.konto(budget(), [], '2026-12').balance, 100000);
  assert.equal(M.konto(budget(), [exp('2026-10-01', 2000)], '2026-12').balance, 98000);
});

test('Konto: neues Budget startet bei 0', () => {
  const k = M.konto(budget({ start: '2026-12', targets: { '2026-12': 100 } }), [], '2026-12');
  assert.equal(k.balance, 0);
  assert.deepEqual(k.rows, []);
});

test('Konto: archiviert zählt der Archivierungsmonat als letzter', () => {
  const b = budget({ archived: '2026-11' });
  assert.equal(M.konto(b, [], '2027-06').balance, 100000);
  assert.equal(M.konto(b, [exp('2027-01-03', 500)], '2027-06').balance, 99500);
});

test('Vorschläge: gleiches Budget zuerst, letzte Kategorie', () => {
  const list = [
    exp('2026-12-01', 1, { name: 'Coop', budget: 'z' }), exp('2026-12-02', 1, { name: 'Coop', budget: 'z' }),
    exp('2026-12-01', 1, { name: 'Migros', category: 'alt' }), exp('2026-12-03', 1, { name: 'migros', category: 'neu' }),
  ];
  assert.deepEqual(M.suggestNames(list, 'b').map((s) => [s.name, s.category]), [['migros', 'neu'], ['Coop', '']]);
  assert.deepEqual(M.suggestNames(list, 'b', 'co').map((s) => s.name), ['Coop']);
});

test('Kategorien: alphabetisch, ohne Leere und Doppelte', () => {
  const list = ['Reisen', '', 'Essen', 'essen', 'Äpfel'].map((category, i) => exp('2026-12-01', i, { category }));
  assert.deepEqual(M.categories(list), ['Äpfel', 'Essen', 'Reisen']);
});

test('Unbrauchbare Dateien werden erkannt', () => {
  assert.equal(M.readDoc('expenses/2026-12/a.json', '{kaputt'), null);
  assert.equal(M.readDoc('expenses/2026-12/a.json', '{"name":"x","budget":"b","amount":1.5,"date":"2026-12-01"}'), null);
  assert.equal(M.readDoc('budgets/a.json', '{"name":"x","start":"2026-12"}'), null);
  assert.equal(M.readDoc('budgets/a.json', '{"name":"x","start":"2026-12","targets":{"2026-12":1}}').id, 'a');
  assert.ok(M.isDataPath('expenses/2026-12/ab1.json'));
  assert.ok(!M.isDataPath('README.md'));
});

test('Listen statt Text bei Monaten und Daten sind unbrauchbar', () => {
  const b = { name: 'x', start: '2026-12', targets: { '2026-12': 1 }, archived: null };
  const e = { name: 'x', budget: 'b', amount: 1, date: '2026-12-01' };
  assert.ok(M.readDoc('budgets/a.json', JSON.stringify(b)));
  assert.ok(M.readDoc('expenses/2026-12/a.json', JSON.stringify(e)));
  assert.equal(M.readDoc('budgets/a.json', JSON.stringify({ ...b, start: ['2026-12'] })), null);
  assert.equal(M.readDoc('budgets/a.json', JSON.stringify({ ...b, archived: ['2026-12'] })), null);
  assert.equal(M.readDoc('expenses/2026-12/a.json', JSON.stringify({ ...e, date: ['2026-12-01'] })), null);
});
