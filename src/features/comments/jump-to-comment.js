// Go to the comment a link points to. A notification about a comment or a reply opens the post
// with comment_id in its address, and reply_comment_id too for a reply, and Facebook draws the
// post with that comment somewhere in a long list and nothing to say which one it was ("there's
// no way to tell where the new comment is", Reddit, 2026). A comment's own links carry the same
// ids (what posts.js reads, live 2026-10-10), so it's found by them, scrolled to the middle of its
// list once, and outlined for a moment with an animation, so nothing is written on the page.
//
// Ids come as numbers, and some links carry them as base64 "comment:<post>_<comment>" instead, so
// both forms are read on both sides. The search runs for 15 seconds after the address changes,
// while Facebook draws the comments, and ends at once when you scroll, press a key or click, so
// the page never moves under you. Each address is gone to once. While a post is open over the
// page, only the dialog is searched: the feed's copy behind it has comments of its own.

import { followActive } from '../../core/env.js';
import { dialogOpen } from './post-dialog.js';

const LOOK_MS = 15000;
const CHECK_MS = 150;
const FLASH_MS = 2600;
const COMMENT = '[role="article"]';
const INPUTS = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
const ACCENT = '138, 191, 255';

// A comment id from a link's parameter: the number itself, or the last number of a base64
// "comment:<post>_<comment>". null when it's neither.
export function commentIdOf(value, win = globalThis) {
  if (!value) return null;
  if (/^\d+$/.test(value)) return value;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value) || typeof win.atob !== 'function') return null;
  try {
    return win.atob(value.replace(/-/g, '+').replace(/_/g, '/')).match(/^comment:\d+_(\d+)$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

// The comment an address points to: the reply when it names one, else the comment.
export function targetOf(href, win = globalThis) {
  let url;
  try {
    url = new URL(href, 'https://www.facebook.com/');
  } catch {
    return null;
  }
  return commentIdOf(url.searchParams.get('reply_comment_id'), win) ?? commentIdOf(url.searchParams.get('comment_id'), win);
}

// The drawn comment whose own links (not a reply's inside it) point to target.
export function findComment(doc, target, win = globalThis) {
  const scopes = dialogOpen(doc) ? [...doc.querySelectorAll('[role="dialog"]')] : [doc];
  for (const scope of scopes) {
    for (const link of scope.querySelectorAll(`${COMMENT} a[href*="comment_id="]`)) {
      if (targetOf(link.getAttribute('href'), win) === target) return link.closest(COMMENT);
    }
  }
  return null;
}

function flash(comment) {
  const edge = (alpha) => ({ outline: `3px solid rgba(${ACCENT}, ${alpha})`, outlineOffset: '-3px' });
  try {
    comment.animate?.([edge(0.95), edge(0.95), edge(0)], { duration: FLASH_MS, easing: 'ease-in' });
  } catch {
    // The scroll already shows the comment.
  }
}

export function createCommentJump({ doc, win, onJump, lookMs = LOOK_MS }) {
  let search = null;
  let done = null;

  function end() {
    if (!search) return;
    search.observer?.disconnect();
    win.clearTimeout(search.timer);
    win.clearTimeout(search.pending);
    for (const type of INPUTS) doc.removeEventListener(type, end, true);
    search = null;
  }

  function look() {
    if (!search) return;
    search.pending = null;
    const comment = findComment(doc, search.target, win);
    if (!comment) return;
    end();
    comment.scrollIntoView?.({ block: 'center' });
    flash(comment);
    onJump?.();
  }

  function soon() {
    if (search && !search.pending) search.pending = win.setTimeout(look, CHECK_MS);
  }

  function go(href = doc.location?.href) {
    if (!href || href === done) return;
    done = href;
    end();
    const target = targetOf(href, win);
    if (!target || !doc.body) return;
    search = { target, pending: null, observer: null, timer: win.setTimeout(end, lookMs) };
    search.observer = new win.MutationObserver(soon);
    search.observer.observe(doc.body, { childList: true, subtree: true });
    for (const type of INPUTS) doc.addEventListener(type, end, { capture: true, passive: true });
    look();
  }

  return { go, stop: end, looking: () => Boolean(search) };
}

export default {
  id: 'jumpToComment',
  section: 'comments',
  title: 'Go to the comment a link points to',
  description: 'When a notification or a link opens a post at a comment or a reply, scrolls to that comment and outlines it for a moment, so you can see which one it is.',
  default: false,
  webOnly: true,

  setup({ doc, win, router, settings, diagnostics, enabled }) {
    if (!doc || !win) return;
    let jumps = 0;
    const jump = createCommentJump({
      doc, win,
      onJump: () => {
        jumps++;
        diagnostics?.changed();
      },
    });
    diagnostics?.add('Comments gone to from a link', () => String(jumps));
    followActive({ doc, active: enabled, start: () => jump.go(), update: () => jump.go(), stop: jump.stop, settings, router });
  },
};
