// Unit tests for audio-only downloads, Copy clean link in post menus, Stop reels from looping,
// configurable hold speed, Marketplace placeholder-price & Marketplace-only word filters, and
// Highlight posts.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createMediaIndex, videoFiles } from '../src/core/media-index.js';
import { planSave } from '../src/features/downloads/find.js';
import { createMenuCopyLink, copyToClipboard, postPermalink, ROW_MARK as COPY_MARK } from '../src/features/links/copy-clean-link.js';
import { createReelEndControl } from '../src/features/reels/stop-reel-loop.js';
import { createHold, FAST, HOLD_MS, holdRate } from '../src/features/playback/hold-for-speed.js';
import filterMarketplace, { isPlaceholderPrice, reasonFor } from '../src/features/marketplace/filter-marketplace.js';
import { filterCache } from '../src/core/filters/engine.js';
import { compileNames } from '../src/core/filters/lists.js';
import highlightPosts, { clearHighlights, COLORS as HIGHLIGHT_COLORS, highlightCss, highlightRoute, MARK as HIGHLIGHT_MARK, markHighlight, matchesHighlight } from '../src/features/feed/highlight-posts.js';
import { contrast } from '../src/features/appearance/accent.js';
import { THEMES } from '../src/features/appearance/theme-palettes.js';
import tapToPlay from '../src/features/playback/tap-to-play.js';

const FB = 'https://www.facebook.com';
const windows = [];
const stops = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const DASH_XML = `
<MPD type="static" mediaPresentationDuration="PT30S">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <Representation id="v1" width="1080" height="1920" FBQualityLabel="1080p" bandwidth="1500000" codecs="av01">
        <BaseURL>https://video.xx.fbcdn.net/v/t42/video_1080.mp4</BaseURL>
        <SegmentBase indexRange="0-999"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.5">
        <BaseURL>https://video.xx.fbcdn.net/v/t42/audio_128.mp4</BaseURL>
        <SegmentBase indexRange="0-500"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

// --- 1. Audio-only downloads ---

test('videoFiles and mediaIndex retain DASH audio tracks even alongside progressive files', () => {
  const sample = {
    __typename: 'Video',
    id: '9876543210',
    original_width: 1080,
    original_height: 1920,
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        progressive_urls: [
          { progressive_url: 'https://video.xx.fbcdn.net/v/hd.mp4', metadata: { quality: 'HD' } },
        ],
        dash_manifests: [{ manifest_xml: DASH_XML }],
      },
    },
  };
  const parsed = videoFiles(sample);
  assert.equal(parsed.audio?.url, 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4');

  const index = createMediaIndex();
  index.scan(sample);
  const item = index.get('9876543210');
  const plan = planSave({ feature: 'downloadReels', kind: 'video', id: '9876543210', item, author: 'Pat Example' }, { quality: 'audio' });
  assert.equal(plan.url, 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4');
  assert.equal(plan.quality, 'audio');
  assert.equal(plan.name, 'Pat Example reel 9876543210 audio.m4a');
});

test('planSave in audio mode reports clear errors for live streams and videos without audio', () => {
  const live = planSave({ feature: 'downloadVideos', kind: 'video', id: '111111', item: { id: '111111', files: [], stream: { live: true, video: [], audio: null }, audio: null } }, { quality: 'audio' });
  assert.match(live.error, /live/i);

  const silent = planSave({ feature: 'downloadVideos', kind: 'video', id: '222222', item: { id: '222222', files: [{ url: 'https://video.xx.fbcdn.net/hd.mp4', quality: 'HD' }], stream: null, audio: null } }, { quality: 'audio' });
  assert.match(silent.error, /no separate audio track/i);
});

// --- 2. Copy clean link in post menus ---

test('postPermalink strips tracking and comment parameters and ignores links inside message text', () => {
  const win = testWindow(`${FB}/`);
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div aria-posinset="1" id="p1">
      <div data-ad-rendering-role="story_message">
        <a href="https://www.facebook.com/other/posts/pfbid0MessageLink">Shared link</a>
      </div>
      <a href="/pat.example/posts/pfbid0RealPost?__cft__[0]=abc&__tn__=%2CO%2CP-R&comment_id=999">2h</a>
    </div>
  `;
  const post = doc.getElementById('p1');
  assert.equal(postPermalink(post, `${FB}/`), 'https://www.facebook.com/pat.example/posts/pfbid0RealPost');
});

