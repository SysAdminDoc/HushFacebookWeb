// The script's words in the chosen language: English as the key and fallback, Russian, Arabic, Traditional Chinese,
// and the two test layouts that stand in for languages that aren't here yet.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { english, language, LANGUAGES, plural, pluralForm, setLanguage, t } from '../src/core/i18n.js';
import { CATALOGS, unpackCatalogs } from '../src/core/i18n-catalogs.js';
import { assertUserscriptBudget, packCatalogs, renderPackedCatalogsModule, tabIndent } from '../scripts/lib/i18n-pack.mjs';

afterEach(() => setLanguage('en'));

const catalog = (name) => JSON.parse(readFileSync(new URL(`../translations/${name}.json`, import.meta.url), 'utf8'));
const template = catalog('template');
const russian = catalog('ru');
const arabic = catalog('ar');
const words = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))].sort();

test('Russian is offered right after English, under its own name', () => {
  const { value, label, lang, dir, test: isTest } = LANGUAGES[1];
  assert.deepEqual({ value, label, lang, dir, isTest }, { value: 'ru', label: 'Русский', lang: 'ru', dir: 'ltr', isTest: undefined });
  assert.deepEqual(LANGUAGES.map((entry) => entry.value), ['en', 'ru', 'ar', 'zh-TW', 'long-test', 'rtl-test']);
});

test('Arabic is offered after Russian, under its own name, right to left', () => {
  const { value, label, lang, dir, test: isTest } = LANGUAGES[2];
  assert.deepEqual({ value, label, lang, dir, isTest }, { value: 'ar', label: 'العربية', lang: 'ar', dir: 'rtl', isTest: undefined });
});

test('Traditional Chinese keeps the template order and placeholders and uses only the other plural form', () => {
  const chinese = catalog('zh-TW');
  assert.deepEqual(Object.keys(chinese), Object.keys(template));
  for (const [key, source] of Object.entries(template)) {
    const shown = chinese[key];
    const isPlural = typeof source !== 'string';
    if (isPlural) assert.deepEqual(Object.keys(shown), ['other'], key);
    const text = isPlural ? shown.other : shown;
    assert.equal(typeof text, 'string', key);
    assert.ok(text.trim(), key);
    assert.deepEqual(words(text), words(isPlural ? source.other : source), key);
  }
});

test('Traditional Chinese uses the same wording for one and many settings', () => {
  setLanguage('zh-TW');
  for (const count of [0, 1, 3]) {
    assert.equal(plural(count, '{count} setting changed', '{count} settings changed'), `已變更 ${count} 項設定`);
  }
});

test('the Russian catalog has every phrase the template has, in its order, and nothing else', () => {
  assert.deepEqual(Object.keys(russian), Object.keys(template));
});

test('every Russian phrase keeps its English placeholders, and a plural phrase has all four Russian forms', () => {
  for (const [key, source] of Object.entries(template)) {
    const shown = russian[key];
    if (typeof source === 'string') {
      assert.equal(typeof shown, 'string', key);
      assert.ok(shown.trim(), key);
      assert.deepEqual(words(shown), words(key), key);
      continue;
    }
    assert.deepEqual(Object.keys(shown).sort(), ['few', 'many', 'one', 'other'], key);
    for (const [form, text] of Object.entries(shown)) {
      assert.equal(typeof text, 'string', `${key} ${form}`);
      assert.deepEqual(words(text), words(form === 'one' ? source.one : source.other), `${key} ${form}`);
    }
  }
});

test('with Russian chosen, a phrase shows in Russian with its words filled in', () => {
  assert.equal(setLanguage('ru'), true);
  assert.deepEqual([language().lang, language().dir], ['ru', 'ltr']);
  assert.equal(t('Settings'), 'Настройки');
  assert.equal(t('Enter a number from {min} to {max}.', { min: 1, max: 10 }), 'Введите число от 1 до 10.');
  assert.equal(t('Hide posts by {name}', { name: 'Анна' }), 'Скрыть публикации автора Анна');
  assert.equal(t('A phrase no catalog has'), 'A phrase no catalog has', 'a phrase missing from the catalog shows in English');
  assert.equal(english('Saved {name}', { name: 'photo.jpg' }), 'Saved photo.jpg', 'search keeps the English');
});

