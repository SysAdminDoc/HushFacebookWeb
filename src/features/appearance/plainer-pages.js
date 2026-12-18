// Plainer pages (#21): three of Facebook's busier touches toned down, each on a choice of its own.
//
// Colored posts. Live 2026-11-30 in the groups feed, a post written on a colored background draws
// its text inside the post's message block on a box whose own style sets the background (a plain
// color as a gradient of itself, or a t39.10873 photo with background-size: cover), sized to the
// card's width by a padding-top spacer (680 by 383 px) with the text centered over it by an
// absolute, inset-0 flex layer. The text is there twice, each in a div styled
// "color: ...; font-size: 24px; ... text-align: center;":
//   <div data-ad-rendering-role="story_message"><div>
//     <div style="background-color: rgb(17, 17, 17); background-image: linear-gradient(...)">
//       <div aria-hidden="true"><div></div><div><div style="color: ...; text-align: center;"><div>TEXT</div></div></div></div>
//       <div><div style="color: ...; text-align: center;"><div>TEXT</div></div></div>
//       <div></div></div></div></div>
// The copy under aria-hidden is a visibility:hidden one Facebook measures to fit the font size.
// The box is known by its inline background inside the message block, holding a centered text div
// with an inline font size and nothing a photo, video or link card has. 5 of 41 text posts in the
// groups feed had one on 2026-11-03, and no other post there or on Home had an inline background
// in its text (core/filters/page.js). The box, the copy shown and any other copy are marked, and
// CSS takes the background, the spacer and the fixed height away and gives the text the post's
// own color and size, lined up with the page's direction.
//
// Story rings. Live 2026-11-30 in post headers, a profile picture is an svg drawing an <image>
// under a round mask, and one with a story adds a stroked transparent circle to the mask (the gap)
// and another over the picture (the ring, its color from a class), and shrinks the picture
// (x=y=4, 32 px in a 40 px svg):
//   <svg aria-label="Name, view story" role="img"><mask id="a"><circle fill="white" r="20"></circle>
//     <circle fill="transparent" r="17" stroke="black" stroke-width="2"></circle></mask>
//     <g mask="url(#a)"><image x="4" y="4" height="100%" width="100%" style="height: 32px; width: 32px;"></image>
//     <circle r="20"></circle><circle fill="transparent" r="19" stroke-width="2"></circle></g></svg>
// CSS alone does it, with no mark on the page: an svg whose mask holds a stroked transparent circle
// loses both circles, and its picture fills the svg again (x, y, width and height are CSS
// properties for an svg image in Chromium and Firefox, and !important beats the inline size).
// The label's ", view story" is never read. The picture keeps its link, so a click still opens the
// story: the link is Facebook's own and is left alone.
//
// Friends lists. Live 2026-11-30 on a profile's Friends tab (sk=following, and the followers and
// friends lists draw the same cards), each person or Page is a card of a picture link, a column
// with the name's block and then the line about them (work, school, where they live, mutual
// friends), and a "More options" button with a menu:
//   <div><div><span><a aria-hidden="true" href="/pat" tabindex="-1"><img></a></span></div>
//     <div><div><span><a href="/pat"><span dir="auto">Pat Lee</span></a></span></div>
//       <div><span dir="auto"><div><div dir="auto">CEO at Somewhere</div></div></span></div></div>
//     <div><div><div><div aria-haspopup="dialog" aria-label="More options for Pat Lee" role="button"></div></div></div></div></div>
// A verified Page with no line has only the name's block. Cards are found from that button: the
// smallest box around it with a picture link and a name link to the same place, the name's column
// between them. Everything after the name's block in that column is marked, only on those list
// pages (by address), never in a post or a comment.

import { whenBodyReady } from '../../core/env.js';
import { isComment } from '../../core/dom/posts.js';

export const MARK = 'data-hfw-plain';
const DELAY = 150;

export const OPTIONS = [
  { key: 'coloredPosts', label: 'Show colored posts as plain text' },
  { key: 'storyRings', label: 'Hide the story ring around profile pictures' },
  { key: 'listDetails', label: 'Hide the line under names in Friends and Following lists' },
];

// Colored posts.
const MESSAGE = '[data-ad-rendering-role="story_message"], [data-ad-preview="message"]';
const BACKGROUND = /background(?:-color|-image)?\s*:/i;
const CENTERED = /text-align\s*:\s*center/i;
const TEXT_STYLE = 'div[style*="font-size"][style*="text-align"]';
const EMOJI = 'img[src*="/images/emoji.php/"], img[data-hfw-emoji]';
// What a photo, video or link card has and a colored post doesn't.
const MEDIA = 'video, canvas, iframe, a[href*="/photo"], a[href*="/videos/"], a[href*="/reel/"], [role="img"]';

