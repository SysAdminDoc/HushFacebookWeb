// Rows Hush adds to a post's three-dot menu: Download in post menus and Hide posts by words'
// "Hide posts by <name>".
//
// Live 2026-10-22 signed out on NASA's Page: the post's three-dot button is a role=button with
// aria-haspopup=menu inside the post, and it says aria-expanded=true while its menu is open. The
// menu is drawn in a layer of its own, far from the post, as a role=menu ("Feed story") whose rows
// are role=button (role=menuitem in other Facebook menus), each an icon and a line of words with
// sometimes a second line under it. A comment's "Report this" button opens a menu the same way, so
// only a post's own button counts.
//
// A row is a copy of Facebook's first plain row with its picture and words swapped, so it looks
// like Facebook's own in light and dark mode, and a copy carries none of Facebook's click handling.
// Each feature copies Facebook's row, never another Hush row, so two features' rows look alike.

import { isComment } from './posts.js';

export const POST = '[aria-posinset], [role="article"]';
export const OPENER = '[aria-haspopup="menu"][aria-expanded="true"]';
// On every row Hush adds, next to the feature's own mark.
export const OUR_ROW = 'data-hfw-menu-row';
const ROWS = '[role="menuitem"], [role="button"]';
const MESSAGE = '[data-ad-rendering-role="story_message"], [data-ad-preview="message"]';
const SVG_NS = 'http://www.w3.org/2000/svg';
// After the three-dot button opens its menu, Facebook may draw it a moment later.
const RETRIES_MS = [0, 50, 150, 400, 1000];
// Node.DOCUMENT_POSITION_FOLLOWING.
const FOLLOWING = 4;
// The menu button that said last that its menu opened, per page.
const latest = new WeakMap();

// The buttons whose menu is open: the one that opened last alone while it still says so, else all
// of them in page order. Facebook keeps one menu open at a time, but a stale aria-expanded="true"
// left on another post would otherwise name that post, or get its button clicked to close the menu.
export function openers(doc) {
  const open = [...doc.querySelectorAll(OPENER)];
  const last = latest.get(doc);
  return last && open.includes(last) ? [last] : open;
}

// The post whose own three-dot button has its menu open, or null. That button is the first one in
// the post that opens a menu: all 100 posts in organic-posts.jsonl.gz (Home, groups and search,
// 2026-11-03) have it in the header, after the author and before the post text. Comment order and
// the comment box's emoji, GIF and sticker buttons come after it, and a comment's own buttons
// belong to the comment. A first menu button below the post text isn't the three-dot one.
export function menuPost(doc) {
  for (const button of openers(doc)) {
    const post = button.closest(POST);
    if (!post || isComment(post)) continue;
    const own = (selector) => [...post.querySelectorAll(selector)].find((el) => el.closest(POST) === post);
    if (own('[aria-haspopup="menu"]') !== button) continue;
    const words = own(MESSAGE);
    if (!words || button.compareDocumentPosition(words) & FOLLOWING) return post;
  }
  return null;
}

