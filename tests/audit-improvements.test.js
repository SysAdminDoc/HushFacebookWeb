// Regression tests for core performance, lifecycle, timeout, and schema consolidation fixes.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { watchPostChecks } from '../src/core/dom/post-checks.js';
import { createPostTracker } from '../src/core/dom/posts.js';
import { createLabelCache } from '../src/core/dom/label-cache.js';
import { watchCommentChecks } from '../src/core/dom/comment-checks.js';
import { installNetworkHooks } from '../src/core/net/hooks.js';
import { mountFeatureStyles } from '../src/core/style.js';
import { fetchBlob } from '../src/core/media-fetch.js';
import { accountFromCookie, storageKeyFor } from '../src/core/account-keys.js';
import * as settingsModule from '../src/core/settings.js';
import * as schemaModule from '../src/core/storage-schema.js';
import * as bridgeModule from '../src/core/bridge.js';
import { createMemoryStorage } from '../src/core/storage.js';
import hideCounts from '../src/features/feed/hide-counts.js';
import hideFollowButtons from '../src/features/feed/hide-follow-buttons.js';
import plainerPages from '../src/features/appearance/plainer-pages.js';
import widerFeed from '../src/features/appearance/wider-feed.js';
import selectAllChats from '../src/features/chats/select-all-chats.js';
import commentOrder from '../src/features/comments/comment-order.js';
import hideCommentStickers from '../src/features/comments/hide-comment-stickers.js';
import hideVideoCommentBox from '../src/features/comments/hide-video-comment-box.js';
import showAllReplies from '../src/features/comments/show-all-replies.js';
import expandLongPosts from '../src/features/feed/expand-long-posts.js';
import hidePostBox from '../src/features/feed/hide-post-box.js';
import hideReelsInFeed from '../src/features/feed/hide-reels-in-feed.js';
import hideStoriesTray from '../src/features/feed/hide-stories-tray.js';
import keepNotificationsFilter from '../src/features/notifications/keep-filter.js';
import cleanUpReels from '../src/features/reels/clean-up-reels.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(html = '') {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('watchPostChecks schedules zero timers while disabled and skips retries when check succeeds immediately', () => {
  const win = page('<div id="p1"></div><div id="p2"></div>');
  const listeners = new Map();
  const posts = {
    on(type, fn) {
      listeners.set(type, fn);
      return () => listeners.delete(type);
    },
    current: () => [],
  };
  let scheduled = 0;
  let cancelled = 0;
  let on = false;
  let result = true;
  const watcher = watchPostChecks({
    posts,
    enabled: () => on,
    check: () => result,
    schedule: () => ++scheduled,
    cancel: () => { cancelled++; },
  });

  const p1 = win.document.getElementById('p1');
  const p2 = win.document.getElementById('p2');
  listeners.get('post/add')({ element: p1 });
  assert.equal(scheduled, 0, 'no timers scheduled while disabled');

  on = true;
  result = true;
  listeners.get('post/add')({ element: p1 });
  assert.equal(scheduled, 0, 'no retry timers allocated when immediate check returns true');
  assert.equal(cancelled, 0);

  result = false;
  listeners.get('post/add')({ element: p2 });
  assert.equal(scheduled, 3, 'retry timers are scheduled when immediate check returns false');
  watcher.stop();
});