test('createMenuCopyLink adds a Copy clean link row and copies the clean URL on click', async () => {
  const win = testWindow(`${FB}/`);
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div aria-posinset="1">
      <div role="button" aria-haspopup="menu" aria-expanded="true" id="dots">Actions</div>
      <a href="/pat.example/posts/pfbid0Clean123?fbclid=trackme&__cft__[0]=xyz">1h</a>
      <div data-ad-rendering-role="story_message">Hello world</div>
    </div>
    <div role="menu" id="menu">
      <div role="menuitem" tabindex="0"><i></i><span>Save post</span></div>
    </div>
  `;
  const copied = [];
  const toasts = [];
  let on = true;
  const entry = createMenuCopyLink({
    doc,
    win,
    enabled: () => on,
    toast: (msg) => toasts.push(msg),
    copy: async (text) => { copied.push(text); return true; },
  });
  entry.sync();
  const row = doc.querySelector(`[${COPY_MARK}]`);
  assert.ok(row, 'menu row added');
  assert.equal(row.textContent, 'Copy clean link');

  row.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(copied, ['https://www.facebook.com/pat.example/posts/pfbid0Clean123']);
  assert.deepEqual(toasts, ['Copied clean link']);
  assert.deepEqual(entry.state(), { added: 1, copied: 1 });

  on = false;
  entry.sync();
  assert.equal(doc.querySelector(`[${COPY_MARK}]`), null, 'row removed when disabled');
});

// --- 3. Stop reels from looping ---

test('stopReelLoop pauses a reel before it loops and restarts from 0 when the user clicks Play', () => {
  const win = testWindow(`${FB}/reel/123456789/`);
  windows.push(win);
  const doc = win.document;
  const video = doc.createElement('video');
  let paused = false;
  let time = 14.8;
  let nowMs = 1000;
  Object.defineProperties(video, {
    paused: { get: () => paused, configurable: true },
    currentTime: { get: () => time, set: (v) => { time = v; }, configurable: true },
    duration: { get: () => 15, configurable: true },
    currentSrc: { get: () => 'https://video.xx.fbcdn.net/reel1.mp4', configurable: true },
  });
  video.pause = () => { paused = true; video.dispatchEvent(new win.Event('pause')); };
  video.play = () => { paused = false; video.dispatchEvent(new win.Event('play')); };
  doc.body.append(video);

  const control = createReelEndControl({
    doc,
    win,
    enabled: () => true,
    mode: () => 'pause',
    trusted: () => true,
    now: () => nowMs,
  });
  control.start();
  stops.push(() => control.stop());

  video.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(paused, true, 'paused near the end');
  assert.deepEqual(control.state(), { paused: 1, moved: 0 });

  // User clicks video and plays it again: rewinds to 0.
  nowMs = 2000;
  video.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
  video.play();
  assert.equal(time, 0, 'rewound to beginning on user replay');
});

test('stopReelLoop advances to the next reel once in next mode', () => {
  const win = testWindow(`${FB}/reel/123456789/`);
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="main"><div><div>
      <div role="button" aria-label="Previous Card"></div>
      <div role="button" aria-label="Next Card" id="next"></div>
    </div></div></div>
  `;
  let clicks = 0;
  doc.getElementById('next').addEventListener('click', () => { clicks++; });

  const video = doc.createElement('video');
  let paused = false;
  Object.defineProperties(video, {
    paused: { get: () => paused, configurable: true },
    currentTime: { get: () => 9.8, configurable: true },
    duration: { get: () => 10, configurable: true },
    currentSrc: { get: () => 'https://video.xx.fbcdn.net/reel2.mp4', configurable: true },
  });
  video.pause = () => { paused = true; };
  doc.body.append(video);

  const control = createReelEndControl({ doc, win, enabled: () => true, mode: () => 'next' });
  control.start();
  stops.push(() => control.stop());

  video.dispatchEvent(new win.Event('timeupdate'));
  video.dispatchEvent(new win.Event('ended'));
  assert.equal(clicks, 1, 'clicks Next Card exactly once');
  assert.equal(paused, true);
  assert.deepEqual(control.state(), { paused: 0, moved: 1 });
});

