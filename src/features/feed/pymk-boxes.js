// People you may know on the Friends page and on profiles, hidden on the page. Hide suggested
// posts takes the row on Home out of the data, while these are the page's own blocks, so they
// go by the page.
//
// Live 2026-11-03 (signed in, script off): /friends draws an h2 "People you may know" in
// div[role=main] with a See all link to /friends/suggestions/, then a role=list of cards whose
// links go to /friends/suggestions/?profile_id=..., then a second role=list of loading
// placeholders that Facebook fills as you scroll (FriendingCometPYMKGridPaginationQuery). A
// profile draws the same heading and See all link between its header and its tabs, over a row of
// cards with Add friend buttons. On /friends/suggestions the list fills the left column under the
// page's own "Suggestions" heading, with no See all link.
//
// The block is found from the See all link, so it doesn't depend on the language: the smallest
// block around it that holds two other links (a card), grown while the blocks after it
// hold no link, button or heading, so the loading placeholders go too. A hidden placeholder never
// comes into view, so Facebook doesn't keep fetching cards behind the hidden grid. A Friend
// requests section, the profile's header and its tabs all hold links or buttons, so they stay,
// and growing stops at anything drawn before the block, a section still loading included. While
// the cards themselves are still loading, the search for two links can climb into a profile's
// header or tabs: a block with something to click ahead of its heading, a field or tabs is no
// block.

import { whenRootReady } from '../../core/env.js';

export const PYMK_MARK = 'data-hfw-pymk';

// The marks only count on these pages, so one left behind elsewhere hides nothing.
const PAGES = ['friends', 'profile'];
export const PYMK_CSS = `${PAGES.map((page) => `html[data-hfw-route="${page}"] [${PYMK_MARK}]`).join(',\n')} { display: none !important; }`;

const HEADING = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
const CLICKABLE = 'a[href], button, [role="button"], [role="tab"], input, textarea';
const BUSY = `${CLICKABLE}, ${HEADING}`;
// A profile's header search and its tabs.
const NEVER = '[role="tablist"], [role="tab"], input, textarea';
// A block never grows into or past these.
const EDGE = 'body, [role="main"], [role="navigation"], [role="banner"], [role="complementary"], [role="dialog"], [role="article"], [aria-posinset]';
// A See all link in these is the page's own menu or a post, not the block.
const ELSEWHERE = '[role="navigation"], [role="banner"], [role="dialog"], [role="article"], [aria-posinset]';

