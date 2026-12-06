// Hide old posts (#20): keeps posts older than the age you pick out of Home, the way Reddit's
// time filter does.
//
// What Facebook sends (feed answers captured 2026-10-11, tests/fixtures/CometNewsFeedPaginationQuery
// .jsonl and home-data-sjs.jsonl, scrubbed, so their times are stand-ins): each feed story is an
// edge {cursor, node: {__typename: 'Story', creation_time, comet_sections, ...}}. creation_time is
// in seconds and equals comet_sections.timestamp.story.creation_time, the time the post's header
// shows (Show full post dates reads the same field). A share holds the post it shares under
// attached_story, and again inside comet_sections.content, each with the original's own time,
// older or newer than the share. The header shows the share's time, so only the edge's own node
// is read, never anything under it.
//
// An old story's edge loses node and rendering_strategy and keeps its cursor and every other key,
// the way the ad rules empty one (ad-markers.js), so Facebook still pages on from it.
//
// Home's first screen is drawn on the server from the page's inline data, and React hydrates those
// posts from it: an edge taken out there throws React error #418 and Facebook draws Home again
// (live 2026-11-03 and 2026-11-04 for suggestions and seen posts). So, as Hide sponsored posts does
// through drawn-posts.js, the edges in the inline answer (drawnEdges) keep their node, and the
// page hides those posts instead, by their place in the feed (aria-posinset counts edges from 1)
// and who posted them. Each place keeps its story's time, so picking another age hides or shows
// those posts again at once. Edges streamed in or fetched later are React's own to draw, and go.
//
// Home and its Feeds filters (/?filter=<value>&sk=h_chr, the same Home route) only. The groups
// feed is left alone: it orders posts by new activity, so an older post there is usually back
// because people are commenting on it now, and #20 asks about Home. Units that aren't a Story
// (the row of reels, People you may know, group suggestions) carry no time of their own and stay.
// No pinned post or memory came up in the captures (throwbackStyles was null on every
// attachment). A memory someone shares is a share, so it counts from the day it was shared.

import { walk, SKIP } from '../../core/json-walk.js';
import { later } from '../../core/net/payload.js';
import { watchPostChecks } from '../../core/dom/post-checks.js';
import { storyFields } from '../../core/filters/story.js';
import { t } from '../../core/i18n.js';
import { drawnEdges, hideOnPage, inScope, matchId } from './ad-markers.js';
import { drawnHere } from './drawn-posts.js';

export const DAY = 24 * 60 * 60;
export const AGES = [1, 3, 7, 30];
export const DEFAULT_AGE = 3;
export const REASON = 'Old';
export const MARKERS = ['"creation_time":'];

