// Hide counts. Live 2026-10-22 on Home and a post page, Facebook draws a post's counts inside its
// Like, Comment and Share buttons, next to the icon:
//   <div role="button" aria-label="Like"><div><div><span><i data-visualcompletion="css-img"></i></span><div></div></div>
//     <div><span>47.8K</span></div></div></div>
// The reaction preview is a toolbar of reaction pictures after those buttons ("See who reacted to
// this"), each one a button labelled with its count ("Like: 31K people"). A comment's reactions
// are one button of pictures labelled "151 reactions; see who reacted to this". Reaction pictures
// are 16 or 18 pixel `img[role=presentation]` drawn from data:image/svg+xml, where people's
// pictures and photos come from Facebook's photo servers.
// Each is found by its shape and its digits rather than English words, so it works in any
// language. Only what's drawn is hidden: Facebook's data keeps its counts, since the comment count
// also decides whether "View more comments" shows. The buttons stay and keep working, and your own
// reaction still shows on the Like button. Works in content mode.
// The reel viewer (/reel/, where /watch/ lands now too) draws its own buttons, live 2026-10-22: Like,
// Comment, Share and Menu stacked in a column beside the video, each with an svg icon where a
// post's have an <i> (React, next to Like, keeps an <i>). A count is the whole of its button's text, in
// its own box under the icon. The column is up to three levels above a button's parent, since Like
// shares a box with React, and seven levels above the column is the box holding it and the reel's
// one video. The next card down is drawn the same way before you get to it.
//
// Live 2026-11-30 on Home, the row is drawn with Facebook's own language-free markers inside the
// buttons, and Like shares a box with React (an svg button) while Comment and Share get one each:
//   <div><div><div role="button" aria-label="React with Like to Pat's post"><div><div><span><i ...></i></span>
//       <div data-ad-rendering-role="like_button"></div></div></div></div>
//     <div role="button" aria-label="React to Pat's post"><svg>...</svg></div></div>
//   <div><div role="button" aria-label="Comment on Pat's post">... comment_button ...</div></div>
//   <div><div role="button" aria-label="Share Pat's post">... share_button ...</div></div>
//   <div><span role="toolbar" aria-label="See who reacted to this"><div role="button" aria-label="Like"><img ...></div></span></div></div>
// The preview's buttons there are labelled with the reaction's name alone, no number, so a toolbar
// of reaction pictures also counts when it sits beside a post's row of buttons (a reaction picker
// that opens over the page is never inside a post's row).
// A comment's own buttons, live 2026-11-30, are the other way round: Like is an svg thumb and React
// an <i>, the two alone in a box of their own beside Downvote, Reply and the reactions button:
//   <div><span><div><span><div><div role="button" aria-label="Like"><svg><title>Like</title>...</svg></div></div>
//     <div role="button" aria-label="React"><i data-visualcompletion="css-img"></i></div></span></div></span></div>
// The Like and React choices hide that box, so Comment, Share and Reply close up with no gap. They're
// found by the pairing of icons in their box, never by the words.

import { whenBodyReady } from '../../core/env.js';
import { isComment } from '../../core/dom/posts.js';

