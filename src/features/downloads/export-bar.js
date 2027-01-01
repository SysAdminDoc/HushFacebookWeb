// Export lists' bar and its Load all loop.
//
// The bar floats in the page's top corner inside its own closed shadow root, appended to the end
// of <body> like the Download button (button.js) and the settings panel, so it never becomes part
// of Facebook's markup and Facebook's styles can't reach it. Nothing is written into Facebook's
// own nodes. Its buttons are real <button>s, so Tab reaches them where the page's order puts the
// bar (the end of the page) and Enter or Space press them. export-lists.js steers Tab between a
// dialog's controls and the bar, since a dialog keeps Tab inside itself.
//
// Clicks, keys and focus coming out of the bar stop at its box, so a handler Facebook keeps on
// the document never takes a press on the bar for a click outside its dialog, or a key for one
// of its single-letter shortcuts.
//
// show({ beside }): an element the bar keeps clear of, the blocked list's dialog, whose own close
// button sits in the top corner the bar takes elsewhere. The bar moves into the room past the
// dialog's end edge, wrapping its buttons to fit, or to the bottom corner when that room is too
// narrow for even two buttons a row.

import { language, t } from '../../core/i18n.js';
import { watchPageTheme } from '../../ui/page-theme.js';
import { uiLightTokens, uiTokens } from '../../ui/styles.js';

const CSS = `
:host { all: initial; ${uiTokens} color-scheme: dark; }
:host([data-theme="light"]) { ${uiLightTokens} color-scheme: light; }
.bar {
  position: fixed; z-index: 2147483000; top: 72px; inset-inline-end: 16px; max-width: calc(100vw - 32px);
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px;
  border: 1px solid var(--surface1); border-radius: 10px; background: var(--base); color: var(--text);
  font: 600 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  backdrop-filter: blur(8px); box-shadow: 0 6px 20px var(--shadow-md);
}
.bar[hidden] { display: none; }
.count { padding: 0 6px; color: var(--subtext); font-weight: 500; white-space: nowrap; font-variant-numeric: tabular-nums; cursor: grab; touch-action: none; user-select: none; }
.bar[data-dragging] .count { cursor: grabbing; }
button {
  min-height: 32px; padding: 7px 11px; border: 1px solid var(--surface1); border-radius: 6px;
  background: var(--surface0); color: var(--text); font: inherit; cursor: pointer;
  transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease;
}
button:hover:not(:disabled) { background: var(--selected); border-color: var(--tile-hover-border); transform: translateY(-1px); }
button:active:not(:disabled) { background: var(--surface1); transform: none; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button:disabled { opacity: 0.55; cursor: not-allowed; }
button[data-loading="true"] { background: var(--selected); border-color: var(--accent); }
@media (prefers-reduced-motion: reduce) { button { transition: none; } button:hover:not(:disabled) { transform: none; } }
@media (forced-colors: active) { .bar, button { border: 1px solid CanvasText; } button[data-loading="true"] { border-color: Highlight; } }
`;

// Events that stop at the bar's box (see the top).
// The narrowest room beside a dialog the bar still goes into (two buttons a row).
const BESIDE_MIN = 240;
// How close a dropped bar may come to the window's edge.
const EDGE = 8;

const KEPT_IN = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'touchstart', 'touchend',
  'keydown', 'keypress', 'keyup', 'focusin', 'focusout'];

