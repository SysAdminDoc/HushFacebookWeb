// Keep your place in comments: a jump back up after a comment button is pressed is undone, and
// the reader's own scrolling isn't.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createPlaceKeeper } from '../src/features/comments/keep-comment-place.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const HEIGHT = 300; // each comment
const COMMENTS = 20;

// A post opened over the feed: a dialog whose list scrolls, twenty comments and a button under
// the last one. happy-dom draws nothing, so the list's size and each comment's place are given.
function dialogPage() {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  const doc = win.document;
  const rows = Array.from({ length: COMMENTS }, (_, i) => `<div role="article" id="c${i}">Comment ${i}</div>`).join('');
  doc.body.innerHTML = `<div role="dialog"><div id="list" style="overflow-y: auto">${rows}<div role="button" id="more"><span>View more comments</span></div><div aria-haspopup="menu" role="button" id="order">Most relevant</div></div></div>`;
  const list = doc.getElementById('list');
  let top = 0;
  Object.defineProperty(list, 'scrollTop', { get: () => top, set: (value) => { top = Math.max(0, Math.min(value, list.scrollHeight - list.clientHeight)); } });
  Object.defineProperty(list, 'scrollHeight', { get: () => COMMENTS * HEIGHT + 100 });
  Object.defineProperty(list, 'clientHeight', { get: () => 800 });
  list.getBoundingClientRect = () => ({ top: 0, bottom: 800, height: 800 });
  list.querySelectorAll('[role="article"]').forEach((comment, i) => {
    comment.getBoundingClientRect = () => ({ top: i * HEIGHT - top, bottom: (i + 1) * HEIGHT - top, height: HEIGHT });
  });
  const keeper = createPlaceKeeper({ doc, win, inPage: () => false });
  keeper.start();
  // Facebook, or anything else, moving the list: the new place, then the scroll event.
  const jump = (to) => {
    list.scrollTop = to;
    list.dispatchEvent(new win.Event('scroll'));
  };
  const click = (id) => doc.getElementById(id).querySelector('span, *')?.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))
    ?? doc.getElementById(id).dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  return { win, doc, list, keeper, jump, click };
}

test('a jump to the top after View more comments goes back to the comment being read', () => {
  const { list, keeper, jump, click } = dialogPage();
  list.scrollTop = 1500; // comment 5 at the top of the list
  click('more');
  assert.ok(keeper.watching(), 'the click starts a watch');
  jump(0);
  assert.equal(list.scrollTop, 1500, 'back on comment 5');
  // A small move, like Facebook making room for the new comments, is left alone.
  jump(1400);
  assert.equal(list.scrollTop, 1400);
  keeper.stop();
  assert.ok(!keeper.watching(), 'stopping ends the watch');
});

test("the reader's own scroll and a click that opens a menu are never undone", () => {
  const { win, doc, list, keeper, jump, click } = dialogPage();
  list.scrollTop = 1500;
  click('more');
  doc.dispatchEvent(new win.Event('wheel'));
  assert.ok(!keeper.watching(), 'the wheel ends the watch');
  jump(0);
  assert.equal(list.scrollTop, 0, 'scrolled up by the reader');
  list.scrollTop = 1500;
  click('order');
  assert.ok(!keeper.watching(), 'the comment order button opens a menu, so it starts no watch');
  jump(0);
  assert.equal(list.scrollTop, 0);
  keeper.stop();
});
