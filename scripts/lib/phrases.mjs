// Every phrase the script can show through t(), plural() or english(), in English, for the
// translation template. Three sources: the feature list's own words (titles, descriptions,
// option labels and choices, page and group names, quick setup names), Diagnostics' row labels
// (diagnostics.add), card buttons' labels (actions.add), an empty link list's words
// (actions.links) and logged errors (log.error, which the panel's error notice shows), and
// every call in src, read with a parser. An argument is followed to the
// words it can end up as: a string, either side of ?: ?? or ||, a const or a lookup table in
// the same file or one it imports, a parameter of the function it's in (through that
// function's callers in the same file), or a property (the strings that property gets in the
// same file, or the files it imports when it has none, or in any file for an action's label and
// a busyLabel, which toasts and buttons pass along, and a floating button's text and busyText),
// or a call to a function it can follow (what that function returns). Every new Error(...)'s
// message is followed the same way, since t(error.message) shows it. Whatever it can't follow
// comes back in unresolved, by file and call, unless PASS_THROUGH says where its words come from.

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'acorn';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(ROOT, 'src');
const EXTENSION = join(ROOT, 'extension');
// Properties whose strings travel between files before t() shows them, and the pool each one
// draws from: a label only from an action { label, run }, so a share target's or a language's
// own name doesn't count, and a text or busyText only from a floating button's { text, find }
// (src/features/downloads/button.js). Fixed Error messages use the shared pool because feedback
// helpers forward errors from several modules.
// The calls that show words, each one read where it's made.
const SHOWN_BY = ['t', 'english', 'plural'];
const SHARED_PROPERTIES = new Map([['label', 'label:run'], ['busyLabel', 'busyLabel'], ['text', 'text:find'], ['busyText', 'busyText:find'], ['message', 'message']]);
// Calls and errors whose words come from elsewhere, by file and code as written.
export const PASS_THROUGH = new Map([
  ['src/core/i18n.js t(count === 1 ? one : other, all)', 'plural() itself'],
  ['src/ui/search.js english(text, vars)', 'search reads the feature list and panel words'],
  ['src/ui/search.js t(text, vars)', 'search reads the feature list and panel words'],
  ["src/ui/pages.js t(status ?? '')", "a feature's status line (diagnostics.status), none so far"],
  ["src/ui/pages.js t(diagnostics.statusOf(node.getAttribute('data-status-for')) ?? '')", "a feature's status line (diagnostics.status), none so far"],
  ['src/ui/pages.js t(found.empty)', 'an empty link list, from the actions.links calls'],
  ['src/core/tasks.js t(result.phrase, { ...result.vars, keeper: t(KEEPER) })', "the storage check's phrases, read from english(phrase) in failure()"],
  ['src/features/feed/feed-guard.js t(title)', "a feed switch's title, from the feature list"],
  ['src/ui/pages.js t(line)', "an option's example lines (option.placeholder), from the feature list"],
  ['src/core/log.js english(text, vars)', 'a logged phrase, collected from its log.error call'],
  ['src/ui/toasts.js t(entry.phrase, vars)', 'a logged phrase, collected from its log.error call'],
  ['src/ui/toasts.js t(entry.phrase)', 'a logged phrase, collected from its log.error call'],
  ['src/ui/toasts.js t(String(value))', "a logged phrase's vars: a feature's title from the feature list, or a rule's id"],
  // Errors whose text comes from outside the script, with the script's own fallback collected.
  ["src/core/bridge.js new Error(String(meta.error) || 'the browser could not verify a storage change')", "the browser's own words for a failed storage change"],
  ["src/core/download.js new Error(describe(error?.error) || describe(error?.details) || 'the manager could not save it')", "the userscript manager's or the browser's own words for a failed save, or in the extension its own, collected from extension/"],
  ["src/core/bridge.js new Error(message.error || 'the extension could not do it')", "the extension's own words, collected from extension/, or the browser's"],
  ['src/core/net/xhr.js new Error(message)', "the browser's InvalidStateError text, which only Facebook's code sees"],
  ['src/core/settings.js new TypeError(inEnglish(() => invalidBackupMessage(invalid, parsed.version)))', "the English of invalidBackupMessage's own t() and plural() calls"],
  // Errors that name a number or a key. The status is shown as t('the server answered {status}')
  // by reasonOf in src/features/downloads/shared.js.
  ['src/core/media-fetch.js new Error(`the server answered ${response.status}`)', 'the status of a file fetch, translated around the number where downloads show it'],
  ['src/core/settings.js new TypeError(`Invalid value for ${key}`)', "names the setting for the log; the panel's fields refuse such a value first with their own line"],
  ['src/core/settings.js new TypeError(`Invalid value for ${name}`)', "names the setting for the log; the panel's fields refuse such a value first with their own line"],
  // Errors for a call that names something the code doesn't have: a bug, never shown.
  ['src/core/dom/posts.js new Error(`Unknown post event: ${type}`)', 'a bug, never shown'],
  ['src/core/settings.js new Error(`Duplicate setting key: ${spec.key}`)', 'a bug, never shown'],
  ['src/core/settings.js new Error(`Unknown setting: ${key}`)', 'a bug, never shown'],
  ['src/features/downloads/export-format.js new TypeError(`No columns for ${kind}`)', 'a bug, never shown'],
  ['src/features/feed/feed-category.js new Error(`${category} is not a feed category`)', 'a bug, never shown'],
  ['src/ui/quick-setups.js new Error(`Quick setup has an unknown switch: ${key}`)', 'a bug, never shown'],
  ['src/ui/quick-setups.js new Error(`Unknown Quick setup: ${id}`)', 'a bug, never shown'],
]);

