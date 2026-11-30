// Select all chats, against Facebook's own chat select mode (live 2026-11-30): role=checkbox rows
// holding the chat link, and the bulk bar with id inbox-bulk-actions-buttons.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import selectAllChats, { BAR, QUIET_ROUNDS, chatBoxes, createSelectAll, selectEverything, tickAll } from '../src/features/chats/select-all-chats.js';
import { features } from '../src/features/index.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const row = (id, name, ticked = false) => `<div aria-checked="${ticked}" aria-label="Conversation with ${name}" role="checkbox" tabindex="0"><div aria-hidden="true"><div><i data-visualcompletion="css-img"></i></div><div><a href="/messages/e2ee/t/${id}/" role="link"><span dir="auto"><span>${name}</span></span></a></div></div></div>`;
const bar = `<div id="inbox-bulk-actions-buttons"><div aria-label="Mark as unread" role="button">Mark as unread</div><div aria-label="Delete" role="button">Delete</div></div>`;

// Facebook's checkboxes flip on click.
function wire(doc) {
  doc.addEventListener('click', (event) => {
    const box = event.target.closest?.('[role="checkbox"]');
    if (box) box.setAttribute('aria-checked', box.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
  });
}

function page(rows, withBar = true) {
  const win = testWindow('https://www.facebook.com/messages/');
  windows.push(win);
  win.document.body.innerHTML = `<div role="navigation"><div id="list">${rows.join('')}</div>${withBar ? bar : ''}</div>`;
  wire(win.document);
  return win;
}

const ticked = (doc) => chatBoxes(doc).filter((box) => box.getAttribute('aria-checked') === 'true').length;

test('only checkboxes holding a chat link count as chats', () => {
  const win = page([row(1, 'Ann'), row(2, 'Bo')]);
  win.document.body.insertAdjacentHTML('beforeend', '<div role="checkbox" aria-checked="false">Some other option</div>');
  assert.equal(chatBoxes(win.document).length, 2);
});

test('tickAll ticks every unticked chat once, and unticks them all on request', () => {
  const win = page([row(1, 'Ann', true), row(2, 'Bo'), row(3, 'Cy')]);
  assert.equal(tickAll(win.document, true), 2);
  assert.equal(ticked(win.document), 3);
  assert.equal(tickAll(win.document, true), 0, 'nothing left to tick');
  assert.equal(tickAll(win.document, false), 3);
  assert.equal(ticked(win.document), 0);
});

test('selectEverything keeps going while the list grows and stops after quiet rounds', async () => {
  const win = page([row(1, 'Ann'), row(2, 'Bo')]);
  const list = win.document.getElementById('list');
  let rounds = 0;
  // Facebook loads two more chats after each of the first two waits, then nothing.
  const wait = async () => {
    rounds++;
    if (rounds <= 2) list.insertAdjacentHTML('beforeend', row(rounds * 10, `New ${rounds}a`) + row(rounds * 10 + 1, `New ${rounds}b`));
  };
  const count = await selectEverything({ doc: win.document, wait });
  assert.equal(count, 6);
  assert.equal(ticked(win.document), 6, 'the late chats are ticked too');
  assert.equal(rounds, 3 + QUIET_ROUNDS - 1, 'two quiet rounds after the last growth end it');
});

test('selectEverything stops when asked', async () => {
  const win = page([row(1, 'Ann'), row(2, 'Bo')]);
  let rounds = 0;
  const count = await selectEverything({ doc: win.document, wait: async () => { rounds++; }, stopped: () => rounds >= 1 });
  assert.equal(rounds, 1);
  assert.equal(count, 2, 'the first round still ticked what was there');
});

function picker(win, { on = true } = {}) {
  const toasts = [];
  const timers = [];
  const state = { on };
  const tool = createSelectAll({ doc: win.document, win, enabled: () => state.on, toast: (text) => toasts.push(text), setTimer: (fn) => timers.push(fn) });
  const flush = async () => {
    for (let i = 0; i < 50 && timers.length; i++) {
      timers.shift()();
      await new Promise((done) => setImmediate(done));
    }
  };
  return { tool, toasts, flush, state };
}

test('the button shows only while Facebook\'s bulk bar is up, and Select all ticks every chat', async () => {
  const win = page([row(1, 'Ann'), row(2, 'Bo')]);
  const { tool, toasts, flush } = picker(win);
  tool.sync();
  assert.equal(tool.state().shown, true);
  assert.equal(tool.state().text, 'Select all');
  tool.click();
  await flush();
  assert.equal(ticked(win.document), 2);
  assert.deepEqual(toasts, ['Selected 2 chats. Press Delete to remove them.']);
  assert.equal(tool.state().text, 'Clear all');
  tool.click();
  await flush();
  assert.equal(ticked(win.document), 0, 'Clear all unticks them');
  assert.equal(tool.state().text, 'Select all');
});

test('no bar, no button; switch off, no button', () => {
  const win = page([row(1, 'Ann')], false);
  const { tool, state } = picker(win);
  tool.sync();
  assert.equal(tool.state().shown, false);
  win.document.body.insertAdjacentHTML('beforeend', bar);
  assert.ok(win.document.querySelector(BAR));
  tool.sync();
  assert.equal(tool.state().shown, true);
  state.on = false;
  tool.sync();
  assert.equal(tool.state().shown, false);
});

test('nothing the script does presses Delete', async () => {
  const win = page([row(1, 'Ann'), row(2, 'Bo')]);
  let deletes = 0;
  win.document.querySelector('[aria-label="Delete"]').addEventListener('click', () => deletes++);
  const { tool, flush } = picker(win);
  tool.sync();
  tool.click();
  await flush();
  assert.equal(deletes, 0);
});

test('registered as a web-only tool, off to start', () => {
  assert.ok(features.includes(selectAllChats));
  assert.equal(selectAllChats.default, false);
  assert.equal(selectAllChats.webOnly, true);
});
