// Go to the comment a link points to: the comment or reply a notification names is scrolled to
// once it's drawn, and the reader's own scrolling ends the search.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { commentIdOf, createCommentJump } from '../src/features/comments/jump-to-comment.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A comment the way posts.js knows them: a role=article whose timestamp link carries comment_id,
// and reply_comment_id as well for a reply.
const comment = (id, query) => `<div role="article" id="${id}"><a href="https://www.facebook.com/nasa/posts/1?${query}">2h</a><span>${id}</span></div>`;

// A post opened over Home from a notification: the feed's copy behind the dialog holds the same
// comments, and the dialog draws its own a moment later.
function page() {
  const win = testWindow('https://www.facebook.com/nasa/posts/1?comment_id=11&reply_comment_id=22');
  windows.push(win);
  const doc = win.document;
  const scrolled = [];
  win.HTMLElement.prototype.scrollIntoView = function scrollIntoView(options) {
    scrolled.push([this.id, options?.block]);
  };
  doc.body.innerHTML = `<div role="feed">${comment('feed-reply', 'comment_id=11&reply_comment_id=22')}</div><div role="dialog"><div role="button">Close</div><div id="list"></div></div>`;
  let jumps = 0;
  const jump = createCommentJump({ doc, win, onJump: () => jumps++ });
  const draw = () => {
    doc.getElementById('list').innerHTML = comment('parent', 'comment_id=11') + comment('reply', 'comment_id=11&reply_comment_id=22') + comment('other', 'comment_id=12');
  };
  return { win, doc, jump, scrolled, draw, jumps: () => jumps };
}

test('the reply a notification names is scrolled to once the dialog draws it, never the copy behind', async () => {
  const run = page();
  run.jump.go();
  assert.deepEqual(run.scrolled, [], 'nothing in the dialog yet, and the feed behind it is left alone');
  assert.equal(run.jump.looking(), true);
  run.draw();
  await wait(250);
  assert.deepEqual(run.scrolled, [['reply', 'center']]);
  assert.equal(run.jumps(), 1);
  assert.equal(run.jump.looking(), false);
  run.jump.go();
  assert.equal(run.jumps(), 1, 'the same address is gone to once');
  // Base64 ids, as some links carry them.
  assert.equal(commentIdOf(Buffer.from('comment:1_22').toString('base64')), '22');
  assert.equal(commentIdOf('22'), '22');
  assert.equal(commentIdOf('not an id'), null);
});

test("scrolling before the comment is drawn ends the search, so the page never moves under you", async () => {
  const run = page();
  run.jump.go();
  run.doc.dispatchEvent(new run.win.Event('wheel'));
  run.draw();
  await wait(250);
  assert.deepEqual(run.scrolled, []);
  assert.equal(run.jump.looking(), false);
});