// A link to Facebook's friend suggestions page, as a URL, or null.
function suggestionsUrl(a) {
  let url;
  try {
    url = new URL(a.getAttribute('href'), 'https://www.facebook.com/');
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  return (host === 'facebook.com' || host.endsWith('.facebook.com')) && /^\/friends\/suggestions\/?$/.test(url.pathname) ? url : null;
}

export function seeAllLink(a) {
  const url = suggestionsUrl(a);
  return Boolean(url) && !url.searchParams.has('profile_id');
}

// Whose card a link opens, /friends/suggestions/?profile_id=..., or null. A card links its
// picture and its name.
export const cardPerson = (a) => suggestionsUrl(a)?.searchParams.get('profile_id') || null;

const busy = (element) => element.matches(BUSY) || Boolean(element.querySelector(BUSY));

// Headings that aren't inside another heading.
const headingsIn = (block) => [...block.querySelectorAll(HEADING)].filter((h) => !h.parentElement?.closest(HEADING));

// Whether `later` comes after `element` in the page, not inside it.
const follows = (element, later) => (element.compareDocumentPosition(later) & 4) !== 0 && !element.contains(later);

function linksBesides(block, link, enough) {
  let n = 0;
  for (const a of block.querySelectorAll('a[href]')) {
    if (a !== link && ++n >= enough) return true;
  }
  return false;
}

// Drawn, or being drawn: anything with something inside it or a role of its own.
const drawn = (element) => element.childElementCount > 0 || element.hasAttribute('role') || element.textContent.trim() !== '';

// Up from `box` while nothing is drawn before it and the blocks after it are only placeholders.
function grow(box) {
  for (let parent = box.parentElement; parent && !parent.matches(EDGE); parent = parent.parentElement) {
    const children = [...parent.children];
    const at = children.indexOf(box);
    if (children.slice(0, at).some(drawn) || children.slice(at + 1).some(busy)) break;
    box = parent;
  }
  return box;
}

// Something to click ahead of the block's heading (or its See all link, with no heading).
function clickableBefore(block, mark) {
  for (const element of block.querySelectorAll(CLICKABLE)) {
    if (element !== mark && follows(element, mark)) return true;
  }
  return false;
}

// The block around a See all link, or null when it isn't laid out the way it was seen live.
function seeAllBox(link) {
  if (link.closest(ELSEWHERE)) return null;
  for (let block = link.parentElement; block && !block.matches(EDGE); block = block.parentElement) {
    if (!linksBesides(block, link, 2)) continue;
    const headings = headingsIn(block);
    if (headings.length > 1 || block.querySelector(NEVER) || clickableBefore(block, headings[0] ?? link)) return null;
    return grow(block);
  }
  return null;
}

// /friends/suggestions has no See all link: the list is the left column's block around any
// heading after the column's first, holding no other heading and at least two links.
function suggestionsBoxes(doc) {
  const boxes = [];
  for (const column of doc.querySelectorAll('[role="navigation"]')) {
    if (column.closest('[role="banner"]')) continue;
    const headings = headingsIn(column);
    for (const heading of headings.slice(1)) {
      let box = heading;
      for (let parent = box.parentElement; parent && parent !== column; parent = parent.parentElement) {
        if (headingsIn(parent).length > 1) break;
        box = parent;
      }
      if (box !== heading && linksBesides(box, null, 2)) boxes.push(box);
    }
  }
  return boxes;
}

// Every People you may know block on a page at `path` (a /friends or profile address).
export function pymkBoxes(doc, path = '') {
  const boxes = new Set();
  for (const link of doc.querySelectorAll('a[href*="/friends/suggestions"]')) {
    if (!seeAllLink(link)) continue;
    const box = seeAllBox(link);
    if (box) boxes.add(box);
  }
  if (/^\/friends\/suggestions\/?$/.test(path)) for (const box of suggestionsBoxes(doc)) boxes.add(box);
  const all = [...boxes];
  return all.filter((box) => !all.some((other) => other !== box && other.contains(box)));
}

// Marks each block once per frame of changes, only on the Friends pages and profiles. route()
// is the router's current route, active() says the option is on. onHidden runs once per page
// visited that has a block, however often the block shrinks or is drawn again.
export function watchPymk({ doc, route, active, onHidden }) {
  const onPage = () => PAGES.includes(route()?.type);
  let frameId = null;
  let observer = null;
  let waitingRoot = false;
  let stopped = false;
  let counted = null;
  const view = doc.defaultView;
  // Before the browser paints the change, once however many changes came in.
  const requestFrame = view?.requestAnimationFrame ? (fn) => view.requestAnimationFrame(fn) : (fn) => setTimeout(fn, 16);
  const cancelFrame = view?.cancelAnimationFrame ? (id) => view.cancelAnimationFrame(id) : (id) => clearTimeout(id);
  const Observer = view?.MutationObserver ?? globalThis.MutationObserver;

  const cancelPending = () => {
    if (frameId !== null) {
      cancelFrame(frameId);
      frameId = null;
    }
  };

  const attachObserver = () => {
    if (stopped || observer || !doc.documentElement) return;
    observer = new Observer(() => {
      if (frameId !== null || !active() || !onPage()) return;
      frameId = requestFrame(check);
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true });
  };

  const syncObserver = (want) => {
    if (!want || stopped) {
      observer?.disconnect();
      observer = null;
      cancelPending();
      return;
    }
    if (observer) return;
    if (doc.documentElement) {
      attachObserver();
    } else if (!waitingRoot) {
      waitingRoot = true;
      whenRootReady(() => {
        waitingRoot = false;
        if (!stopped && !observer && active() && onPage()) {
          attachObserver();
          check();
        }
      }, doc);
    }
  };

  const check = () => {
    cancelPending();
    const current = route();
    const live = active() && PAGES.includes(current?.type);
    syncObserver(live);
    if (!live) {
      counted = null;
      return;
    }
    const boxes = pymkBoxes(doc, current.path);
    // React reuses blocks when it draws the page again, and a section that arrives later (Friend
    // requests) can sit beside the block, which then shrinks.
    for (const marked of doc.querySelectorAll(`[${PYMK_MARK}]`)) {
      if (!boxes.includes(marked)) marked.removeAttribute(PYMK_MARK);
    }
    for (const box of boxes) {
      if (!box.hasAttribute(PYMK_MARK)) box.setAttribute(PYMK_MARK, '');
    }
    if (boxes.length && counted !== current.href) {
      counted = current.href;
      onHidden?.();
    }
  };

  if (active() && onPage()) {
    if (doc.documentElement) {
      attachObserver();
      check();
    } else {
      syncObserver(true);
    }
  }

  return {
    check,
    stop: () => {
      stopped = true;
      observer?.disconnect();
      observer = null;
      cancelPending();
    },
  };
}