export function createListBar({ doc, onLoad, onSave, onSaveRemoved }) {
  let host = null;
  let shadow = null;
  let bar = null;
  let count = null;
  let buttons = null;
  let stopTheme = null;
  // Where it was dropped, for the rest of the visit (#21: the bar sat over the list).
  let moved = null;

  // Keeps a dropped bar on screen, the window resized or not.
  function moveTo(left, top) {
    const win = doc.defaultView;
    const { width, height } = bar.getBoundingClientRect();
    moved = {
      left: Math.max(EDGE, Math.min(left, win.innerWidth - width - EDGE)),
      top: Math.max(EDGE, Math.min(top, win.innerHeight - height - EDGE)),
    };
    const { style } = bar;
    style.insetInlineEnd = 'auto';
    style.bottom = 'auto';
    style.maxWidth = `${Math.max(BESIDE_MIN, win.innerWidth - 2 * EDGE)}px`;
    style.left = `${moved.left}px`;
    style.top = `${moved.top}px`;
  }

  // Dragged by its count, with the mouse, a pen or a finger.
  function startDrag(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = bar.getBoundingClientRect();
    const dx = event.clientX - rect.left;
    const dy = event.clientY - rect.top;
    count.setPointerCapture?.(event.pointerId);
    bar.dataset.dragging = '';
    const move = (next) => moveTo(next.clientX - dx, next.clientY - dy);
    const end = () => {
      count.removeEventListener('pointermove', move);
      count.removeEventListener('pointerup', end);
      count.removeEventListener('pointercancel', end);
      delete bar.dataset.dragging;
    };
    count.addEventListener('pointermove', move);
    count.addEventListener('pointerup', end);
    count.addEventListener('pointercancel', end);
  }

  function mount() {
    if (host?.isConnected) return;
    if (!host) {
      host = doc.createElement('div');
      host.setAttribute('data-hushfacebook-web', 'export');
      // The page's own rules (Custom CSS too) can't hide or move the bar.
      host.setAttribute('style', 'all: initial !important');
      for (const type of KEPT_IN) host.addEventListener(type, (event) => event.stopPropagation());
      shadow = host.attachShadow({ mode: 'closed' });
      const style = doc.createElement('style');
      style.textContent = CSS;
      bar = doc.createElement('div');
      bar.className = 'bar';
      bar.setAttribute('role', 'group');
      bar.hidden = true;
      count = doc.createElement('span');
      count.className = 'count';
      count.addEventListener('pointerdown', startDrag);
      const make = (role, run) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.dataset.role = role;
        button.addEventListener('click', (event) => {
          event.preventDefault();
          run();
        });
        return button;
      };
      buttons = {
        load: make('load', () => onLoad()),
        txt: make('txt', () => onSave('txt')),
        csv: make('csv', () => onSave('csv')),
        removed: make('removed', () => onSaveRemoved?.()),
      };
      buttons.removed.hidden = true;
      bar.append(count, ...Object.values(buttons));
      shadow.append(style, bar);
      stopTheme = watchPageTheme(doc, (theme) => {
        if (theme === 'light') host.dataset.theme = 'light';
        else delete host.dataset.theme;
      });
    }
    (doc.body ?? doc.documentElement).append(host);
  }

  let beside = null;
  function place() {
    if (moved) {
      moveTo(moved.left, moved.top);
      return;
    }
    const { style } = bar;
    style.removeProperty('top');
    style.removeProperty('bottom');
    style.removeProperty('max-width');
    if (!beside?.isConnected) return;
    const win = doc.defaultView;
    const rect = beside.getBoundingClientRect();
    const rtl = win.getComputedStyle(doc.documentElement).direction === 'rtl';
    const room = (rtl ? rect.left : win.innerWidth - rect.right) - 32;
    if (room >= BESIDE_MIN) {
      style.maxWidth = `${room}px`;
    } else {
      style.top = 'auto';
      style.bottom = '16px';
    }
  }
  const onResize = () => {
    if (bar && !bar.hidden) place();
  };

  // In the order Tab visits them (only visible buttons).
  const order = () => (buttons ? Object.values(buttons).filter((button) => !button.hidden) : []);

  return {
    // state: { count, loading, beside, removed }. The words are set again each time, so a language change shows.
    show({ count: entries, loading, beside: keepClear = null, removed = 0 }) {
      mount();
      if (!beside && keepClear) doc.defaultView.addEventListener('resize', onResize);
      else if (beside && !keepClear) doc.defaultView.removeEventListener('resize', onResize);
      beside = keepClear;
      const shown = language();
      bar.setAttribute('lang', shown.lang);
      bar.setAttribute('dir', shown.dir);
      bar.setAttribute('aria-label', t('Export this list'));
      const words = t('{count} on this list', { count: entries });
      if (count.textContent !== words) count.textContent = words;
      const load = loading ? t('Stop') : t('Load all');
      if (buttons.load.textContent !== load) buttons.load.textContent = load;
      buttons.load.dataset.loading = String(Boolean(loading));
      buttons.txt.textContent = t('Save .txt');
      buttons.csv.textContent = t('Save .csv');
      if (removed > 0) {
        buttons.removed.textContent = t('Save removed ({count})', { count: removed });
        buttons.removed.hidden = false;
      } else {
        buttons.removed.hidden = true;
      }
      bar.hidden = false;
      place();
    },
    hide() {
      if (beside) doc.defaultView.removeEventListener('resize', onResize);
      beside = null;
      if (bar) bar.hidden = true;
      host?.remove();
    },
    shown: () => Boolean(host?.isConnected && bar && !bar.hidden),
    isHost: (node) => Boolean(host) && node === host,
    // Where a save's temporary link goes, so it stays out of Facebook's markup.
    container: () => shadow,
    // Which of the bar's buttons has focus: 'first', 'last', another button's role, or null.
    focused() {
      const active = shadow?.activeElement ?? null;
      const list = order();
      if (!active || !list.includes(active)) return null;
      if (active === list[0]) return 'first';
      if (active === list.at(-1)) return 'last';
      return active.dataset.role;
    },
    focus(which) {
      const list = order();
      (which === 'last' ? list.at(-1) : list[0])?.focus({ preventScroll: true });
    },
    // For tests: what the bar shows, and a press of one of its buttons.
    state: () => ({
      shown: Boolean(host?.isConnected && bar && !bar.hidden),
      count: count?.textContent ?? '',
      buttons: order().map((button) => button.textContent),
      loading: buttons?.load.dataset.loading === 'true',
      label: bar?.getAttribute('aria-label') ?? '',
      // Where place() put it: the bottom corner, or the widest it may be beside a dialog.
      place: { bottom: bar?.style.bottom ?? '', maxWidth: bar?.style.maxWidth ?? '' },
    }),
    press: (role) => buttons?.[role]?.click(),
    // For tests: the count the bar is dragged by, and where it was dropped.
    grip: () => count,
    dropped: () => ({ left: bar?.style.left ?? '', top: bar?.style.top ?? '' }),
    remove() {
      if (beside) doc.defaultView.removeEventListener('resize', onResize);
      beside = null;
      stopTheme?.();
      stopTheme = null;
      host?.remove();
      host = null;
    },
  };
}

