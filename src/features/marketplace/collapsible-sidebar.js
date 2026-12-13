// A Hide sidebar button on Marketplace, in the watch of the listings. The left column is 360 px
// of a flex row (flex 0 0 auto, live 2026-12-13) beside role=main at flex 1 1 0px, so hiding it
// lets the listings take the room with no other change: the main column moved from x=360 to x=0
// and grew by the column's width. While the column is up the button is a plain icon in the header
// row, just left of the settings gear (the heading ends at x=235 and the 36 px gear sits at x=308
// in a 360 px column, live 2026-12-13), styled like the panel's own launcher button. While it is
// hidden, the same icon sits just right of the main column's heading ("Today's picks" ends at
// x=162 with the column gone, its row empty until the location controls at x=1295), anchored to
// that heading instead of floating where the column's header used to be. On a listing's own page,
// where that heading is the item's title, it falls back to a narrow
// vertical tab at the screen's left edge, in the 28 px gutter before the first card. Either way it
// covers no heading, search box or listing, and it sits in its own shadow root, so it never joins
// Facebook's nodes. Hiding is only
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
  position: fixed; z-index: 2147483000;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  color: var(--primary-text, #e4e6eb);
  font: 600 13px/1.2 system-ui, sans-serif; cursor: pointer;
}
button:focus-visible { outline: 2px solid var(--blue-link, #4599ff); outline-offset: 2px; }
:host([data-mode="header"]) button {
  width: 40px; height: 40px; padding: 0; border: 0; border-radius: 50%; display: grid; place-items: center;
  color: var(--primary-icon, var(--primary-text, #e4e6eb));
  background: var(--secondary-button-background, #3a3b3c);
}
:host([data-mode="header"]) button:hover { background-image: linear-gradient(var(--hover-overlay, #ffffff1a), var(--hover-overlay, #ffffff1a)); }
:host([data-mode="header"]) button:active { background-image: linear-gradient(var(--press-overlay, #ffffff33), var(--press-overlay, #ffffff33)); }
:host([data-mode="header"]) svg { width: 22px; height: 22px; }
:host([data-mode="header"]) .label { display: none; }
:host([data-mode="edge"]) button {
  top: 50%; transform: translateY(-50%);
  writing-mode: vertical-rl;
  padding: 12px 5px; border: 1px solid var(--divider, #3e4042); border-left: 0;
  border-radius: 0 10px 10px 0;
  background: var(--secondary-button-background, #3a3b3c);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}
:host([data-mode="edge"]) button:hover { filter: brightness(1.15); }
:host([data-mode="edge"]) .icon { display: none; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
`;

const PANEL_ICON = [
  ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }],
  ['line', { x1: '9.5', y1: '4', x2: '9.5', y2: '20' }],
];

// The settings gear in the sidebar header: the button named by its settings label. Its words are
// in the page's language, but the label's id is not.
export function settingsButton(sidebar) {
  if (!sidebar) return null;
  const named = sidebar.querySelector('[role="button"][aria-labelledby$="-settings-label"]');
  if (named) return named;
  const heading = sidebar.querySelector('h1')?.getBoundingClientRect();
  return [...sidebar.querySelectorAll('[role="button"]')].find((el) => {
    const r = el.getBoundingClientRect();
    return r.width >= 24 && r.width <= 48 && r.height >= 24 && r.height <= 48 &&
      (!heading?.width || (r.x >= heading.right && r.y < heading.bottom && r.bottom > heading.y));
  }) ?? null;
}

// The main column's heading, the first one at its top: where the button goes while the sidebar
// is hidden. Found by place, never by its words, so it works on the home, category and search
// pages in any language.
export function mainHeading(doc) {
  const main = doc.querySelector('[role="main"]');
  if (!main) return null;
  const box = main.getBoundingClientRect();
  return [...main.querySelectorAll('h1, h2')].find((heading) => {
    const r = heading.getBoundingClientRect();
    return r.width > 0 && (!box.width || (r.y >= box.y - 4 && r.y < box.y + 120 && r.width <= box.width));
  }) ?? null;
}

// A heading's text box: its own box can run the column's full width, which says nothing about
// where its words end.
export function headingBox(doc, heading) {
  try {
    const range = doc.createRange();
    range.selectNodeContents(heading);
    const box = range.getBoundingClientRect();
    if (box.width) return box;
  } catch { /* fall through to the heading's own box */ }
  return heading.getBoundingClientRect();
}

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
  let label = null;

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
      // Shown: in the header when there is room for it left of the gear. Hidden: right of the
      // main heading, anchored to it and 2 px below its centre so the button's top clears the
      // top bar (live: the bar ends at y=56 and a centred button would start at y=55). On a
      // listing's own page, where that heading is the item's title, on the edge.
      const gear = sidebar ? settingsButton(sidebar)?.getBoundingClientRect() : null;
      const heading = sidebar?.querySelector('h1')?.getBoundingClientRect();
      const headerLeft = gear?.width ? Math.round(gear.x) - 48 : null;
      const inHeader = !hidden && headerLeft !== null && (!heading?.width || headerLeft >= Math.round(heading.right) + 8);
      const path = currentRoute?.()?.path ?? doc.location?.pathname ?? '';
      const besideHeading = hidden && !/^\/marketplace\/item\//.test(path) ? mainHeading(doc) : null;
      const beside = besideHeading ? headingBox(doc, besideHeading) : null;
      host?.setAttribute('data-mode', inHeader || beside?.width ? 'header' : 'edge');
      if (inHeader) {
        button.style.left = `${headerLeft}px`;
        button.style.top = `${Math.round(gear.y + gear.height / 2 - 20)}px`;
      } else if (beside?.width) {
        button.style.left = `${Math.round(beside.right) + 8}px`;
        button.style.top = `${Math.round(beside.y + beside.height / 2 - 18)}px`;
      } else {
        button.style.left = box?.width ? `${Math.round(box.right)}px` : '0px';
        button.style.top = '50%';
      }
      const words = hidden ? t('Show sidebar') : t('Hide sidebar');
      if (label) label.textContent = words;
      button.setAttribute('aria-label', words);
      button.setAttribute('title', words);
      button.setAttribute('aria-expanded', String(!hidden));
    }
  };

  const removeButton = () => {
    host?.remove();
    host = null;
    button = null;
    label = null;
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
    const icon = doc.createElement('span');
    icon.className = 'icon';
    icon.setAttribute('aria-hidden', 'true');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const [tag, attrs] of PANEL_ICON) {
      const shape = doc.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
      svg.append(shape);
    }
    icon.append(svg);
    label = doc.createElement('span');
    label.className = 'label';
    button.append(icon, label);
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