async function sources(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await sources(path));
    else if (entry.name.endsWith('.js')) out.push(path);
  }
  return out.sort();
}

// Calls fn(node, ancestors) for every node.
function walk(node, fn, ancestors = []) {
  if (!node || typeof node.type !== 'string') return;
  fn(node, ancestors);
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) walk(child, fn, ancestors);
    else if (value && typeof value.type === 'string') walk(value, fn, ancestors);
  }
  ancestors.pop();
}

// The fixed strings an expression can be on its own, without following names: either side of
// || ?? or ?:, and what String() is given.
function literalWords(node) {
  if (!node) return [];
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (node.type === 'TemplateLiteral') return node.expressions.length ? [] : [node.quasis[0].value.cooked];
  if (node.type === 'LogicalExpression') return [...literalWords(node.left), ...literalWords(node.right)];
  if (node.type === 'ConditionalExpression') return [...literalWords(node.consequent), ...literalWords(node.alternate)];
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'String') return literalWords(node.arguments[0]);
  return [];
}

const isFunction = (node) => /Function/.test(node?.type ?? '');
const keyName = (property) => (property.computed ? null : property.key?.name ?? (typeof property.key?.value === 'string' ? property.key.value : null));
const calleeName = (call) => (call.callee.type === 'Identifier' ? call.callee.name : call.callee.type === 'MemberExpression' && !call.callee.computed ? call.callee.property.name : null);
const pushTo = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]));

function readSource(path, text) {
  const ast = parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  const constants = new Map();
  const functions = new Map();
  const properties = new Map();
  const imports = new Map();
  const calls = [];
  const errors = [];
  walk(ast, (node, ancestors) => {
    if (node.type === 'ImportDeclaration' && node.source.value.startsWith('.')) {
      const from = resolvePath(dirname(path), node.source.value);
      for (const spec of node.specifiers) if (spec.type === 'ImportSpecifier') imports.set(spec.local.name, { from, name: spec.imported.name });
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      const init = node.init.type === 'CallExpression' && calleeName(node.init) === 'freeze' ? node.init.arguments[0] : node.init;
      if (isFunction(init)) functions.set(node.id.name, init);
      else if (ancestors.at(-1)?.kind === 'const') constants.set(node.id.name, init);
    }
    if (node.type === 'FunctionDeclaration' && node.id) functions.set(node.id.name, node);
    if (node.type === 'Property' && keyName(node)) {
      pushTo(properties, keyName(node), node.value);
      // A button's label: an action { label, run } a toast or a card passes along.
      if (keyName(node) === 'label' && ancestors.at(-1).properties.some((other) => other.type === 'Property' && keyName(other) === 'run')) pushTo(properties, 'label:run', node.value);
      // A floating button's words: { text, busyText, find } for createDownloadButton.
      if (['text', 'busyText'].includes(keyName(node)) && ancestors.at(-1).properties.some((other) => other.type === 'Property' && keyName(other) === 'find')) pushTo(properties, `${keyName(node)}:find`, node.value);
    }
    if (node.type === 'CallExpression') calls.push({ node, ancestors: [...ancestors] });
    // Fixed errors travel through shared feedback helpers before t(error.message) shows them.
    if (node.type === 'NewExpression' && ['Error', 'TypeError', 'RangeError', 'SyntaxError'].includes(node.callee.name) && node.arguments[0]) {
      pushTo(properties, 'message', node.arguments[0]);
      errors.push({ node, ancestors: [...ancestors] });
    }
  });
  return { path, text, constants, functions, properties, imports, calls, errors };
}