test('stopReelLoop scales end margin at 3x-4x speed, catches wrap-around, and authorizes tapToPlay in next mode', async () => {
  const win = testWindow(`${FB}/reel/777888999/`);
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="main"><div><div>
      <div role="button" aria-label="Previous Card"></div>
      <div role="button" aria-label="Next Card" id="next"></div>
    </div></div></div>
  `;
  let clock = 1000;
  let playCalls = 0;
  win.HTMLMediaElement.prototype.play = function () {
    playCalls++;
    return win.Promise.resolve();
  };
  let route = { type: 'reel', permalink: false };
  const routeSubs = new Set();
  tapToPlay.setup({
    win,
    router: {
      current: () => route,
      subscribe: (fn) => { routeSubs.add(fn); return () => routeSubs.delete(fn); },
    },
    enabled: () => true,
    log: { debug() {} },
    now: () => clock,
  });

  // 1) High playbackRate (3x and 4x) pauses before 250ms ticks can jump past END_MARGIN.
  for (const rate of [3, 4]) {
    const v = doc.createElement('video');
    let paused = false;
    let time = 9.0; // within 0.35 * rate (1.05s / 1.4s) of 10s, but outside unscaled 0.35s
    Object.defineProperties(v, {
      paused: { get: () => paused, configurable: true },
      currentTime: { get: () => time, set: (val) => { time = val; }, configurable: true },
      duration: { get: () => 10, configurable: true },
      playbackRate: { get: () => rate, configurable: true },
      currentSrc: { get: () => `https://video.xx.fbcdn.net/rate_${rate}.mp4`, configurable: true },
    });
    v.pause = () => { paused = true; };
    doc.body.append(v);
    const control = createReelEndControl({ doc, win, enabled: () => true, mode: () => 'pause', now: () => clock });
    control.start();
    stops.push(() => control.stop());
    v.dispatchEvent(new win.Event('timeupdate'));
    assert.equal(paused, true, `paused before loop wrap at ${rate}x`);
    control.stop();
  }

  // 2) Wrap-around backstop catches a missed tick jumping from near end back to <0.5s.
  const wrappedVideo = doc.createElement('video');
  let wrappedPaused = false;
  let wrappedTime = 8.9;
  Object.defineProperties(wrappedVideo, {
    paused: { get: () => wrappedPaused, configurable: true },
    currentTime: { get: () => wrappedTime, set: (val) => { wrappedTime = val; }, configurable: true },
    duration: { get: () => 10, configurable: true },
    playbackRate: { get: () => 1, configurable: true },
    currentSrc: { get: () => 'https://video.xx.fbcdn.net/wrapped.mp4', configurable: true },
  });
  wrappedVideo.pause = () => { wrappedPaused = true; };
  doc.body.append(wrappedVideo);
  const wrapControl = createReelEndControl({ doc, win, enabled: () => true, mode: () => 'pause', now: () => clock });
  wrapControl.start();
  stops.push(() => wrapControl.stop());
  wrappedVideo.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(wrappedPaused, false);
  wrappedTime = 0.1;
  wrappedVideo.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(wrappedPaused, true, 'wrap-around backstop pauses loop');
  wrapControl.stop();

  // 3) In next mode with tapToPlay enabled, watching >15s past viewer open still allows the next reel to play.
  const firstReel = doc.createElement('video');
  firstReel.setAttribute('src', 'https://video.xx.fbcdn.net/first.mp4');
  let firstPaused = false;
  Object.defineProperties(firstReel, {
    paused: { get: () => firstPaused, configurable: true },
    currentTime: { get: () => 19.7, configurable: true },
    duration: { get: () => 20, configurable: true },
    currentSrc: { get: () => 'https://video.xx.fbcdn.net/first.mp4', configurable: true },
  });
  firstReel.pause = () => { firstPaused = true; };
  doc.body.append(firstReel);
  await firstReel.play(); // consumes the initial viewer open play

  const nextReel = doc.createElement('video');
  nextReel.setAttribute('src', 'https://video.xx.fbcdn.net/second.mp4');
  doc.body.append(nextReel);
  let nextPlayResult = null;
  doc.getElementById('next').addEventListener('click', () => {
    route = { type: 'reel', permalink: false };
    for (const fn of routeSubs) fn(route);
    nextPlayResult = nextReel.play();
  });

  // Advance clock >20s (well past VIEWER_OPEN_MS and VIEWER_INPUT_MS).
  clock += 25000;
  const nextControl = createReelEndControl({ doc, win, enabled: () => true, mode: () => 'next', now: () => clock });
  nextControl.start();
  stops.push(() => nextControl.stop());
  const callsBefore = playCalls;
  firstReel.dispatchEvent(new win.Event('timeupdate'));
  assert.ok(nextPlayResult, 'Next Card click triggered next reel play');
  await nextPlayResult;
  assert.equal(playCalls, callsBefore + 1, 'tapToPlay authorized the incoming reel');
});

