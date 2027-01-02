// Finding a setting by its words: a feature matches when every word typed appears somewhere in its
// title, description, group and page names, option labels, choice names or the few extra words a
// General row lists (backup for Back up). Each counts in the language shown and in English, so the
// English words keep finding a setting in any language. A General row's {name} words come from
// its vars. Only the script's own text is searched, nothing from Facebook.

import { english, language, t } from '../core/i18n.js';
import { PAGES } from '../features/sections.js';

const searchCache = new WeakMap();

const fold = (text) => String(text ?? '')
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[̀-ͯ]/g, '')
  .replace(/[-‐‑‒–—'’]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const wordsOf = (query) => fold(query).split(' ').filter(Boolean);
const both = (text, vars) => {
  if (typeof text !== 'string' || !text) return [];
  const plain = english(text, vars);
  const shown = t(text, vars);
  return shown === plain ? [plain] : [shown, plain];
};
const optionText = (option) => [option.label, ...(option.keywords ?? [])].flatMap((text) => both(text));

export function searchText(feature, sections) {
  const lang = language().value;
  let byFeature = searchCache.get(sections);
  const cached = byFeature?.get(feature);
  if (cached && cached.lang === lang) return cached.text;
  const section = sections.find((entry) => entry.id === feature.section);
  const page = PAGES.find((entry) => entry.id === section?.page)?.title;
  const options = (feature.options ?? []).filter((option) => !option.hidden)
    .flatMap((option) => [...optionText(option), ...(option.choices ?? []).flatMap((choice) => both(choice.label))]);
  const own = [feature.title, feature.description].flatMap((text) => both(text, feature.vars));
  const text = fold([...own, ...both(section?.title), ...both(page), ...(feature.keywords ?? []).flatMap((text) => both(text)), ...options].join(' '));
  if (!byFeature) {
    byFeature = new WeakMap();
    searchCache.set(sections, byFeature);
  }
  byFeature.set(feature, { lang, text });
  return text;
}

// Rows whose own name holds every word come first, then rows whose name and help do, then the rest (a
// word found only in an option or a page name), each kind in the panel's order. Typing "video"
// lists the video switches before Hide posts by words, whose option names video posts.
export function findFeatures(features, sections, query) {
  const words = wordsOf(query);
  if (!words.length) return [];
  const holds = (text) => words.every((word) => text.includes(word));
  const rank = (feature) => {
    const title = both(feature.title, feature.vars);
    if (holds(fold(title.join(' ')))) return 0;
    return holds(fold([...title, ...both(feature.description, feature.vars)].join(' '))) ? 1 : 2;
  };
  return features
    .filter((feature) => holds(searchText(feature, sections)))
    .map((feature, index) => ({ feature, index, rank: rank(feature) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ feature }) => feature);
}

// Whether a found row should open the help it keeps behind More: some word typed is in that part
// and nowhere in what the row already shows. Each text comes in the shown language and English.
export function matchesHiddenHelp(query, hidden, shown) {
  const inHidden = fold(hidden.join(' '));
  const inShown = fold(shown.join(' '));
  return wordsOf(query).some((word) => inHidden.includes(word) && !inShown.includes(word));
}

// The button a result should land on in its section: the first option with its own focus key
// whose words hold every word typed. Null keeps the row's usual control.
export function matchingAction(setting, query) {
  const words = wordsOf(query);
  if (!words.length) return null;
  const option = (setting.options ?? []).find((entry) => {
    if (!entry.focusKey) return false;
    const text = fold(optionText(entry).join(' '));
    return words.every((word) => text.includes(word));
  });
  return option?.focusKey ?? null;
}
