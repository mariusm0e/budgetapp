// Drei-Wege-Zusammenführung einzelner Dateien, Feld für Feld.
// null bedeutet: Datei existiert nicht (gelöscht oder noch nicht angelegt).

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** { targets: { "2026-12": 1 } } → [["targets", "2026-12"], 1]; verschachtelt um eine Ebene. */
function flatten(doc) {
  const out = new Map();
  for (const [k, v] of Object.entries(doc ?? {})) {
    if (isObject(v)) for (const [k2, v2] of Object.entries(v)) out.set(JSON.stringify([k, k2]), v2);
    else out.set(JSON.stringify([k]), v);
  }
  return out;
}

function unflatten(map) {
  // Ohne Prototyp: Schlüssel wie "__proto__" aus dem Repo bleiben gewöhnliche Felder.
  const doc = Object.create(null);
  for (const [key, v] of map) {
    if (v === undefined) continue;
    const [k, k2] = JSON.parse(key);
    if (k2 === undefined) doc[k] = v;
    else (doc[k] ??= Object.create(null))[k2] = v;
  }
  return doc;
}

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function sameDoc(a, b) {
  if (a === null || b === null) return a === b;
  const fa = flatten(a), fb = flatten(b);
  return [...new Set([...fa.keys(), ...fb.keys()])].every((k) => sameValue(fa.get(k), fb.get(k)));
}

/**
 * Ergebnis: { mine, theirs, conflicts }.
 * Ohne Konflikt sind mine und theirs gleich. Mit Konflikt unterscheiden sie sich nur
 * in den strittigen Feldern; alles andere ist in beiden schon zusammengeführt.
 */
export function merge3(base, mine, theirs) {
  const done = (doc) => ({ mine: doc, theirs: doc, conflicts: [] });
  // Bearbeiten gewinnt gegen Löschen, damit nichts verloren geht.
  if (mine === null) return done(sameDoc(theirs, base) ? null : theirs);
  if (theirs === null) return done(sameDoc(mine, base) ? null : mine);

  const b = flatten(base), m = flatten(mine), t = flatten(theirs);
  const outMine = new Map(), outTheirs = new Map(), conflicts = [];
  for (const key of new Set([...t.keys(), ...m.keys()])) {
    const vb = b.get(key), vm = m.get(key), vt = t.get(key);
    if (sameValue(vm, vt) || sameValue(vm, vb)) { outMine.set(key, vt); outTheirs.set(key, vt); }
    else if (sameValue(vt, vb)) { outMine.set(key, vm); outTheirs.set(key, vm); }
    else {
      outMine.set(key, vm); outTheirs.set(key, vt);
      conflicts.push({ field: JSON.parse(key), mine: vm, theirs: vt });
    }
  }
  return { mine: unflatten(outMine), theirs: unflatten(outTheirs), conflicts };
}

/** Änderungen auf ein Dokument anwenden; Objekte wie targets werden ergänzt, nicht ersetzt. */
export function applyPatch(doc, patch) {
  const out = { ...doc };
  for (const [k, v] of Object.entries(patch)) out[k] = isObject(v) ? { ...out[k], ...v } : v;
  return out;
}
