// Posts Facebook mixes into Home and the groups feed from Pages, people and groups you don't
// follow. Two layers, like Hide sponsored posts. The data rules (ad-markers.js, rows
// follow_button and group_join, and suggested category for the ones Facebook files as
// ENGAGEMENT with no button) drop them before Facebook draws them, and only on those two
// feeds, since search results and a Page's own timeline carry the same buttons. The page
// check hides one that gets drawn anyway, by the Follow or Join button after the author's
// name (live 2026-10-11: h4 > ... > div[role=button] > span "Follow"). The button's words are
// known in seven languages. In the others it goes by where the button sits (headingButton).
// The group suggestion row goes by data only (row group_suggestions); content mode has no page
// check for it yet. People you may know has a switch of its own (hide-people-you-may-know.js).
// A post from a group you're in that Facebook files as ORGANIC keeps its Join button now and
// then. The data rows leave it, and ownGroupsRule passes its group to the page check, which
// leaves a post whose heading links to that group. Feed posts carry no post id at rest, so
// the group it links to is what the two layers share. The groups are never in Diagnostics.
// When most of what Facebook files as suggested on a feed page has no Follow or Join button, the
// suggested category row pauses there with a notice (createSuggestionGuard in ad-markers.js).
// The "Suggested for you" label beside the author's name, for the posts with no button at all
// (suggestedLabel), is AnonBOTpl's, from pull request #25 (2026-12-30).

import { adRule, FEEDS, groupInHref, markersFor, ownGroupsRule } from './ad-markers.js';
import { guardTakes, suggestionGuard } from './feed-guard.js';
import { CANDIDATE_SELECTOR } from '../../core/dom/posts.js';
import { watchPostChecks } from '../../core/dom/post-checks.js';
import { normalizeText, visibleText } from '../../core/dom/visible-text.js';
import { hideDrawnPosts } from './drawn-posts.js';

// The two buttons' words by the page's language, the first part of <html lang>. English from
// 2026-10-11, the rest read on Home on 2026-12-12 with the account in that language.
const WORDS = new Map([
  ['en', new Map([['follow', 'Follow'], ['join', 'Join']])],
  ['pl', new Map([['obserwuj', 'Follow'], ['dołącz', 'Join']])],
  ['es', new Map([['seguir', 'Follow'], ['unirte', 'Join']])],
  ['fr', new Map([['suivre', 'Follow'], ['rejoindre', 'Join']])],
  ['de', new Map([['folgen', 'Follow'], ['beitreten', 'Join']])],
  ['pt', new Map([['seguir', 'Follow'], ['participar', 'Join']])],
  ['it', new Map([['segui', 'Follow'], ['iscriviti', 'Join']])],
]);
// The label Facebook puts by the author's name instead of a button on some suggested posts:
// on the Polish feed (live 2026-12-30, #22) most suggested posts carried only
// "Proponowana dla Ciebie" and no Follow or Join button, so the data row paused and the page
// check saw nothing to go by. Only the languages read live are listed; the rest wait for a
// measurement, like the button words above.
const SUGGESTED_LABELS = new Map([
  ['en', 'suggested for you'],
  ['pl', 'proponowana dla ciebie'],
]);
const MAX_LABEL = 24;
// Your groups the data showed with a Join button, the most recent ones.
const OWN_GROUPS_KEPT = 200;
// Words met where Follow sits that aren't trusted yet, and the posts waiting on each.
const LABELS_KEPT = 8;
const WAITING_KEPT = 12;

const pageLanguage = (doc) => (doc?.documentElement?.lang || 'en').toLowerCase().split(/[-_]/)[0];

// The post's own author heading. Only the first heading counts: a shared post's header comes
// after its sharer's.
const authorHeading = (post) => [...post.querySelectorAll('h2, h3, h4, [role="heading"]')].find((h) => h.closest(CANDIDATE_SELECTOR) === post) ?? null;