test('patchJsonParse skips marker scanning for disabled and non-inline rules', () => {
  const win = {
    JSON: { parse: JSON.parse, stringify: JSON.stringify },
    location: { href: 'https://www.facebook.com/' },
  };
  const log = { error() {}, warn() {}, info() {}, debug() {} };
  const net = installNetworkHooks({ win, log });
  let disabledMarkerChecked = false;
  let fetchOnlyMarkerChecked = false;
  let activeRan = 0;

  net.transformResponses({
    id: 'disabled-rule',
    enabled: () => false,
    markers: { some() { disabledMarkerChecked = true; return true; } },
    match: () => true,
    transform: () => undefined,
  });
  net.transformResponses({
    id: 'fetch-only-rule',
    enabled: () => true,
    markers: { some() { fetchOnlyMarkerChecked = true; return true; } },
    match: (ctx) => ctx.transport === 'fetch',
    transform: () => undefined,
  });
  net.transformResponses({
    id: 'active-inline',
    enabled: () => true,
    markers: ['"needle"'],
    match: (ctx) => ctx.transport === 'json-parse',
    transform: () => { activeRan++; return undefined; },
  });

  win.JSON.parse('{"needle":1}');
  assert.equal(disabledMarkerChecked, false, 'disabled rule markers are not scanned');
  assert.equal(fetchOnlyMarkerChecked, false, 'non-inline rule markers are not scanned');
  assert.equal(activeRan, 1, 'matching active inline rule still runs');
});

test('createLabelCache skips huge subtrees without losing short labels containing invisible fillers', () => {
  const win = page(`
    <div id="huge">${'<span>Long post body text here </span>'.repeat(100)}</div>
    <span id="ad-label">A\u034Fd\u034F</span>
    <span id="sponsored-label">S\u034Fp\u034Fo\u034Fn\u034Fs\u034Fo\u034Fr\u034Fe\u034Fd\u034F</span>
  `);
  const cache = createLabelCache({ doc: win.document });
  cache.capture(win.document.body);
  assert.equal(cache.get('huge'), null);
  assert.equal(cache.get('ad-label'), 'Ad');
  assert.equal(cache.get('sponsored-label'), 'Sponsored');
});

test('createPostTracker skips rechecking identified posts on non-link mutations, but still catches recycled links', async () => {
  const win = page('<div aria-posinset="1"><a href="/a/posts/pfbid0One">1h</a><div class="slot"></div></div>');
  const tracker = createPostTracker({ doc: win.document });
  const events = [];
  tracker.on('post/add', (p) => events.push(['add', p.id]));
  tracker.on('post/remove', (p) => events.push(['remove', p.id]));
  assert.deepEqual(events, [['add', 'pfbid0One']]);

  // Unrelated child mutation (like a video timer or tooltip) should not trigger link rescanning.
  const post = win.document.querySelector('[aria-posinset="1"]');
  const originalQsa = post.querySelectorAll.bind(post);
  let linkQueries = 0;
  post.querySelectorAll = (selector) => {
    if (selector === 'a[href]') linkQueries++;
    return originalQsa(selector);
  };
  win.document.querySelector('.slot').innerHTML = '<span>0:12</span>';
  await tick();
  assert.equal(linkQueries, 0, 'non-link DOM mutation inside tracked post does not scan links');

  // Recycling the element with a new link still removes and re-adds it.
  post.innerHTML = '<a href="/b/posts/pfbid0Two">Just now</a><div>New story</div>';
  await tick();
  assert.deepEqual(events, [['add', 'pfbid0One'], ['remove', 'pfbid0One'], ['add', 'pfbid0Two']]);
  tracker.stop();
});

test('mountFeatureStyles avoids rewriting style.textContent when CSS is unchanged', () => {
  const win = page();
  const listeners = new Set();
  let unrelated = false;
  let cssOn = false;
  const settings = {
    get: (key) => (key === 'paused' ? false : key === 'other' ? unrelated : cssOn),
    enabled: (id) => id === 'cssFeature' && cssOn,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const features = [{ id: 'cssFeature', title: 'CSS feature', css: '.x { display: none; }' }];
  const style = mountFeatureStyles({ features, settings, doc: win.document });

  let writes = 0;
  const desc = Object.getOwnPropertyDescriptor(win.Node.prototype, 'textContent');
  Object.defineProperty(style, 'textContent', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(value) { writes++; desc.set.call(this, value); },
  });

  unrelated = true;
  for (const fn of listeners) fn();
  assert.equal(writes, 0, 'non-CSS setting change does not rewrite style.textContent');

  cssOn = true;
  for (const fn of listeners) fn();
  assert.equal(writes, 1, 'CSS change updates style.textContent once');
});

