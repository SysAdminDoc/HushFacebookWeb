// Select all chats. Facebook's Messages page has its own select mode (live 2026-11-30): a chat's
// "More options" menu offers Select chat, the chat list turns every row into a checkbox
//   <div role="checkbox" aria-checked="false" aria-label="Conversation with Name" tabindex="0">
//     <div aria-hidden="true">... <a href="/messages/e2ee/t/1101366085634540/" role="link">...</a></div></div>
// the header reads "1 selected" with Done beside it, and a bar of buttons, Mark as unread and
// Delete, comes up under the list in <div id="inbox-bulk-actions-buttons">. Delete there asks
// Facebook's own question before anything goes. What it lacks is a way to tick every chat, so
// clearing out the inbox means a click per chat.
//
// This adds that one button. While the bar is on the page, a Select all button floats just above
// it, in its own closed shadow root so Facebook's markup is never touched. A press ticks every
// chat in the list, scrolls the list down so Facebook loads the rest, ticks those, and stops after
// two rounds bring nothing new. Then it reads Clear all, which unticks them again. Nothing is
// deleted by the script: the reader still presses Facebook's Delete and answers its question.
// Checkboxes are found by their role and the chat link inside, the bar by its id, so it works in
// any language. Works in content mode.
//
// Archive (#21). The bar has no Archive, but each chat's own menu does (live 2026-12-05). Outside
// select mode a chat is <div role="row"> with two gridcells, the chat link and a "More options for
// Name" button (aria-haspopup="menu"), and that menu's Archive chat item draws a box with an arrow:
//   <div role="menuitem"><div aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M12.78 7.22a.75.75
//     0 0 1 0 1.06L11.06 10l1.72 1.72..."></path><path d="M7.195 2.5h5.61..."></path></svg></div>
//     <div>...<span dir="auto">Archive chat</span>...</div></div>
// Pressing it asks nothing, and the row leaves the list at once (about 150 ms). In select mode the
// rows have no menu, so while chats are ticked an Archive button sits beside Select all. A press
// remembers the ticked chats, leaves select mode with Facebook's own Done (the button beside the
// list's "2 selected" heading), and archives them one at a time through their menus, a second
// apart, about as fast as doing it by hand. It reads Stop until it's done. Archived chats stay in
// Facebook's Archived chats, so nothing is lost. The menu item is known by its icon, Done by its
// place beside the heading, so this works in any language too.

import { followActive } from '../../core/env.js';
import { language, plural, t } from '../../core/i18n.js';
import { watchPageTheme } from '../../ui/page-theme.js';
import { uiLightTokens, uiTokens } from '../../ui/styles.js';

export const BAR = '#inbox-bulk-actions-buttons';
const BOX = '[role="checkbox"][aria-checked]';
const CHAT_LINK = 'a[href*="/messages/"]';
const DELAY = 150;
// Between rounds of ticking and scrolling, long enough for Facebook to load the next chats.
export const ROUND_WAIT = 1200;
// Rounds with no new chats before the list counts as fully loaded.
export const QUIET_ROUNDS = 2;
// A hard stop, so a list that keeps growing (or a page that keeps redrawing) can't run forever.
export const MAX_ROUNDS = 200;
const GAP = 8;
const ROW = '[role="row"]';
const MENU_BUTTON = '[aria-haspopup="menu"]';
// The start of the Archive chat item's icon path (live 2026-12-05).
export const ARCHIVE_ICON = 'M12.78 7.22a.75.75 0 0 1 0 1.06L11.06 10';
// Between one chat and the next, about the pace of archiving by hand.
export const ARCHIVE_GAP = 1000;
// How long a row, a menu or a row leaving gets before that chat counts as missed.
export const ARCHIVE_WAIT = 3000;
const POLL = 100;

const CSS = `
:host { all: initial; ${uiTokens} color-scheme: dark; }
:host([data-theme="light"]) { ${uiLightTokens} color-scheme: light; }
button {
  position: fixed; z-index: 2147483000; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 36px; padding: 8px 12px; border: 1px solid var(--surface1); border-radius: 8px;
  background: var(--base); color: var(--text); font: 600 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  cursor: pointer; backdrop-filter: blur(8px); box-shadow: 0 6px 20px var(--shadow-md); box-sizing: border-box;
  transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease;
}
button:hover { background: var(--selected); border-color: var(--tile-hover-border); transform: translateY(-1px); }
button:active { background: var(--surface1); transform: none; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
button[hidden] { display: none; }
button[aria-busy="true"] { border-color: var(--accent); cursor: progress; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } button:hover { transform: none; } }
@media (forced-colors: active) { button { border: 1px solid CanvasText; } button[aria-busy="true"] { border-color: Highlight; } }
`;