test('createMediaIndex merges DASH audio and sharper copies when manifest arrives after progressive files', () => {
  const index = createMediaIndex();
  // Response #1: two progressive files, no manifest yet.
  index.scan({
    __typename: 'Video',
    id: '4242424242',
    original_width: 1080,
    original_height: 1920,
    playable_duration_in_ms: 30000,
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        progressive_urls: [
          { progressive_url: 'https://video.xx.fbcdn.net/hd.mp4', metadata: { quality: 'HD' } },
          { progressive_url: 'https://video.xx.fbcdn.net/sd.mp4', metadata: { quality: 'SD' } },
        ],
      },
    },
  });
  assert.equal(index.get('4242424242').audio, null);
  assert.equal(index.get('4242424242').sharper, null);

  // Response #2: manifest-only response (0 progressive files).
  index.scan({
    __typename: 'Video',
    id: '4242424242',
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        dash_manifests: [{ manifest_xml: DASH_XML }],
      },
    },
  });
  const merged = index.get('4242424242');
  assert.equal(merged.files.length, 2, 'kept both progressive files');
  assert.equal(merged.dash, true);
  assert.equal(merged.audio?.url, 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4');
  assert.ok(merged.sharper?.video?.length, 'computed sharper copies against retained HD file');
  const plan = planSave({ feature: 'downloadVideos', kind: 'video', id: '4242424242', item: merged, author: 'Pat' }, { quality: 'audio' });
  assert.equal(plan.quality, 'audio');
  assert.equal(plan.url, 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4');

  // Also test 2-file progressive response followed by 1-file + manifest response.
  const index2 = createMediaIndex();
  index2.scan({
    __typename: 'Video',
    id: '4343434343',
    original_width: 1080,
    original_height: 1920,
    playable_duration_in_ms: 30000,
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        progressive_urls: [
          { progressive_url: 'https://video.xx.fbcdn.net/hd2.mp4', metadata: { quality: 'HD' } },
          { progressive_url: 'https://video.xx.fbcdn.net/sd2.mp4', metadata: { quality: 'SD' } },
        ],
      },
    },
  });
  index2.scan({
    __typename: 'Video',
    id: '4343434343',
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        progressive_urls: [{ progressive_url: 'https://video.xx.fbcdn.net/sd2.mp4', metadata: { quality: 'SD' } }],
        dash_manifests: [{ manifest_xml: DASH_XML }],
      },
    },
  });
  assert.equal(index2.get('4343434343').files.length, 2);
  assert.equal(index2.get('4343434343').audio?.url, 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4');
  assert.ok(index2.get('4343434343').sharper?.video?.length);

  // Reverse order: manifest-only response first, progressive-only response second also yields sharper + audio.
  const index3 = createMediaIndex();
  index3.scan({
    __typename: 'Video',
    id: '4444444444',
    original_width: 1080,
    original_height: 1920,
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        dash_manifests: [{ manifest_xml: DASH_XML }],
      },
    },
  });
  index3.scan({
    __typename: 'Video',
    id: '4444444444',
    videoDeliveryResponseFragment: {
      videoDeliveryResponseResult: {
        progressive_urls: [
          { progressive_url: 'https://video.xx.fbcdn.net/hd3.mp4', metadata: { quality: 'HD' } },
        ],
      },
    },
  });
  assert.equal(index3.get('4444444444').files.length, 1);
  assert.equal(index3.get('4444444444').audio?.url, 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4');
  assert.ok(index3.get('4444444444').sharper?.video?.length, 'manifest-first then progressive derives sharper copies');
});

// --- 4. Configurable hold speed ---

test('createHold uses configured speed and restores the original rate on release', () => {
  assert.equal(holdRate(2.5), 2.5);
  assert.equal(holdRate(99), FAST);

  const win = testWindow(`${FB}/reel/555666777/`);
  windows.push(win);
  const doc = win.document;
  const video = doc.createElement('video');
  let rate = 1;
  Object.defineProperties(video, {
    paused: { get: () => false, configurable: true },
    playbackRate: { get: () => rate, set: (v) => { rate = v; }, configurable: true },
    currentSrc: { get: () => 'https://video.xx.fbcdn.net/r.mp4', configurable: true },
  });
  video.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 700, width: 400, height: 700 });
  doc.body.append(video);

  let timerFn = null;
  const hold = createHold({
    doc,
    win,
    enabled: () => true,
    speed: () => 3,
    trusted: () => true,
    setTimer: (fn, ms) => { assert.equal(ms, HOLD_MS); timerFn = fn; return 1; },
    clearTimer: () => { timerFn = null; },
  });
  hold.start();

  video.dispatchEvent(new win.PointerEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true }));
  timerFn();
  assert.equal(rate, 3, 'plays at 3x while held');

  win.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true }));
  assert.equal(rate, 1, 'restores original speed on release');
});

// --- 5. Marketplace placeholder prices & Marketplace-only word filter ---

test('filterMarketplace detects placeholder prices and Marketplace-only word matches', () => {
  for (const decoy of [0, 1, 123, 1234, 12345, 999999]) assert.equal(isPlaceholderPrice(decoy), true, String(decoy));
  for (const real of [2, 15, 100, 1250, null]) assert.equal(isPlaceholderPrice(real), false, String(real));

  const cache = filterCache();
  const baseFilter = {
    shipped: false,
    opened: false,
    placeholderPrices: true,
    listedBefore: null,
    min: null,
    max: null,
    places: [],
    marketplaceWords: cache('dealership\nfinancing').rules,
    words: null,
    people: [],
    showPeople: compileNames('Trusted Seller'),
  };

  assert.equal(reasonFor({ title: '2019 Civic', seller: 'Pat', price: 1234, shipped: false, place: null, created: null }, baseFilter), 'placeholder');
  assert.equal(reasonFor({ title: 'Easy financing Honda', seller: 'Auto Hub', price: 8500, shipped: false, place: null, created: null }, baseFilter), 'marketplaceWords');
  assert.equal(reasonFor({ title: 'Easy financing Honda', seller: 'Trusted Seller', price: 8500, shipped: false, place: null, created: null }, baseFilter), null, 'always-show seller wins');
  assert.equal(reasonFor({ title: 'Used bike', seller: 'Pat', price: 120, shipped: false, place: null, created: null }, baseFilter), null);
});

