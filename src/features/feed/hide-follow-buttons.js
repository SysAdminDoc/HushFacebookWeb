// Hide Follow and Join beside names. Posts from people and groups you don't follow put a button
// after the name, "Cynthia Ravinski · Follow" or "Venice Beach Florida · Join". Live 2026-10-12 it
// is a role=button whose text is the verb and whose label is the verb with the name ("Follow
// Cynthia Ravinski"), in a small span after a hidden " · ":
//   <span><span><span>&nbsp;</span><span aria-hidden="true"> · </span></span><div role="button">Follow</div></span>
// Checking that the rest of the label is a name the post shows, rather than the word "Follow",
// finds it in any language and leaves other dotted buttons alone (the page footer's "· More" is
// labelled "More footer links"). The span with the dot and the button goes, so the name reads on
// its own. Reels have their own switch in Clean up Reels. Works in content mode.
// Live 2026-12-12 the button has no label and a span of its own:
//   <span><span><span>&nbsp;</span><span aria-hidden="true"> · </span></span><span><div role="button"><span>Follow</span></div></span></span>
// With no label to check, it goes by where it sits: the only button after the dot, one that opens
// nothing, in a heading of the post that links the name (h4 for the post's own header, h5 for a
// shared post's).
//
// Three more choices (#21), off to start, reach past posts. Live 2026-11-30:
// - Add friend on a profile's People you may know cards (and the lists drawn like them) is a
//   role=button labelled with its words and the person's name, holding a person-and-plus svg:
//     <div aria-label="Add Friend William Harris" role="button"><div role="none"><div><div role="none">
//       <svg viewBox="0 0 16 16"><path d="M7.25 1a3.25 3.2..."></path></svg></div>
//       <div role="none"><span dir="auto"><span>Add friend</span></span></div></div></div></div>
//   That icon plus a label that's the button's words and then exactly a name the card shows is
//   taken in any language. Only the start of the icon's path is known, and it draws the head, so a
//   Friends or Cancel request button may share it: the icon never counts alone, and "Friends with
//   Pat Lee" isn't the words plus a name.
// - Search results draw Add friend and Follow with words only, labelled with the words alone
//   ("Add friend", "Follow"), and a Page you follow says "Following" with a picture from
//   Facebook's sprite files. Nothing there but the words tells them apart from Message or
//   Following, so these, Follow on profiles and Pages and creators' Subscribe go by the button's
//   English words, a fallback documented here: the button's own words must be exactly the verb, so
//   Following, Friends, Message and Subscribed always stay.
// None of them touches the top bar or the left column, and Follow and Subscribe leave feed posts,
// comments and a post header's dotted Follow to the first choice. Works in content mode.

import { whenBodyReady } from '../../core/env.js';
import { isComment } from '../../core/dom/posts.js';

export const MARK = 'data-hfw-follow';
const DELAY = 150;
const MAX_VERB = 24; // characters in the button's own text
const MAX_HOLDER = 40; // characters in the span with the dot and the button
const SCOPE = '[aria-posinset], [role="article"]';
const NAMES = 'a, h2, h3, h4, strong';
const HEADINGS = 'h2, h3, h4, h5, h6, [role="heading"]';

export const KINDS = [
  { kind: 'post', option: 'posts', label: 'Follow and Join beside names in posts', default: true },
  { kind: 'friend', option: 'addFriend', label: 'Add friend buttons everywhere', default: false },
  { kind: 'follow', option: 'follow', label: 'Follow buttons on profiles, Pages and lists', default: false },
  { kind: 'subscribe', option: 'subscribe', label: 'Subscribe buttons on creator profiles', default: false },
];
// The kinds past posts, found by markPageButtons.
export const PAGE_KINDS = ['friend', 'follow', 'subscribe'];

// The person-and-plus icon on Add friend (live 2026-11-30), by the start of its path.
const ADD_FRIEND_ICON = 'svg path[d^="M7.25 1a3.25 3.2"]';
// English fallback: a button's own words, exactly. Other languages keep the buttons drawn with
// words only until their icons are known.
export const ENGLISH = { friend: ['add friend'], follow: ['follow'], subscribe: ['subscribe'] };
// Never in the top bar or the left column.
const AWAY = '[role="banner"], [role="navigation"]';
// Where a card's name is looked for, and the boxes the search never climbs past.
const CARD_NAMES = 'a, h1, h2, h3, h4, strong, span[dir="auto"]';
const CARD_EDGE = 'body, [role="main"], [role="feed"], [role="dialog"], [role="list"], [role="article"], [aria-posinset]';
const CARD_LEVELS = 8;