test('Russian picks one, few or many by the count, and other for a fraction', () => {
  setLanguage('ru');
  const seen = (count) => plural(count, '{count} seen post', '{count} seen posts');
  assert.deepEqual([1, 2, 5, 11, 21, 22, 25, 101].map(seen), [
    '1 просмотренная публикация',
    '2 просмотренные публикации',
    '5 просмотренных публикаций',
    '11 просмотренных публикаций',
    '21 просмотренная публикация',
    '22 просмотренные публикации',
    '25 просмотренных публикаций',
    '101 просмотренная публикация',
  ]);
  assert.equal(seen(1.5), '1.5 просмотренной публикации');
  assert.equal(plural(3, 'Changed {count} setting.', 'Changed {count} settings.'), 'Изменены 3 настройки.');
  assert.equal(plural(2, '{count} thing', '{count} things'), '2 things', 'a plural phrase the catalog lacks stays English');
});

test('switching back from Russian shows English again', () => {
  setLanguage('ru');
  assert.equal(t('Settings'), 'Настройки');
  assert.equal(setLanguage('en'), true);
  assert.equal(t('Settings'), 'Settings');
  assert.equal(plural(2, '{count} seen post', '{count} seen posts'), '2 seen posts');
  assert.equal(plural(1, '{count} seen post', '{count} seen posts'), '1 seen post');
});

test('the Arabic catalog has every phrase the template has, in its order, and nothing else', () => {
  assert.deepEqual(Object.keys(arabic), Object.keys(template));
});

// Arabic names the count in words for zero, one and two (منشور واحد, منشوران), so those forms may
// leave {count} out. Every other word in braces stays, and no form adds one of its own.
const ARABIC_FORMS = ['few', 'many', 'one', 'other', 'two', 'zero'];
const WORDED = new Set(['zero', 'one', 'two']);
// Bidi controls are invisible and reorder the text around them, so a catalog never carries one.
const bidiControl = (text) => [...text].some((letter) => {
  const code = letter.codePointAt(0);
  return code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
});

test('every Arabic phrase keeps its English placeholders, and a plural phrase has all six Arabic forms', () => {
  for (const [key, source] of Object.entries(template)) {
    const shown = arabic[key];
    if (typeof source === 'string') {
      assert.equal(typeof shown, 'string', key);
      assert.ok(shown.trim(), key);
      assert.deepEqual(words(shown), words(key), key);
      assert.ok(!bidiControl(shown), key);
      continue;
    }
    assert.deepEqual(Object.keys(shown).sort(), ARABIC_FORMS, key);
    for (const [form, text] of Object.entries(shown)) {
      assert.equal(typeof text, 'string', `${key} ${form}`);
      assert.ok(text.trim() && !bidiControl(text), `${key} ${form}`);
      const wanted = words(form === 'one' ? source.one : source.other);
      const kept = WORDED.has(form) ? wanted.filter((name) => name !== 'count' || words(text).includes('count')) : wanted;
      assert.deepEqual(words(text), kept, `${key} ${form}`);
    }
  }
});

test('every Arabic phrase is written in Arabic, apart from names, sizes, example sites, the list comma and a phrase made only of its fill-ins', () => {
  const left = Object.entries(arabic).filter(([, shown]) => typeof shown === 'string' && !/[ء-ي]/.test(shown)).map(([key]) => key);
  assert.deepEqual(left.filter((key) => !/^\d+ px$/.test(key)), [', ', 'Catppuccin', 'Marketplace', 'Nord', 'news.example', 'shop.example', '{reason}: {count}']);
  assert.equal(arabic[', '], `${String.fromCharCode(0x060C)} `, "a list is joined with Arabic's own comma");
});

test('with Arabic chosen, the panel reads right to left and a phrase shows in Arabic with its words filled in', () => {
  assert.equal(setLanguage('ar'), true);
  assert.deepEqual([language().lang, language().dir], ['ar', 'rtl']);
  assert.equal(t('Settings'), 'الإعدادات');
  assert.equal(t('Enter a number from {min} to {max}.', { min: 1, max: 10 }), 'أدخل رقمًا من 1 إلى 10.');
  assert.equal(t('Hide posts by {name}', { name: 'سارة' }), 'إخفاء منشورات سارة');
  assert.equal(t('A phrase no catalog has'), 'A phrase no catalog has', 'a phrase missing from the catalog shows in English');
  assert.equal(english('Saved {name}', { name: 'photo.jpg' }), 'Saved photo.jpg', 'search keeps the English');
  assert.equal(setLanguage('en'), true);
  assert.equal(t('Settings'), 'Settings');
});