test('filterMarketplace.setup honors showPeople exemption for marketplaceWords even when shared words is off', () => {
  const transforms = [];
  filterMarketplace.setup({
    doc: null,
    net: { transformResponses: (rule) => transforms.push(rule) },
    router: { current: () => ({ type: 'marketplace', path: '/marketplace/' }), subscribe: () => () => {} },
    settings: {
      get: (key) => (key === 'hidePostsByWords.showPeople' ? 'Trusted Seller' : ''),
      subscribe: () => () => {},
    },
    storage: null,
    diagnostics: { add() {}, changed() {}, decide() {} },
    enabled: () => true,
    option: (key) => (key === 'marketplaceWords' ? 'dealership' : key === 'shipped' ? false : key === 'words' ? false : ''),
  });
  const doc = {
    edges: [
      {
        cursor: 'c1',
        node: {
          __typename: 'MarketplaceFeedListingStoryObject',
          listing: { id: '1', marketplace_listing_title: 'Great dealership Civic', marketplace_listing_seller: { name: 'Trusted Seller' } },
        },
      },
      {
        cursor: 'c2',
        node: {
          __typename: 'MarketplaceFeedListingStoryObject',
          listing: { id: '2', marketplace_listing_title: 'Great dealership Accord', marketplace_listing_seller: { name: 'Other Dealer' } },
        },
      },
    ],
  };
  for (const rule of transforms) rule.transform(doc, { transport: 'fetch' });
  assert.ok(doc.edges[0].node, 'Trusted Seller listing kept');
  assert.equal(doc.edges[1].node, undefined, 'non-exempt dealership listing removed');
});

test('copyCleanLink preserves unrelated percent-encoding, restores focus on execCommand fallback, and notifies diagnostics', async () => {
  const win = testWindow(`${FB}/`);
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="article" id="post">
      <a href="/groups/1/posts/999/?custom=hello%20world&amp;comment_id=123&amp;fbclid=abc">Link</a>
      <button id="opener">Menu</button>
    </div>
  `;
  assert.equal(postPermalink(doc.getElementById('post')), 'https://www.facebook.com/groups/1/posts/999/?custom=hello%20world');

  // execCommand fallback restores prior activeElement.
  const opener = doc.getElementById('opener');
  opener.focus();
  let execCalled = false;
  doc.execCommand = (cmd) => { execCalled = cmd === 'copy'; return true; };
  const ok = await copyToClipboard('https://www.facebook.com/groups/1/posts/999/', { win: { navigator: {} }, doc });
  assert.equal(ok, true);
  assert.equal(execCalled, true);
  assert.equal(doc.activeElement, opener, 'focus restored to opener after textarea copy');

  // diagnostics.changed() fires on successful copy.
  let diagChanges = 0;
  doc.body.innerHTML = `
    <div aria-posinset="1" id="p2">
      <a href="/alice/posts/555/">Time</a>
      <div role="button" aria-haspopup="menu" aria-expanded="true">More</div>
    </div>
    <div role="menu" id="m2"><div role="menuitem"><span>Save post</span></div></div>
  `;
  const entry = createMenuCopyLink({
    doc,
    win,
    enabled: () => true,
    copy: async () => true,
    onChange: () => { diagChanges++; },
  });
  entry.sync();
  const row = doc.querySelector(`[${COPY_MARK}]`);
  assert.ok(row);
  row.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(diagChanges, 1);
});

// --- 6. Highlight posts ---

test('highlightPosts matches words/people, paints via ::before with >=3:1 contrast, and clears stale marks', () => {
  assert.equal(highlightRoute({ type: 'home', permalink: false }), true);
  assert.equal(highlightRoute({ type: 'home', permalink: true }), false);
  const goldCss = highlightCss(() => 'gold');
  assert.match(goldCss, /--hfw-highlight:\s*#B45309/);
  assert.match(goldCss, /\.__fb-dark-mode \{ --hfw-highlight:\s*#F59E0B; \}/);
  assert.match(goldCss, /:has\(> \[data-hfw-highlight\]\):not\(:has\(> \[data-hfw-hide\]\)\)::before \{[^}]*inset-inline-start: 0 !important;[^}]*z-index: 1 !important;/, 'paints above opaque cards, skips hidden notes, and mirrors automatically in RTL');

  const lightSurfaces = ['#FFFFFF', '#F0F2F5', ...THEMES.flatMap((t) => [t.light.card, t.light.page])];
  const darkSurfaces = ['#252728', '#1C1D1E', '#000000', ...THEMES.flatMap((t) => [t.dark.card, t.dark.page])];
  for (const [name, pair] of Object.entries(HIGHLIGHT_COLORS)) {
    for (const surface of lightSurfaces) {
      assert.ok(contrast(pair.light, surface) >= 3, `${name} light (${pair.light}) on ${surface} >= 3:1`);
    }
    for (const surface of darkSurfaces) {
      assert.ok(contrast(pair.dark, surface) >= 3, `${name} dark (${pair.dark}) on ${surface} >= 3:1`);
    }
  }

  const cache = filterCache();
  const filter = { rules: cache('neighborhood alert').rules, people: compileNames('Mayor Office') };
  assert.equal(matchesHighlight(filter, { text: ['Neighborhood alert: road closed'], authors: ['Pat'], alt: [], sites: [] }), true);
  assert.equal(matchesHighlight(filter, { text: ['Hello'], authors: ['Mayor Office'], alt: [], sites: [] }), true);
  assert.equal(matchesHighlight(filter, { text: ['Unrelated'], authors: ['Pat'], alt: [], sites: [] }), false);

  const win = testWindow(`${FB}/`);
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div aria-posinset="1" id="post">
      <div id="inner">
        <h3><a href="/mayor">Mayor Office</a></h3>
        <div data-ad-rendering-role="story_message">Water main repair tomorrow</div>
      </div>
    </div>
  `;
  const postEl = doc.getElementById('post');
  const postListeners = new Map();
  const settingListeners = new Set();
  const routeListeners = new Set();
  let on = true;
  highlightPosts.setup({
    doc,
    posts: {
      on(type, fn) { postListeners.set(type, fn); return () => postListeners.delete(type); },
      current: () => [{ element: postEl }],
    },
    router: { current: () => ({ type: 'home', permalink: false }), subscribe: (fn) => { routeListeners.add(fn); return () => routeListeners.delete(fn); } },
    settings: { subscribe: (fn) => { settingListeners.add(fn); return () => settingListeners.delete(fn); } },
    enabled: () => on,
    option: (key) => (key === 'words' ? 'water main' : key === 'people' ? '' : 'blue'),
  });

  postListeners.get('post/add')({ element: postEl });
  assert.equal(postEl.hasAttribute(HIGHLIGHT_MARK), false, 'never marks the feed direct child');
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), true, 'marks the first child element');

  // If Facebook prepends a child so the mark sits on a non-first child, markHighlight(postEl, false) still clears it.
  const prepended = doc.createElement('div');
  postEl.prepend(prepended);
  assert.equal(markHighlight(postEl, false), true, 'clears mark on non-first child');
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), false);
  prepended.remove();

  // Re-highlight via route recheck, then mutate post text so hit becomes false on recheck: stale mark is cleared.
  for (const fn of routeListeners) fn();
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), true);
  postEl.querySelector('[data-ad-rendering-role="story_message"]').textContent = 'Sunny weekend ahead';
  for (const fn of routeListeners) fn();
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), false, 'stale highlight cleared when post no longer matches');

  on = false;
  for (const fn of settingListeners) fn();
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), false, 'clears mark when disabled');
  clearHighlights(doc);
});