// Home and its Feeds filters: Home's feed answer, and inline data on a Home address.
export const HOME_FEED = {
  queries: /^CometNewsFeedPaginationQuery$/,
  routes: (route) => route?.type === 'home' && !route.permalink,
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const seconds = (value) => (Number.isFinite(value) && value > 0 ? value : null);

export const ageDays = (value) => (AGES.includes(Number(value)) ? Number(value) : DEFAULT_AGE);
// The oldest creation_time that stays, in seconds.
export const cutoffFor = (days, now) => now - ageDays(days) * DAY;

// The time a feed story went up, as its header shows it: its own creation_time, or its timestamp
// section's when Facebook leaves the first out. null for anything else.
export function storyTime(node) {
  if (!isObject(node) || node.__typename !== 'Story' || !isObject(node.comet_sections)) return null;
  return seconds(node.creation_time) ?? seconds(node.comet_sections.timestamp?.story?.creation_time);
}

// Each feed edge in doc (a cursor and a node) whose story went up before cutoff is emptied, apart
// from the ones keep(edge) says yes to. Nothing inside an edge is looked at as an edge of its own,
// so a shared post or a unit's own items never count. report(edge, time) hears each one before it
// goes. Returns how many went.
export function pruneOld(doc, cutoff, { keep, report } = {}) {
  let dropped = 0;
  walk(doc, (value) => {
    if (Array.isArray(value) || !('cursor' in value) || !isObject(value.node)) return undefined;
    const time = storyTime(value.node);
    if (time === null || time >= cutoff || keep?.(value)) return SKIP;
    report?.(value, time);
    delete value.node;
    delete value.rendering_strategy;
    dropped++;
    return SKIP;
  });
  return dropped;
}

// The stories Facebook drew on the server, each with its place, time and posters, for the page.
export function drawnStories(drawn) {
  const stories = [];
  for (const [edge, place] of drawn) {
    const time = storyTime(edge.node);
    if (time !== null) stories.push({ place, time, posters: storyFields(edge.node).posters });
  }
  return stories;
}

const signalFor = (days) => (days === 1 ? 'over 1 day' : `over ${days} days`);

// A GraphQL answer Facebook fetched, line by line, goes through JSON.parse too, as {data,
// extensions} itself. Only the page's inline blobs (a require list holding such an answer) were
// drawn on the server. Edges in a fetched answer are React's own to draw, so they can go even
// when the answer's name isn't one HOME_FEED knows (a Feeds filter's, should it have its own).
const isAnswer = (doc) => isObject(doc) && 'data' in doc && 'extensions' in doc;

// The network rule. cutoff() is the oldest time that stays. onDrop(count) hears how many edges
// went from one answer, onDrawn(stories) gets the drawn ones (drawnStories) for the page to hide.
// A drawn edge always keeps its node, with or without a page to hide it on, since taking it out
// costs Facebook's whole first screen.
export function oldPostsRule({ enabled, cutoff, days = () => DEFAULT_AGE, route, onDrop, onDrawn, diagnostics }) {
  return {
    id: 'hideOldPosts',
    enabled,
    markers: MARKERS,
    match: (ctx) => ctx.transport === 'json-parse' || ctx.path.startsWith('/api/graphql'),
    transform(doc, ctx, stage) {
      // transformDocumentLine doesn't ask enabled(), so the rule asks itself.
      if (!enabled() || !inScope({ scope: HOME_FEED }, ctx, route)) return false;
      const drawn = ctx.transport === 'json-parse' && !isAnswer(doc) ? drawnEdges(doc) : null;
      const stories = drawn?.size && onDrawn ? drawnStories(drawn) : [];
      const keep = drawn?.size ? (edge) => drawn.has(edge) && (onDrawn ? hideOnPage(edge) : true) : undefined;
      const decisions = [];
      const signal = signalFor(days());
      const count = pruneOld(doc, cutoff(), {
        keep,
        report: (edge) => decisions.push({ post: matchId(edge), rule: REASON, signal, layer: 'data' }),
      });
      if (!count && !stories.length) return false;
      later(stage, () => {
        for (const decision of decisions) diagnostics?.decide(decision);
        if (count) onDrop?.(count);
        if (stories.length) onDrawn(stories);
      });
      return count > 0;
    },
  };
}

// Which feed a drawn place belongs to: Home and each Feeds filter number their posts from 1.
export function feedOf(route) {
  if (!route) return null;
  let filter = '';
  try {
    filter = new URL(route.href).searchParams.get('filter') ?? '';
  } catch {
    // An address that doesn't parse names Home itself.
  }
  return `${route.path}?${filter}`;
}

// The page half: hides a drawn post whose story is older than cutoff() by its place, the way
// drawn-posts.js does for ads. Returns the onDrawn callback for oldPostsRule, and recheck() for a
// changed age, or null without a page to hide posts on.
export function hideOldDrawn({ posts, hider, router, enabled, cutoff, name, onHide, schedule, cancel }) {
  if (!posts || !hider || !router) return null;
  const places = new Map();
  const counted = new WeakSet();
  let loaded = null;

  const watcher = watchPostChecks({
    posts,
    enabled,
    schedule,
    cancel,
    check(element) {
      // The data can come after the post is drawn, so the retries wait for it.
      if (!places.size) return false;
      if (feedOf(router.current()) !== loaded) return true;
      const drawn = places.get(Number(element.getAttribute('aria-posinset')));
      if (!drawn || drawn.time >= cutoff()) return true;
      const here = drawnHere(element, drawn.posters);
      if (here === null) return false;
      if (here && hider.hide(element, REASON, undefined, undefined, name) && !counted.has(element)) {
        counted.add(element);
        onHide?.();
      }
      return true;
    },
  });

  return {
    onDrawn(stories) {
      loaded ??= feedOf(router.current());
      for (const { place, time, posters } of stories) places.set(place, { time, posters });
      watcher.recheckAll();
    },
    // Switched off or given another age: the posts come back, and the ones still too old go again.
    recheck() {
      hider.showAll(REASON);
      if (enabled()) watcher.recheckAll();
    },
  };
}

export default {
  id: 'hideOldPosts',
  section: 'filters',
  webOnly: true,
  title: 'Hide old posts',
  description: 'Keeps posts older than the age you pick out of Home and its Feeds. A share counts from when it was shared, not from the post it shares.',
  default: false,
  needsPage: true,
  options: [
    {
      key: 'days', type: 'select', label: 'Hide posts older than', default: DEFAULT_AGE,
      choices: AGES.map((n) => ({ value: n, label: n === 1 ? '1 day' : `${n} days` })),
    },
  ],

  setup({ net, router, posts, hider, settings, diagnostics, enabled, option, now = () => Date.now() / 1000 }) {
    if (!net) return;
    const days = () => ageDays(option('days'));
    const cutoff = () => cutoffFor(days(), now());
    let dropped = 0;
    let hidden = 0;
    const changed = () => diagnostics?.changed();
    const page = hideOldDrawn({
      posts, hider, router, enabled, cutoff,
      name: () => t('Old post'),
      onHide: () => {
        hidden++;
        changed();
      },
    });
    net.transformResponses(oldPostsRule({
      enabled,
      cutoff,
      days,
      route: () => router?.current(),
      diagnostics,
      onDrop: (count) => {
        dropped += count;
        changed();
      },
      onDrawn: page?.onDrawn,
    }));
    diagnostics?.add('Old posts kept out', () => `${dropped} taken out of the data, ${hidden} hidden on the page`);

    let last = JSON.stringify([enabled(), days()]);
    settings?.subscribe(() => {
      const next = JSON.stringify([enabled(), days()]);
      if (next === last) return;
      last = next;
      page?.recheck();
    });
  },
};
