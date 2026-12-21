// Dismiss signed-out login wall: hides Facebook's full-page login nag dialog and bottom
// sign-in banner when browsing public Pages, posts, videos, groups, events, or Marketplace
// listings while signed out, and restores page scrolling without deleting React-owned nodes.
// Never touches authenticated sessions (c_user cookie present) or explicit login/home routes.
// Works in content mode.

import { accountFromCookie } from '../../core/account-keys.js';
import { followActive } from '../../core/env.js';

export const WALL_MARK = 'data-hfw-login-wall';
export const ACTIVE_MARK = 'data-hfw-login-wall-active';
const ARIA_SAVED = 'data-hfw-login-aria';
const INERT_SAVED = 'data-hfw-login-inert';

const AUTH_ROUTE = /^\/(?:$|home\.php$|login(?:\.php|\/|$)|checkpoint(?:\/|$)|recover(?:\/|$)|reg(?:\/|$)|r\.php$|signup(?:\/|$)|two_step_verification(?:\/|$)|confirmemail\.php$|device(?:\/|$))/i;
const LOGIN_FORM_SELECTOR = 'form[action*="/login"], form#login_popup_cta_form, input[type="password"], input[name="pass"]';
const LOGIN_LINK_SELECTOR = 'a[href*="/login"], a[href*="/login.php"]';
const SIGNUP_LINK_SELECTOR = 'a[href*="/r.php"], a[href*="/reg"], a[href*="/signup"]';
const BANNER_SEED_SELECTOR = `${LOGIN_FORM_SELECTOR}, ${LOGIN_LINK_SELECTOR}`;
const OVERLAY_LEVELS = 3;
const DELAY_MS = 120;

export const LOGIN_WALL_CSS = [
  `[${WALL_MARK}] { display: none !important; visibility: hidden !important; pointer-events: none !important; }`,
  `html[${ACTIVE_MARK}], html[${ACTIVE_MARK}] body { overflow: auto !important; overflow-y: auto !important; height: auto !important; }`,
].join('\n');

export function isSignedOutPublicRoute(doc, href) {
  if (!doc) return false;
  if (accountFromCookie(doc.cookie) !== null) return false;
  try {
    const url = new URL(href);
    return !AUTH_ROUTE.test(url.pathname);
  } catch {
    return false;
  }
}

export function isLoginWallDialog(element) {
  if (!element || element.nodeType !== 1) return false;
  if (element.closest('[role="main"], [role="banner"]')) return false;
  if (element.querySelector(LOGIN_FORM_SELECTOR)) return true;
  return Boolean(element.querySelector(LOGIN_LINK_SELECTOR) && element.querySelector(SIGNUP_LINK_SELECTOR));
}

function overlayRoot(dialog) {
  let target = dialog;
  let parent = dialog.parentElement;
  for (let level = 0; level < OVERLAY_LEVELS && parent && parent.tagName !== 'BODY' && parent.tagName !== 'HTML'; level++) {
    if (parent.querySelector('[role="main"], [role="banner"]')) break;
    if (parent.children.length === 1 || parent.getAttribute('role') === 'presentation') {
      target = parent;
      parent = parent.parentElement;
    } else {
      break;
    }
  }
  return target;
}

export function isLoginBanner(element, styleOf) {
  if (!element || element.nodeType !== 1) return false;
  if (element.closest(`[${WALL_MARK}], [role="main"], [role="banner"], [role="dialog"]`)) return false;
  if (element.id === 'pagelet_growth_expanding_cta') return true;
  const hasAuth = Boolean(element.querySelector(LOGIN_FORM_SELECTOR))
    || Boolean(element.querySelector(LOGIN_LINK_SELECTOR) && element.querySelector(SIGNUP_LINK_SELECTOR));
  if (!hasAuth) return false;
  const pos = styleOf?.(element)?.position ?? element.style?.position ?? '';
  return pos === 'fixed' || pos === 'sticky';
}

function unlockInertAncestors(doc) {
  const main = doc.querySelector('[role="main"]');
  if (!main) return;
  for (let node = main; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    if (node.getAttribute('aria-hidden') === 'true') {
      node.setAttribute(ARIA_SAVED, 'true');
      node.removeAttribute('aria-hidden');
    }
    if (node.hasAttribute('inert')) {
      node.setAttribute(INERT_SAVED, '');
      node.removeAttribute('inert');
    }
  }
}