export async function collectPhrases() {
  const files = new Map();
  for (const path of await sources(SRC)) files.set(path, readSource(path, await readFile(path, 'utf8')));
  const phrases = new Set();
  const plurals = new Map();
  const unresolved = [];
  const imported = (file) => [...new Set([...file.imports.values()].map(({ from }) => from))].map((path) => files.get(path)).filter(Boolean);

  // Strings an expression can end up as, or null when it can't be followed. seen holds what each
  // node came to, so one met again (both sides of `typeof text === 'function' ? text(current) :
  // text`) gives the same words, and one met inside itself adds nothing.
  function resolve(file, node, ancestors, seen = new Map()) {
    if (!node) return null;
    if (seen.has(node)) return seen.get(node);
    seen.set(node, []);
    const found = follow(file, node, ancestors, seen);
    seen.set(node, found);
    return found;
  }

  function follow(file, node, ancestors, seen) {
    switch (node.type) {
      case 'Literal':
        return typeof node.value === 'string' ? [node.value] : [];
      case 'TemplateLiteral':
        return node.expressions.length ? null : [node.quasis[0].value.cooked];
      case 'ConditionalExpression':
      case 'LogicalExpression': {
        const both = node.type === 'LogicalExpression' ? [node.left, node.right] : [node.consequent, node.alternate];
        const found = both.map((part) => resolve(file, part, ancestors, seen));
        return found.includes(null) ? null : found.flat();
      }
      // A label that follows state, () => (showing ? 'Hide' : 'Show'): what its body can return.
      case 'ArrowFunctionExpression':
        return node.body.type === 'BlockStatement' ? null : resolve(file, node.body, [...ancestors, node], seen);
      case 'ObjectExpression': {
        const values = node.properties.map((property) => (property.type === 'Property' ? resolve(file, property.value, ancestors, seen) : null));
        return values.includes(null) ? null : values.flat();
      }
      // text(video) or reasonFor(message): what the function it names can return. A t(),
      // english() or plural() call's words are counted where it's made, so it adds none here.
      case 'CallExpression':
        if (node.callee.type !== 'Identifier') return null;
        return SHOWN_BY.includes(node.callee.name) ? [] : resolve(file, node.callee, ancestors, seen);
      case 'Identifier':
        return resolveName(file, node.name, ancestors, seen);
      case 'MemberExpression': {
        // A lookup table: TABLE[key] or TABLE.key, every value it holds.
        if (node.object.type === 'Identifier') {
          const table = constantOf(file, node.object.name);
          if (table?.node.type === 'ObjectExpression') return resolve(table.file, table.node, [], seen);
        }
        return node.computed ? null : resolveProperty(file, node.property.name, seen);
      }
      default:
        return null;
    }
  }

  // A const in this file, or one exported by the file it was imported from.
  function constantOf(file, name) {
    if (file.constants.has(name)) return { file, node: file.constants.get(name) };
    const from = file.imports.get(name);
    const other = from && files.get(from.from);
    return other?.constants.has(from.name) ? { file: other, node: other.constants.get(from.name) } : null;
  }

  // A function in this file, or one exported by the file it was imported from.
  function functionOf(file, name) {
    if (file.functions.has(name)) return { file, node: file.functions.get(name) };
    const from = file.imports.get(name);
    const other = from && files.get(from.from);
    return other?.functions.has(from.name) ? { file: other, node: other.functions.get(from.name) } : null;
  }

  // What a function returns: an arrow's body, or every return in its own body (not in the
  // functions inside it), each followed with the function as its scope.
  function returnsOf(file, fn, seen) {
    if (fn.body.type !== 'BlockStatement') return resolve(file, fn.body, [fn], seen);
    const values = [];
    walk(fn.body, (node, ancestors) => {
      if (node.type === 'ReturnStatement' && !ancestors.some(isFunction)) values.push(node.argument ? resolve(file, node.argument, [fn, ...ancestors], seen) : []);
    });
    return !values.length || values.includes(null) ? null : values.flat();
  }

  // A fixed error's words. Both sides of `theirs || 'ours'` count, so the fallback is kept even
  // when theirs (the browser's or a manager's own text) can't be followed and the call is
  // reported.
  function messageWords(file, node, ancestors) {
    if (node.type === 'LogicalExpression' || node.type === 'ConditionalExpression') {
      const parts = (node.type === 'LogicalExpression' ? [node.left, node.right] : [node.consequent, node.alternate]).map((part) => messageWords(file, part, ancestors));
      return { words: parts.flatMap((part) => part.words), followed: parts.every((part) => part.followed) };
    }
    // A property of something handed in (an answer's error, a caught error's message) carries
    // that thing's words, not the same-named properties this file writes. A lookup table is the
    // script's own.
    const table = node.type === 'MemberExpression' && node.object.type === 'Identifier' ? constantOf(file, node.object.name) : null;
    if (node.type === 'MemberExpression' && table?.node.type !== 'ObjectExpression') return { words: [], followed: false };
    const found = resolve(file, node, ancestors);
    return { words: found ?? [], followed: found !== null };
  }

  // Every string a property gets, followed where it can be: an action's label or a busyLabel
  // in any file, any other property in this file, or in the files it imports when this one has
  // none.
  function resolveProperty(file, name, seen) {
    const shared = SHARED_PROPERTIES.get(name);
    const own = file.properties.has(name) ? [file] : imported(file);
    const pool = shared
      ? [...files.values()].flatMap((owner) => (owner.properties.get(shared) ?? []).map((value) => [owner, value]))
      : own.flatMap((owner) => (owner.properties.get(name) ?? []).map((value) => [owner, value]));
    if (!pool.length) return null;
    // A value that can't be followed (a function, a variable) isn't one of the words.
    return pool.flatMap(([owner, value]) => resolve(owner, value, [], seen) ?? []);
  }

  // A name, scope first: a parameter of an enclosing function (the matching argument at every
  // same-file call of it, or the property it was destructured from), then a const.
  function resolveName(file, name, ancestors, seen) {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const fn = ancestors[i];
      if (!isFunction(fn)) continue;
      for (const [index, param] of fn.params.entries()) {
        const plain = param.type === 'AssignmentPattern' ? param.left : param;
        if (plain.type === 'Identifier' && plain.name === name) return resolveArgument(file, fn, index, seen);
        if (plain.type === 'ObjectPattern') {
          for (const property of plain.properties) {
            const value = property.value?.type === 'AssignmentPattern' ? property.value.left : property.value;
            if (value?.type !== 'Identifier' || value.name !== name) continue;
            const found = resolveProperty(file, keyName(property), seen) ?? [];
            const fallback = property.value.type === 'AssignmentPattern' ? resolve(file, property.value.right, ancestors, seen) ?? [] : [];
            return found.length || fallback.length ? [...found, ...fallback] : null;
          }
        }
      }
    }
    const constant = constantOf(file, name);
    if (constant) return resolve(constant.file, constant.node, [], seen);
    const fn = functionOf(file, name);
    return fn ? returnsOf(fn.file, fn.node, seen) : null;
  }

  function resolveArgument(file, fn, index, seen) {
    const fnName = fn.id?.name ?? [...file.functions].find(([, value]) => value === fn)?.[0];
    if (!fnName) return null;
    const values = file.calls.filter(({ node }) => node.callee.type === 'Identifier' && node.callee.name === fnName)
      .map(({ node, ancestors }) => (node.arguments[index] ? resolve(file, node.arguments[index], ancestors, seen) : []));
    return !values.length || values.includes(null) ? null : values.flat();
  }

  const add = (found) => { for (const phrase of found) if (phrase) phrases.add(phrase); };
  for (const file of files.values()) {
    const at = relative(ROOT, file.path).split(sep).join('/');
    const missedAt = (node) => {
      const call = `${at} ${file.text.slice(node.start, node.end)}`;
      if (!PASS_THROUGH.has(call)) unresolved.push(`${call} (line ${node.loc.start.line})`);
    };
    // A fixed error's message reaches the template through the shared message pool, which skips
    // what it can't follow. Followed here in its own scope, so one built from a call or a
    // parameter it can't trace is reported instead of dropping out of the template.
    for (const { node, ancestors } of file.errors) {
      const { words, followed } = messageWords(file, node.arguments[0], ancestors);
      add(words);
      if (!followed) missedAt(node);
    }
    for (const { node, ancestors } of file.calls) {
      const name = node.callee.type === 'Identifier' ? node.callee.name : null;
      const missed = () => missedAt(node);
      if (name === 't' || name === 'english') {
        const found = resolve(file, node.arguments[0], ancestors);
        if (found === null) missed();
        else add(found);
      } else if (name === 'plural') {
        const [one, other] = [node.arguments[1], node.arguments[2]].map((arg) => resolve(file, arg, ancestors));
        if (one?.length === 1 && other?.length === 1) plurals.set(other[0], { one: one[0], other: other[0] });
        else missed();
      } else if (node.callee.type === 'MemberExpression' && calleeName(node) === 'add' && ['diagnostics', 'actions'].includes(node.callee.object.name)) {
        // Diagnostics' row labels and card buttons' labels, shown through t(label).
        const found = resolve(file, node.arguments[0], ancestors);
        if (found === null) missed();
        else add(found);
      } else if (node.callee.type === 'MemberExpression' && calleeName(node) === 'error' && node.callee.object.name === 'log') {
        // An error's message: the panel's error notice shows it through t(entry.message), or
        // t(entry.phrase, vars) for one logged as a phrase around a rule's id or a feature's title.
        // One built as it's logged can't be in a catalog, so the notice says something went wrong
        // in the chosen language instead.
        const found = resolve(file, node.arguments[0], ancestors);
        if (found !== null) add(found);
      } else if (node.callee.type === 'MemberExpression' && calleeName(node) === 'links' && node.callee.object.name === 'actions' && node.arguments.length === 2) {
        // A card's link list: what it says while empty, shown through t(empty).
        const found = resolve(file, node.arguments[1], ancestors);
        if (found === null) missed();
        else add(found);
      }
    }
  }

  // The extension's own failure words. A request it can't do comes back as message.error
  // (src/core/bridge.js), and a download's notice shows that reason (reasonOf in
  // src/features/downloads/shared.js). So its plain Error messages and the errors it answers
  // with count, the fallback after || included. The collector can't tell a download's reply from
  // a storage request's, so the storage words come along too. A TypeError there is a malformed
  // request, a bug, never shown.
  for (const path of await sources(EXTENSION)) {
    const ast = parse(await readFile(path, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    walk(ast, (node) => {
      if (node.type === 'NewExpression' && node.callee.name === 'Error') add(literalWords(node.arguments[0]));
      if (node.type === 'Property' && keyName(node) === 'error') add(literalWords(node.value));
    });
  }

  // The feature list's own words, drawn through t(feature.title) and the like.
  const { features } = await import(pathToFileURL(join(SRC, 'features', 'index.js')));
  const { PAGES, SECTIONS } = await import(pathToFileURL(join(SRC, 'features', 'sections.js')));
  const { QUICK_SETUPS } = await import(pathToFileURL(join(SRC, 'ui', 'quick-setups.js')));
  for (const feature of features) {
    phrases.add(feature.title).add(feature.description);
    for (const option of feature.options ?? []) {
      if (option.label) phrases.add(option.label);
      for (const line of option.placeholder ?? []) phrases.add(line);
      for (const choice of option.choices ?? []) if (choice.label) phrases.add(choice.label);
    }
  }
  // The script's own settings' labels, which a backup's error names, and their choices, General's
  // among them. A language keeps its own name.
  const { buildSchema } = await import(pathToFileURL(join(SRC, 'core', 'settings.js')));
  for (const [key, spec] of buildSchema([])) {
    if (spec.label) phrases.add(spec.label);
    if (key === 'ui.language') continue;
    for (const choice of spec.choices ?? []) if (choice.label) phrases.add(choice.label);
  }
  for (const page of PAGES) phrases.add(page.title).add(page.description);
  for (const section of SECTIONS) phrases.add(section.title);
  for (const setup of QUICK_SETUPS) phrases.add(setup.label).add(setup.description);

  // A plural phrase is keyed by its English plural form only.
  for (const [key, forms] of plurals) {
    phrases.delete(key);
    phrases.delete(forms.one);
  }
  return { phrases: [...phrases].sort(), plurals, unresolved: unresolved.sort() };
}

// The template a translator starts from: each phrase with its English to write over, and each
// plural phrase with its one and other forms (a language adds the forms Intl.PluralRules has
// for it, Arabic has zero, one, two, few, many and other).
export function templateJson({ phrases, plurals }) {
  const entries = [...phrases.map((phrase) => [phrase, phrase]), ...[...plurals].map(([key, forms]) => [key, forms])];
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`;
}
