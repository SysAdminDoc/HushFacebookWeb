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

import { whenBodyReady } from '../../core/env.js';
import { plural, t } from '../../core/i18n.js';
import { uiTokens } from '../../ui/styles.js';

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

const CSS = `
:host { all: initial; ${uiTokens} color-scheme: dark; }
button {
  position: fixed; z-index: 2147483000; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 36px; padding: 8px 12px; border: 1px solid var(--surface1); border-radius: 6px;
  background: var(--base); color: var(--text); font: 600 13px/1.2 system-ui, sans-serif;
  cursor: pointer; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35); box-sizing: border-box;
  transition: transform 0.12s ease, background 0.12s ease;
}
button:hover { background: var(--selected); transform: translateY(-1px); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
button[hidden] { display: none; }
button[aria-busy="true"] { cursor: progress; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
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

export function createSelectAll({ doc, win, enabled, toast, setTimer = (fn, ms) => setTimeout(fn, ms) }) {
  let host = null;
  let button = null;
  let timer = null;
  let running = false;
  let stop = false;
  let selected = 0;

  function mount() {
    if (host?.isConnected) return;
    host = doc.createElement('div');
    host.setAttribute('data-hushfacebook-web', 'select-all-chats');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    button = doc.createElement('button');
    button.type = 'button';
    button.hidden = true;
    button.addEventListener('click', onClick);
    shadow.append(style, button);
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

  function place(bar) {
    const rect = bar.getBoundingClientRect();
    button.style.left = `${Math.max(rect.left, 0)}px`;
    button.style.width = `${Math.max(rect.width, 120)}px`;
    button.style.top = `${Math.max(rect.top - 36 - GAP, 0)}px`;
  }

  function sync() {
    timer = null;
    const bar = enabled() ? doc.querySelector(BAR) : null;
    if (!bar || !chatBoxes(doc).length) {
      if (button) button.hidden = true;
      if (!bar) stop = true;
      return;
    }
    mount();
    button.textContent = words();
    if (running) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    button.hidden = false;
    place(bar);
  }

  const schedule = () => {
    timer ??= setTimer(sync, DELAY);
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

  return {
    start() {
      const Observer = win?.MutationObserver ?? doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      new Observer(schedule).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-checked'] });
      win?.addEventListener?.('resize', schedule, { passive: true });
      sync();
    },
    sync,
    schedule,
    // For tests: the button's words and whether it shows.
    state: () => ({ shown: Boolean(button && !button.hidden && host?.isConnected), text: button?.textContent ?? '', busy: running }),
    click: () => button?.click(),
    selected: () => selected,
  };
}

export default {
  id: 'selectAllChats',
  section: 'tools',
  webOnly: true,
  title: 'Select all chats',
  description: "In Messages, choose Select chat from any chat's menu and a Select all button comes up above Facebook's Delete. It ticks every chat, loading the whole list, so you can delete them in one go. Nothing goes until you press Delete and answer Facebook's question.",
  default: false,

  setup({ doc, win, settings, diagnostics, enabled, toast }) {
    const picker = createSelectAll({ doc, win, enabled, toast });
    whenBodyReady(() => picker.start(), doc);
    settings?.subscribe(() => picker.schedule());
    diagnostics?.add('Chats ticked by Select all', () => String(picker.selected()));
  },
};