// Both buttons come right after a hidden " · " that follows the name, the dot's span and the
// button's side by side (live 2026-12-12, the same in seven languages):
//   <span><span><span>&nbsp;</span><span aria-hidden="true"> · </span></span>
//     <span><div role="button" tabindex="0"><span>Follow</span></div></span></span>
// On 2026-10-12 the button was the dot span's own next sibling. A verified badge is a button in
// the heading too, with aria-haspopup and no dot before it.
const isDot = (node) => Boolean(node) && normalizeText(node.textContent) === '·'
  && (node.getAttribute('aria-hidden') === 'true' || node.querySelector('[aria-hidden="true"]') !== null);
const afterDot = (button) => isDot(button.previousElementSibling) || isDot(button.parentElement?.previousElementSibling);

// Who the heading names first, by where its first link goes.
function authorOf(heading) {
  const href = heading.querySelector('a[href]')?.getAttribute('href');
  if (!href) return null;
  try {
    const url = new URL(href, 'https://www.facebook.com/');
    return `${url.pathname.replace(/\/+$/, '')}?${url.searchParams.get('id') ?? ''}`.toLowerCase();
  } catch {
    return null;
  }
}

// The "Suggested for you" label as an element of its own in the heading, the way the ad label
// is read (sponsored-dom.js): exact text, never a substring of the heading, so a Page whose
// name holds the words keeps its posts. Links and buttons are the author's name and the
// Follow or Join button, never the label. A separator and what follows it may share the
// element, as a date can.
function suggestedLabel(heading, lang) {
  const label = SUGGESTED_LABELS.get(lang);
  if (!label) return false;
  for (const element of heading.querySelectorAll('*')) {
    if (element.textContent.length > 400) continue;
    const text = normalizeText(visibleText(element, (node) => !node.closest('a[href], button, [role="button"]')))
      .toLowerCase().replace(/^[·•]\s*/, '');
    if (text === label || text.startsWith(`${label} ·`) || text.startsWith(`${label} •`)) return true;
  }
  return false;
}

// What the post's own author heading shows of a suggestion:
//   { name: 'Follow' | 'Join' }  a button with the word for it in the page's language, or, on a
//                                page in another language than English, a button after the dot
//                                in a heading that links a group, which is Join
//   { name: 'Suggested' }        the "Suggested for you" label in the heading, with no button
//                                (#22); the heading alone is read, so the words quoted in the
//                                post's own text never hide it
//   { label, author }            a button after the dot with words this file doesn't know, on a
//                                page in another language than English: Follow if anything
//   null                         neither
// An English page goes by its words alone, so Following stays.
export function headingButton(post) {
  const heading = authorHeading(post);
  if (!heading) return null;
  const lang = pageLanguage(post.ownerDocument);
  const words = WORDS.get(lang);
  let label = null;
  for (const button of heading.querySelectorAll('[role="button"], button')) {
    const text = normalizeText(visibleText(button));
    const name = words?.get(text.toLowerCase());
    if (name) return { name };
    if (lang === 'en' || label || !text || text.length > MAX_LABEL || button.hasAttribute('aria-haspopup') || !afterDot(button)) continue;
    label = text;
  }
  if (suggestedLabel(heading, lang)) return { name: 'Suggested' };
  if (!label) return null;
  if (headingGroups(post).length) return { name: 'Join' };
  const author = authorOf(heading);
  return author ? { label, author } : null;
}

// The Follow or Join button in the post's own author heading, or null. trusted(label) says
// whether words this file doesn't know have earned Follow (createLabelTrust).
export function suggestionButton(post, trusted = () => false) {
  const read = headingButton(post);
  if (!read) return null;
  return read.name ?? (trusted(read.label) ? 'Follow' : null);
}

// Unknown words where Follow sits count once two different authors' posts carry them. One
// author's alone could be a button of their own: Facebook draws a Page's Boost button there for
// whoever runs the Page. note() returns the posts to hide, none until the words are trusted, and
// then the ones that waited along with this one.
export function createLabelTrust() {
  const waiting = new Map();
  const trusted = new Set();
  return {
    has: (label) => trusted.has(label),
    note(label, author, post) {
      if (trusted.has(label)) return [post];
      let entry = waiting.get(label);
      if (!entry) {
        if (waiting.size >= LABELS_KEPT) waiting.delete(waiting.keys().next().value);
        waiting.set(label, entry = { authors: new Set(), posts: [] });
      }
      entry.authors.add(author);
      if (!entry.posts.includes(post) && entry.posts.length < WAITING_KEPT) entry.posts.push(post);
      if (entry.authors.size < 2) return [];
      trusted.add(label);
      waiting.delete(label);
      return entry.posts.includes(post) ? entry.posts : [...entry.posts, post];
    },
  };
}

