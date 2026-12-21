// Story video seekbar: accessible range slider and time readout on /stories/ video cards,
// mounted outside Facebook's React tree, clamped before duration to prevent auto-advance,
// and cleaned up on route exit or disable.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { SECTIONS } from '../src/features/sections.js';
import storySeekbar, {
  SEEK_END_MARGIN, clampSeekTime, createStorySeekbar, findStoryVideo, formatStoryTime,
} from '../src/features/stories/story-seekbar.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function fakeVideo(doc, { duration = 20, currentTime = 0, paused = false } = {}) {
  const video = doc.createElement('video');
  let _time = currentTime;
  let _paused = paused;
  let pauses = 0;
  let plays = 0;
  Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => _time,
    set(value) { _time = value; },
  });
  Object.defineProperty(video, 'paused', { configurable: true, get: () => _paused });
  Object.defineProperty(video, 'ended', { configurable: true, get: () => false });
  video.pause = () => {
    _paused = true;
    pauses++;
    video.dispatchEvent(new (doc.defaultView?.Event ?? Event)('pause'));
  };
  video.play = () => { _paused = false; plays++; return Promise.resolve(); };
  video.getBoundingClientRect = () => ({ left: 400, top: 40, right: 820, bottom: 700, width: 420, height: 660 });
  return { video, stats: () => ({ pauses, plays, time: _time, paused: _paused }) };
}

test('feature metadata is web-only, off by default, and in reels section', () => {
  assert.equal(storySeekbar.id, 'storySeekbar');
  assert.equal(storySeekbar.webOnly, true);
  assert.equal(storySeekbar.default, false);
  assert.equal(storySeekbar.section, 'reels');
  assert.ok(SECTIONS.some((s) => s.id === storySeekbar.section));
});

test('formatStoryTime and clampSeekTime format timestamps and hold short of story end', () => {
  assert.equal(formatStoryTime(0), '0:00');
  assert.equal(formatStoryTime(5.9), '0:05');
  assert.equal(formatStoryTime(75), '1:15');
  assert.equal(formatStoryTime(3661), '1:01:01');
  assert.equal(formatStoryTime(NaN), '0:00');

  assert.equal(clampSeekTime(-5, 15), 0);
  assert.equal(clampSeekTime(7.5, 15), 7.5);
  assert.equal(clampSeekTime(15, 15), 15 - SEEK_END_MARGIN, 'never lands on duration to avoid auto-advance');
  assert.equal(clampSeekTime(99, 15), 15 - SEEK_END_MARGIN);
});

test('mounts in closed shadow root at end of body on /stories/ video, updates time, and scrubs cleanly', () => {
  const win = testWindow('https://www.facebook.com/stories/123/abc/');
  windows.push(win);
  const doc = win.document;
  const stage = doc.createElement('div');
  stage.id = 'story-stage';
  const { video, stats } = fakeVideo(doc, { duration: 24, currentTime: 4, paused: false });
  stage.append(video);
  doc.body.append(stage);

  let isActive = true;
  const bar = createStorySeekbar({ doc, win, active: () => isActive });
  bar.start();

  // Mounted as a sibling at end of body, never inside the story stage.
  const host = doc.querySelector('[data-hushfacebook-web="story-seekbar"]');
  assert.ok(host);
  assert.equal(stage.contains(host), false, 'outside React-hydrated story tree');
  assert.equal(host.shadowRoot, null, 'closed shadow root');

  assert.equal(bar.state().shown, true);
  assert.equal(bar.state().time, '0:04 / 0:24');
  assert.equal(bar.state().ariaLabel, 'Story playback position');

  // Keyboard/input scrub seeks and clamps below duration.
  bar.scrub(24);
  assert.equal(stats().time, 24 - SEEK_END_MARGIN);
  assert.equal(bar.state().time, '0:23 / 0:24');

  // Pointer drag pauses during scrub and resumes on release.
  bar.drag(10);
  assert.equal(stats().time, 10);
  assert.equal(stats().pauses, 1);
  assert.equal(stats().plays, 1);
  assert.equal(stats().paused, false);
  assert.equal(bar.state().time, '0:10 / 0:24');

  // Timeupdate keeps readout synced.
  video.currentTime = 14;
  video.dispatchEvent(new win.Event('timeupdate'));
  assert.equal(bar.state().time, '0:14 / 0:24');

  // Stop cleans up DOM completely.
  bar.stop();
  assert.equal(doc.querySelector('[data-hushfacebook-web="story-seekbar"]'), null);
  assert.equal(bar.state().mounted, false);
});

test('follows route exit via setup() and follows Facebook light/dark theme', async () => {
  const win = testWindow('https://www.facebook.com/stories/123/abc/');
  windows.push(win);
  const doc = win.document;
  doc.documentElement.classList.add('__fb-light-mode');
  const { video } = fakeVideo(doc, { duration: 12, currentTime: 2 });
  doc.body.append(video);

  const routeListeners = new Set();
  let path = '/stories/123/abc/';
  const router = {
    current: () => ({ path }),
    subscribe: (fn) => { routeListeners.add(fn); return () => routeListeners.delete(fn); },
  };
  let isOn = true;
  storySeekbar.setup({ doc, win, router, settings: { subscribe: () => () => {} }, enabled: () => isOn });

  const host = doc.querySelector('[data-hushfacebook-web="story-seekbar"]');
  assert.ok(host, 'mounted on /stories/');
  assert.equal(host.dataset.theme, 'light', 'follows Facebook light mode');

  // Navigating off /stories/ unmounts completely.
  path = '/';
  for (const fn of routeListeners) fn();
  assert.equal(doc.querySelector('[data-hushfacebook-web="story-seekbar"]'), null, 'cleaned up on route exit');

  // Returning to /stories/ remounts; photo story (no video) stays hidden.
  video.remove();
  path = '/stories/123/def/';
  for (const fn of routeListeners) fn();
  assert.equal(findStoryVideo(doc), null);
  assert.equal(doc.querySelector('[data-hushfacebook-web="story-seekbar"]'), null, 'not mounted on photo-only story');
});

test('scrubbing keeps the active video pinned even when pause fires with an earlier preloaded video in the DOM', () => {
  const win = testWindow('https://www.facebook.com/stories/123/abc/');
  windows.push(win);
  const doc = win.document;
  const preload = fakeVideo(doc, { duration: 18, currentTime: 0, paused: true });
  // Preloaded card sits off-screen to the left, before the active card in DOM order.
  preload.video.getBoundingClientRect = () => ({ left: -500, top: 40, right: -80, bottom: 700, width: 420, height: 660 });
  const active = fakeVideo(doc, { duration: 30, currentTime: 5, paused: false });
  doc.body.append(preload.video, active.video);

  const bar = createStorySeekbar({ doc, win, active: () => true });
  bar.start();
  assert.equal(findStoryVideo(doc), active.video);

  // Dragging pauses active video (which fires a real 'pause' event) and scrubs to 12s.
  bar.drag(12);
  assert.equal(active.stats().time, 12, 'active video received the seek');
  assert.equal(active.stats().plays, 1, 'active video resumed after drag');
  assert.equal(preload.stats().time, 0, 'preloaded video was untouched');
  assert.equal(preload.stats().plays, 0, 'preloaded video was never played');
  bar.stop();
});
