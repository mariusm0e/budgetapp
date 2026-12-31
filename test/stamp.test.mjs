import test from 'node:test';
import assert from 'node:assert/strict';
import { stamped } from '../tools/stamp.mjs';

test('sw.js ist aktuell (sonst: npm run stamp)', () => {
  const { current, next } = stamped();
  assert.ok(current === next, 'docs wurde geändert, bitte "npm run stamp" ausführen');
});
