// Messages only: Facebook as a dedicated Messenger web client after Meta's April 2026 shutdown
// of messenger.com, without the feed. Mirrors marketplace-only.js: Facebook opens on /messages/,
// Home goes to /messages/ whenever it would load (by URL, logo/Home click, or SPA navigation),
// and the top bar hides feed/Video/Marketplace/Groups/Gaming tabs while keeping Messenger,
// Notifications, Menu and profile controls. Links to anything else still open where they lead.
// Works in content mode.

import { parseRoute } from '../../core/route.js';
import { FIND_FRIENDS, HOSTS, OTHER_TABS as UNLISTED_TABS, TAB_ROWS, hide, place } from '../appearance/declutter-table.js';
import { claimHomeRedirect, onceLoaded, sameTabLink } from './start.js';

export const MESSAGES = '/messages/';
const MESSAGES_LINKS = [
  '[role="banner"] a[href="/messages/"]',
  '[role="banner"] a[href^="/messages/?"]',
  ...HOSTS.map((host) => `[role="navigation"] a[href^="${host}/messages/"]`),
].join(', ');
// Set on <html> while the script has stopped sending Home away (see mayRedirect).
export const LOOP_MARK = 'data-hfw-messages-loop';
const GUARD_KEY = 'hfw:messagesOnlyGuard';
export const BOUNCE_MS = 60000;
export const MAX_BOUNCES = 4;
export const STOP_MS = 10 * 60000;

const ALL_CENTER_TABS = ['a[href="/"]', ...TAB_ROWS.map((row) => row.link), UNLISTED_TABS].join(', ');
// Keep the feed hidden for the moment it takes to leave Home.
export const MESSAGES_ONLY_CSS = [
  hide([place.tab(ALL_CENTER_TABS), FIND_FRIENDS].join(',\n')),
  `html[data-hfw-route="home"]:not([${LOOP_MARK}]) [role="main"] { visibility: hidden !important; }`,
].join('\n');

function readGuard(storage) {
  try {
    const guard = JSON.parse(storage.getItem(GUARD_KEY) ?? '{}');
    return guard && typeof guard === 'object' ? guard : {};
  } catch {
    return {};
  }
}

export function mayRedirect(win, now = Date.now()) {
  try {
    const storage = win.sessionStorage;
    const guard = readGuard(storage);
    if (Number.isFinite(guard.stopped) && now - guard.stopped >= 0 && now - guard.stopped < STOP_MS) return false;
    const bounced = Number.isFinite(guard.sent) && now - guard.sent >= 0 && now - guard.sent < BOUNCE_MS;
    const bounces = bounced ? (Number(guard.bounces) || 0) + 1 : 0;
    if (bounces >= MAX_BOUNCES) {
      storage.setItem(GUARD_KEY, JSON.stringify({ stopped: now }));
      return false;
    }
    storage.setItem(GUARD_KEY, JSON.stringify({ sent: now, bounces }));
    return true;
  } catch {
    return true;
  }
}

export function noteInput(win) {
  try {
    const guard = readGuard(win.sessionStorage);
    if (Number.isFinite(guard.sent)) win.sessionStorage.removeItem(GUARD_KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }
}

const isHome = (href) => {
  try {
    const url = new URL(href);
    return /^(www|web)\.facebook\.com$/.test(url.hostname) && parseRoute(href).type === 'home';
  } catch {
    return false;
  }
};

export function goToMessages(win) {
  const link = win.document?.querySelector?.(MESSAGES_LINKS);
  if (link) link.click();
  else win.location.assign(MESSAGES);
}

export default {
  id: 'messagesOnly',
  section: 'opening',
  webOnly: true,
  title: 'Messages only',
  description: 'Turns Facebook into Messages without the feed. Facebook opens on Messages, Home takes you there too, and the top bar keeps only Messenger, Notifications, Menu and profile buttons. While this is on, Open on a chosen tab waits.',
  default: false,
  // Marketplace only takes precedence when both are enabled, so Messages only yields its CSS too.
  css: (get) => (get('marketplaceOnly') ? '' : MESSAGES_ONLY_CSS),

  setup({ win, router, settings, enabled, log }) {
    const active = () => enabled() && !settings?.enabled?.('marketplaceOnly');
    let warned = false;
    const leaveHome = () => {
      if (mayRedirect(win)) {
        win.location.replace(MESSAGES);
        return;
      }
      win.document?.documentElement?.setAttribute(LOOP_MARK, '');
      if (warned) return;
      warned = true;
      log?.warn('Messages only stopped sending Home to Messages for a while, because Messages keeps sending this tab back.');
    };

    let wasOn = null;
    onceLoaded(settings, () => {
      wasOn = active();
      if (wasOn && isHome(win.location.href) && claimHomeRedirect(win, 'messagesOnly')) leaveHome();
    });

    settings?.subscribe?.(() => {
      if (wasOn === null) return;
      const on = active();
      const turnedOn = on && !wasOn;
      wasOn = on;
      if (turnedOn && isHome(win.location.href)) leaveHome();
    });

    let counting = true;
    const onInput = (event) => {
      if (!counting || !event.isTrusted || !active() || isHome(win.location.href)) return;
      counting = false;
      noteInput(win);
    };
    win.addEventListener('pointerdown', onInput, { capture: true, passive: true });
    win.addEventListener('keydown', onInput, { capture: true, passive: true });

    win.addEventListener('click', (event) => {
      if (!active()) return;
      const anchor = sameTabLink(event);
      if (!anchor || !isHome(anchor.href)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      goToMessages(win);
    }, { capture: true });

    router?.subscribe((route) => {
      if (route.type !== 'home') win.document?.documentElement?.removeAttribute(LOOP_MARK);
      else if (active()) leaveHome();
    });
  },
};
