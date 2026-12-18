// Regression tests for core performance, lifecycle, timeout, and schema consolidation fixes.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { watchPostChecks } from '../src/core/dom/post-checks.js';
import { createPostTracker } from '../src/core/dom/posts.js';
import { createLabelCache } from '../src/core/dom/label-cache.js';
import { watchCommentChecks } from '../src/core/dom/comment-checks.js';
import { watchSeen } from '../src/core/dom/seen-watch.js';
import { installNetworkHooks } from '../src/core/net/hooks.js';
import { mountFeatureStyles } from '../src/core/style.js';
import { fetchBlob } from '../src/core/media-fetch.js';
import { accountFromCookie, storageKeyFor } from '../src/core/account-keys.js';
import * as settingsModule from '../src/core/settings.js';
import * as schemaModule from '../src/core/storage-schema.js';
import * as bridgeModule from '../src/core/bridge.js';
import { createMemoryStorage } from '../src/core/storage.js';
import forceDarkMode from '../src/features/appearance/force-dark.js';
import hideCounts from '../src/features/feed/hide-counts.js';
import hideFollowButtons from '../src/features/feed/hide-follow-buttons.js';
import plainerPages from '../src/features/appearance/plainer-pages.js';
import widerFeed from '../src/features/appearance/wider-feed.js';
import selectAllChats from '../src/features/chats/select-all-chats.js';
import commentOrder from '../src/features/comments/comment-order.js';
import hideCommentStickers from '../src/features/comments/hide-comment-stickers.js';
import hideVideoCommentBox from '../src/features/comments/hide-video-comment-box.js';
import showAllReplies from '../src/features/comments/show-all-replies.js';
import downloadMenu from '../src/features/downloads/download-menu.js';
import expandLongPosts from '../src/features/feed/expand-long-posts.js';
import hideFriendRequestsColumn from '../src/features/feed/hide-friend-requests-column.js';
import hideOldPosts from '../src/features/feed/hide-old-posts.js';
import hidePostBox from '../src/features/feed/hide-post-box.js';
import hideReelsInFeed from '../src/features/feed/hide-reels-in-feed.js';
import hideRepeatPosts from '../src/features/feed/hide-repeat-posts.js';
import hideSeenPosts from '../src/features/feed/hide-seen-posts.js';
import hideStoriesTray from '../src/features/feed/hide-stories-tray.js';
import highlightPosts from '../src/features/feed/highlight-posts.js';
import loadAhead from '../src/features/feed/load-ahead.js';
import showLoadProgress from '../src/features/feed/load-progress.js';
import postDates from '../src/features/feed/post-dates.js';
import { watchPymk } from '../src/features/feed/pymk-boxes.js';
import { watchColumnAds, watchColumnBoxes } from '../src/features/feed/sponsored-column.js';
import { watchSponsoredPosts } from '../src/features/feed/sponsored-dom.js';
import copyCleanLink from '../src/features/links/copy-clean-link.js';
import shareSheet from '../src/features/links/share-sheet.js';
import { watchAdCards, watchListingCards } from '../src/features/marketplace/listing-cards.js';
import sellerProfileLink from '../src/features/marketplace/seller-profile.js';
import menuEntry from '../src/features/menu/menu-entry.js';
import hideNotificationKinds, { KIND_MARK } from '../src/features/notifications/hide-kinds.js';
import keepNotificationsFilter from '../src/features/notifications/keep-filter.js';
import cleanUpReels from '../src/features/reels/clean-up-reels.js';
import hidePostsByWords from '../src/features/feed/filters.js';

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

test('watchPostChecks subscribes lazily when enabled, schedules zero timers while disabled, and skips retries on immediate match', () => {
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
  assert.equal(listeners.size, 0, 'does not subscribe to posts while disabled');

  on = true;
  watcher.recheckAll();
  assert.equal(listeners.has('post/add'), true, 'subscribes to posts once enabled');

  result = true;
  listeners.get('post/add')({ element: p1 });
  assert.equal(scheduled, 0, 'no retry timers allocated when immediate check returns true');
  assert.equal(cancelled, 0);

  result = false;
  listeners.get('post/add')({ element: p2 });
  assert.equal(scheduled, 3, 'retry timers are scheduled when immediate check returns false');

  on = false;
  listeners.get('post/add')({ element: p1 });
  assert.equal(scheduled, 3, 'no timers scheduled if post/add fires while disabled');

  watcher.recheckAll();
  assert.equal(listeners.size, 0, 'detaches from posts when recheckAll runs while disabled');
  assert.equal(cancelled, 3, 'pending timers cancelled on detach');
  watcher.stop();
});