export function followCss(get) {
  const shown = KINDS.filter(({ option }) => get(`hideFollowButtons.${option}`)).map(({ kind }) => `[${MARK}="${kind}"]`);
  return shown.length ? `${shown.join(',\n')} { display: none !important; }` : '';
}

const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
const fold = (text) => clean(text).toLowerCase();

// The name a button's label adds to its own text, or '' when the label adds nothing.
export function labelName(button) {
  const text = fold(button.textContent);
  const label = fold(button.getAttribute('aria-label'));
  if (!text || text.length > MAX_VERB || label === text || !label.includes(text)) return '';
  return clean(label.replace(text, ''));
}

// Whether the post or comment around the button shows that name, as a link or a heading. Whole
// words, so "Seguir a Cynthia Ravinski" finds her name and a short link like "in" finds nothing.
export function namedIn(scope, name, button) {
  if (name.length < 2) return false;
  const words = ` ${name} `;
  for (const node of scope.querySelectorAll(NAMES)) {
    if (node.contains(button)) continue;
    const shown = fold(node.textContent);
    if (shown.length >= 2 && words.includes(` ${shown} `)) return true;
  }
  return false;
}

// For a hidden " · ", the span holding it and the button after it, when that button is one of these.
export function followAfter(dot) {
  if (clean(dot.textContent) !== '·') return null;
  const holder = dot.parentElement?.parentElement;
  if (!holder || clean(holder.textContent).length > MAX_HOLDER || holder.querySelector('a')) return null;
  const scope = holder.closest(SCOPE);
  if (!scope) return null;
  const buttons = [...holder.querySelectorAll('div[role="button"]')].filter((candidate) => !candidate.contains(dot));
  const labelled = buttons.find((candidate) => candidate.hasAttribute('aria-label'));
  if (labelled) return namedIn(scope, labelName(labelled), labelled) ? holder : null;
  return buttons.length === 1 && afterName(buttons[0], holder, scope) ? holder : null;
}

// A button with no label, after the dot in one of the post's headings, which links a name.
function afterName(button, holder, scope) {
  const text = clean(button.textContent);
  if (!text || text.length > MAX_VERB || button.hasAttribute('aria-haspopup')) return false;
  const heading = holder.closest(HEADINGS);
  if (!heading || heading.closest(SCOPE) !== scope) return false;
  return [...heading.querySelectorAll('a[href]')].some((link) => !holder.contains(link) && clean(link.textContent).length >= 2);
}

export function markFollowButtons(doc) {
  let marked = 0;
  for (const dot of doc.querySelectorAll('span[aria-hidden="true"]')) {
    const holder = followAfter(dot);
    if (!holder || holder.hasAttribute(MARK)) continue;
    holder.setAttribute(MARK, 'post');
    marked++;
  }
  return marked;
}

// The rest of a label that starts with the button's own words, or ''. "Add Friend William Harris"
// on a button reading "Add friend" gives "william harris".
export function nameAfterWords(button) {
  const text = fold(button.textContent);
  const label = fold(button.getAttribute('aria-label'));
  if (!text || text.length > MAX_VERB || !label.startsWith(`${text} `)) return '';
  return label.slice(text.length + 1).trim();
}

// Whether the card around the button shows exactly that name, as a link, a heading or a line of
// its own, before the search reaches the list or page around the card.
export function cardShows(button, name) {
  if (name.length < 2) return false;
  let box = button.parentElement;
  for (let depth = 0; box && depth < CARD_LEVELS; depth++, box = box.parentElement) {
    for (const node of box.querySelectorAll(CARD_NAMES)) {
      if (!node.contains(button) && !button.contains(node) && fold(node.textContent) === name) return true;
    }
    if (box.matches(CARD_EDGE)) break;
  }
  return false;
}

