// Collapsible Marketplace sidebar, against Marketplace as it was laid out live on 2026-12-13
// (structure and widths only, with made-up words): a flex row of the left column (360 px,
// role=navigation, holding the Search Marketplace box and the Marketplace links) and role=main.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { setLanguage } from '../src/core/i18n.js';
import collapseSidebar, {
  SIDEBAR_CSS,
  SIDEBAR_MARK,
  TOGGLE_MARK,
  createSidebarToggle,
  marketplaceSidebar,
  settingsButton,
} from '../src/features/marketplace/collapsible-sidebar.js';

const windows = [];
afterEach(async () => {
  setLanguage('en');
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const PAGE = `
<div role="banner">
  <div role="navigation">
    <input type="search" aria-label="Search Facebook">
    <a href="/marketplace/">Marketplace</a>
  </div>
</div>
<div class="row">
  <div role="navigation" id="home-nav"><a href="/">Home</a></div>
  <div role="navigation" id="side">
    <h1>Marketplace</h1>
    <div id="mp-settings-label">Edit Marketplace settings</div>
    <div role="button" id="gear" aria-labelledby="mp-settings-label"></div>
    <input type="search" aria-label="Search Marketplace">
    <a href="/marketplace/">Browse all</a>
    <a href="/marketplace/inbox/">Inbox</a>
  </div>
  <div role="main"><p>Listings</p></div>
</div>`;

function page(html = PAGE) {
  const win = testWindow('https://www.facebook.com/marketplace/');
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

function toggleFor(doc, { on = true, type = 'marketplace' } = {}) {
  const state = { on, type };
  const toggle = createSidebarToggle({
    doc,
    enabled: () => state.on,
    currentRoute: () => ({ type: state.type }),
    setTimer: (fn) => fn(),
  });
  return { toggle, state };
}

const buttonOf = (doc) => doc.querySelector(`[${TOGGLE_MARK}]`)?.shadowRoot?.querySelector('button') ?? null;
const marked = (doc) => [...doc.querySelectorAll(`[${SIDEBAR_MARK}]`)];

test('the sidebar is the navigation column with a search box and Marketplace links, outside the top bar', () => {
  const doc = page().document;
  assert.equal(marketplaceSidebar(doc).id, 'side');
  assert.match(SIDEBAR_CSS, new RegExp(`^html\\[[^\\]]+\\] \\[${SIDEBAR_MARK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\] \\{ display: none !important; \\}$`));
});

test('Hide sidebar marks the column and takes it away, and Show sidebar brings it back', () => {
  const doc = page().document;
  const { toggle } = toggleFor(doc);
  toggle.sync();
  assert.deepEqual(marked(doc).map((el) => el.id), ['side']);
  const button = buttonOf(doc);
  assert.ok(button, 'a button is on the page');
  assert.match(button.textContent, /Hide sidebar/);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.documentElement.hasAttribute('data-hfw-marketplace-sidebar-hidden'), false);

  button.click();
  assert.equal(toggle.isHidden(), true);
  assert.equal(doc.documentElement.getAttribute('data-hfw-marketplace-sidebar-hidden'), 'true');
  assert.match(buttonOf(doc).textContent, /Show sidebar/);
  assert.equal(buttonOf(doc).getAttribute('aria-expanded'), 'false');

  buttonOf(doc).click();
  assert.equal(toggle.isHidden(), false);
  assert.equal(doc.documentElement.hasAttribute('data-hfw-marketplace-sidebar-hidden'), false);
  assert.match(buttonOf(doc).textContent, /Hide sidebar/);
});

test('a redrawn sidebar is marked again and keeps the hidden state', () => {
  const doc = page().document;
  const { toggle } = toggleFor(doc);
  toggle.sync();
  toggle.toggle();
  const fresh = doc.createElement('div');
  fresh.setAttribute('role', 'navigation');
  fresh.id = 'side2';
  fresh.innerHTML = '<input type="search" aria-label="Search Marketplace"><a href="/marketplace/">Browse all</a>';
  doc.querySelector('#side').replaceWith(fresh);
  toggle.sync();
  assert.deepEqual(marked(doc).map((el) => el.id), ['side2']);
  assert.equal(doc.documentElement.getAttribute('data-hfw-marketplace-sidebar-hidden'), 'true');
  assert.ok(buttonOf(doc), 'the button stayed');
});

test('leaving Marketplace takes the button, the mark and the hidden state away', () => {
  const doc = page().document;
  const { toggle, state } = toggleFor(doc);
  toggle.sync();
  toggle.toggle();
  state.type = 'home';
  toggle.sync();
  assert.equal(buttonOf(doc), null);
  assert.deepEqual(marked(doc), []);
  assert.equal(doc.documentElement.hasAttribute('data-hfw-marketplace-sidebar-hidden'), false);
  assert.equal(toggle.isHidden(), false);
});

test('switching the feature off takes everything away without a reload', () => {
  const doc = page().document;
  const { toggle, state } = toggleFor(doc);
  toggle.sync();
  toggle.toggle();
  state.on = false;
  toggle.sync();
  assert.equal(buttonOf(doc), null);
  assert.deepEqual(marked(doc), []);
  assert.equal(toggle.isHidden(), false);
});

test('with no sidebar on the page there is no button', () => {
  const doc = page('<div role="main"><p>Listings</p></div>').document;
  const { toggle } = toggleFor(doc);
  toggle.sync();
  assert.equal(marketplaceSidebar(doc), null);
  assert.equal(buttonOf(doc), null);
});

test('the button reads in the chosen language', () => {
  const doc = page().document;
  setLanguage('ru');
  const { toggle } = toggleFor(doc);
  toggle.sync();
  assert.match(buttonOf(doc).textContent, /Скрыть боковую панель/);
  toggle.toggle();
  assert.match(buttonOf(doc).textContent, /Показать боковую панель/);
});

test('the settings gear is the button named by its settings label', () => {
  const doc = page().document;
  assert.equal(settingsButton(doc.querySelector('#side'))?.id, 'gear');
  assert.equal(settingsButton(doc.querySelector('#home-nav')), null);
});

test('the feature is registered off, in the Marketplace group', () => {
  assert.equal(collapseSidebar.id, 'collapseMarketplaceSidebar');
  assert.equal(collapseSidebar.section, 'marketplace');
  assert.equal(collapseSidebar.default, false);
});
