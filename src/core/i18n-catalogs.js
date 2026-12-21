// Translation catalogs loaded directly from JSON in Node tests, and replaced at build time
// (scripts/build.mjs + scripts/lib/i18n-pack.mjs) with one shared English key table plus
// positional locale arrays so the unminified userscript stays well below Greasy Fork's 2 MB cap.

import ru from '../../translations/ru.json' with { type: 'json' };
import ar from '../../translations/ar.json' with { type: 'json' };
import zhTW from '../../translations/zh-TW.json' with { type: 'json' };

export const LOCALE_FILES = Object.freeze({
  ru: 'ru.json',
  ar: 'ar.json',
  'zh-TW': 'zh-TW.json',
});

export function decodePackedLine(line) {
  if (line === '\\u') return undefined;
  return line.replace(/\\(\\|n|r|`|u|\$)/g, (_, code) => {
    if (code === 'n') return '\n';
    if (code === 'r') return '\r';
    return code;
  });
}

export function unpackCatalogs(plainKeys, packed) {
  const catalogs = Object.create(null);
  for (const [locale, { lines, plurals }] of Object.entries(packed)) {
    const out = Object.create(null);
    for (let index = 0; index < plainKeys.length; index++) {
      const value = lines[index];
      if (value !== undefined) {
        Object.defineProperty(out, plainKeys[index], { value, enumerable: true, writable: true, configurable: true });
      }
    }
    for (const [key, forms] of Object.entries(plurals)) {
      Object.defineProperty(out, key, { value: forms, enumerable: true, writable: true, configurable: true });
    }
    catalogs[locale] = out;
  }
  return catalogs;
}

export const CATALOGS = { ru, ar, 'zh-TW': zhTW };
