// Trägt Dateiliste und Inhalts-Hash in docs/sw.js ein. Vor jedem Veröffentlichen ausführen: npm run stamp
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const docs = new URL('../docs/', import.meta.url);

export function stamped() {
  const files = readdirSync(docs, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !f.name.startsWith('.') && f.name !== 'sw.js')
    .map((f) => `${f.parentPath}/${f.name}`.replaceAll('//', '/').slice(fileURLToPath(docs).length))
    .sort();
  const hash = createHash('sha256');
  for (const f of files) hash.update(f + '\0').update(readFileSync(new URL(f, docs)));
  const list = ['./', ...files.filter((f) => f !== 'index.html')];
  const current = readFileSync(new URL('sw.js', docs), 'utf8');
  const next = current
    .replace(/^const VERSION = .*;$/m, `const VERSION = '${hash.digest('hex').slice(0, 12)}';`)
    .replace(/^const FILES = \[[^\]]*\];$/m, `const FILES = [\n${list.map((f) => `  '${f}',\n`).join('')}];`);
  return { current, next };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { current, next } = stamped();
  writeFileSync(new URL('sw.js', docs), next);
  console.log(current === next ? 'sw.js war aktuell' : 'sw.js aktualisiert');
}