export const MARK = 'data-hfw-count';
const DELAY = 150;
const ICON = 'i[data-visualcompletion="css-img"]';
// Facebook's short counts: 12, 1,234, 1 234 (\s covers the no-break spaces), 47.8K, 1,2 mil, 2,3 tys., 1.2万,
// Arabic's own separators (١٫٢ ألف, ١٬٢٣٤) and a word in front (elfu 1.2).
const COUNT = /^(?:[^\p{Nd}\s.,]{1,5}\s)?\p{Nd}[\p{Nd}\s.,'\u066B\u066C]*(?:[^\p{Nd}\s.,\u066B\u066C]{1,5}\.?)?$/u;
const DIGIT = /\p{Nd}/u;
// Bars and menus that carry their own counts (Hide tab badges has those).
const AWAY = '[role="banner"], [role="navigation"]';
// A post's row: Like, Comment and Share, sometimes Send, with Facebook's icons.
const ROW_BUTTONS = [3, 5];
const ROW_DEPTH = 2;
const PICTURE = 'i, svg, img, video, canvas, [style*="background-image"]';
const REACTION = 'img[src^="data:image/"], img[src*="/rsrc.php/"]';
// A reel's column: Like, Comment, Share and Menu, with room for two more.
const BAR_BUTTONS = [4, 6];
const BAR_DEPTH = 4;
const CARD_LEVELS = 8;
// What a reel's own box never holds, so a column of chat heads or the top bar's buttons on a page
// with one video playing in the feed isn't taken for one.
const PAGE = '[role="banner"], [role="navigation"], [role="main"], [role="complementary"], [aria-posinset]';

export const KINDS = [
  { kind: 'post', option: 'posts', label: 'Hide counts on posts' },
  { kind: 'preview', option: 'preview', label: 'Hide the reaction preview on posts' },
  { kind: 'comment', option: 'comments', label: 'Hide the reaction preview on comments' },
  { kind: 'reel', option: 'reels', label: 'Hide counts on reels' },
];

// The Like and React buttons, on a mark of their own. Off to start, so turning on Hide counts never
// takes a button away by surprise.
export const BUTTONS = 'data-hfw-react';
export const BUTTON_KINDS = [
  { kind: 'post', option: 'likePosts', label: 'Hide the Like and React buttons on posts' },
  { kind: 'comment', option: 'likeComments', label: 'Hide the Like and React buttons on comments' },
];
const LIKE = '[data-ad-rendering-role="like_button"]';

export function countsCss(get) {
  const shown = [
    ...KINDS.filter(({ option }) => get(`hideCounts.${option}`)).map(({ kind }) => `[${MARK}="${kind}"]`),
    ...BUTTON_KINDS.filter(({ option }) => get(`hideCounts.${option}`)).map(({ kind }) => `[${BUTTONS}="${kind}"]`),
  ];
  return shown.length ? `${shown.join(',\n')} { display: none !important; }` : '';
}

// Direction marks and other invisible format characters come and go around numbers in
// right-to-left pages.
const clean = (text) => (text ?? '').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();

// The node to hide for one inside a button or comment: the highest one above it that holds
// nothing else (no icon, picture or other text), so no empty box is left behind.
function holderOf(node, stop) {
  let holder = node;
  while (holder.parentElement && holder.parentElement !== stop && clean(holder.parentElement.textContent) === clean(holder.textContent)
    && !holder.parentElement.querySelector(PICTURE)) {
    holder = holder.parentElement;
  }
  return holder;
}

// The single thing a node sits in, up to two levels, so a toolbar or bubble takes its wrapper
// with it but never a comment's words beside it.
const alone = (node) => [...node.parentElement.childNodes].every((child) => child === node || (child.nodeType !== 1 && !clean(child.textContent)));

function soleHolder(node, stop) {
  let holder = node;
  for (let depth = 0; depth < 2 && holder.parentElement && holder.parentElement !== stop && alone(holder); depth++) {
    holder = holder.parentElement;
  }
  return holder;
}

// Whether a button sits in a post's row of buttons: three to five with Facebook's icons, in its
// parent or the one above (Like shares a parent with React, the others have one each), and not
// a video player's controls drawn over the video beside them.
export function inButtonRow(button) {
  let node = button.parentElement;
  for (let depth = 0; node && depth < ROW_DEPTH; depth++, node = node.parentElement) {
    const buttons = new Set([...node.querySelectorAll(ICON)].map((icon) => icon.closest('[role="button"]')).filter(Boolean));
    if (buttons.size >= ROW_BUTTONS[0] && buttons.size <= ROW_BUTTONS[1]) return !(node.parentElement ?? node).querySelector('video');
  }
  return false;
}

const svgButtons = (node) => new Set([...node.querySelectorAll('svg')].map((svg) => svg.closest('[role="button"]')).filter(Boolean));

// Whether a button sits in a reel's column: four to six buttons with svg icons and no video, and
// a few levels above it a box holding just one video, the reel's, and none of the page around it.
export function inReelBar(button) {
  let bar = button.parentElement;
  for (let depth = 0; bar; depth++, bar = bar.parentElement) {
    if (depth === BAR_DEPTH || bar.querySelector('video')) return false;
    const size = svgButtons(bar).size;
    if (size >= BAR_BUTTONS[0] && size <= BAR_BUTTONS[1]) break;
  }
  let card = bar?.parentElement;
  for (let level = 0; card && level < CARD_LEVELS; level++, card = card.parentElement) {
    const videos = card.querySelectorAll('video').length;
    if (videos) return videos === 1 && !card.querySelector(PAGE);
  }
  return false;
}

// A button of nothing but one to three of Facebook's reaction pictures.
export function reactionPictures(button) {
  if (clean(button.textContent)) return false;
  const pictures = [...button.querySelectorAll('img')];
  return pictures.length > 0 && pictures.length <= 3 && pictures.every((img) => img.matches(REACTION))
    && !button.querySelector('i, svg, a, [role="button"]');
}

// A button of reaction pictures labelled with a number: the preview's buttons and a comment's.
export function reactionButton(button) {
  return DIGIT.test(button.getAttribute('aria-label') ?? '') && reactionPictures(button);
}

// Whether a node sits beside a post's row of buttons: within a few levels up there's the row, by
// Facebook's like_button marker or by a button that's one of a row's icons. Never looks past a
// layer over the page or the page's own regions, which hold every post's row.
const OPEN = 'body, [role="dialog"], [role="main"], [role="feed"], [role="banner"], [role="navigation"], [role="complementary"]';

export function besideRow(node, levels = 3) {
  let box = node.parentElement;
  for (let depth = 0; box && depth < levels && !box.matches(OPEN); depth++, box = box.parentElement) {
    if (box.querySelector(LIKE)) return true;
    for (const icon of box.querySelectorAll(ICON)) {
      const button = icon.closest('[role="button"]');
      if (button && !node.contains(button) && inButtonRow(button)) return true;
    }
  }
  return false;
}

// A preview toolbar: every choice a button of reaction pictures, labelled with its count, or in
// the 2026-11-30 drawing labelled with the reaction's name alone, as long as it's beside a post's row.
export function previewBar(bar) {
  const choices = [...bar.querySelectorAll('[role="button"]')];
  if (!choices.length || bar.closest(AWAY)) return false;
  return choices.every(reactionButton) || (choices.every(reactionPictures) && besideRow(bar));
}

// How many of each kind are marked on the page now.
export function tally(doc) {
  const found = { post: 0, preview: 0, comment: 0, reel: 0 };
  for (const node of doc.querySelectorAll(`[${MARK}]`)) found[node.getAttribute(MARK)]++;
  return found;
}

const countsIn = (button) => [...button.querySelectorAll('span')].filter((span) => !span.children.length && COUNT.test(clean(span.textContent)));

// Marks every count on the page and takes the mark off anything that no longer holds one (React
// redraws nodes in place), returning how many of each kind are marked.
export function markCounts(doc) {
  const wanted = new Map();
  const buttons = new Set([...doc.querySelectorAll(ICON)].map((icon) => icon.closest('[role="button"]')).filter(Boolean));
  for (const button of buttons) {
    if (button.closest(AWAY)) continue;
    const counts = countsIn(button);
    if (!counts.length || !inButtonRow(button)) continue;
    for (const count of counts) wanted.set(holderOf(count, button), 'post');
  }
  for (const button of svgButtons(doc)) {
    if (!COUNT.test(clean(button.textContent)) || !inReelBar(button)) continue;
    for (const count of countsIn(button)) wanted.set(holderOf(count, button), 'reel');
  }
  for (const bar of doc.querySelectorAll('[role="toolbar"]')) {
    if (previewBar(bar)) wanted.set(soleHolder(bar, null), 'preview');
  }
  for (const button of doc.querySelectorAll('[role="article"][aria-label] [role="button"][aria-label]')) {
    if (button.closest('[role="toolbar"]') || !reactionButton(button)) continue;
    wanted.set(soleHolder(button, button.closest('[role="article"]')), 'comment');
  }
  for (const node of doc.querySelectorAll(`[${MARK}]`)) if (!wanted.has(node)) node.removeAttribute(MARK);
  for (const [node, kind] of wanted) if (node.getAttribute(MARK) !== kind) node.setAttribute(MARK, kind);
  return tally(doc);
}

// What a node shows in words: an svg's <title> (the comment's Like icon has one) isn't drawn.
function words(node) {
  let text = '';
  const walker = node.ownerDocument.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */);
  for (let found = walker.nextNode(); found; found = walker.nextNode()) if (!found.parentElement?.closest('svg')) text += found.nodeValue;
  return clean(text);
}

