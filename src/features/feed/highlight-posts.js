// Highlight posts by words or people: marks matching posts with a subtle accent bar so important
// updates stand out in Home, group feeds, and search results. Works in content mode and never
// writes attributes on a feed container's direct child (uses the first child element and :has(),
// the same way core/dom/hide.js avoids stalling infinite scroll).

import { watchPostChecks } from '../../core/dom/post-checks.js';
import { filterCache, firstMatch } from '../../core/filters/engine.js';
import { compileNames, matchingNames } from '../../core/filters/lists.js';
import { postFields } from '../../core/filters/page.js';

export const MARK = 'data-hfw-highlight';

export const COLORS = Object.freeze({
  blue: '#1877f2',
  gold: '#d97706',
  green: '#16a34a',
  purple: '#9333ea',
  red: '#dc2626',
});

export const COLOR_CHOICES = [
  { value: 'blue', label: 'Blue' },
  { value: 'gold', label: 'Gold' },
  { value: 'green', label: 'Green' },
  { value: 'purple', label: 'Purple' },
  { value: 'red', label: 'Red' },
];

export const colorOf = (value) => (Object.hasOwn(COLORS, value) ? COLORS[value] : COLORS.blue);

export function highlightCss(get) {
  const accent = colorOf(get('highlightPosts.color'));
  // The bar sits at the start of the line, so a right-to-left Facebook (Arabic) gets it on the right.
  return `:has(> [${MARK}]) { box-shadow: inset 4px 0 0 0 ${accent} !important; border-radius: 8px !important; }
[dir="rtl"] :has(> [${MARK}]) { box-shadow: inset -4px 0 0 0 ${accent} !important; }
@media (forced-colors: active) { :has(> [${MARK}]) { outline: 2px solid Highlight !important; outline-offset: -2px !important; } }`;
}

const ROUTES = new Set(['home', 'groups', 'search']);
export const highlightRoute = (route) => Boolean(route) && !route.permalink && ROUTES.has(route.type);

export function matchesHighlight({ rules, people }, fields) {
  if (rules.length && firstMatch(rules, [...fields.text, ...fields.authors, ...fields.alt, ...fields.sites])) return true;
  if (people.length && matchingNames(people, fields.authors).length) return true;
  return false;
}

export function markHighlight(element, on) {
  const target = element?.firstElementChild;
  if (!target) return false;
  if (on) {
    if (target.hasAttribute(MARK)) return false;
    target.setAttribute(MARK, '');
    return true;
  }
  if (!target.hasAttribute(MARK)) return false;
  target.removeAttribute(MARK);
  return true;
}

export function clearHighlights(doc) {
  for (const el of doc?.querySelectorAll(`[${MARK}]`) ?? []) el.removeAttribute(MARK);
}

export default {
  id: 'highlightPosts',
  section: 'filters',
  webOnly: true,
  title: 'Highlight posts by words or people',
  description: 'Draws a colored bar along posts matching your words, patterns (re:) or names. Works on Home, in groups and in search results.',
  default: false,
  options: [
    { key: 'words', type: 'text', label: 'Words or phrases to highlight (one per line, or re: for a pattern)', default: '', maxLength: 5000 },
    { key: 'people', type: 'text', label: 'People, Pages or groups to highlight (one name per line)', default: '', maxLength: 5000 },
    { key: 'color', type: 'select', label: 'Highlight color', default: 'blue', choices: COLOR_CHOICES },
  ],
  css: highlightCss,

  setup({ doc, posts, router, settings, enabled, option, diagnostics }) {
    const words = filterCache();
    let peopleCache = { text: '', list: [] };
    const compiledPeople = () => {
      const value = option('people') ?? '';
      if (peopleCache.text !== value) peopleCache = { text: value, list: compileNames(value) };
      return peopleCache.list;
    };
    const current = () => ({
      rules: words(option('words') ?? '').rules,
      people: compiledPeople(),
    });
    const active = (filter) => filter.rules.length > 0 || filter.people.length > 0;
    const route = () => router?.current() ?? null;
    let highlighted = 0;

    if (!posts) return;
    posts.on('post/remove', ({ element }) => markHighlight(element, false));

    const watcher = watchPostChecks({
      posts,
      enabled: () => enabled() && active(current()),
      check(element) {
        if (!highlightRoute(route())) {
          markHighlight(element, false);
          return true;
        }
        const filter = current();
        if (!active(filter)) return true;
        const hit = matchesHighlight(filter, postFields(element));
        if (hit && markHighlight(element, true)) {
          highlighted++;
          diagnostics?.changed();
        }
        return hit;
      },
    });

    const state = () => JSON.stringify([enabled(), option('words'), option('people')]);
    let last = state();
    settings?.subscribe(() => {
      const next = state();
      if (next === last) return;
      last = next;
      clearHighlights(doc);
      if (enabled() && active(current())) watcher.recheckAll();
    });
    router?.subscribe?.(() => {
      if (enabled() && active(current())) watcher.recheckAll();
    });

    diagnostics?.add('Posts highlighted', () => String(highlighted));
  },
};
