// Clean up Reels, as Hushfacebook does on Android. The reel viewer draws the reel's name, a Follow
// button, its audio and caption in one block over the bottom of the video. Live 2026-10-11 (run 54)
// that block is an absolutely placed box inside the player's role=group, the box that holds the
// author's h2, and the video itself sits outside the group, two levels up. The Follow button is in the h2's row
// after a hidden " · ", a role=button whose label holds the author's name ("Follow <name>" in
// English), which finds it in any language. Works in content mode.
//
// The audio line under the name ("<name> · Original audio", or the song) was live 2026-10-22 the
// box right after the name's row, five levels up from the h2: a box whose one role=button has no
// label and holds the music note (an <i>) and a span. The caption sits further out, and its See
// more and Hide translation buttons hold no icon. Android hides the same line (754f4570). Its
// other reel switch, Hide Save, has nothing to take here: the web viewer's side buttons are Like,
// Comment, Share and Menu, and Save reel sits inside that Menu.

import { followActive } from '../../core/env.js';

export const MARK = 'data-hfw-reel';
const DELAY = 150;

export const CLEAN_REELS_CSS = (get) => [
  get('cleanUpReels.follow') ? `[${MARK}="follow"] { display: none !important; }` : '',
  get('cleanUpReels.audio') ? `[${MARK}="audio"] { display: none !important; }` : '',
  // Only where there's a pointer to hover with. On a touch screen the caption stays. Keyboard focus
  // inside the reel shows it too, so a keyboard user can see the button Tab lands on. Only the
  // keyboard's (:focus-visible), so a click on See more doesn't keep it up once the pointer goes.
  get('cleanUpReels.caption') ? `@media (hover: hover) {\n[${MARK}="overlay"] { transition: opacity 0.2s ease; }\n[${MARK}="player"]:not(:hover):not(:has(:focus-visible)) [${MARK}="overlay"] { opacity: 0 !important; }\n}` : '',
].filter(Boolean).join('\n');

const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

// The reel's player group for an author heading, or null when the heading isn't a reel's. Live
// (run 56) the video sits two levels above the group, in a box that holds this reel alone. A box
// with a video and more than one heading is a list of reels, so its headings aren't taken.
const VIDEO_LEVELS = 3;

export function playerOf(heading) {
  const group = heading.closest('[role="group"]');
  if (!group) return null;
  let node = group.parentElement;
  for (let level = 0; node && level < VIDEO_LEVELS; level++, node = node.parentElement) {
    if (node.querySelector('video')) return node.querySelectorAll('h2').length === 1 ? group : null;
  }
  return null;
}

// The block over the video: the heading's nearest absolutely placed ancestor inside the player.
export function overlayOf(heading, player, styleOf) {
  for (let node = heading.parentElement; node && node !== player; node = node.parentElement) {
    if (styleOf(node).position === 'absolute') return node;
  }
  return null;
}

// The Follow button and its " · " in front, as one element to hide. Other buttons can carry the
// name too, so the one nearest the heading wins: live it shares the heading's row.
export function followOf(heading, player) {
  const name = clean(heading.querySelector('a')?.textContent);
  if (!name) return null;
  const isFollow = (candidate) => {
    const label = clean(candidate.getAttribute('aria-label'));
    return label !== name && label.includes(name) && !candidate.closest('h2');
  };
  let button = null;
  for (let scope = heading.parentElement; scope && !button; scope = scope === player ? null : scope.parentElement) {
    button = [...scope.querySelectorAll('div[role="button"][aria-label]')].find(isFollow) ?? null;
  }
  if (!button) return null;
  const hasDot = (node) => [...node.querySelectorAll('span[aria-hidden="true"]')].some((span) => !button.contains(span));
  let node = button;
  while (node.parentElement && node.parentElement !== player && !node.parentElement.contains(heading)) {
    node = node.parentElement;
    if (hasDot(node)) return node;
  }
  return button;
}

// The audio line: the first box after one of the heading's boxes, up to the block over the video,
// whose only button is unlabelled and holds an icon and a span.
export function audioOf(heading, bound) {
  const isAudio = (box) => {
    const buttons = box.querySelectorAll('[role="button"]');
    return buttons.length === 1 && !buttons[0].hasAttribute('aria-label') && Boolean(buttons[0].querySelector('i')) && Boolean(buttons[0].querySelector('span'));
  };
  for (let node = heading; node && node !== bound; node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (isAudio(next)) return next;
    }
  }
  return null;
}

export function markReels(doc, styleOf) {
  let marked = 0;
  const mark = (element, kind) => {
    if (!element || element.getAttribute(MARK) === kind) return;
    element.setAttribute(MARK, kind);
    marked++;
  };
  for (const heading of doc.querySelectorAll('[role="group"] h2')) {
    if (!heading.querySelector('a')) continue;
    const player = playerOf(heading);
    if (!player) continue;
    mark(player, 'player');
    const overlay = overlayOf(heading, player, styleOf);
    mark(overlay, 'overlay');
    mark(followOf(heading, player), 'follow');
    mark(audioOf(heading, overlay ?? player), 'audio');
  }
  return marked;
}

// onReels says whether the page is a reel's. Anywhere else nothing is looked at, so a long feed
// isn't searched for reel headings every time it grows.
export function createReelCleaner({ doc, enabled, styleOf, onReels = () => true, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let timer = null;
  let observer = null;
  let marked = 0;
  const wanted = () => enabled() && onReels();
  const sync = () => {
    timer = null;
    if (wanted()) marked += markReels(doc, styleOf);
  };
  const schedule = () => {
    if (!wanted()) return;
    timer ??= setTimer(sync, DELAY);
  };
  return {
    start() {
      if (observer || !doc.body) return;
      const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      observer = new Observer(() => {
        if (wanted()) schedule();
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
    },
    sync,
    schedule,
    marked: () => marked,
  };
}

export default {
  id: 'cleanUpReels',
  section: 'reels',
  android: 'Clean up Reels',
  title: 'Clean up Reels',
  description: "Takes the Follow button off reels, and keeps a reel's name and caption off the video until you point at it. It can also hide the line that names a reel's sound.",
  default: false,
  options: [
    { key: 'follow', type: 'toggle', label: 'Hide the Follow button', default: true },
    { key: 'caption', type: 'toggle', label: 'Show the name and caption only when you point at the reel', default: true },
    { key: 'audio', type: 'toggle', label: 'Hide the audio line', default: false },
  ],
  css: CLEAN_REELS_CSS,

  setup({ doc, win, settings, diagnostics, enabled, router }) {
    const view = win ?? doc.defaultView;
    const styleOf = (element) => view.getComputedStyle(element);
    // The reel viewer lives at /reel/ and /reels/. Without a router (a paused tab) it looks everywhere.
    const onReels = () => !router || router.current()?.type === 'reel';
    const cleaner = createReelCleaner({ doc, enabled, styleOf, onReels });
    followActive({
      doc,
      active: () => enabled() && onReels(),
      start: () => cleaner.start(),
      stop: () => cleaner.stop(),
      update: () => cleaner.schedule(),
      settings,
      router,
    });
    diagnostics?.add('Reel parts tidied', () => String(cleaner.marked()));
  },
};
