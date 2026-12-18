// Unit tests for audio-only downloads, Copy clean link in post menus, Stop reels from looping,
// configurable hold speed, Marketplace placeholder-price & Marketplace-only word filters, and
// Highlight posts.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createMediaIndex, videoFiles } from '../src/core/media-index.js';
import { planSave } from '../src/features/downloads/find.js';
import { createMenuCopyLink, postPermalink, ROW_MARK as COPY_MARK } from '../src/features/links/copy-clean-link.js';
import { createReelEndControl } from '../src/features/reels/stop-reel-loop.js';
import { createHold, FAST, HOLD_MS, holdRate } from '../src/features/playback/hold-for-speed.js';
import { isPlaceholderPrice, reasonFor } from '../src/features/marketplace/filter-marketplace.js';
import { filterCache } from '../src/core/filters/engine.js';
import { compileNames } from '../src/core/filters/lists.js';
import highlightPosts, { clearHighlights, highlightCss, highlightRoute, MARK as HIGHLIGHT_MARK, matchesHighlight } from '../src/features/feed/highlight-posts.js';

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

// --- 6. Highlight posts ---

test('highlightPosts matches words/people, marks the first child element, and clears when disabled', () => {
  assert.equal(highlightRoute({ type: 'home', permalink: false }), true);
  assert.equal(highlightRoute({ type: 'home', permalink: true }), false);
  assert.match(highlightCss(() => 'gold'), /#d97706/);
  assert.match(highlightCss(() => 'gold'), /\[dir="rtl"\] :has\(> \[data-hfw-highlight\]\) \{ box-shadow: inset -4px 0 0 0 #d97706/, 'the bar moves to the right on a right-to-left Facebook');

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
  let on = true;
  highlightPosts.setup({
    doc,
    posts: {
      on(type, fn) { postListeners.set(type, fn); return () => postListeners.delete(type); },
      current: () => [{ element: postEl }],
    },
    router: { current: () => ({ type: 'home', permalink: false }), subscribe: () => () => {} },
    settings: { subscribe: (fn) => { settingListeners.add(fn); return () => settingListeners.delete(fn); } },
    enabled: () => on,
    option: (key) => (key === 'words' ? 'water main' : key === 'people' ? '' : 'blue'),
  });

  postListeners.get('post/add')({ element: postEl });
  assert.equal(postEl.hasAttribute(HIGHLIGHT_MARK), false, 'never marks the feed direct child');
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), true, 'marks the first child element');

  on = false;
  for (const fn of settingListeners) fn();
  assert.equal(doc.getElementById('inner').hasAttribute(HIGHLIGHT_MARK), false, 'clears mark when disabled');
  clearHighlights(doc);
});