export const COLORED_CSS = `[${MARK}="colored"] { background: none !important; display: block !important; height: auto !important; min-height: 0 !important; max-height: none !important; padding: 0 !important; border-radius: 0 !important; }
[${MARK}="colored"] [aria-hidden="true"]:not([${MARK}="text"] *), [${MARK}="copy"] { display: none !important; }
[${MARK}="colored"] div:not([${MARK}="text"], [${MARK}="text"] div) { position: static !important; inset: auto !important; display: block !important; width: auto !important; height: auto !important; min-height: 0 !important; padding: 0 !important; margin: 0 !important; transform: none !important; background: none !important; }
[${MARK}="text"] { color: var(--primary-text) !important; font-size: 0.9375rem !important; font-weight: 400 !important; font-style: normal !important; line-height: 1.3333 !important; text-align: start !important; padding: 4px 16px 16px !important; }
[${MARK}="text"] * { font-size: inherit !important; line-height: inherit !important; }
[${MARK}="text"] img { width: 16px !important; height: 16px !important; }`;

// Story rings: the svg's mask cuts a gap with a stroked transparent circle only when there's a story.
const RING_SVG = 'svg:has(> mask > circle[fill="transparent"][stroke])';
export const RING_CSS = `${RING_SVG} > mask > circle[fill="transparent"][stroke],
${RING_SVG} > g[mask] > circle[fill="transparent"][stroke-width] { display: none !important; }
${RING_SVG} > g[mask] > image { x: 0 !important; y: 0 !important; width: 100% !important; height: 100% !important; }`;

// Friends lists. The marks only count on a profile, so one left behind elsewhere hides nothing.
export const DETAIL_CSS = `html[data-hfw-route="profile"] [${MARK}="detail"] { display: none !important; }`;
// followings: #21's reporter's Following list address, served to some accounts only (live
// 2026-12-05, the test account gets "This Page Isn't Available" there).
const LISTS = /^(?:followings?|followers|friends(?:_[a-z_]+)?)$/;
const MENU_BUTTON = '[role="main"] [role="button"][aria-haspopup]';
const CARD_EDGE = 'body, [role="main"], [role="feed"], [role="list"], [role="dialog"], [role="article"], [aria-posinset]';
const CARD_LEVELS = 8;

export function plainCss(get) {
  const on = (key) => get(`plainerPages.${key}`);
  return [on('coloredPosts') && COLORED_CSS, on('storyRings') && RING_CSS, on('listDetails') && DETAIL_CSS].filter(Boolean).join('\n');
}

const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

const inComment = (node) => {
  const article = node.closest('[role="article"]');
  return Boolean(article && isComment(article));
};

// For a box in a post's message with its own inline background, the copies of its text: the one
// shown, and any others (the measuring copy), or null when it isn't a colored post's box.
export function coloredParts(box) {
  if (!BACKGROUND.test(box.getAttribute('style') ?? '') || !box.closest(MESSAGE) || inComment(box)) return null;
  if (box.querySelector(MEDIA) || [...box.querySelectorAll('img')].some((img) => !img.matches(EMOJI))) return null;
  const copies = [...box.querySelectorAll(TEXT_STYLE)].filter((div) => CENTERED.test(div.getAttribute('style')) && clean(div.textContent));
  if (!copies.length) return null;
  const view = box.ownerDocument.defaultView;
  const shown = copies.filter((div) => !div.closest('[aria-hidden="true"]') && view?.getComputedStyle?.(div).visibility !== 'hidden');
  // One copy to show, or the drawing isn't the one this knows and is left alone.
  if (shown.length !== 1) return null;
  const [text] = shown;
  return { box, text, others: copies.filter((copy) => copy !== text) };
}

// Whether the route is a profile's or Page's Friends tab list: ?sk=following(s), followers, friends
// or one of its friends_* lists, or the same after the username in the path (/pat/following).
export function onPeopleList(route) {
  if (route?.type !== 'profile') return false;
  if (LISTS.test(route.feed ?? '')) return true;
  const parts = (route.path ?? '').split('/').filter(Boolean);
  return parts.length >= 2 && LISTS.test(parts[parts.length - 1]);
}

// Where a link goes, without the tracking Facebook adds: its path, and the id for profile.php.
function placeOf(link) {
  try {
    const url = new URL(link.getAttribute('href'), 'https://www.facebook.com/');
    return `${url.pathname.replace(/\/+$/, '')}?${url.searchParams.get('id') ?? ''}`;
  } catch {
    return null;
  }
}