test('hot-path guards: disabled floating button schedules 0 rAFs, mediaAt deduplicates videos, disabled keep-volume skips composedPath, and filterMarketplace snapshots filter once per pass', async () => {
  const { createDownloadButton, mediaAt } = await import('../src/features/downloads/button.js');
  const { createVolumeKeeper } = await import('../src/features/playback/keep-volume.js');
  const { createMemoryStorage } = await import('../src/core/storage.js');

  // 1) Disabled floating button schedules 0 rAFs on pointermove and recheck, while keeping point fresh.
  const win = testWindow(`${FB}/`);
  windows.push(win);
  let rafs = 0;
  let btnOn = false;
  win.requestAnimationFrame = () => { rafs++; return 1; };
  const btn = createDownloadButton({ doc: win.document, win, active: () => btnOn, find: () => null, run: async () => {} });
  stops.push(() => btn.stop());
  win.document.dispatchEvent(new win.PointerEvent('pointermove', { clientX: 50, clientY: 50 }));
  btn.recheck();
  assert.equal(rafs, 0, 'disabled button schedules no rAF on pointermove or recheck');
  btnOn = true;
  btn.recheck();
  assert.equal(rafs, 1, 'enabling and rechecking uses fresh pointer coordinates immediately');

  // 1b) mediaAt measures each video at most once across ancestor walks and stops before body/html.
  win.document.body.innerHTML = `<div id="outer"><div id="a"><div id="b"><video id="v1"></video><span id="hit"></span></div></div><video id="outside"></video></div><video id="body-video"></video>`;
  let v1Measures = 0;
  let outsideMeasures = 0;
  let bodyVideoMeasures = 0;
  const v1 = win.document.getElementById('v1');
  const outside = win.document.getElementById('outside');
  const bodyVideo = win.document.getElementById('body-video');
  v1.getBoundingClientRect = () => { v1Measures++; return { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 }; };
  outside.getBoundingClientRect = () => { outsideMeasures++; return { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 }; };
  bodyVideo.getBoundingClientRect = () => { bodyVideoMeasures++; return { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 }; };
  win.document.elementsFromPoint = () => [win.document.getElementById('hit')];
  assert.equal(mediaAt(win.document, null, 500, 500), null);
  assert.equal(v1Measures, 1, 'v1 measured once across ancestor walk');
  assert.equal(outsideMeasures, 1, 'outside video inside outer div measured once');
  assert.equal(bodyVideoMeasures, 0, 'sibling video under doc.body is never measured');

  // 1c) download-beside-share batches DOM inserts -> layout reads -> style writes across posts.
  const { createShareDownloads } = await import('../src/features/downloads/download-beside-share.js');
  const dbsWin = testWindow(`${FB}/`);
  windows.push(dbsWin);
  const ops = [];
  const makePost = (n) => {
    const post = dbsWin.document.createElement('div');
    post.setAttribute('aria-posinset', String(n));
    post.innerHTML = `<img src="https://scontent.xx.fbcdn.net/p${n}.jpg"><div class="row">
      <div class="like"><div role="button" data-ad-rendering-role="like_button">Like</div></div>
      <div class="share"><div role="button" data-ad-rendering-role="share_button">Share</div></div>
    </div>`;
    const img = post.querySelector('img');
    img.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 });
    const shareItem = post.querySelector('.share');
    const origAfter = shareItem.after.bind(shareItem);
    shareItem.after = (...nodes) => {
      ops.push(`insert:${n}`);
      for (const node of nodes) {
        const origSetProp = node.style.setProperty.bind(node.style);
        node.style.setProperty = (prop, val) => {
          if (prop === '--hfw-height') ops.push(`write:${n}`);
          return origSetProp(prop, val);
        };
      }
      return origAfter(...nodes);
    };
    const shareBtn = shareItem.querySelector('[role="button"]');
    Object.defineProperty(shareBtn, '__reactHandles$x1y2', { value: new Set(), enumerable: false });
    shareBtn.getBoundingClientRect = () => {
      ops.push(`read:${n}`);
      return { left: 0, top: 0, right: 80, bottom: 32, width: 80, height: 32 };
    };
    return post;
  };
  dbsWin.document.body.append(makePost(1), makePost(2));
  const dbs = createShareDownloads({
    doc: dbsWin.document,
    win: dbsWin,
    enabled: () => true,
    find: (el) => ({ kind: 'photo', element: el }),
    run: async () => {},
  });
  stops.push(() => dbs.stop());
  dbs.scan();
  assert.deepEqual(ops, ['insert:1', 'insert:2', 'read:1', 'read:2', 'write:1', 'write:2'], 'scan batches inserts, then reads, then style writes');

  // 2) Disabled keep-volume does not call composedPath() on pointerdown (unlike when enabled).
  const dispatchCount = (on) => {
    const kWin = testWindow(`${FB}/`);
    windows.push(kWin);
    const keeper = createVolumeKeeper({
      doc: kWin.document,
      win: kWin,
      storage: createMemoryStorage(),
      enabled: () => on,
      trusted: () => true,
    });
    keeper.start();
    let calls = 0;
    const ev = new kWin.PointerEvent('pointerdown', { bubbles: true });
    ev.composedPath = () => { calls++; return [kWin.document.body, kWin.document, kWin]; };
    kWin.document.body.dispatchEvent(ev);
    return calls;
  };
  const offCalls = dispatchCount(false);
  const onCalls = dispatchCount(true);
  assert.equal(onCalls, offCalls + 1, 'disabled keep-volume skips composedPath allocation compared to enabled');

  // 3) filterMarketplace snapshots filter() once per watchListingCards pass across multiple listings.
  const mpWin = testWindow(`${FB}/marketplace/`);
  windows.push(mpWin);
  mpWin.document.body.innerHTML = `<div role="main"><div class="grid">
    <div><a href="/marketplace/item/111111/">One</a></div>
    <div><a href="/marketplace/item/222222/">Two</a></div>
    <div><a href="/marketplace/item/333333/">Three</a></div>
  </div></div>`;
  let optionReads = 0;
  const transforms = [];
  const routeSubs = [];
  filterMarketplace.setup({
    doc: mpWin.document,
    net: { transformResponses: (rule) => transforms.push(rule) },
    router: { current: () => ({ type: 'marketplace', path: '/marketplace/' }), subscribe: (fn) => routeSubs.push(fn) },
    settings: { get: () => '', subscribe: () => () => {} },
    storage: null,
    diagnostics: { add() {}, changed() {}, decide() {} },
    enabled: () => true,
    option: (key) => {
      if (key === 'minPrice') optionReads++;
      return key === 'shipped' ? true : key === 'words' ? false : '';
    },
  });
  // Seed 3 drawn listings via inline data-sjs shape (so watchListingCards tracks them).
  transforms[0].transform({
    result: {
      data: {
        edges: [111111, 222222, 333333].map((id, i) => ({
          cursor: `c${i}`,
          node: { __typename: 'MarketplaceFeedListingStoryObject', listing: { id: String(id), marketplace_listing_title: `Item ${i}`, delivery_types: ['SHIPPING_ONSITE'] } },
        })),
      },
      extensions: {},
    },
  }, { transport: 'json-parse' });
  optionReads = 0;
  for (const fn of routeSubs) fn();
  assert.equal(optionReads, 1, 'filter() computed once for the whole 3-card pass');
  assert.equal(mpWin.document.querySelectorAll('[data-hfw-filtered-listing]').length, 3, 'all 3 cards marked hidden using the single snapshot');
});

