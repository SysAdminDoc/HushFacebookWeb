// Notices: the toasts the panel and the features put up, and the error notice (announceError),
// which shares their stacks. The stacks sit in the panel's root and move into the dialog while
// it's open (moveStacks), since nothing outside a modal dialog can be reached then. panel.js
// measures how far up they reach (measureNotices).

import { EXTENSION_RELOADED, extensionReloaded } from '../core/bridge.js';
import { t } from '../core/i18n.js';
import { h, icon } from './h.js';
import { ALERT_ICON } from './icons.js';

const ERROR_TOAST_GAP_MS = 15000;
const SOMETHING_WRONG = 'Something went wrong';
// How long a toast live region sits in the page, after it goes in or moves, before it is heard.
export const REGION_SETTLE_MS = 500;
// An error's code, or undefined. What the page throws can have a code that throws when read.
export const codeIn = (detail) => {
  try {
    return detail !== null && typeof detail === 'object' ? detail.code : undefined;
  } catch {
    return undefined;
  }
};

// The rest comes from the panel: open for the error notice's Open, and reloadFacebook (which
// reopens the panel after the reload) or reloadPage for the reload notice's Reload.
export function createToasts({ environment, dialog, launcher, open, reloadFacebook, reloadPage }) {
  // Each stack holds two live regions that are there from the start, since a region made with its
  // first notice may not be heard. Errors go to the assertive one. A role=alert inside a polite
  // region is two regions in one, which some screen readers speak twice. The third box is silent:
  // see settle() below.
  const liveRegions = (box) => {
    const polite = h('div', { class: 'toast-live', 'aria-live': 'polite' });
    const assertive = h('div', { class: 'toast-live', 'aria-live': 'assertive' });
    const waiting = h('div', { class: 'toast-wait' });
    box.append(polite, assertive, waiting);
    return { box, polite, assertive, waiting };
  };
  const toasts = liveRegions(h('div', { class: 'toasts' }));
  // Small notices, about something just done on the page, sit in the bottom-left corner, off the
  // feed.
  const corner = liveRegions(h('div', { class: 'toasts corner' }));
  // A region is heard only for what's added once it has settled in the page, and moving it (into
  // the dialog and back) can start it over. A notice that comes right then, like the startup error
  // or the ones waiting for the page's body, shows at once in the silent box and goes into its
  // region a moment later, which is a change the screen reader hears.
  let settled = false;
  let settleTimer = null;
  const held = new Map();
  const settle = () => {
    settled = false;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settled = true;
      for (const [el, region] of held) if (el.isConnected) region.append(el);
      held.clear();
    }, REGION_SETTLE_MS);
  };
  const moveStacks = (parent) => {
    if (toasts.box.parentNode === parent && corner.box.parentNode === parent) return;
    parent.append(toasts.box, corner.box);
    settle();
  };

  // duration Infinity keeps the notice until dismiss() on what this returns, or its action.
  // message can be a function, read as the notice goes up, so one that waited for the panel
  // comes in the language chosen by then.
  // actions: buttons in order. One with keep: true leaves the notice up after its click. The
  // buttons share one box, so a narrow window wraps them together under the message.
  // small: a one-line notice in the bottom corner, for something just done on the page.
  function toast(message, { tone = 'info', action, actions = action ? [action] : [], duration, small = false } = {}) {
    // An error also shows an icon, so it doesn't rest on the red edge alone. It sits in the
    // message, so a long one wraps beside it rather than dropping under it on a phone.
    const mark = tone === 'error' ? icon(ALERT_ICON) : null;
    mark?.setAttribute('class', 'toast-icon');
    const el = h('div', { class: `toast ${tone}${small ? ' small' : ''}` },
      h('span', { class: mark ? 'with-icon' : null }, mark, typeof message === 'function' ? message() : message),
      actions.length ? h('div', { class: 'actions' },
        ...actions.map((entry) => h('button', {
          type: 'button',
          text: t(entry.label),
          onclick: () => {
            const rootNode = el.getRootNode();
            const hadFocus = el.contains(rootNode?.activeElement);
            if (!entry.keep) el.remove();
            try {
              entry.run();
            } finally {
              if (hadFocus) {
                const nowFocused = rootNode?.activeElement;
                if (!nowFocused || !nowFocused.isConnected) {
                  const nextButton = toasts.box.querySelector('.toast button') ?? corner.box.querySelector('.toast button');
                  if (nextButton) nextButton.focus({ preventScroll: true });
                  else if (dialog?.open) dialog.querySelector('[data-key="close"]')?.focus({ preventScroll: true });
                  else if (launcher && !launcher.hidden) launcher.focus({ preventScroll: true });
                }
              }
            }
          },
        }))) : null);
    const stack = small ? corner : toasts;
    const region = stack[tone === 'error' ? 'assertive' : 'polite'];
    if (settled) region.append(el);
    else {
      stack.waiting.append(el);
      held.set(el, region);
    }
    // A notice the pointer is over, or that holds focus, stays until both move off it, then
    // gets its full time again.
    let hovered = false;
    let focused = false;
    let timer = null;
    const wait = duration ?? (actions.length ? 7000 : 4000);
    const schedule = () => {
      clearTimeout(timer);
      if (Number.isFinite(wait)) timer = setTimeout(() => { if (!hovered && !focused) el.remove(); }, wait);
    };
    el.addEventListener('pointerenter', () => { hovered = true; });
    el.addEventListener('pointerleave', () => { hovered = false; schedule(); });
    el.addEventListener('focusin', () => { focused = true; });
    el.addEventListener('focusout', (event) => {
      if (el.contains(event.relatedTarget)) return;
      focused = false;
      schedule();
    });
    schedule();
    return {
      dismiss() {
        clearTimeout(timer);
        el.remove();
      },
    };
  }

  let lastErrorToast = 0;
  let lastErrorNotice = null;
  // Once the extension is gone from this tab every save fails the same way, so one notice with a
  // Reload button stands for all of them. It stays until used or dismissed, and comes back only
  // when something you did needed it (force: a settings action, or a save from the page).
  let reloadNotice = null;
  const announceReload = (force = false) => {
    if (reloadNotice && !force) return reloadNotice;
    reloadNotice?.dismiss();
    lastErrorNotice?.dismiss();
    reloadNotice = toast(t('HushFacebook Web was updated. Reload this page to keep saving your changes.'), {
      tone: 'error',
      duration: Infinity,
      actions: [
        { label: 'Reload', run: () => (dialog.open ? reloadFacebook() : reloadPage()) },
        { label: 'Dismiss', run: () => {} },
      ],
    });
    return reloadNotice;
  };
  // A failure the reload caused goes under the reload notice, even one (a download, say) that
  // found out before the storage did. After a reload, so does one logged before the panel could
  // see why. Anything else, like a copy the clipboard refused, keeps its own.
  const announceError = (entry, force = false, translated = null, detail) => {
    if (codeIn(detail) === EXTENSION_RELOADED || (detail === undefined && extensionReloaded(environment.storage))) {
      announceReload(force);
      return;
    }
    if (!force && Date.now() - lastErrorToast < ERROR_TOAST_GAP_MS) return;
    if (force) lastErrorNotice?.dismiss();
    lastErrorToast = Date.now();
    // The log keeps the English. The notice shows it translated where the catalog has it, and a
    // message that already ends its sentence doesn't get a second period. One logged as a phrase
    // with vars (a rule's id, a feature's title) is said again from the phrase, its vars
    // translated too. A message the catalog doesn't have, in a language that has a catalog, makes
    // the notice say something went wrong, and Diagnostics has the English.
    const vars = entry.phrase ? Object.fromEntries(Object.entries(entry.vars ?? {}).map(([name, value]) => [name, t(String(value))])) : undefined;
    const own = entry.phrase ? t(entry.phrase, vars) : t(entry.message);
    const untranslated = entry.phrase ? t(entry.phrase) === entry.phrase : own === entry.message;
    const message = translated ?? (untranslated && t(SOMETHING_WRONG) !== SOMETHING_WRONG ? t(SOMETHING_WRONG) : own);
    const text = /[.!?。！？]$/.test(message) ? t('{message} Details are in Diagnostics.', { message }) : t('{message}. Details are in Diagnostics.', { message });
    lastErrorNotice = toast(text, { tone: 'error', action: { label: 'Open', run: () => open('diagnostics') } });
  };

  return {
    toasts, corner, settle, moveStacks, toast, announceReload, announceError,
    // actionError (panel-actions.js) hands back the notice it just put up.
    get lastErrorNotice() { return lastErrorNotice; },
  };
}