export function strokeIcon(doc, d, size) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('style', 'display: block; fill: none; stroke: var(--primary-icon, currentColor); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

const ownText = (el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());

// The row Hush rows copy: the first with one picture, its words and no button inside it. Meta's
// Your algorithm rollout (2026-10-13) brings an updated three-dot menu whose Interested and Not
// interested ask follow-up questions; a copy of a first row holding that pair would carry two click
// targets. With no plain row the first row serves, as before.
export function templateRow(rows) {
  const plain = (row) => row.querySelectorAll('i, svg, img').length === 1 && !row.querySelector(ROWS)
    && [...row.querySelectorAll('*')].some(ownText);
  return rows.find(plain) ?? rows[0];
}

// A copy of one of the menu's rows that reads text with the icon's picture, or null when the row
// has no words to replace.
export function buildMenuRow(template, doc, { text, icon, mark }) {
  const row = template.cloneNode(true);
  // Ids and labels would point screen readers at the original row.
  for (const el of [row, ...row.querySelectorAll('*')]) {
    for (const name of ['id', 'aria-label', 'aria-labelledby', 'aria-describedby']) el.removeAttribute(name);
  }
  const [label, ...rest] = [...row.querySelectorAll('*')].filter(ownText);
  if (!label) return null;
  label.textContent = text;
  // A second line, like Report post's "We won't let ... know", goes.
  for (const extra of rest) extra.textContent = '';
  const picture = row.querySelector('i, svg, img');
  picture?.replaceWith(strokeIcon(doc, icon, picture.getAttribute('width') || '20'));
  row.setAttribute('tabindex', '0');
  row.setAttribute(OUR_ROW, '');
  row.setAttribute(mark, '');
  return row;
}

// Closes the menu the way a second click on its three-dot button does, or with Escape when that
// button can't be found.
export function closeMenu(doc, menu) {
  const [opener] = openers(doc);
  if (opener) {
    opener.click();
    return;
  }
  const Keyboard = doc.defaultView?.KeyboardEvent ?? globalThis.KeyboardEvent;
  menu.dispatchEvent(new Keyboard('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
}

// One shared aria-expanded observer per document across all active post-menu row features.
// Created when the first enabled row attaches, and disconnected as soon as none remain.
const openerHubs = new WeakMap();

function joinOpenerHub(doc, Observer, listener) {
  if (!doc.body) return false;
  let hub = openerHubs.get(doc);
  if (!hub) {
    const listeners = new Set();
    const observer = new Observer((records) => {
      for (const { target } of records) if (target.matches?.(OPENER)) latest.set(doc, target);
      const opened = records.some((record) => record.target.matches?.(OPENER) && record.target.closest(POST));
      if (!opened) return;
      for (const fn of [...listeners]) fn();
    });
    observer.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
    hub = { observer, listeners };
    openerHubs.set(doc, hub);
  }
  hub.listeners.add(listener);
  return true;
}

function leaveOpenerHub(doc, listener) {
  const hub = openerHubs.get(doc);
  if (!hub) return;
  hub.listeners.delete(listener);
  if (!hub.listeners.size) {
    hub.observer.disconnect();
    openerHubs.delete(doc);
  }
}

// One feature's row. pick() says which post the open menu is for, as { post, ... }, or null for
// no row. label(picked) is the row's words, already translated, and run(picked) is the click, after
// the menu has closed. A top row goes above every other row, Hush's too; the rest go right above
// Facebook's first row. failed(error) logs a row that couldn't be drawn, in the feature's words.
export function createPostMenuRow({
  doc, mark, enabled, pick, label, icon, run, top = false, failed,
  setTimer = (fn, ms) => (doc.defaultView ?? globalThis).setTimeout(fn, ms),
  clearTimer = (id) => (doc.defaultView ?? globalThis).clearTimeout(id),
}) {
  let shown = null; // { row, post, text }: the row in the open menu, the post it's for and its words
  let added = 0;
  let joined = false;
  let watched = null;
  const retryTimers = new Set();
  const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;

  function remove() {
    watched?.observer.disconnect();
    watched = null;
    shown = null;
    for (const row of doc.querySelectorAll(`[${mark}]`)) row.remove();
  }

  function addRow(menu, picked) {
    const text = label(picked);
    if (shown && menu.contains(shown.row)) {
      if (shown.post === picked.post && shown.text === text) return;
      shown.row.remove();
    }
    shown = null;
    // Facebook's rows, without a button inside one of them.
    const rows = [...menu.querySelectorAll(ROWS)]
      .filter((el) => !el.closest(`[${OUR_ROW}]`) && el.parentElement.closest(`[role="menu"], ${ROWS}`) === menu);
    const first = rows[0];
    const row = first && buildMenuRow(templateRow(rows), doc, { text, icon, mark });
    if (!row) return;
    const go = (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(doc, menu);
      run(picked);
    };
    row.addEventListener('click', go);
    // The copy keeps the row's role, so it gets the keys a button answers to.
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') go(event);
    });
    (top ? menu.querySelector(ROWS) : first).before(row);
    shown = { row, post: picked.post, text };
    added++;
  }

  function sync() {
    if (!enabled()) {
      remove();
      return;
    }
    const picked = pick();
    const menu = [...doc.querySelectorAll('[role="menu"]')].at(-1);
    if (!picked) {
      // The same menu now open for a post with no row: the row for the last one would act on it.
      if (shown && menu?.contains(shown.row)) {
        shown.row.remove();
        shown = null;
      }
      return;
    }
    if (!menu) return;
    try {
      addRow(menu, picked);
    } catch (error) {
      failed?.(error);
    }
    watch(menu);
  }

  // While the menu is open, a redraw of its rows brings the row back.
  function watch(menu) {
    if (watched?.menu === menu) return;
    watched?.observer.disconnect();
    const observer = new Observer(() => {
      if (!menu.isConnected) {
        observer.disconnect();
        if (watched?.menu === menu) watched = null;
        return;
      }
      // Only when the row is gone, so a row going in never sets off another sync.
      if (!shown || !menu.contains(shown.row)) sync();
    });
    observer.observe(menu, { childList: true, subtree: true });
    watched = { menu, observer };
  }

  const onOpened = () => {
    if (!enabled()) return;
    for (const wait of RETRIES_MS) {
      let id = null;
      id = setTimer(() => {
        retryTimers.delete(id);
        sync();
      }, wait);
      retryTimers.add(id);
    }
  };

  function clearRetries() {
    for (const id of retryTimers) clearTimer(id);
    retryTimers.clear();
  }

  // A post's three-dot button saying it's expanded is the moment its menu opens.
  function start() {
    if (joined) return;
    if (joinOpenerHub(doc, Observer, onOpened)) joined = true;
  }

  function stop() {
    if (joined) {
      leaveOpenerHub(doc, onOpened);
      joined = false;
    }
    clearRetries();
    remove();
  }

  return {
    apply() {
      if (!enabled()) {
        stop();
        return;
      }
      start();
      sync();
    },
    stop,
    sync,
    added: () => added,
  };
}
