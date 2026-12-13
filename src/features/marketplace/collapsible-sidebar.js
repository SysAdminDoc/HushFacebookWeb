// A Hide sidebar button on Marketplace, in the watch of the listings. The left column is 360 px
// of a flex row (flex 0 0 auto, live 2026-12-13) beside role=main at flex 1 1 0px, so hiding it
// lets the listings take the room with no other change: the main column moved from x=360 to x=0
// and grew by the column's width. The button is a narrow vertical tab on the column's right edge,
// in its own shadow root, so it never joins Facebook's nodes. It sits in the gutter before the
// first card, which starts 28 px into the main column (live 2026-12-13), and at the screen's left
// edge while the column is hidden, so it covers no heading, search box or listing in either state.
// Hiding is only
// for this visit: a reload, or leaving Marketplace and coming back, shows the column again.
//
// The column is found without any words, so it works in every language Facebook offers: it is
// the role=navigation box outside the top bar that holds a search box and Marketplace links.
// The top bar navigation holds a Marketplace link too, but no search box. The mark on the column
// is an attribute, which React's check does not compare, and the hidden state is an attribute on
// <html>, so the column can be redrawn without losing it.

import { whenBodyReady } from '../../core/env.js';
import { t } from '../../core/i18n.js';

export const SIDEBAR_MARK = 'data-hfw-marketplace-sidebar';
export const TOGGLE_MARK = 'data-hfw-marketplace-sidebar-toggle';
const HIDDEN_MARK = 'data-hfw-marketplace-sidebar-hidden';
// The script's own, like its other elements, so Hide parts doesn't take the button for Facebook's.
const OWN_MARK = 'data-hushfacebook-web';
const DELAY = 100;

export const SIDEBAR_CSS = `html[${HIDDEN_MARK}="true"] [${SIDEBAR_MARK}] { display: none !important; }`;

// Styles for the button inside its shadow root, which page CSS doesn't reach. Facebook's color
// variables still do, since custom properties inherit.
const BUTTON_CSS = `
:host { all: initial; }
button {
  position: fixed; top: 50%; transform: translateY(-50%); z-index: 2147483000;
  display: inline-flex; align-items: center; gap: 6px;
  writing-mode: vertical-rl;
  padding: 12px 5px; border: 1px solid var(--divider, #3e4042); border-left: 0;
  border-radius: 0 10px 10px 0;
  background: var(--secondary-button-background, #3a3b3c); color: var(--primary-text, #e4e6eb);
  font: 600 13px/1.2 system-ui, sans-serif; cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}
button:hover { filter: brightness(1.15); }
button:focus-visible { outline: 2px solid var(--blue-link, #4599ff); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
`;

// The Marketplace sidebar: a navigation column outside the top bar holding its search box.
export function marketplaceSidebar(doc) {
  return [...doc.querySelectorAll('[role="navigation"]')].find((nav) =>
    !nav.closest('[role="banner"]') &&
    nav.querySelector('input[type="search"]') &&
    nav.querySelector('a[href*="/marketplace/"]')) ?? null;
}

export function createSidebarToggle({ doc, enabled, currentRoute, setTimer = (fn, ms) => setTimeout(fn, ms) }) {
  let hidden = false;
  let timer = null;
  let host = null;
  let button = null;

  const wanted = () => enabled() && (!currentRoute || currentRoute()?.type === 'marketplace');

  const paint = () => {
    const root = doc.documentElement;
    if (root) {
      if (hidden && root.getAttribute(HIDDEN_MARK) !== 'true') root.setAttribute(HIDDEN_MARK, 'true');
      if (!hidden && root.hasAttribute(HIDDEN_MARK)) root.removeAttribute(HIDDEN_MARK);
    }
    if (button) {
      const sidebar = hidden ? null : marketplaceSidebar(doc);
      const box = sidebar?.getBoundingClientRect();
      button.style.left = box?.width ? `${Math.round(box.right)}px` : '0px';
      button.textContent = '';
      const chevron = doc.createElement('span');
      chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = hidden ? '›' : '‹';
      button.append(chevron, doc.createTextNode(hidden ? t('Show sidebar') : t('Hide sidebar')));
      button.setAttribute('aria-expanded', String(!hidden));
    }
  };

  const removeButton = () => {
    host?.remove();
    host = null;
    button = null;
  };

  const ensureButton = () => {
    if (host?.isConnected) return;
    host = doc.createElement('div');
    host.setAttribute(TOGGLE_MARK, '');
    host.setAttribute(OWN_MARK, 'collapsible-marketplace-sidebar');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = BUTTON_CSS;
    button = doc.createElement('button');
    button.type = 'button';
    button.addEventListener('click', () => toggle());
    shadow.append(style, button);
    (doc.body ?? doc.documentElement).append(host);
  };

  const unmark = (keep) => {
    for (const marked of doc.querySelectorAll(`[${SIDEBAR_MARK}]`)) {
      if (marked !== keep) marked.removeAttribute(SIDEBAR_MARK);
    }
  };

  function toggle() {
    hidden = !hidden;
    paint();
  }

  function sync() {
    timer = null;
    if (!wanted()) {
      hidden = false;
      paint();
      unmark(null);
      removeButton();
      return;
    }
    const sidebar = marketplaceSidebar(doc);
    unmark(sidebar);
    if (sidebar?.getAttribute(SIDEBAR_MARK) === null) sidebar.setAttribute(SIDEBAR_MARK, '');
    if (sidebar) {
      ensureButton();
    } else {
      removeButton();
    }
    paint();
  }

  const schedule = () => {
    timer ??= setTimer(sync, DELAY);
  };

  return {
    start() {
      const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      new Observer(() => schedule()).observe(doc.body, { childList: true, subtree: true });
      doc.defaultView?.addEventListener?.('resize', schedule, { passive: true });
      sync();
    },
    sync,
    schedule,
    toggle,
    isHidden: () => hidden,
  };
}

export default {
  id: 'collapseMarketplaceSidebar',
  section: 'marketplace',
  title: 'Collapsible Marketplace sidebar',
  description: 'Adds a Hide sidebar button on Marketplace. It hides the left column so the listings take the room, and Show sidebar brings it back. The column comes back on a reload.',
  default: false,

  css: SIDEBAR_CSS,

  setup({ doc, router, settings, diagnostics, enabled }) {
    const toggle = createSidebarToggle({ doc, enabled, currentRoute: () => router?.current() });
    diagnostics?.add('Marketplace sidebars marked', () => String(doc.querySelectorAll(`[${SIDEBAR_MARK}]`).length));
    const begin = () => toggle.start();
    whenBodyReady(begin, doc);
    router?.subscribe(() => toggle.schedule());
    settings?.subscribe(() => toggle.schedule());
  },
};