// For a card's menu button, the lines after the name in its card, or null when the button isn't
// in a card of picture, name column and button, in that order.
export function cardDetails(button) {
  let card = button.parentElement;
  for (let depth = 0; card && depth < CARD_LEVELS && !card.matches(CARD_EDGE); depth++, card = card.parentElement) {
    const links = [...card.querySelectorAll('a[href]')];
    const picture = links.find((a) => !clean(a.textContent) && a.querySelector('img, image'));
    const place = picture && placeOf(picture);
    const name = place && links.find((a) => a !== picture && clean(a.textContent) && placeOf(a) === place);
    if (name) {
      const column = [...card.children].find((child) => child.contains(name));
      if (!column || column.contains(picture) || column.contains(button)) return null;
      if (!(picture.compareDocumentPosition(column) & 4) || !(column.compareDocumentPosition(button) & 4)) return null;
      const block = [...column.children].find((child) => child.contains(name));
      if (!block) return null;
      const details = [];
      for (let next = block.nextElementSibling; next; next = next.nextElementSibling) details.push(next);
      return details;
    }
    if (card.querySelectorAll('[role="button"][aria-haspopup]').length > 1) return null;
  }
  return null;
}

export function tally(doc) {
  const found = { colored: 0, detail: 0 };
  for (const node of doc.querySelectorAll(`[${MARK}]`)) {
    const kind = node.getAttribute(MARK);
    if (kind in found) found[kind]++;
  }
  return found;
}

const COLORED_KINDS = ['colored', 'text', 'copy'];

// Marks what each wanted kind finds and takes the mark off anything of those kinds that no
// longer has it, or off every one of a kind that's not wanted. Returns the tally.
export function markPlain(doc, { colored = true, details = true } = {}) {
  const wanted = new Map();
  if (colored) {
    for (const message of doc.querySelectorAll(MESSAGE)) {
      for (const box of message.querySelectorAll('div[style*="background"]')) {
        if ([...wanted.keys()].some((node) => node.contains(box))) continue;
        const parts = coloredParts(box);
        if (!parts) continue;
        wanted.set(box, 'colored');
        wanted.set(parts.text, 'text');
        for (const other of parts.others) wanted.set(other, 'copy');
      }
    }
  }
  if (details) {
    for (const button of doc.querySelectorAll(MENU_BUTTON)) {
      if (button.closest('[aria-posinset], [role="article"]')) continue;
      for (const line of cardDetails(button) ?? []) wanted.set(line, 'detail');
    }
  }
  const kinds = [...COLORED_KINDS, 'detail'];
  for (const node of doc.querySelectorAll(kinds.map((kind) => `[${MARK}="${kind}"]`).join(', '))) {
    if (!wanted.has(node)) node.removeAttribute(MARK);
  }
  for (const [node, kind] of wanted) if (node.getAttribute(MARK) !== kind) node.setAttribute(MARK, kind);
  return tally(doc);
}

// option(key) reads a choice, route() is the router's current route.
export function createPlainMarker({ doc, enabled, option = () => true, route = () => null, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let timer = null;
  let observer = null;
  const sync = () => {
    timer = null;
    if (!enabled()) return;
    markPlain(doc, { colored: Boolean(option('coloredPosts')), details: Boolean(option('listDetails')) && onPeopleList(route()) });
  };
  const schedule = () => {
    if (!enabled()) return;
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
    },
    sync,
    schedule,
    marked: () => tally(doc),
  };
}

export default {
  id: 'plainerPages',
  section: 'layout',
  webOnly: true,
  title: 'Plainer pages',
  description: 'Tones down a few busy touches. Posts written on a colored background read as ordinary text and profile pictures lose their story ring, though a click still opens the story. Friends and Following lists can show just the names, without the line about work or school under them.',
  default: false,
  options: OPTIONS.map(({ key, label }) => ({ key, type: 'toggle', label, default: true })),
  css: plainCss,

  setup({ doc, router, settings, diagnostics, enabled, option }) {
    const marker = createPlainMarker({ doc, enabled, option: (key) => option?.(key), route: () => router?.current() });
    const follow = () => {
      if (!enabled()) {
        marker.stop();
        return;
      }
      whenBodyReady(() => { if (enabled()) marker.start(); }, doc);
      marker.schedule();
    };
    whenBodyReady(() => { if (enabled()) marker.start(); }, doc);
    settings?.subscribe(follow);
    router?.subscribe(() => { if (enabled()) marker.schedule(); });
    diagnostics?.add('Plainer pages', () => {
      const { colored, detail } = marker.marked();
      return `colored posts ${colored}, list lines ${detail}`;
    }, { shareable: true });
  },
};