// An icon button with no words beside its icon: Facebook's icon font (<i>) or an svg, nothing
// else to see and no menu behind it.
export function iconButton(button, icon) {
  if (words(button) || button.hasAttribute('aria-haspopup') || button.querySelector('img, video, a, [role="button"]')) return false;
  return icon === 'svg' ? Boolean(button.querySelector('svg')) && !button.querySelector(ICON) : Boolean(button.querySelector(ICON)) && !button.querySelector('svg');
}

// Never climbs into these.
const EDGE = 'body, [role="main"], [role="article"], [aria-posinset], [role="dialog"], [role="toolbar"]';

// The highest box around an <i> button that holds it and, at most, one svg icon button beside it,
// with nothing else drawn there, and that svg button (or null). Like and React share a box like that,
// on posts and on comments.
export function pairBox(button) {
  let box = button;
  let partner = null;
  for (let depth = 0; depth < 6; depth++) {
    const up = box.parentElement;
    if (!up || up.matches(EDGE)) break;
    const others = [...up.querySelectorAll('[role="button"]')].filter((other) => other !== button);
    if (others.length > 1 || (others.length === 1 && !iconButton(others[0], 'svg'))) break;
    const pair = [button, ...others];
    const loose = [...up.querySelectorAll('img, video, svg, i, [role="toolbar"]')].some((node) => !pair.some((member) => member.contains(node)));
    const shown = pair.map(words).join('').replace(/\s/g, '');
    if (loose || words(up).replace(/\s/g, '') !== shown) break;
    partner = others[0] ?? null;
    box = up;
  }
  return { box, partner };
}

