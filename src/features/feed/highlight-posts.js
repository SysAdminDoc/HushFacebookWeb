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
  blue: Object.freeze({ light: '#1565D8', dark: '#5AA2FF' }),
  gold: Object.freeze({ light: '#B45309', dark: '#F59E0B' }),
  green: Object.freeze({ light: '#15803D', dark: '#4ADE80' }),
  purple: Object.freeze({ light: '#7E22CE', dark: '#C084FC' }),
  red: Object.freeze({ light: '#DC2626', dark: '#F87171' }),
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
  // Painted via ::before so it stays above opaque post cards (unlike an ancestor inset shadow),
  // avoids amoledTheme.lines's ::after, and mirrors automatically in RTL via logical properties.
  const host = `:has(> [${MARK}]):not(:has(> [data-hfw-hide]))`;
  return `html, .__fb-light-mode { --hfw-highlight: ${accent.light}; }
.__fb-dark-mode { --hfw-highlight: ${accent.dark}; }
${host} { position: relative !important; }
${host}::before { content: "" !important; position: absolute !important; inset-block: 0 !important; inset-inline-start: 0 !important; width: 4px !important; border-start-start-radius: 8px !important; border-end-start-radius: 8px !important; background: var(--hfw-highlight) !important; pointer-events: none !important; z-index: 1 !important; }
@media (forced-colors: active) { ${host}::before { background: Highlight !important; } ${host} { outline: 2px solid Highlight !important; outline-offset: -2px !important; } }`;
}

const ROUTES = new Set(['home', 'groups', 'search']);
export const highlightRoute = (route) => Boolean(route) && !route.permalink && ROUTES.has(route.type);

export function matchesHighlight({ rules, people }, fields) {
  if (rules.length && firstMatch(rules, [...fields.text, ...fields.authors, ...fields.alt, ...fields.sites])) return true;
  if (people.length && matchingNames(people, fields.authors).length) return true;
  return false;
}

export function markHighlight(element, on) {
  if (!element) return false;
  if (on) {
    for (const child of element.children ?? []) {
      if (child.hasAttribute(MARK)) return false;
    }
    const target = element.firstElementChild;
    if (!target) return false;
    target.setAttribute(MARK, '');
    return true;
  }
  let cleared = false;
  for (const child of element.children ?? []) {
    if (!child.hasAttribute(MARK)) continue;
    child.removeAttribute(MARK);
    cleared = true;
  }
  return cleared;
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
    { key: 'words', type: 'text', label: 'Words or phrases to highlight (one per line, or re: for a pattern)', placeholder: ['concert tickets', 'garage sale'], default: '', maxLength: 5000 },
    { key: 'people', type: 'text', label: 'People, Pages or groups to highlight (one name per line)', placeholder: ['Jane Doe'], default: '', maxLength: 5000 },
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

    const watcher = watchPostChecks({
      posts,
      enabled: () => enabled() && active(current()),
      onRemove: ({ element }) => markHighlight(element, false),
      check(element) {
        if (!highlightRoute(route())) {
          markHighlight(element, false);
          return true;
        }
        const filter = current();
        if (!active(filter)) return true;
        const hit = matchesHighlight(filter, postFields(element));
        if (hit) {
          if (markHighlight(element, true)) {
            highlighted++;
            diagnostics?.changed();
          }
        } else {
          markHighlight(element, false);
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
      watcher.recheckAll();
    });
    router?.subscribe?.(() => {
      if (enabled() && active(current())) watcher.recheckAll();
    });

    diagnostics?.add('Posts highlighted', () => String(highlighted));
  },
};