export function clearLoginWallMarks(doc) {
  doc?.documentElement?.removeAttribute(ACTIVE_MARK);
  if (!doc) return;
  for (const el of doc.querySelectorAll(`[${WALL_MARK}]`)) el.removeAttribute(WALL_MARK);
  for (const el of doc.querySelectorAll(`[${ARIA_SAVED}]`)) {
    if (el.getAttribute(ARIA_SAVED) === 'true') el.setAttribute('aria-hidden', 'true');
    el.removeAttribute(ARIA_SAVED);
  }
  for (const el of doc.querySelectorAll(`[${INERT_SAVED}]`)) {
    el.setAttribute('inert', '');
    el.removeAttribute(INERT_SAVED);
  }
}

export function markLoginWalls(doc, styleOf) {
  let count = 0;
  for (const dialog of doc.querySelectorAll('[role="dialog"]')) {
    if (!isLoginWallDialog(dialog)) continue;
    const root = overlayRoot(dialog);
    if (!root.hasAttribute(WALL_MARK)) {
      root.setAttribute(WALL_MARK, 'dialog');
      count++;
    }
  }
  const cta = doc.getElementById?.('pagelet_growth_expanding_cta');
  if (cta && !cta.hasAttribute(WALL_MARK)) {
    cta.setAttribute(WALL_MARK, 'banner');
    count++;
  }
  for (const seed of doc.querySelectorAll(BANNER_SEED_SELECTOR)) {
    if (seed.closest(`[${WALL_MARK}], [role="main"], [role="banner"], [role="dialog"]`)) continue;
    let node = seed;
    while (node && node !== doc.body && node !== doc.documentElement) {
      if (isLoginBanner(node, styleOf)) {
        if (!node.hasAttribute(WALL_MARK)) {
          node.setAttribute(WALL_MARK, 'banner');
          count++;
        }
        break;
      }
      node = node.parentElement;
    }
  }
  if (doc.querySelector(`[${WALL_MARK}]`)) {
    doc.documentElement?.setAttribute(ACTIVE_MARK, '');
    unlockInertAncestors(doc);
  } else {
    doc.documentElement?.removeAttribute(ACTIVE_MARK);
  }
  return count;
}

export default {
  id: 'dismissLoginWall',
  section: 'promotions',
  webOnly: true,
  title: 'Dismiss signed-out login wall',
  description: "Hides Facebook's sign-in dialog and bottom login banner while you browse signed out, and keeps the page scrollable. Signed-in sessions and login pages stay untouched.",
  default: false,
  css: LOGIN_WALL_CSS,

  setup({ doc, win, router, settings, enabled, diagnostics }) {
    if (!doc) return;
    const styleOf = (el) => win?.getComputedStyle?.(el) ?? el.style;
    let observer = null;
    let timer = null;
    let dismissed = 0;
    const active = () => enabled() && isSignedOutPublicRoute(doc, win?.location?.href ?? doc.location?.href ?? '');

    const sync = () => {
      timer = null;
      if (!active()) {
        clearLoginWallMarks(doc);
        return;
      }
      dismissed += markLoginWalls(doc, styleOf);
    };
    const schedule = () => {
      if (!active()) {
        clearLoginWallMarks(doc);
        return;
      }
      if (timer !== null) return;
      timer = (win?.setTimeout ?? setTimeout)(sync, DELAY_MS);
    };
    const start = () => {
      if (observer || !doc.body) return;
      const Observer = win?.MutationObserver ?? globalThis.MutationObserver;
      observer = new Observer(schedule);
      observer.observe(doc.body, { childList: true, subtree: true });
      sync();
    };
    const stop = () => {
      observer?.disconnect();
      observer = null;
      if (timer !== null) {
        (win?.clearTimeout ?? clearTimeout)(timer);
        timer = null;
      }
      clearLoginWallMarks(doc);
    };

    followActive({ doc, settings, router, active, start, stop, update: sync });
    diagnostics?.add('Login walls dismissed', () => String(dismissed));
  },
};