// Which page-wide kind a button is, or null. Add friend by its icon and a label that's its words
// and a name its card shows; any kind by its English words.
export function pageButtonKind(button) {
  const text = fold(button.textContent);
  if (!text || text.length > MAX_VERB || button.closest(AWAY) || button.closest(`[${MARK}="post"]`)) return null;
  if (button.querySelector(ADD_FRIEND_ICON) && cardShows(button, nameAfterWords(button))) return 'friend';
  const label = fold(button.getAttribute('aria-label'));
  for (const kind of PAGE_KINDS) {
    if (!ENGLISH[kind].includes(text) || (label && label !== text && !label.startsWith(`${text} `))) continue;
    if (kind !== 'friend' && (button.closest('[aria-posinset]') || inComment(button) || afterDot(button))) return null;
    return kind;
  }
  return null;
}

const inComment = (button) => {
  const article = button.closest('[role="article"]');
  return Boolean(article && isComment(article));
};

// A post header's button after a hidden " · ", which the posts choice decides on. The dot is in
// the button's own box, or since 2026-12-12 in the small one around the button's span.
const afterDot = (button) => [button.parentElement, button.parentElement?.parentElement]
  .filter((box, at) => box && (at === 0 || clean(box.textContent).length <= MAX_HOLDER))
  .some((box) => [...box.querySelectorAll('span[aria-hidden="true"]')].some((dot) => clean(dot.textContent) === '·' && !button.contains(dot)));

// The node to hide for a button: the button, or the box or two it sits alone in, so no empty
// box is left behind.
export function buttonHolder(button) {
  let holder = button;
  for (let depth = 0; depth < 2; depth++) {
    const up = holder.parentElement;
    if (!up || up.matches(CARD_EDGE) || up.children.length !== 1 || clean(up.textContent) !== clean(holder.textContent)) break;
    holder = up;
  }
  return holder;
}

export function tally(doc) {
  const found = { post: 0, friend: 0, follow: 0, subscribe: 0 };
  for (const node of doc.querySelectorAll(`[${MARK}]`)) {
    const kind = node.getAttribute(MARK);
    if (kind in found) found[kind]++;
  }
  return found;
}

// Marks the wanted page-wide kinds and takes the mark off any page-wide one that no longer
// holds one (React redraws nodes in place), returning how many of each kind are marked.
export function markPageButtons(doc, kinds = PAGE_KINDS) {
  const wanted = new Map();
  if (kinds.length) {
    for (const button of doc.querySelectorAll('[role="button"]')) {
      const kind = pageButtonKind(button);
      if (kind && kinds.includes(kind)) wanted.set(buttonHolder(button), kind);
    }
  }
  for (const node of doc.querySelectorAll(PAGE_KINDS.map((kind) => `[${MARK}="${kind}"]`).join(', '))) {
    if (!wanted.has(node)) node.removeAttribute(MARK);
  }
  for (const [node, kind] of wanted) if (node.getAttribute(MARK) !== kind) node.setAttribute(MARK, kind);
  return tally(doc);
}

// kinds() lists the page-wide kinds whose choice is on.
export function createFollowHider({ doc, enabled, kinds = () => [], setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let timer = null;
  let observer = null;
  let marked = 0;
  const sync = () => {
    timer = null;
    if (!enabled()) return;
    marked += markFollowButtons(doc);
    markPageButtons(doc, kinds());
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
    marked: () => marked,
    tally: () => tally(doc),
  };
}

export default {
  id: 'hideFollowButtons',
  section: 'reading',
  android: 'Hide Follow and Join buttons',
  title: 'Hide Follow and Join buttons',
  description: "Takes the Follow and Join buttons off the names in posts from people, pages and groups you don't follow. A post's header shows just who wrote it. More choices, off to start, take Add friend, Follow and Subscribe buttons off profiles, lists and search too.",
  default: false,
  options: KINDS.map(({ option, label, default: on }) => ({ key: option, type: 'toggle', label, default: on })),
  css: followCss,

  setup({ doc, settings, diagnostics, enabled, option }) {
    const kinds = () => KINDS.filter(({ kind, option: key }) => PAGE_KINDS.includes(kind) && option?.(key)).map(({ kind }) => kind);
    const hider = createFollowHider({ doc, enabled, kinds });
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
    diagnostics?.add('Follow buttons hidden', () => {
      const { friend, follow, subscribe } = hider.tally();
      return `posts ${hider.marked()}, add friend ${friend}, follow ${follow}, subscribe ${subscribe}`;
    });
  },
};