// The box to hide for a post's Like and React buttons, or null: by Facebook's like_button marker,
// or, drawn without one, the <i> button of a post's row that shares its box with an svg button.
export function postLikeBox(button) {
  if (button.closest(AWAY)) return null;
  const marked = Boolean(button.querySelector(LIKE));
  if (!marked && (!button.querySelector(ICON) || button.querySelector('svg') || !inButtonRow(button))) return null;
  const { box, partner } = pairBox(button);
  return partner || marked ? box : null;
}

// The box to hide for a comment's Like and React buttons, or null: React is an <i> button with no
// words, and Like an svg button sharing a box with it, both in a comment and not in a post's row.
export function commentLikeBox(button) {
  const article = button.closest('[role="article"]');
  if (!article || !isComment(article) || !iconButton(button, 'i') || inButtonRow(button)) return null;
  const { box, partner } = pairBox(button);
  return partner ? box : null;
}

export function tallyButtons(doc) {
  const found = { post: 0, comment: 0 };
  for (const node of doc.querySelectorAll(`[${BUTTONS}]`)) found[node.getAttribute(BUTTONS)]++;
  return found;
}

// Marks the Like and React buttons on posts and comments, and takes the mark off anything that no
// longer holds them, returning how many of each kind are marked.
export function markReactionButtons(doc) {
  const wanted = new Map();
  const buttons = new Set([...doc.querySelectorAll(`${ICON}, ${LIKE}`)].map((icon) => icon.closest('[role="button"]')).filter(Boolean));
  for (const button of buttons) {
    const post = postLikeBox(button);
    if (post) wanted.set(post, 'post');
    else {
      const comment = commentLikeBox(button);
      if (comment) wanted.set(comment, 'comment');
    }
  }
  for (const node of doc.querySelectorAll(`[${BUTTONS}]`)) if (!wanted.has(node)) node.removeAttribute(BUTTONS);
  for (const [node, kind] of wanted) if (node.getAttribute(BUTTONS) !== kind) node.setAttribute(BUTTONS, kind);
  return tallyButtons(doc);
}

// buttons() says whether either Like and React choice is on. Off, nothing looks for them and any
// marks left come off.
export function createCountHider({ doc, enabled, buttons = () => true, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let timer = null;
  let observer = null;
  const sync = () => {
    timer = null;
    if (!enabled()) return;
    markCounts(doc);
    if (buttons()) markReactionButtons(doc);
    else for (const node of doc.querySelectorAll(`[${BUTTONS}]`)) node.removeAttribute(BUTTONS);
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
    buttonsMarked: () => tallyButtons(doc),
  };
}

export default {
  id: 'hideCounts',
  section: 'reading',
  android: 'Hide counts on posts',
  title: 'Hide counts',
  description: "Takes the numbers off the Like, Comment and Share buttons under posts and beside reels. A post's reaction pictures and the reactions on comments go too, so you read without the tallies. The buttons keep working and your own reaction still shows. Two more choices, off to start, take away the Like and React buttons on posts or comments.",
  default: false,
  options: [
    ...KINDS.map(({ option, label }) => ({ key: option, type: 'toggle', label, default: true })),
    ...BUTTON_KINDS.map(({ option, label }) => ({ key: option, type: 'toggle', label, default: false })),
  ],
  css: countsCss,

  setup({ doc, settings, diagnostics, enabled, option }) {
    const buttons = () => BUTTON_KINDS.some(({ option: key }) => option?.(key));
    const hider = createCountHider({ doc, enabled, buttons });
    const follow = () => {
      if (!enabled()) {
        hider.stop();
        return;
      }
      whenBodyReady(() => { if (enabled()) hider.start(); }, doc);
      hider.schedule();
    };
    whenBodyReady(() => { if (enabled()) hider.start(); }, doc);
    settings?.subscribe(follow);
    diagnostics?.add('Post and reel counts hidden', () => {
      const { post, preview, comment, reel } = hider.marked();
      return `posts ${post}, previews ${preview}, comments ${comment}, reels ${reel}`;
    }, { shareable: true });
    diagnostics?.add('Like and React buttons hidden', () => {
      const { post, comment } = hider.buttonsMarked();
      return `posts ${post}, comments ${comment}`;
    }, { shareable: true });
  },
};