// The chat checkboxes in the list now: role=checkbox rows holding a link to a chat.
export const chatBoxes = (doc) => [...doc.querySelectorAll(BOX)].filter((box) => box.querySelector(CHAT_LINK));

const checked = (box) => box.getAttribute('aria-checked') === 'true';

// The list's own scroller: the nearest box above a checkbox that scrolls up and down.
export function listScroller(box) {
  const win = box?.ownerDocument?.defaultView;
  for (let node = box?.parentElement; node && node !== box.ownerDocument.body; node = node.parentElement) {
    const overflow = win?.getComputedStyle?.(node)?.overflowY ?? '';
    if (/auto|scroll/.test(overflow) && node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
}

// Ticks every chat that isn't ticked yet (or, with want false, unticks every ticked one) by
// clicking it as a person would. Returns how many it clicked.
export function tickAll(doc, want = true) {
  let clicked = 0;
  for (const box of chatBoxes(doc)) {
    if (checked(box) === want) continue;
    box.click();
    clicked++;
  }
  return clicked;
}

// Selects every chat: ticks, scrolls the list to its end, waits, and goes again until QUIET_ROUNDS
// rounds bring no new chat. stopped() ends it early. Resolves to how many chats were ticked.
export async function selectEverything({ doc, wait, stopped = () => false }) {
  const seen = new Set();
  let quiet = 0;
  for (let round = 0; round < MAX_ROUNDS && quiet < QUIET_ROUNDS && !stopped(); round++) {
    tickAll(doc, true);
    const boxes = chatBoxes(doc);
    let fresh = 0;
    for (const box of boxes) {
      const href = box.querySelector(CHAT_LINK)?.getAttribute('href') ?? box;
      if (!seen.has(href)) {
        seen.add(href);
        fresh++;
      }
    }
    quiet = fresh ? 0 : quiet + 1;
    if (quiet >= QUIET_ROUNDS) break;
    const scroller = listScroller(boxes.at(-1));
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
    await wait(ROUND_WAIT);
  }
  if (!stopped()) tickAll(doc, true);
  return chatBoxes(doc).filter(checked).length;
}

// The ticked chats' addresses, in list order.
export const tickedChats = (doc) => chatBoxes(doc).filter(checked).map((box) => box.querySelector(CHAT_LINK)?.getAttribute('href')).filter(Boolean);

// Select mode's Done: the button beside the list's "2 selected" heading, found by place.
export function doneButton(doc) {
  const nav = chatBoxes(doc)[0]?.closest('[role="navigation"]');
  const heading = nav?.querySelector('h1');
  for (let node = heading?.parentElement; node && node !== nav; node = node.parentElement) {
    const button = [...node.querySelectorAll('[role="button"]')].find((candidate) => !candidate.contains(heading));
    if (button) return button;
  }
  return null;
}

// A chat's row outside select mode: the row holding its link and its menu button.
export function chatRow(doc, href) {
  return [...doc.querySelectorAll(ROW)].find((row) => row.querySelector(MENU_BUTTON)
    && [...row.querySelectorAll(CHAT_LINK)].some((link) => link.getAttribute('href') === href)) ?? null;
}

// The open menu's Archive chat item, known by its icon.
export function archiveItem(doc) {
  return [...doc.querySelectorAll('[role="menu"] [role="menuitem"]')]
    .find((item) => [...item.querySelectorAll('svg path')].some((path) => (path.getAttribute('d') ?? '').startsWith(ARCHIVE_ICON))) ?? null;
}

async function until(found, wait, limit = ARCHIVE_WAIT) {
  for (let spent = 0; ; spent += POLL) {
    const result = found();
    if (result || spent >= limit) return result;
    await wait(POLL);
  }
}

// Archives each chat in hrefs through its own menu, one at a time, ARCHIVE_GAP apart. A chat whose
// row or Archive item never shows, or whose row stays, counts as missed. stopped() ends it early.
export async function archiveChats({ doc, hrefs, wait, stopped = () => false }) {
  let archived = 0;
  let missed = 0;
  for (const href of hrefs) {
    if (stopped()) break;
    let row = chatRow(doc, href);
    if (!row) {
      // Further down than the list has drawn: scroll it so Facebook loads more.
      const scroller = listScroller(doc.querySelector(`${ROW} ${CHAT_LINK}`));
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      row = await until(() => chatRow(doc, href), wait);
    }
    if (!row) {
      missed++;
      continue;
    }
    const menu = row.querySelector(MENU_BUTTON);
    menu.click();
    const item = await until(() => archiveItem(doc), wait);
    if (!item) {
      if (menu.getAttribute('aria-expanded') === 'true') menu.click();
      missed++;
      continue;
    }
    item.click();
    if (await until(() => !chatRow(doc, href), wait)) archived++;
    else missed++;
    if (archived + missed < hrefs.length) await wait(ARCHIVE_GAP);
  }
  return { archived, missed };
}

export function createSelectAll({ doc, win, enabled, toast, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let host = null;
  let button = null;
  let stopTheme = null;
  let observer = null;
  let timer = null;
  let running = false;
  let stop = false;
  let selected = 0;
  let archive = null;
  let archiving = false;
  let archiveStop = false;
  let archivedTotal = 0;

  function mount() {
    if (host?.isConnected) return;
    stopTheme?.();
    host = doc.createElement('div');
    host.setAttribute('data-hushfacebook-web', 'select-all-chats');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    button = doc.createElement('button');
    button.type = 'button';
    button.hidden = true;
    button.addEventListener('click', onClick);
    archive = doc.createElement('button');
    archive.type = 'button';
    archive.hidden = true;
    archive.addEventListener('click', onArchive);
    shadow.append(style, button, archive);
    stopTheme = watchPageTheme(doc, (theme) => {
      if (theme === 'light') host.dataset.theme = 'light';
      else delete host.dataset.theme;
    });
    (doc.body ?? doc.documentElement).append(host);
  }

  // Everything ticked already: the button offers to untick them instead.
  const allTicked = () => {
    const boxes = chatBoxes(doc);
    return boxes.length > 0 && boxes.every(checked);
  };

  function words() {
    if (running) return t('Stop');
    return allTicked() ? t('Clear all') : t('Select all');
  }

  // Above the bar: Select all alone, or Select all and Archive side by side. Positioned from
  // bottom so multi-line wrapped labels in verbose locales grow upward instead of overlapping the bar.
  function place(bar, split) {
    const rect = bar.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    const viewportHeight = win?.innerHeight || doc.defaultView?.innerHeight || doc.documentElement?.clientHeight || 0;
    const width = Math.max(rect.width, split ? 240 + GAP : 120);
    const half = (width - GAP) / 2;
    button.style.left = `${left}px`;
    button.style.width = `${split ? half : width}px`;
    archive.style.left = `${left + half + GAP}px`;
    archive.style.width = `${half}px`;
    if (viewportHeight > 0) {
      const height = Math.max(button.getBoundingClientRect().height || 36, split ? (archive.getBoundingClientRect().height || 36) : 0);
      const bottom = `${Math.min(Math.max(viewportHeight - rect.top + GAP, 0), Math.max(viewportHeight - height, 0))}px`;
      button.style.top = 'auto';
      button.style.bottom = bottom;
      archive.style.top = 'auto';
      archive.style.bottom = bottom;
    } else {
      const top = `${Math.max(rect.top - 36 - GAP, 0)}px`;
      button.style.top = top;
      button.style.bottom = 'auto';
      archive.style.top = top;
      archive.style.bottom = 'auto';
    }
  }

  function sync() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (archiving) {
      // Facebook's bar went with select mode: Stop stays where Archive was until the run ends.
      const shown = language();
      archive.setAttribute('lang', shown.lang);
      archive.setAttribute('dir', shown.dir);
      archive.textContent = t('Stop');
      archive.setAttribute('aria-busy', 'true');
      archive.hidden = false;
      button.hidden = true;
      return;
    }
    const bar = enabled() ? doc.querySelector(BAR) : null;
    if (!bar || !chatBoxes(doc).length) {
      if (button) button.hidden = true;
      if (archive) archive.hidden = true;
      if (!bar) stop = true;
      return;
    }
    mount();
    const shown = language();
    for (const el of [button, archive]) {
      el.setAttribute('lang', shown.lang);
      el.setAttribute('dir', shown.dir);
    }
    button.textContent = words();
    if (running) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    button.hidden = false;
    const canArchive = !running && tickedChats(doc).length > 0 && Boolean(doneButton(doc));
    archive.textContent = t('Archive');
    archive.removeAttribute('aria-busy');
    archive.hidden = !canArchive;
    place(bar, canArchive);
  }

  const schedule = () => {
    timer ??= setTimer(() => {
      timer = null;
      sync();
    }, DELAY);
  };

  async function onClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (running) {
      stop = true;
      return;
    }
    if (allTicked()) {
      tickAll(doc, false);
      selected = 0;
      sync();
      return;
    }
    running = true;
    stop = false;
    sync();
    try {
      selected = await selectEverything({ doc, wait: (ms) => new Promise((done) => setTimer(done, ms)), stopped: () => stop || !enabled() });
    } finally {
      running = false;
      sync();
    }
    if (!stop) toast?.(plural(selected, 'Selected {count} chat. Press Delete to remove it.', 'Selected {count} chats. Press Delete to remove them.'), { small: true });
  }

  async function onArchive(event) {
    event.preventDefault();
    event.stopPropagation();
    if (archiving) {
      archiveStop = true;
      return;
    }
    const hrefs = tickedChats(doc);
    const done = doneButton(doc);
    if (running || !hrefs.length || !done) return;
    archiving = true;
    archiveStop = false;
    sync();
    const wait = (ms) => new Promise((resolve) => setTimer(resolve, ms));
    let result = { archived: 0, missed: 0 };
    try {
      done.click();
      await until(() => !chatBoxes(doc).length, wait);
      result = await archiveChats({ doc, hrefs, wait, stopped: () => archiveStop || !enabled() });
    } finally {
      archiving = false;
      archivedTotal += result.archived;
      sync();
      if (!enabled()) {
        stopTheme?.();
        stopTheme = null;
        host?.remove();
        host = null;
      }
    }
    if (result.archived === hrefs.length) toast?.(plural(result.archived, 'Archived {count} chat.', 'Archived {count} chats.'), { small: true });
    else toast?.(plural(hrefs.length, 'Archived {done} of {count} chat.', 'Archived {done} of {count} chats.', { done: result.archived }), { small: true });
  }

  return {
    start() {
      if (observer || !doc.body) return;
      const Observer = win?.MutationObserver ?? doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      observer = new Observer(schedule);
      observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-checked'] });
      win?.addEventListener?.('resize', schedule, { passive: true });
      sync();
    },
    stop() {
      observer?.disconnect();
      observer = null;
      win?.removeEventListener?.('resize', schedule);
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      stop = true;
      archiveStop = true;
      sync();
      if (!archiving) {
        stopTheme?.();
        stopTheme = null;
        host?.remove();
        host = null;
      }
    },
    sync,
    schedule,
    // For tests: the buttons' words and whether they show.
    state: () => ({
      shown: Boolean(button && !button.hidden && host?.isConnected),
      text: button?.textContent ?? '',
      busy: running,
      archive: archive && !archive.hidden && host?.isConnected ? archive.textContent : null,
    }),
    click: () => button?.click(),
    archive: () => archive?.click(),
    selected: () => selected,
    archived: () => archivedTotal,
  };
}

export default {
  id: 'selectAllChats',
  section: 'tools',
  webOnly: true,
  title: 'Select all chats',
  description: "In Messages, choose Select chat from any chat's menu and a Select all button comes up above Facebook's Delete. It ticks every chat, loading the whole list, so you can delete them in one go. Nothing goes until you press Delete and answer Facebook's question. Archive beside it moves the chats you ticked to Archived chats, one a second.",
  default: false,

  setup({ doc, win, settings, diagnostics, enabled, toast }) {
    const picker = createSelectAll({ doc, win, enabled, toast });
    followActive({
      doc,
      active: enabled,
      start: () => picker.start(),
      stop: () => picker.stop(),
      update: () => picker.schedule(),
      settings,
    });
    diagnostics?.add('Chats ticked by Select all', () => String(picker.selected()));
    diagnostics?.add('Chats archived by Archive', () => String(picker.archived()));
  },
};