test('Arabic picks zero, one, two, few, many or other by the count, and other for a fraction', () => {
  setLanguage('ar');
  const seen = (count) => plural(count, '{count} seen post', '{count} seen posts');
  assert.deepEqual([0, 1, 2, 3, 10, 11, 99, 100, 101, 102, 103, 111].map(seen), [
    'لا توجد منشورات شاهدتها',
    'منشور واحد شاهدته',
    'منشوران شاهدتهما',
    '3 منشورات شاهدتها',
    '10 منشورات شاهدتها',
    '11 منشورًا شاهدتها',
    '99 منشورًا شاهدتها',
    '100 منشور شاهدتها',
    '101 منشور شاهدتها',
    '102 منشور شاهدتها',
    '103 منشورات شاهدتها',
    '111 منشورًا شاهدتها',
  ]);
  assert.equal(seen(1.5), '1.5 منشور شاهدتها');
  assert.equal(plural(2, 'Changed {count} setting.', 'Changed {count} settings.'), 'تم تغيير إعدادين.');
  assert.equal(plural(3, 'Changed {count} setting.', 'Changed {count} settings.'), 'تم تغيير 3 إعدادات.');
  assert.equal(plural(3, 'Archived {done} of {count} chat.', 'Archived {done} of {count} chats.', { done: 2 }), 'تمت أرشفة 2 من 3 دردشات.');
  assert.equal(plural(2, '{count} thing', '{count} things'), '2 things', 'a plural phrase the catalog lacks stays English');
});

test('a translation picks its plural form by that language\'s own count rules', () => {
  const arabic = { zero: 'zero', one: 'one', two: 'two', few: 'few', many: 'many', other: 'other' };
  assert.deepEqual([0, 1, 2, 3, 11, 100].map((count) => pluralForm(arabic, count, 'ar')),
    ['zero', 'one', 'two', 'few', 'many', 'other']);
  assert.equal(pluralForm({ one: 'one', other: 'other' }, 1, 'en'), 'one');
  assert.equal(pluralForm({ one: 'one', other: 'other' }, 0, 'en'), 'other');
});

test('a translation missing a plural form falls back to its other form, and then to nothing', () => {
  assert.equal(pluralForm({ one: 'one', other: 'other' }, 3, 'ar'), 'other');
  assert.equal(pluralForm({ one: 'one' }, 3, 'ar'), null);
  assert.equal(pluralForm({ few: 7, other: 'other' }, 3, 'ar'), null, 'a form that is not text is not shown');
});

const fold = (text) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '');

test('English fills in its words and leaves the phrase as written', () => {
  assert.equal(t('Changed {count} settings', { count: 3 }), 'Changed 3 settings');
  assert.equal(t('Saved {name}', {}), 'Saved {name}', 'a word with no value stays as it is');
  assert.equal(t('No words here'), 'No words here');
  assert.equal(t(''), '');
  assert.equal(t(undefined), undefined);
  assert.equal(plural(1, '{count} setting', '{count} settings'), '1 setting');
  assert.equal(plural(0, '{count} setting', '{count} settings'), '0 settings');
  assert.equal(plural(2, '{count} {thing}', '{count} {thing}s', { thing: 'spot' }), '2 spots');
});

test('an unknown language falls back to English, and the change is reported once', () => {
  assert.equal(setLanguage('long-test'), true);
  assert.equal(setLanguage('long-test'), false);
  assert.equal(language().value, 'long-test');
  assert.equal(setLanguage('klingon'), true);
  assert.equal(language().value, 'en');
  assert.equal(setLanguage(undefined), false);
});

test('every language keeps a value that never changes and a label in its own words', () => {
  const values = LANGUAGES.map((entry) => entry.value);
  assert.equal(new Set(values).size, values.length);
  assert.equal(values[0], 'en');
  for (const entry of LANGUAGES) {
    assert.ok(entry.label && entry.lang, entry.value);
    assert.ok(['ltr', 'rtl'].includes(entry.dir), entry.value);
    assert.ok(Object.isFrozen(entry), entry.value);
  }
  assert.ok(Object.isFrozen(LANGUAGES));
});