test('watchSponsoredPosts subscribes lazily, skips timers while disabled or on immediate match, and reports adButton only after retries', () => {
  const win = page(`
    <div id="ad" aria-posinset="1"><h4><a href="/brand">Brand</a></h4><span>Sponsored</span></div>
    <div id="btn" aria-posinset="2"><h4><a href="/brand">Brand</a></h4><div data-ad-rendering-role="cta-button"><a href="https://shop.example/">Shop now</a></div></div>
    <div id="plain" aria-posinset="3"><h4><a href="/friend">Friend</a></h4><span>Hello</span></div>
  `);
  const listeners = new Map();
  const posts = {
    on(type, fn) {
      listeners.set(type, fn);
      return () => listeners.delete(type);
    },
    current: () => [],
  };
  const hidden = [];
  const adButtons = [];
  const queue = [];
  let cancelled = 0;
  let on = false;
  const watcher = watchSponsoredPosts({
    posts,
    hider: { hide: (el) => { hidden.push(el); return true; } },
    enabled: () => on,
    onAdButton: (el) => adButtons.push(el),
    schedule: (fn) => { queue.push(fn); return queue.length; },
    cancel: () => { cancelled++; },
    paint: (_el, fn) => fn(),
  });

  assert.equal(listeners.size, 0, 'no posts subscriptions while disabled');

  on = true;
  watcher.recheckAll();
  assert.equal(listeners.has('post/add'), true, 'subscribes once enabled');

  const ad = win.document.getElementById('ad');
  listeners.get('post/add')({ element: ad });
  assert.equal(hidden.length, 1, 'immediate match hides ad');
  assert.equal(queue.length, 0, 'immediate match schedules 0 retry timers');

  const btn = win.document.getElementById('btn');
  listeners.get('post/add')({ element: btn });
  assert.equal(adButtons.length, 0, 'adButton not reported before retries finish');
  assert.equal(queue.length, 3, 'schedules 3 retries for unmatched post');
  while (queue.length) queue.shift()();
  assert.equal(adButtons.length, 1, 'adButton reported once final retry finishes');

  const plain = win.document.getElementById('plain');
  listeners.get('post/add')({ element: plain });
  assert.equal(queue.length, 3);
  on = false;
  watcher.recheckAll();
  assert.equal(listeners.size, 0, 'detaches from posts when disabled');
  assert.equal(cancelled, 3, 'cancels pending retry timers on disable');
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
  const win = testWindow('https://www.facebook.com/marketplace/item/123456/');
  windows.push(win);
  win.document.documentElement.dataset.hfwRoute = 'home';
  win.document.body.innerHTML = '<div role="list"><div role="listitem"><a href="/notif/?notif_t=birthday_reminder">Bday</a></div></div>';
  const observed = [];
  const disconnected = [];
  const ioCreated = [];
  const ioDisconnected = [];
  let timersWhileDisabled = 0;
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
    disconnect() { ioDisconnected.push(true); }
  };
  const realSetTimeout = win.setTimeout.bind(win);
  const realRaf = win.requestAnimationFrame?.bind(win);
  let on = false;
  win.setTimeout = (...args) => {
    if (!on) timersWhileDisabled++;
    return realSetTimeout(...args);
  };
  if (realRaf) {
    win.requestAnimationFrame = (...args) => {
      if (!on) timersWhileDisabled++;
      return realRaf(...args);
    };
  }

  const listeners = new Set();
  const settings = { get: () => '', set: () => {}, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  const routeOf = (type, path = '/') => ({ current: () => ({ type, path, href: `https://www.facebook.com${path}` }), subscribe: () => () => {} });
  const hider = { hide: () => false, show: () => {}, showAll: () => {}, isHidden: () => false, subscribe: () => () => {}, hiddenPosts: () => 0 };
  const storage = createMemoryStorage();
  const net = { transformResponses: () => {} };
  const postListeners = new Set();
  const posts = {
    on: (_type, fn) => {
      postListeners.add(fn);
      return () => postListeners.delete(fn);
    },
    current: () => [],
  };
  const enabled = () => on;

  // Original 5 + 11 Batch 5B-1 features:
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

  // Additional Batch 5B-2 observers + default-off watchPostChecks features:
  forceDarkMode.setup({ doc: win.document, settings, enabled });
  copyCleanLink.setup({ doc: win.document, win, settings, enabled });
  downloadMenu.setup({ doc: win.document, win, settings, enabled });
  hidePostsByWords.setup({ doc: win.document, router: routeOf('home'), posts, hider, settings, enabled, option: () => '' });
  hideRepeatPosts.setup({ router: routeOf('home'), posts, hider, settings, enabled });
  hideOldPosts.setup({ net, router: routeOf('home'), posts, hider, settings, enabled, option: () => '3' });
  highlightPosts.setup({ doc: win.document, router: routeOf('home'), posts, settings, enabled, option: (k) => (k === 'words' ? 'promo' : '') });
  postDates.setup({ doc: win.document, net, posts, settings, enabled });
  hideSeenPosts.setup({ win, router: routeOf('home'), posts, hider, storage, settings, enabled, option: () => '7' });
  hideFriendRequestsColumn.setup({ doc: win.document, router: routeOf('home'), settings, enabled });
  const seen = watchSeen({ posts, win, active: enabled, onSeen: () => {} });
  shareSheet.setup({ doc: win.document, settings, enabled });
  hideNotificationKinds.setup({ doc: win.document, settings, enabled, option: () => '' });
  loadAhead.setup({ win, doc: win.document, router: routeOf('home'), settings, enabled, option: () => '25' });
  const listingCards = watchListingCards({ doc: win.document, route: () => ({ type: 'marketplace', path: '/marketplace/' }), active: enabled, reasonOf: () => null });
  const adCards = watchAdCards({ doc: win.document, route: () => ({ type: 'marketplace', path: '/marketplace/' }), active: enabled });
  const pymk = watchPymk({ doc: win.document, route: () => ({ type: 'friends', path: '/friends/', href: 'https://www.facebook.com/friends/' }), active: enabled });
  const colAds = watchColumnAds({ doc: win.document, enabled });
  const colBoxes = watchColumnBoxes({ doc: win.document, enabled, find: () => [], mark: 'data-hfw-test-col' });
  sellerProfileLink.setup({ doc: win.document, router: routeOf('marketplace', '/marketplace/item/123456/'), settings, enabled });
  showLoadProgress.setup({ win, doc: win.document, router: routeOf('home'), hider, settings, enabled });
  menuEntry.setup({ doc: win.document, settings, enabled });

  assert.equal(observed.length, 0, 'zero MutationObservers attached while all features are off');
  assert.equal(ioCreated.length, 0, 'zero IntersectionObservers created while expandLongPosts and seen-watch are off');
  assert.equal(postListeners.size, 0, 'zero eager posts.on subscriptions while features are off');
  assert.equal(timersWhileDisabled, 0, 'zero timers or frames scheduled while all features are off');

  on = true;
  for (const fn of listeners) fn();
  comments.recheckAll();
  seen.update();
  listingCards.check();
  adCards.check();
  pymk.check();
  colAds.check();
  colBoxes.check();
  // 16 from Batch 5B-1 + 14 from Batch 5B-2 (3 post-menu rows share 1 per-doc observer; 2 listing-cards; 3 column incl. hideFriendRequestsColumn) = 30 MutationObservers.
  assert.equal(observed.length, 30, 'all 30 MutationObservers attach once enabled (including 1 shared post-menu observer for all 3 rows)');
  assert.equal(ioCreated.length, 3, 'expandLongPosts, hideSeenPosts, and watchSeen create 3 IntersectionObservers once active');
  assert.ok(postListeners.size > 0, 'posts.on subscribers attach once enabled');
  assert.equal(win.document.querySelector('[role="listitem"]').hasAttribute(KIND_MARK), true, 'hideNotificationKinds marks row on enable');

  on = false;
  for (const fn of listeners) fn();
  comments.recheckAll();
  seen.update();
  listingCards.check();
  adCards.check();
  pymk.check();
  colAds.check();
  colBoxes.check();
  assert.equal(disconnected.length, 30, 'all 30 MutationObservers disconnect when turned back off');
  assert.equal(ioDisconnected.length, 3, 'all 3 IntersectionObservers disconnect when turned off');
  assert.equal(postListeners.size, 0, 'all posts.on subscribers detach when turned off');
  assert.equal(win.document.querySelector('[role="listitem"]').hasAttribute(KIND_MARK), false, 'hideNotificationKinds clears mark on disable');

  // Re-enabling hideNotificationKinds must re-mark previously seen rows (no stale done cache).
  on = true;
  for (const fn of listeners) fn();
  assert.equal(win.document.querySelector('[role="listitem"]').hasAttribute(KIND_MARK), true, 'hideNotificationKinds re-marks row after toggle off -> on');
  on = false;
  for (const fn of listeners) fn();
});

test('account-keys and storage-schema stay in sync with settings and bridge re-exports', () => {
  assert.equal(settingsModule.accountFromCookie, accountFromCookie);
  assert.equal(settingsModule.storageKeyFor, storageKeyFor);
  assert.equal(bridgeModule.STORAGE_REVISIONS_KEY, schemaModule.STORAGE_REVISIONS_KEY);
  assert.equal(bridgeModule.validStorageRevisions, schemaModule.validStorageRevisions);
  assert.equal(bridgeModule.BRIDGE_MAX_MESSAGE_BYTES, schemaModule.BRIDGE_MAX_MESSAGE_BYTES);
});