// The groups the post's author heading links to.
export function headingGroups(post) {
  const heading = authorHeading(post);
  if (!heading) return [];
  return [...heading.querySelectorAll('a[href]')].map((a) => groupInHref(a.getAttribute('href'))).filter(Boolean);
}

const tally = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const summary = (map) => (map.size ? [...map].map(([name, n]) => `${name} ${n}`).join(', ') : 'None yet');

export default {
  id: 'hideSuggestedPosts',
  section: 'feed',
  android: 'Hide suggested and promoted posts',
  title: 'Hide suggested posts',
  description: "Hides posts from Pages, people and groups you don't follow that Facebook mixes into Home and your groups feed. It also takes the group suggestion rows off Home. People you may know has its own switch.",
  default: true,

  setup({ net, router, posts, hider, log, toast, storage, settings, diagnostics, enabled }) {
    const data = new Map();
    const page = new Map();
    const ownGroups = new Set();
    const own = { data: 0, page: 0 };
    const changed = () => diagnostics?.changed();
    const route = () => router?.current();

    if (net) {
      // The runaway guard leaves this switch out (suggestions fill much of Home), but the stories
      // it takes come off the guard's count, so they can't make an ad field look rare. Its own
      // check goes by the buttons, and a row it pauses gives its stories back to the count.
      const checks = suggestionGuard({ router, storage, log, toast, title: 'Hide suggested posts' });
      const rows = markersFor('hideSuggestedPosts').rows;
      guardTakes({ net, router, storage }, (stories) => (enabled() ? checks.guard.takes(stories, rows) : []));
      // A suggestion Facebook drew on the server stays in the data and is hidden on the page.
      const onDrawn = hideDrawnPosts({ posts, hider, router, settings, enabled, reason: 'Suggested', onHide: (signal) => {
        tally(page, signal);
        changed();
      } });
      net.transformResponses(adRule('hideSuggestedPosts', enabled, (fired) => {
        for (const id of fired) tally(data, id);
        changed();
      }, { route, diagnostics, reason: 'Suggested', onDrawn, ...checks }));
      net.transformResponses(ownGroupsRule('hideSuggestedPosts-own-groups', enabled, (groups) => {
        own.data++;
        for (const group of groups) {
          ownGroups.delete(group);
          ownGroups.add(group);
        }
        while (ownGroups.size > OWN_GROUPS_KEPT) ownGroups.delete(ownGroups.values().next().value);
        changed();
      }, { route }));
    }
    // Rule ids and the script's own button names, so Copy report can carry them.
    diagnostics?.add('Suggested posts taken out of the data', () => (net ? summary(data) : "Off: the script can't reach the page's data"), { shareable: true });
    diagnostics?.add('Suggested posts hidden on the page', () => summary(page), { shareable: true });
    diagnostics?.add('Posts from your groups kept despite a Join button', () => `${own.data} in the data, ${own.page} on the page`, { shareable: true });
    if (!posts || !hider) return;

    const trust = createLabelTrust();
    const hide = (element, button) => {
      if (!hider.hide(element, 'Suggested')) return;
      tally(page, button);
      changed();
    };
    const watcher = watchPostChecks({
      posts,
      enabled,
      check(element) {
        if (!FEEDS.routes(route())) return true;
        const read = headingButton(element);
        if (!read) return false;
        if (read.name === 'Join' && headingGroups(element).some((group) => ownGroups.has(group))) {
          own.page++;
          changed();
          return true;
        }
        if (read.name) {
          hide(element, read.name);
          return true;
        }
        const due = trust.note(read.label, read.author, element);
        for (const post of due) if (post.isConnected) hide(post, 'Follow');
        return due.length > 0;
      },
    });

    let on = enabled();
    settings.subscribe(() => {
      if (enabled() === on) return;
      on = enabled();
      watcher.recheckAll();
      if (!on) hider.showAll('Suggested');
    });
  },
};