test('long text accents every letter, grows the phrase and keeps its words to fill', () => {
  setLanguage('long-test');
  const shown = t('Saving {name}', { name: 'photo.jpg' });
  assert.match(shown, /^\[.+\]$/, 'a cut-off phrase loses its ]');
  assert.ok(shown.includes('photo.jpg'), 'the filled-in word stays as it is');
  assert.doesNotMatch(shown.replace('photo.jpg', ''), /[a-pr-z]/i, 'every letter but q is accented');
  assert.ok(shown.length >= 'Saving photo.jpg'.length * 1.4);
  const long = 'Filter lines {lines} and {last} are skipped. Diagnostics says why.';
  const stretched = t(long);
  assert.ok(stretched.includes('{lines}') && stretched.includes('{last}'), 'placeholders survive the stretch');
  const literal = long.replace(/\{\w+\}/g, '').length;
  assert.ok(stretched.replace(/\{\w+\}/g, '').length - 2 >= literal * 1.4);
  assert.equal(english(long, { lines: '1, 2', last: 3 }), 'Filter lines 1, 2 and 3 are skipped. Diagnostics says why.');
  assert.match(plural(1, '{count} setting', '{count} settings'), /^\[1 \S+ /);
});

test('every accented letter is one character that folds back to its letter', () => {
  setLanguage('long-test');
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const shown = t(letters).slice(1, letters.length + 1);
  assert.equal([...shown].length, letters.length);
  assert.equal(fold(shown), letters);
});

test('right to left mirrors the panel and leaves the English readable', () => {
  setLanguage('rtl-test');
  assert.equal(language().dir, 'rtl');
  assert.equal(t('Changed {count} settings', { count: 2 }), 'Changed 2 settings');
});

test('packed translation catalogs round-trip every phrase and plural form without long lines', async () => {
  const { plainKeys, packed } = packCatalogs(template, CATALOGS);
  const unpacked = unpackCatalogs(plainKeys, packed);
  for (const locale of Object.keys(CATALOGS)) {
    assert.deepEqual({ ...unpacked[locale] }, CATALOGS[locale], locale);
  }
  const source = renderPackedCatalogsModule(template, CATALOGS);
  assert.equal(source.split('\n').some((line) => line.length > 5000), false);
  const mod = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);
  for (const locale of Object.keys(CATALOGS)) {
    assert.deepEqual({ ...mod.CATALOGS[locale] }, CATALOGS[locale], `module ${locale}`);
  }
});

test('packed translation catalogs preserve embedded newlines, empty strings, missing keys, empty templates, and __proto__', async () => {
  const trickyTemplate = JSON.parse('{"Line1\\nLine2":"Line1\\nLine2","Empty":"","Missing":"Missing","Slash":"a\\\\b `${x}`","__proto__":"proto","{n} items":{"one":"{n} item","other":"{n} items"}}');
  const trickyLocale = JSON.parse('{"Line1\\nLine2":"Строка1\\nСтрока2\\n","Empty":"","Slash":"x\\\\y `${z}`","__proto__":"прото","{n} items":{"one":"{n}","other":"{n}s"}}');
  const source = renderPackedCatalogsModule(trickyTemplate, { test: trickyLocale });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);
  const out = mod.CATALOGS.test;
  assert.equal(out['Line1\nLine2'], 'Строка1\nСтрока2\n');
  assert.equal(out.Empty, '');
  assert.equal(Object.hasOwn(out, 'Missing'), false);
  assert.equal(out.Slash, 'x\\y `${z}`');
  assert.equal(Object.getOwnPropertyDescriptor(out, '__proto__')?.value, 'прото');
  assert.deepEqual(out['{n} items'], { one: '{n}', other: '{n}s' });

  const pluralOnly = renderPackedCatalogsModule({ '{n} items': { one: '1', other: 'n' } }, { test: { '{n} items': { other: 'n' } } });
  const pluralMod = await import(`data:text/javascript;base64,${Buffer.from(pluralOnly, 'utf8').toString('base64')}`);
  assert.deepEqual(Object.keys(pluralMod.CATALOGS.test), ['{n} items']);
});

test('tabIndent shrinks code indentation while preserving tagged templates, block comments, and await regexes', () => {
  const input = 'async function demo() {\n  /*\n    block comment\n  */\n  const a = await /`/;\n  const s = String.raw`\\xZZ\\n\n    keep spaces`;\n    return [a, s];\n}\n';
  const expected = 'async function demo() {\n\t/*\n    block comment\n  */\n\tconst a = await /`/;\n\tconst s = String.raw`\\xZZ\\n\n    keep spaces`;\n\t\treturn [a, s];\n}\n';
  assert.equal(tabIndent(input), expected);
});

test('assertUserscriptBudget rejects bundles over the byte ceiling', () => {
  assert.equal(assertUserscriptBudget('abc', 3), 3);
  assert.throws(() => assertUserscriptBudget('abcd', 3), /exceeding the 3-byte/);
  assert.throws(() => assertUserscriptBudget('éé', 3), /4 bytes UTF-8/);
});
