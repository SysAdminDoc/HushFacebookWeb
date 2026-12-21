// Messages only: redirects Home to /messages/ with a loop guard, hides center top-bar tabs,
// intercepts Home/logo clicks, and lets Marketplace only take precedence when both are on.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import marketplaceOnly from '../src/features/opening/marketplace-only.js';
import messagesOnly, { BOUNCE_MS, LOOP_MARK, MAX_BOUNCES, MESSAGES, MESSAGES_ONLY_CSS, STOP_MS, mayRedirect, noteInput } from '../src/features/opening/messages-only.js';
import openOnTab from '../src/features/opening/open-on-tab.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const FB = 'https://www.facebook.com';

function fakeWin(path, { store = new Map(), navigation = 'navigate', storage = true } = {}) {
  const sent = [];
  const attrs = new Map();
  const listeners = new Map();
  return {
    sent,
    store,
    attrs,
    document: {
      documentElement: {
        setAttribute: (k, v) => attrs.set(k, v),
        removeAttribute: (k) => attrs.delete(k),
        hasAttribute: (k) => attrs.has(k),
      },
      querySelector: () => null,
    },
    location: { href: `${FB}${path}`, replace: (to) => sent.push(['replace', to]), assign: (to) => sent.push(['assign', to]) },
    sessionStorage: storage
      ? { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) }
      : { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } },
    performance: { getEntriesByType: () => [{ type: navigation }] },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

function boot(win, values) {
  const warnings = [];
  const router = { listeners: [], subscribe(fn) { this.listeners.push(fn); } };
  const settings = {
    get: (key) => values[key],
    enabled: (id) => values.paused !== true && values[id] === true,
    subscribers: [],
    subscribe(fn) { this.subscribers.push(fn); },
  };
  for (const feature of [marketplaceOnly, messagesOnly, openOnTab]) {
    feature.setup({
      win, router, settings,
      log: { info() {}, warn: (msg) => warnings.push(msg) },
      enabled: () => settings.enabled(feature.id),
      option: (key) => values[`${feature.id}.${key}`] ?? feature.options?.find((o) => o.key === key)?.default,
    });
  }
  return { router, settings, warnings };
}

test('Messages only redirects Home loads to /messages/ and preempts Open on a chosen tab', () => {
  const win = fakeWin('/');
  boot(win, { messagesOnly: true, openOnTab: true, 'openOnTab.tab': 'video' });
  assert.deepEqual(win.sent, [['replace', MESSAGES]]);

  const other = fakeWin('/marketplace/');
  boot(other, { messagesOnly: true });
  assert.deepEqual(other.sent, [], 'non-Home links open where they lead');

  const paused = fakeWin('/');
  boot(paused, { messagesOnly: true, paused: true });
  assert.deepEqual(paused.sent, []);
});

test('Marketplace only takes precedence when both Marketplace only and Messages only are on', () => {
  const win = fakeWin('/');
  const values = { marketplaceOnly: true, messagesOnly: true, paused: true };
  const { router, settings } = boot(win, values);
  assert.deepEqual(win.sent, []);
  values.paused = false;
  for (const fn of settings.subscribers) fn();
  assert.deepEqual(win.sent, [['replace', '/marketplace/']], 'unpausing does not double-redirect');
  for (const fn of router.listeners) fn({ type: 'home' });
  assert.deepEqual(win.sent, [['replace', '/marketplace/'], ['replace', '/marketplace/']], 'SPA return yields to Marketplace only');
  assert.equal(messagesOnly.css((key) => key === 'marketplaceOnly'), '', 'CSS yields to Marketplace only');
  assert.equal(messagesOnly.css(() => false), MESSAGES_ONLY_CSS);
});

test('turning Messages only on while on Home redirects immediately and SPA returns to Home bounce to /messages/', () => {
  const win = fakeWin('/');
  const values = { messagesOnly: false };
  const { router, settings } = boot(win, values);
  assert.deepEqual(win.sent, []);
  values.messagesOnly = true;
  for (const fn of settings.subscribers) fn();
  assert.deepEqual(win.sent, [['replace', MESSAGES]]);

  for (const fn of router.listeners) fn({ type: 'home' });
  assert.equal(win.sent.length, 2);
});

test('Home and logo clicks go to /messages/ while modifier clicks open in a new tab', () => {
  const win = testWindow(`${FB}/messages/`);
  windows.push(win);
  win.document.body.innerHTML = '<div role="banner"><a id="logo" href="/">Facebook</a><a id="msg" href="/messages/">Messages</a></div>';
  let msgClicked = 0;
  win.document.getElementById('msg').addEventListener('click', (e) => { e.preventDefault(); msgClicked++; });
  messagesOnly.setup({ win, settings: { subscribe() {} }, enabled: () => true, log: { info() {}, warn() {} } });

  const logo = win.document.getElementById('logo');
  const normal = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  logo.dispatchEvent(normal);
  assert.equal(normal.defaultPrevented, true);
  assert.equal(msgClicked, 1);

  const ctrl = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
  logo.dispatchEvent(ctrl);
  assert.equal(ctrl.defaultPrevented, false);
  assert.equal(msgClicked, 1);
});

test('bounce-loop guard stops redirecting after MAX_BOUNCES fast bounces and resets after trusted input or STOP_MS', () => {
  const win = fakeWin('/');
  const t0 = 1_000_000;
  for (let i = 0; i < MAX_BOUNCES; i++) {
    assert.equal(mayRedirect(win, t0 + i * 1000), true, `send ${i + 1}`);
  }
  assert.equal(mayRedirect(win, t0 + MAX_BOUNCES * 1000), false, 'stops on bounce limit');
  assert.equal(mayRedirect(win, t0 + MAX_BOUNCES * 1000 + STOP_MS - 1), false, 'stays stopped inside cooldown');
  assert.equal(mayRedirect(win, t0 + MAX_BOUNCES * 1000 + STOP_MS + 1), true, 'resumes after cooldown');

  const win2 = fakeWin('/');
  assert.equal(mayRedirect(win2, t0), true);
  assert.equal(mayRedirect(win2, t0 + 500), true);
  noteInput(win2);
  assert.equal(mayRedirect(win2, t0 + 1000), true, 'input clears bounce count');
  assert.equal(mayRedirect(win2, t0 + BOUNCE_MS + 2000), true, 'slow revisit is not a bounce');
});

test('MESSAGES_ONLY_CSS hides center top-bar tabs and feed while keeping Messenger controls', () => {
  assert.match(MESSAGES_ONLY_CSS, /a\[href="\/"\]/);
  assert.match(MESSAGES_ONLY_CSS, /\/marketplace\//);
  assert.match(MESSAGES_ONLY_CSS, new RegExp(LOOP_MARK));
  assert.doesNotMatch(MESSAGES_ONLY_CSS, /\/messages\//);
});