test('v0.0.68 edge coverage: copyToClipboard async/failure, postPermalink rungs 2-6, stopReelLoop guards, highlightPosts remove/re:', async () => {
  const win = testWindow(`${FB}/`);
  windows.push(win);
  const doc = win.document;

  // copyToClipboard async success & total failure.
  let written = '';
  const okAsync = await copyToClipboard('https://www.facebook.com/p/1', {
    win: { navigator: { clipboard: { writeText: async (txt) => { written = txt; } } } },
    doc,
  });
  assert.equal(okAsync, true);
  assert.equal(written, 'https://www.facebook.com/p/1');
  const failAll = await copyToClipboard('x', { win: { navigator: {} }, doc: { body: null } });
  assert.equal(failAll, false);

  // postPermalink rungs 2-6.
  for (const [href, expected] of [
    ['/story.php?story_fbid=pfbid0abc123&id=1&fbclid=x', 'https://www.facebook.com/story.php?story_fbid=pfbid0abc123&id=1'],
    ['/someone/pfbid0xyz999/?comment_id=5', 'https://www.facebook.com/someone/pfbid0xyz999/'],
    ['/reel/1234567890/?s=tab', 'https://www.facebook.com/reel/1234567890/?s=tab'],
    ['/watch/?v=9876543210&fbclid=z', 'https://www.facebook.com/watch/?v=9876543210'],
    ['/photo/?fbid=5555555555&set=a.1', 'https://www.facebook.com/photo/?fbid=5555555555&set=a.1'],
  ]) {
    doc.body.innerHTML = `<div role="article"><a href="${href}">Link</a></div>`;
    assert.equal(postPermalink(doc.querySelector('[role="article"]')), expected, href);
  }

  // stopReelLoop: disabled, off-viewer, short clip (<1s), no next button falls back to pause, input in textbox ignored.
  let enabled = false;
  let inViewer = true;
  let hasNext = false;
  let paused = false;
  let time = 9.9;
  let dur = 10;
  let clock = 5000;
  const v = doc.createElement('video');
  Object.defineProperties(v, {
    paused: { get: () => paused, configurable: true },
    currentTime: { get: () => time, set: (x) => { time = x; }, configurable: true },
    duration: { get: () => dur, configurable: true },
    currentSrc: { get: () => 'https://video.xx.fbcdn.net/edge.mp4', configurable: true },
  });
  v.pause = () => { paused = true; };
  v.play = () => { paused = false; v.dispatchEvent(new win.Event('play')); };
  const input = doc.createElement('input');
  doc.body.replaceChildren(v, input);
  const ctl = createReelEndControl({
    doc,
    win,
    enabled: () => enabled,
    mode: () => 'next',
    inViewer: () => inViewer,
    findNext: () => (hasNext ? { click() {} } : null),
    trusted: () => true,
    now: () => clock,
  });
  ctl.start();
  stops.push(() => ctl.stop());
  v.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(paused, false, 'ignored when disabled');
  enabled = true;
  inViewer = false;
  v.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(paused, false, 'ignored outside viewer');
  inViewer = true;
  dur = 0.5;
  v.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(paused, false, 'ignored for short <1s clip');
  dur = 10;
  v.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(paused, true, 'no Next Card button falls back to pausing');
  // Typing Space inside an input must not count as user play trigger.
  input.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  v.play();
  assert.equal(time, 9.9, 'textbox keydown does not rewind paused reel');

  // highlightPosts: re: pattern alone, people list alone, and post/remove cleanup.
  doc.body.innerHTML = `<div aria-posinset="1" id="hp"><div id="hp-in"><h3><a href="/ada">Ada Lovelace</a></h3><div data-ad-rendering-role="story_message">Launch #42</div></div></div>`;
  const postEl = doc.getElementById('hp');
  const listeners = new Map();
  const settingSubs = [];
  let hpWords = 're:launch #\\d+';
  let hpPeople = '';
  const emit = (type, payload) => {
    for (const fn of listeners.get(type) ?? []) fn(payload);
  };
  highlightPosts.setup({
    doc,
    posts: {
      on: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
        return () => {};
      },
      current: () => [{ element: postEl }],
    },
    router: { current: () => ({ type: 'home', permalink: false }), subscribe: () => () => {} },
    settings: { subscribe: (fn) => { settingSubs.push(fn); return () => {}; } },
    enabled: () => true,
    option: (k) => (k === 'words' ? hpWords : k === 'people' ? hpPeople : 'purple'),
  });
  emit('post/add', { element: postEl });
  assert.equal(doc.getElementById('hp-in').hasAttribute(HIGHLIGHT_MARK), true, 'matches re: pattern alone');
  emit('post/remove', { element: postEl });
  assert.equal(doc.getElementById('hp-in').hasAttribute(HIGHLIGHT_MARK), false, 'post/remove clears highlight');
  hpWords = '';
  hpPeople = 'Ada Lovelace';
  for (const fn of settingSubs) fn();
  assert.equal(doc.getElementById('hp-in').hasAttribute(HIGHLIGHT_MARK), true, 'matches people list alone');
});