test('fetchBlob honors timeout on the win.fetch path', async () => {
  let aborted = false;
  const win = {
    AbortController,
    fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
    }),
  };
  const step = fetchBlob('https://scontent.xx.fbcdn.net/photo.jpg', { win, timeout: 25 });
  await assert.rejects(step.done, /it took too long/);
  assert.equal(aborted, true);
});

test('disabled DOM features do not observe doc.body or documentElement until enabled and disconnect when turned off', () => {
  const win = page();
  const observed = [];
  const disconnected = [];
  const ioCreated = [];
  const RealObserver = win.MutationObserver;
  win.MutationObserver = class CountingObserver {
    constructor(cb) { this.inner = new RealObserver(cb); }
    observe(target, opts) { observed.push(target); this.inner.observe(target, opts); }
    disconnect() { disconnected.push(true); this.inner.disconnect(); }
  };
  win.IntersectionObserver = class CountingIO {
    constructor() { ioCreated.push(this); }
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  let on = false;
  const listeners = new Set();
  const settings = { subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  const routeOf = (type) => ({ current: () => ({ type }), subscribe: () => () => {} });
  const hider = { hide: () => false, show: () => {}, showAll: () => {}, isHidden: () => false };
  const storage = createMemoryStorage();
  const enabled = () => on;

  hideCounts.setup({ doc: win.document, settings, enabled, option: () => false });
  hideFollowButtons.setup({ doc: win.document, settings, enabled, option: () => false });
  plainerPages.setup({ doc: win.document, router: routeOf('home'), settings, enabled, option: () => false });
  widerFeed.setup({ doc: win.document, router: routeOf('home'), settings, enabled });
  selectAllChats.setup({ doc: win.document, win, settings, enabled });
  commentOrder.setup({ doc: win.document, win, settings, enabled, option: () => 'newest' });
  hideCommentStickers.setup({ doc: win.document, settings, enabled });
  hideVideoCommentBox.setup({ doc: win.document, settings, enabled });
  showAllReplies.setup({ doc: win.document, win, router: routeOf('home'), settings, enabled });
  expandLongPosts.setup({ doc: win.document, settings, enabled });
  hidePostBox.setup({ doc: win.document, router: routeOf('groups'), settings, enabled });
  hideReelsInFeed.setup({ doc: win.document, win, router: routeOf('home'), hider, settings, enabled });
  hideStoriesTray.setup({ doc: win.document, win, router: routeOf('home'), settings, enabled, option: () => true });
  keepNotificationsFilter.setup({ doc: win.document, router: routeOf('notifications'), storage, settings, enabled });
  cleanUpReels.setup({ doc: win.document, win, router: routeOf('reel'), settings, enabled });
  const comments = watchCommentChecks({ doc: win.document, enabled, check: () => false });
  comments.recheckAll();

  assert.equal(observed.length, 0, 'zero MutationObservers attached while all 16 features are off');
  assert.equal(ioCreated.length, 0, 'zero IntersectionObservers created while expandLongPosts is off');

  on = true;
  for (const fn of listeners) fn();
  comments.recheckAll();
  assert.equal(observed.length, 16, 'all 16 MutationObservers attach once enabled');

  on = false;
  for (const fn of listeners) fn();
  comments.recheckAll();
  assert.equal(disconnected.length, 16, 'all 16 MutationObservers disconnect when turned back off');
});

test('account-keys and storage-schema stay in sync with settings and bridge re-exports', () => {
  assert.equal(settingsModule.accountFromCookie, accountFromCookie);
  assert.equal(settingsModule.storageKeyFor, storageKeyFor);
  assert.equal(bridgeModule.STORAGE_REVISIONS_KEY, schemaModule.STORAGE_REVISIONS_KEY);
  assert.equal(bridgeModule.validStorageRevisions, schemaModule.validStorageRevisions);
  assert.equal(bridgeModule.BRIDGE_MAX_MESSAGE_BYTES, schemaModule.BRIDGE_MAX_MESSAGE_BYTES);
});
