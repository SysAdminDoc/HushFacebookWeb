// The floating Download button drifting off its photo or video, or staying gone (#21): the page
// moving the media without a scroll, the media leaving the page, the button's box taken out of
// the page, and a button the keyboard brought up holding on while the mouse scrolls.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createDownloadButton } from '../src/features/downloads/button.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(html) {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

// happy-dom has no layout.
function box(element, rect) {
  element.getBoundingClientRect = () => ({ left: rect[0], top: rect[1], right: rect[0] + rect[2], bottom: rect[1] + rect[3], width: rect[2], height: rect[3] });
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const frame = () => wait(30);
const move = (win, x, y) => win.document.dispatchEvent(new win.PointerEvent('pointermove', { clientX: x, clientY: y }));
const hosts = (doc) => doc.querySelectorAll('[data-hushfacebook-web="download"]');

test('the button follows its video when the page moves it without a scroll, and goes when the video leaves', async () => {
  const win = page('<video></video>');
  const doc = win.document;
  const video = doc.querySelector('video');
  box(video, [100, 50, 600, 400]);
  doc.elementsFromPoint = () => [video];
  const button = createDownloadButton({ doc, win, active: () => true, find: () => ({}), run: async () => {} });
  move(win, 200, 100);
  await frame();
  assert.equal(button.state().top, '60px');

  // A post above grows (its photo loads, See more opens): the video moves down, no event comes.
  box(video, [100, 250, 600, 400]);
  await wait(200);
  assert.equal(button.state().top, '260px', 'on the video where it is now');
  assert.equal(button.state().right, `${win.innerWidth - 700 + 10}px`);

  // The pointer rests on the button, and Facebook takes the post away (a new page, the feed
  // drawn again). Nothing moves under the pointer.
  const host = hosts(doc)[0];
  doc.elementsFromPoint = () => [host, video];
  move(win, 650, 262);
  await frame();
  assert.equal(button.state().shown, true);
  video.remove();
  await wait(200);
  assert.equal(button.state().shown, false, 'gone with its video');
  button.stop();
  await wait(200);
  assert.equal(hosts(doc).length, 0);
});

test("a button whose box was taken out of the page comes back whole, with its word and icon", async () => {
  const win = page('<video></video>');
  const doc = win.document;
  const video = doc.querySelector('video');
  box(video, [100, 50, 600, 400]);
  doc.elementsFromPoint = () => [video];
  const button = createDownloadButton({ doc, win, active: () => true, find: () => ({}), run: async () => {} });
  move(win, 200, 100);
  await frame();
  assert.equal(button.state().text, 'Download');
  hosts(doc)[0].remove();
  move(win, 201, 100);
  await frame();
  assert.equal(button.state().shown, true);
  assert.equal(button.state().text, 'Download', 'not an empty box');
  assert.equal(hosts(doc).length, 1);
  button.stop();
});

test('Escape out of the photo viewer, then the wheel: the button lets go of the photo and comes up on the next one', async () => {
  const win = page('<a class="photo" href="/photo/?fbid=1"><img></a><video></video>');
  const doc = win.document;
  const [link, img, video] = ['a.photo', 'img', 'video'].map((s) => doc.querySelector(s));
  box(link, [100, 100, 600, 400]);
  box(img, [100, 100, 600, 400]);
  box(video, [100, 600, 600, 400]);
  doc.elementsFromPoint = () => [video];
  const button = createDownloadButton({ doc, win, active: () => true, find: (element) => ({ what: element.tagName }), run: async () => {} });

  // Escape closes the viewer, and Facebook gives focus back to the photo's link in the feed.
  doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  link.focus();
  assert.equal(button.state().top, '110px', 'up on the photo, as for any focus the keyboard moved');

  // The mouse wheel scrolls the photo off the top of the screen.
  doc.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 600, bubbles: true }));
  box(link, [100, -500, 600, 400]);
  box(img, [100, -500, 600, 400]);
  box(video, [100, 0, 600, 400]);
  win.dispatchEvent(new win.Event('scroll'));
  await frame();
  assert.ok(doc.activeElement === link, 'focus is still on the link');
  assert.equal(button.state().shown, false, 'not pinned to the top of the screen');

  move(win, 200, 100);
  await frame();
  assert.equal(button.state().shown, true, 'the video under the pointer gets it');
  assert.equal(button.state().top, '10px');
  button.stop();
});
