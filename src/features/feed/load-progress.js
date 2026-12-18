// Show progress while posts load. With a lot of posts hidden, Home or a group can sit on Facebook's
// gray loading cards with nothing under them while it fetches page after page. Live 2026-11-04
// with every post hidden the page couldn't scroll (1000 of 1000 px), and Facebook still asked for
// five more posts about every seven seconds without any input: 20 posts in 30 seconds, every one
// hidden, and the screen never changed from the same two cards. Nothing was stuck, it just looked
// that way. This writes how many posts were hidden so far on the first of those cards, drawn by a
// ::before like the hidden-post note, so the wait reads as work going on.
//
// A post is hidden one of two ways and both count. The data rules take an edge's node out and
// keep its cursor so paging still works (pruneAds, pruneSeen, pruneFiltered), so an edge in a
// feed answer with a cursor and no node is one of ours: stock Home sent 26 edges in 7 answers,
// every one with a node (live 2026-11-04). The page rules hide drawn posts through the hider.
//
// Each post counts once. Facebook sends a post it thinks you haven't seen again, and one that's
// never drawn never goes on the recentVPVs list each feed request carries, so the same ad came
// back in the very next answer (live 2026-11-04: 10 edges emptied in one visit were 7 posts).
// The edge's deduplication_key, which recentVPVs names posts by as vsid, stays when its node goes.
//
// Nothing is inserted into Facebook's markup. The card only gets an attribute, the same card
// shape on Home and in a group (role=status inside a role=article with no links and no
// aria-posinset, live 2026-11-04), and the attribute comes off again when there's nothing to
// say. A post Facebook is redrawing (after its own X) holds the same card, inside the post.

import { SKIP, walk } from '../../core/json-walk.js';
import { followActive } from '../../core/env.js';
import { plural } from '../../core/i18n.js';
import { NOTE_COLORS } from '../../core/dom/note-colors.js';
import { FEED_PAGES, feedKind, inCardRow, loadingSign, shown } from '../../core/load-watchdog.js';

export const NOTE = 'data-hfw-loading';
const CARDS = '[role="main"] [role="status"][data-visualcompletion="loading-state"]';

// Feed edges in one answer that a rule emptied, by their deduplication_key (null for one without).
// An edge is the first object down any branch with a string cursor, so the comments inside a
// story aren't looked at.
export function emptiedEdges(doc) {
  const emptied = [];
  walk(doc, (value) => {
    if (Array.isArray(value) || typeof value.cursor !== 'string') return undefined;
    if (!value.node || typeof value.node !== 'object') emptied.push(typeof value.deduplication_key === 'string' ? value.deduplication_key : null);
    return SKIP;
  });
  return emptied;
}

// The first of Facebook's loading cards at the end of the feed, or null. A card inside a post is
// that post's own (a video loading, or the post redrawn after its X), not the feed's. So is the
// one a full Stories row keeps at its far end: the line drawn on that 110 px card wrapped into a
// block 121 px tall and stretched the whole row, leaving empty room under the stories (#13, #15).
export function feedCard(doc) {
  for (const card of doc.querySelectorAll(CARDS)) {
    if (shown(card) && !card.closest('[aria-posinset]') && !inCardRow(card) && loadingSign(card)) return card;
  }
  return null;
}

export const noteText = (count) => plural(count, 'Hid {count} post so far. Getting more from Facebook', 'Hid {count} posts so far. Getting more from Facebook');

export function css() {
  return [
    NOTE_COLORS,
    `[${NOTE}]::before { content: attr(${NOTE}); display: block; margin-bottom: 8px; padding: 10px 16px; border: 1px solid var(--hfw-note-border); border-radius: 8px; background: linear-gradient(90deg, var(--hfw-note-bg) 30%, var(--hfw-note-bg-strong) 50%, var(--hfw-note-bg) 70%) 0 0 / 300% 100%; font: 600 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--hfw-note-text); animation: hfw-loading 1.8s linear infinite; }`,
    '@keyframes hfw-loading { from { background-position: 100% 0; } to { background-position: 0 0; } }',
    `@media (prefers-reduced-motion: reduce) { [${NOTE}]::before { animation: none; } }`,
  ].join('\n');
}

export default {
  id: 'showLoadProgress',
  section: 'feed',
  title: 'Show progress while posts load',
  description: "Puts a line above Facebook's gray loading boxes with how many posts were hidden so far. When your settings hide a lot of posts, Home or a group can sit on those boxes while Facebook fetches more five at a time, and the line shows it's still working.",
  default: true,
  webOnly: true,
  css,

  setup({ win, doc, net, router, hider, settings, diagnostics, enabled }) {
    if (!win || !doc || !router) return;
    const onFeed = () => feedKind(router.current()) !== null;
    const live = () => enabled() && onFeed();
    // Counted for the feed that's open. The hider's count runs from the page load, so it's read
    // against where it stood when this feed opened.
    let emptied = new Set();
    let unnamed = 0;
    let base = hider?.hiddenPosts() ?? 0;
    const hidden = () => emptied.size + unnamed + (hider?.hiddenPosts() ?? 0) - base;
    let marked = null;

    function update() {
      const count = hidden();
      const card = live() && count > 0 ? feedCard(doc) : null;
      if (marked && marked !== card) marked.removeAttribute(NOTE);
      marked = card;
      if (!card) return;
      const text = noteText(count);
      if (card.getAttribute(NOTE) !== text) card.setAttribute(NOTE, text);
    }

    let timer = null;
    const schedule = () => {
      if (timer !== null) return;
      timer = win.setTimeout(() => {
        timer = null;
        update();
      }, 200);
    };

    net?.transformResponses({
      id: 'showLoadProgress',
      enabled: live,
      markers: ['"__isFeedUnit"'],
      // Home's first posts come inside the page, later ones in their own answers.
      match: (ctx) => ctx.transport === 'json-parse' || FEED_PAGES.test(ctx.friendlyName ?? ''),
      observe: true,
      transform(data) {
        if (!onFeed()) return;
        const keys = emptiedEdges(data);
        if (!keys.length) return;
        for (const key of keys) {
          if (key === null) unnamed++;
          else emptied.add(key);
        }
        schedule();
      },
    });
    hider?.subscribe(() => { if (live() || marked) schedule(); });
    router.subscribe(() => {
      emptied = new Set();
      unnamed = 0;
      base = hider?.hiddenPosts() ?? 0;
    });
    const Observer = win.MutationObserver ?? globalThis.MutationObserver;
    let observer = null;
    followActive({
      doc,
      root: true,
      active: live,
      start: () => {
        if (observer) return;
        observer = new Observer(() => {
          if (live() || marked) schedule();
        });
        observer.observe(doc, { childList: true, subtree: true });
        schedule();
      },
      stop: () => {
        observer?.disconnect();
        observer = null;
        if (timer !== null) {
          win.clearTimeout(timer);
          timer = null;
        }
        update();
      },
      update: schedule,
      settings,
      router,
    });
    diagnostics?.add('Posts hidden on this feed', () => (live() ? String(hidden()) : 'off'));
  },
};
