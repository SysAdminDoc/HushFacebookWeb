// Hushfacebook's Hide the video comment box on Android (2026-10-21) takes the Add a comment bar off
// its full-screen video viewer. The web's viewer is the page a video opens on: /<page>/videos/<id>/,
// where /watch/?v= lands too. Live 2026-10-22 signed out on a NASA video, the video sits in the
// WatchPermalinkVideo pagelet with its description under it, and the column beside them holds the
// post, its comments and, signed in, the box for writing one. That column is a sibling of one of
// the pagelet's first few ancestors (its parent's, live), and the more-videos list under them is a
// role=main of its own, beside the pagelet's fifth ancestor. The search for the column stops there,
// so when comments are off and the column holds neither comments nor a box, the boxes on the
// more-videos posts stay, like every other comment box. The box is the one posts use
// (hide-comment-stickers.js): a form[role=presentation] around a contenteditable text box. Works in
// content mode.
//
// Live 2026-11-03 signed in, the same address draws no pagelets at all: the video fills a role=main
// and the column is a role=complementary beside it, the post and its comments with the box pinned
// under them, the account's picture to its left. Hiding the form alone left that picture and the
// box's padding behind, so what hides is the box's row: its outermost wrapper with no words of its
// own beyond the box's, short of the column.

import { followActive } from '../../core/env.js';

export const MARK = 'data-hfw-video-comment-box';
const VIDEO = '[data-pagelet="WatchPermalinkVideo"]';
const FORMS = 'form[role="presentation"]';
const LEVELS = 4;
const DELAY = 200;

export const HIDE_VIDEO_COMMENT_BOX_CSS = `[${MARK}] { display: none !important; }`;

// The more-videos list, or a feed's posts: the column is never as far out as these.
const OUTSIDE = '[role="main"], [aria-posinset]';

const isBox = (form) => Boolean(form.querySelector('[role="textbox"][contenteditable="true"]'));
const boxesIn = (root) => [...root.querySelectorAll(FORMS)].filter(isBox);
const outside = (el) => el.matches(OUTSIDE) || Boolean(el.querySelector(OUTSIDE));

// The column beside a video viewer's video: going up from its pagelet, the first sibling that holds
// comments or a comment box, short of the level the more-videos list sits on. Signed in, the
// role=complementary beside a role=main that holds a video and no feed posts.
export function commentColumns(doc) {
  const columns = [];
  for (const video of doc.querySelectorAll(VIDEO)) {
    let node = video;
    let column = null;
    for (let level = 0; !column && node.parentElement && level < LEVELS; level++, node = node.parentElement) {
      const siblings = [...node.parentElement.children].filter((sibling) => sibling !== node);
      if (siblings.some(outside)) break;
      column = siblings.find((sibling) => sibling.querySelector('[role="article"]') || boxesIn(sibling).length) ?? null;
    }
    if (column) columns.push(column);
  }
  for (const side of doc.querySelectorAll('[role="complementary"]')) {
    const main = [...(side.parentElement?.children ?? [])].find((sibling) => sibling.matches('[role="main"]'));
    if (main?.querySelector('video') && !main.querySelector('[aria-posinset]') && !columns.includes(side)) columns.push(side);
  }
  return columns;
}

// The box's row: going up from the form while the wrapper holds no words but the box's own.
export function rowOf(form, column) {
  const words = form.textContent.trim();
  let node = form;
  while (node.parentElement && node.parentElement !== column && node.parentElement.textContent.trim() === words) node = node.parentElement;
  return node;
}

// Marks the rows of the comment boxes beside a video, and lets go of any that aren't one any more.
// Returns how many it newly marked.
export function markVideoCommentBoxes(doc) {
  const rows = new Set();
  for (const column of commentColumns(doc)) {
    for (const form of boxesIn(column)) rows.add(rowOf(form, column));
  }
  for (const row of doc.querySelectorAll(`[${MARK}]`)) {
    if (!rows.has(row)) row.removeAttribute(MARK);
  }
  let marked = 0;
  for (const row of rows) {
    if (row.hasAttribute(MARK)) continue;
    row.setAttribute(MARK, '');
    marked++;
  }
  return marked;
}

export function createVideoCommentBoxHider({ doc, enabled, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let timer = null;
  let observer = null;
  let hidden = 0;

  function sync() {
    timer = null;
    if (!enabled()) {
      for (const form of doc.querySelectorAll(`[${MARK}]`)) form.removeAttribute(MARK);
      return;
    }
    hidden += markVideoCommentBoxes(doc);
  }

  const schedule = () => {
    timer ??= setTimer(sync, DELAY);
  };

  return {
    start() {
      if (observer || !doc.body) return;
      const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      observer = new Observer(() => {
        if (enabled()) schedule();
      });
      observer.observe(doc.body, { childList: true, subtree: true });
      sync();
    },
    stop() {
      observer?.disconnect();
      observer = null;
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      sync();
    },
    sync,
    schedule,
    hidden: () => hidden,
  };
}

export default {
  id: 'hideVideoCommentBox',
  section: 'comments',
  android: 'Hide the video comment box',
  title: 'Hide the video comment box',
  description: 'When a video opens on its own page, with its comments beside it, the box for writing a comment there goes away. Comment boxes under posts stay.',
  default: false,
  css: HIDE_VIDEO_COMMENT_BOX_CSS,

  setup({ doc, settings, diagnostics, enabled }) {
    const hider = createVideoCommentBoxHider({ doc, enabled });
    followActive({
      doc,
      active: enabled,
      start: () => hider.start(),
      stop: () => hider.stop(),
      update: () => hider.schedule(),
      settings,
    });
    diagnostics?.add('Video comment boxes hidden', () => String(hider.hidden()));
  },
};
