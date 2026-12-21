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
  const cmdEnter = new win.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true });
  box.dispatchEvent(cmdEnter);
  assert.equal(cmdEnter.defaultPrevented, true);
  assert.deepEqual(received, [{ key: 'Enter', shift: false, ctrl: false, meta: false }]);
});

test('contenteditable fallback dispatches beforeinput insertLineBreak when Shift+Enter is not handled', () => {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = '<div role="article"><form><div id="box" contenteditable="true" role="textbox"></div></form></div>';
  const box = doc.getElementById('box');
  enterNewlineInComments.setup({ win, doc, enabled: () => true });

  const inputTypes = [];
  box.addEventListener('beforeinput', (event) => inputTypes.push(event.inputType));
  box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.deepEqual(inputTypes, ['insertLineBreak']);

  // If the editor already consumed Shift+Enter via preventDefault, no extra beforeinput fires.
  inputTypes.length = 0;
  box.addEventListener('keydown', (event) => { if (event.shiftKey) event.preventDefault(); });
  box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.deepEqual(inputTypes, []);
});

test('matches video/photo viewer side columns and /posts/ permalinks', () => {
  const win = testWindow('https://www.facebook.com/nasa/videos/123456/');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div>
      <div role="main"><video></video></div>
      <div role="complementary"><form role="presentation"><div id="vid-box" contenteditable="true" role="textbox"></div></form></div>
    </div>
  `;
  assert.equal(commentComposerFor(doc.getElementById('vid-box'), doc, 'https://www.facebook.com/nasa/videos/123456/'), doc.getElementById('vid-box'));

  doc.body.innerHTML = `
    <div>
      <div role="main"><img src="https://example.com/a.jpg"></div>
      <div role="complementary"><form role="presentation"><div id="photo-box" contenteditable="true" role="textbox"></div></form></div>
    </div>
  `;
  assert.equal(commentComposerFor(doc.getElementById('photo-box'), doc, 'https://www.facebook.com/photo/?fbid=123456'), doc.getElementById('photo-box'));

  doc.body.innerHTML = '<div role="main"><form role="presentation"><div id="perm-box" contenteditable="true" role="textbox"></div></form></div>';
  assert.equal(commentComposerFor(doc.getElementById('perm-box'), doc, 'https://www.facebook.com/nasa/posts/pfbid0abc'), doc.getElementById('perm-box'));
  assert.equal(commentComposerFor(doc.getElementById('perm-box'), doc, 'https://www.facebook.com/groups/123/posts/456'), doc.getElementById('perm-box'));
});

test('textarea comment composer inserts a literal newline via the prototype value setter', () => {
  const win = testWindow('https://www.facebook.com/permalink.php?story_fbid=1&id=2');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = '<div role="main"><form role="presentation"><textarea id="ta">hello world</textarea></form></div>';
  const ta = doc.getElementById('ta');
  ta.selectionStart = 5;
  ta.selectionEnd = 5;
  // Simulate React overriding the instance value setter.
  let instanceSetCalled = false;
  const protoDesc = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(ta, 'value', {
    configurable: true,
    get() { return protoDesc.get.call(this); },
    set(val) { instanceSetCalled = true; protoDesc.set.call(this, val); },
  });
  let inputEvents = 0;
  ta.addEventListener('input', () => inputEvents++);
  enterNewlineInComments.setup({ win, doc, enabled: () => true });

  const ev = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  ta.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ta.value, 'hello\n world');
  assert.equal(instanceSetCalled, false, 'bypasses React instance value setter override');
  assert.equal(inputEvents, 1);
});

test('leaves @mention popups, Messenger chats, Share dialogs, search, IME, Shift+Enter, and disabled state untouched', () => {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="article">
      <form>
        <div id="mention" contenteditable="true" role="textbox" aria-expanded="true"></div>
        <div id="hidden-ctrl" contenteditable="true" role="textbox" aria-controls="closed-list"></div>
        <div id="closed-list" role="listbox" hidden></div>
        <div id="open-ctrl" contenteditable="true" role="textbox" aria-controls="open-list"></div>
        <div id="open-list" role="listbox"></div>
      </form>
    </div>
    <div data-pagelet="MWChatTab"><form role="presentation"><div id="chat" contenteditable="true" role="textbox"></div></form></div>
    <div role="dialog"><div role="article"></div><form><div id="share-quote" contenteditable="true" role="textbox"></div></form></div>
    <div role="dialog"><a href="/messages/t/123">Chat</a><div role="article"></div><form role="presentation"><div id="chat-dialog" contenteditable="true" role="textbox"></div></form></div>
    <div role="search"><form role="presentation"><div id="search" contenteditable="true" role="textbox"></div></form></div>
  `;
  assert.equal(commentComposerFor(doc.getElementById('mention'), doc, 'https://www.facebook.com/'), null, 'mention popup open');
  assert.equal(commentComposerFor(doc.getElementById('hidden-ctrl'), doc, 'https://www.facebook.com/'), doc.getElementById('hidden-ctrl'), 'hidden listbox ignored');
  assert.equal(commentComposerFor(doc.getElementById('open-ctrl'), doc, 'https://www.facebook.com/'), null, 'visible listbox blocks');
  assert.equal(commentComposerFor(doc.getElementById('chat'), doc, 'https://www.facebook.com/'), null, 'Messenger chat tab');
  assert.equal(commentComposerFor(doc.getElementById('share-quote'), doc, 'https://www.facebook.com/'), null, 'Share/quote dialog without presentation form');
  assert.equal(commentComposerFor(doc.getElementById('chat-dialog'), doc, 'https://www.facebook.com/'), null, 'Messenger dialog with shared article');
  assert.equal(commentComposerFor(doc.getElementById('search'), doc, 'https://www.facebook.com/'), null, 'search landmark');

  // Verify disabled state, IME composition, and Shift+Enter pass through setup().
  let isEnabled = false;
  doc.body.innerHTML = '<div role="article"><form><div id="box" contenteditable="true" role="textbox"></div></form></div>';
  const box = doc.getElementById('box');
  enterNewlineInComments.setup({ win, doc, enabled: () => isEnabled });

  const whileOff = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  box.dispatchEvent(whileOff);
  assert.equal(whileOff.defaultPrevented, false, 'disabled state leaves Enter untouched');

  isEnabled = true;
  const composing = new win.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  box.dispatchEvent(composing);
  assert.equal(composing.defaultPrevented, false, 'IME isComposing untouched');

  const key229 = new win.KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
  box.dispatchEvent(key229);
  assert.equal(key229.defaultPrevented, false, 'IME keyCode 229 untouched');

  const shiftEnter = new win.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
  box.dispatchEvent(shiftEnter);
  assert.equal(shiftEnter.defaultPrevented, false, 'Shift+Enter passes through naturally');

  assert.equal(commentComposerFor(box, doc, 'https://www.facebook.com/messages/t/123'), null, '/messages/ route ignored');
});