// Load all: scroll the list's scroller to its end, wait a round, and go again until two rounds
// in a row bring nothing new (no new entries and the scroller no taller). Two, since one answer
// from Facebook can take longer than a round. measure() returns { count, height }, or null once
// the list has gone (another page, the dialog closed). onDone(reason): 'done', 'stopped',
// 'gone' or 'limit'.
export const ROUND_MS = 2000;
export const QUIET_ROUNDS = 2;
// An hour at a round every two seconds, so a list that keeps growing for ever still stops.
export const MAX_ROUNDS = 1800;
const TIMERS = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };

export function createLoader({ scroll, measure, onRound, onDone, round = ROUND_MS, quietRounds = QUIET_ROUNDS, maxRounds = MAX_ROUNDS, timers = TIMERS }) {
  let timer = null;
  let running = false;
  let quiet = 0;
  let rounds = 0;
  let last = null;

  function finish(reason) {
    if (!running) return;
    running = false;
    if (timer !== null) timers.clear(timer);
    timer = null;
    onDone?.(reason);
  }

  function next() {
    try {
      scroll();
    } catch {
      // A scroller that went away is found on the next measure.
    }
    timer = timers.set(step, round);
  }

  function step() {
    timer = null;
    if (!running) return;
    const now = measure();
    if (!now) {
      finish('gone');
      return;
    }
    quiet = last && now.count === last.count && now.height === last.height ? quiet + 1 : 0;
    last = now;
    onRound?.(now);
    if (quiet >= quietRounds) {
      finish('done');
      return;
    }
    if (++rounds >= maxRounds) {
      finish('limit');
      return;
    }
    next();
  }

  return {
    start() {
      if (running) return;
      const now = measure();
      if (!now) return;
      running = true;
      quiet = 0;
      rounds = 0;
      last = now;
      next();
    },
    stop: () => finish('stopped'),
    // The list went away while loading.
    cancel: () => finish('gone'),
    running: () => running,
  };
}
