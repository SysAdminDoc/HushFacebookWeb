// Build-time translation compaction and userscript size-budget helpers.
// Keeps translations/*.json human-editable on disk while bundling one shared English key table
// and positional per-locale line arrays so the unminified userscript stays well below Greasy
// Fork's 2 MB cap without minification.

import { parse } from 'acorn';

export const USERSCRIPT_MAX_BYTES = 1_850_000;

export function encodePackedLine(value) {
  if (value === undefined) return '\\u';
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('`', '\\`')
    .replaceAll('${', '\\${');
}

export function packCatalogs(template, catalogs) {
  const plainKeys = [];
  const pluralKeys = [];
  for (const [key, value] of Object.entries(template)) {
    if (typeof value === 'string') plainKeys.push(key);
    else pluralKeys.push(key);
  }
  const packed = {};
  for (const [locale, catalog] of Object.entries(catalogs)) {
    const lines = plainKeys.map((key) => {
      if (!Object.hasOwn(catalog, key)) return undefined;
      const value = catalog[key];
      return typeof value === 'string' ? value : undefined;
    });
    const plurals = Object.create(null);
    for (const key of pluralKeys) {
      if (Object.hasOwn(catalog, key) && catalog[key] && typeof catalog[key] === 'object') {
        Object.defineProperty(plurals, key, { value: catalog[key], enumerable: true, writable: true, configurable: true });
      }
    }
    packed[locale] = { lines, plurals };
  }
  return { plainKeys, packed };
}

function renderRawLines(values) {
  if (!values.length) return '[]';
  return `String.raw\`${values.map(encodePackedLine).join('\n')}\`.split('\\n').map(decodePackedLine)`;
}

function renderPluralsObject(plurals) {
  const entries = Object.entries(plurals);
  if (!entries.length) return 'Object.create(null)';
  const lines = entries.map(([key, forms]) => {
    const keyExpr = key === '__proto__' ? '["__proto__"]' : JSON.stringify(key);
    return `      ${keyExpr}: ${JSON.stringify(forms)}`;
  });
  return `Object.assign(Object.create(null), {\n${lines.join(',\n')}\n    })`;
}

export function renderPackedCatalogsModule(template, catalogs) {
  const { plainKeys, packed } = packCatalogs(template, catalogs);
  const entries = Object.entries(packed).map(([locale, { lines, plurals }]) => [
    `  ${JSON.stringify(locale)}: {`,
    `    lines: ${renderRawLines(lines)},`,
    `    plurals: ${renderPluralsObject(plurals)},`,
    '  }',
  ].join('\n'));
  return [
    'export function decodePackedLine(line) {',
    "  if (line === '\\\\u') return undefined;",
    "  return line.replace(/\\\\(\\\\|n|r|`|u|\\$)/g, (_, code) => {",
    "    if (code === 'n') return '\\n';",
    "    if (code === 'r') return '\\r';",
    '    return code;',
    '  });',
    '}',
    '',
    'export function unpackCatalogs(plainKeys, packed) {',
    '  const catalogs = Object.create(null);',
    '  for (const [locale, { lines, plurals }] of Object.entries(packed)) {',
    '    const out = Object.create(null);',
    '    for (let index = 0; index < plainKeys.length; index++) {',
    '      const value = lines[index];',
    '      if (value !== undefined) {',
    '        Object.defineProperty(out, plainKeys[index], { value, enumerable: true, writable: true, configurable: true });',
    '      }',
    '    }',
    '    for (const [key, forms] of Object.entries(plurals)) {',
    '      Object.defineProperty(out, key, { value: forms, enumerable: true, writable: true, configurable: true });',
    '    }',
    '    catalogs[locale] = out;',
    '  }',
    '  return catalogs;',
    '}',
    '',
    `const PLAIN_KEYS = ${renderRawLines(plainKeys)};`,
    'const PACKED = {',
    entries.join(',\n'),
    '};',
    '',
    'export const CATALOGS = unpackCatalogs(PLAIN_KEYS, PACKED);',
    '',
  ].join('\n');
}

function collectProtectedRanges(code) {
  const ranges = [];
  const ast = parse(code, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    onComment(block, _text, start, end) {
      if (block) ranges.push([start, end]);
    },
  });
  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node.type !== 'string') continue;
    if (node.type === 'TemplateElement' || (node.type === 'Literal' && typeof node.value === 'string')) {
      ranges.push([node.start, node.end]);
      continue;
    }
    for (const key of Object.keys(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) if (item && typeof item.type === 'string') stack.push(item);
      } else if (child && typeof child.type === 'string') {
        stack.push(child);
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

// Replaces leading 2-space indentation pairs with tabs outside string/template literals and block
// comments so the bundled userscript stays readable and unminified without paying double bytes
// for indentation.
export function tabIndent(code) {
  const protectedRanges = collectProtectedRanges(code);
  let rangeIndex = 0;
  const insideProtected = (offset) => {
    while (rangeIndex < protectedRanges.length && protectedRanges[rangeIndex][1] <= offset) rangeIndex++;
    if (rangeIndex >= protectedRanges.length) return false;
    const [start, end] = protectedRanges[rangeIndex];
    return offset > start && offset < end;
  };
  let offset = 0;
  const lines = code.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!insideProtected(offset)) {
      const match = /^( {2})+/.exec(line);
      if (match) lines[i] = '\t'.repeat(match[0].length / 2) + line.slice(match[0].length);
    }
    offset += line.length + 1;
  }
  return lines.join('\n');
}

export function assertUserscriptBudget(script, maxBytes = USERSCRIPT_MAX_BYTES) {
  const bytes = Buffer.byteLength(script, 'utf8');
  if (bytes > maxBytes) {
    throw new Error(`Userscript bundle is ${bytes} bytes UTF-8, exceeding the ${maxBytes}-byte Greasy Fork safety budget`);
  }
  return bytes;
}
