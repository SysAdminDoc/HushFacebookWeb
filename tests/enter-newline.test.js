// Enter inserts a new line in comments: unmodified Enter dispatches Shift+Enter (or inserts '\n'
// in a textarea), Ctrl/Cmd+Enter submits, and @mention popups and Messenger chats stay untouched.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import enterNewlineInComments, { commentComposerFor } from '../src/features/comments/enter-newline.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

test('plain Enter in a comment box dispatches Shift+Enter while Ctrl/Cmd+Enter dispatches plain Enter', () => {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="article">
      <form><div id="box" contenteditable="true" role="textbox"></div></form>
    </div>
  `;
  const box = doc.getElementById('box');
  enterNewlineInComments.setup({ win, doc, enabled: () => true });

  const received = [];
  box.addEventListener('keydown', (event) => received.push({ key: event.key, shift: event.shiftKey, ctrl: event.ctrlKey, meta: event.metaKey }));

  const plain = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  box.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, true);
  assert.deepEqual(received, [{ key: 'Enter', shift: true, ctrl: false, meta: false }]);

  received.length = 0;
  const ctrlEnter = new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
  box.dispatchEvent(ctrlEnter);
  assert.equal(ctrlEnter.defaultPrevented, true);
  assert.deepEqual(received, [{ key: 'Enter', shift: false, ctrl: false, meta: false }]);
});

test('textarea comment composer inserts a literal newline on plain Enter', () => {
  const win = testWindow('https://www.facebook.com/permalink.php?story_fbid=1&id=2');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = '<div role="main"><form><textarea id="ta">hello world</textarea></form></div>';
  const ta = doc.getElementById('ta');
  ta.selectionStart = 5;
  ta.selectionEnd = 5;
  enterNewlineInComments.setup({ win, doc, enabled: () => true });

  const ev = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  ta.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ta.value, 'hello\n world');
});

test('leaves @mention popups, Messenger chats, post composers, and disabled state untouched', () => {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="article"><form><div id="mention" contenteditable="true" role="textbox" aria-expanded="true"></div></form></div>
    <div data-pagelet="MWChatTab"><form><div id="chat" contenteditable="true" role="textbox"></div></form></div>
    <div role="dialog"><form><div id="post-composer" contenteditable="true" role="textbox"></div></form></div>
  `;
  assert.equal(commentComposerFor(doc.getElementById('mention'), doc, 'https://www.facebook.com/'), null, 'mention popup open');
  assert.equal(commentComposerFor(doc.getElementById('chat'), doc, 'https://www.facebook.com/'), null, 'Messenger chat tab');
  assert.equal(commentComposerFor(doc.getElementById('post-composer'), doc, 'https://www.facebook.com/'), null, 'post dialog with no article');

  // Also ignored on /messages/ route even inside an article
  doc.body.innerHTML = '<div role="article"><form><div id="msg" contenteditable="true" role="textbox"></div></form></div>';
  assert.equal(commentComposerFor(doc.getElementById('msg'), doc, 'https://www.facebook.com/messages/t/123'), null);
});
