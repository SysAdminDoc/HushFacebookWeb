// Every key the page script keeps in storage needs a row in src/core/storage-values.js, or the
// extension refuses the write while the userscript keeps working (#22, 2026-12-21).

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FACEBOOK_VALUES } from '../src/core/storage-values.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
// The storage layer itself, and the two modules that pass settings and per-account activity keys
// they build at run time (extension/isolated.js adds those keys by their own rules).
const LAYER = new Set(['src/core/storage.js', 'src/core/extension.js', 'src/core/bridge.js']);
const BUILT_KEYS = new Set(['src/core/settings.js', 'src/core/activity.js']);
const CALL = /\bstorage\??\.(?:set|setConfirmed|get|remove|onChange)\??\.?\(\s*(?:'([^']+)'|([A-Za-z_$][\w$]*))/g;

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? files(path) : entry.name.endsWith('.js') ? [path] : [];
});
const code = (path) => readFileSync(path, 'utf8').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

// The string a constant holds, following imports from other modules.
function valueOf(name, path, seen = new Set()) {
  if (seen.has(`${path}#${name}`)) return null;
  seen.add(`${path}#${name}`);
  const text = code(path);
  const own = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*'([^']+)'`).exec(text);
  if (own) return own[1];
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    for (const part of match[1].split(',')) {
      const [imported, local = imported] = part.trim().split(/\s+as\s+/);
      if (local === name) return valueOf(imported, resolve(dirname(path), match[2]), seen);
    }
  }
  return null;
}

test('every key the page script passes to storage has a validator the extension builds its allowlist from', () => {
  const found = new Map(); // key -> first place it's used
  const unresolved = [];
  for (const path of files(SRC)) {
    const where = relative(ROOT, path).replaceAll('\\', '/');
    if (LAYER.has(where)) continue;
    for (const match of code(path).matchAll(CALL)) {
      const [, literal, name] = match;
      if (literal) {
        if (!found.has(literal)) found.set(literal, where);
        continue;
      }
      if (BUILT_KEYS.has(where) && !/^[A-Z][A-Z0-9_]*$/.test(name)) continue;
      const key = valueOf(name, path);
      if (key === null) unresolved.push(`${where}: ${name}`);
      else if (!found.has(key)) found.set(key, where);
    }
  }
  assert.deepEqual(unresolved, [], 'a storage key should be a string constant this test can follow');
  assert.ok(found.size >= 20, `the walk found only ${found.size} keys, so it missed the call sites`);
  const missing = [...found].filter(([key]) => typeof FACEBOOK_VALUES.get(key) !== 'function').map(([key, where]) => `${key} (${where})`);
  assert.deepEqual(missing, [], 'add these keys and their value shapes to src/core/storage-values.js');
});
