// Select all chats, against Facebook's own chat select mode (live 2026-11-30): role=checkbox rows
// holding the chat link, and the bulk bar with id inbox-bulk-actions-buttons.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import selectAllChats, { ARCHIVE_GAP, BAR, QUIET_ROUNDS, archiveItem, chatBoxes, chatRow, createSelectAll, doneButton, selectEverything, tickAll } from '../src/features/chats/select-all-chats.js';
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

// Archive (live 2026-12-05): select mode's heading with Done beside it, and outside select mode a
// row per chat with its menu button, whose menu has Archive chat with a box-and-arrow icon.
const ARCHIVE_PATH = 'M12.78 7.22a.75.75 0 0 1 0 1.06L11.06 10l1.72 1.72a.75.75 0 1 1-1.06 1.06';
const header = (words, done) => `<div><div><div><div><span dir="auto"><h1>${words}</h1></span></div></div></div><div><div><div aria-label="${done}" role="button" tabindex="0"><span dir="auto">${done}</span></div></div></div></div>`;
const chatRowHtml = (id, name) => `<div role="row"><div role="gridcell"><a href="/messages/e2ee/t/${id}/" role="link"><span dir="auto">${name}</span></a></div><div role="gridcell"><div aria-expanded="false" aria-haspopup="menu" aria-label="More options for ${name}" role="button"></div></div></div>`;
const item = (words, path) => `<div role="menuitem" tabindex="-1"><div aria-hidden="true"><svg viewBox="0 0 20 20"><path d="${path}"></path></svg></div><div><span dir="auto">${words}</span></div></div>`;

// Facebook's side: Done leaves select mode (the rows get their menus, the bar goes), a menu button
// opens its chat's menu, and Archive chat takes the row out of the list.
function chats(chatList, { done = 'Done', archiveWords = 'Archive chat', archivePath = ARCHIVE_PATH } = {}) {
  const win = testWindow('https://www.facebook.com/messages/');
  windows.push(win);
  const doc = win.document;
  const log = { done: 0, deletes: 0, menus: [] };
  doc.body.innerHTML = `<div role="navigation" aria-label="Thread list">${header(`${chatList.filter((c) => c.ticked).length} selected`, done)}<div id="list">${chatList.map((c) => row(c.id, c.name, c.ticked)).join('')}</div>${bar}</div>`;
  wire(doc);
  doc.addEventListener('click', (event) => {
    const target = event.target;
    if (target.closest?.(`[aria-label="${done}"]`)) {
      log.done++;
      doc.querySelector('h1').textContent = 'Chats';
      target.closest('[role="button"]').remove();
      doc.getElementById('list').innerHTML = chatList.map((c) => chatRowHtml(c.id, c.name)).join('');
      doc.querySelector(BAR).remove();
      return;
    }
    if (target.closest?.('[aria-label="Delete"]')) log.deletes++;
    const menuButton = target.closest?.('[aria-haspopup="menu"]');
    if (menuButton) {
      if (menuButton.getAttribute('aria-expanded') === 'true') {
        menuButton.setAttribute('aria-expanded', 'false');
        doc.querySelector('[role="menu"]')?.remove();
        return;
      }
      log.menus.push(menuButton.getAttribute('aria-label'));
      menuButton.setAttribute('aria-expanded', 'true');
      doc.body.insertAdjacentHTML('beforeend', `<div role="menu">${item('Mark as unread', 'M16.25 1.5a3.25 3.25 0 1 0 0 6.5')}${item(archiveWords, archivePath)}${item('Delete chat', 'M8.75.5A2.25 2.25 0 0 0 6.5 2.75')}</div>`);
      doc.body.lastElementChild.dataset.row = menuButton.closest('[role="row"]').querySelector('a').getAttribute('href');
      return;
    }
    const menuItem = target.closest?.('[role="menuitem"]');
    if (menuItem) {
      const menu = menuItem.closest('[role="menu"]');
      if (menuItem.querySelector('path').getAttribute('d') === ARCHIVE_PATH) {
        [...doc.querySelectorAll('[role="row"]')].find((r) => r.querySelector('a').getAttribute('href') === menu.dataset.row)?.remove();
      }
      menu.remove();
    }
  });
  return { win, doc, log };
}

function archiver(win) {
  const toasts = [];
  const timers = [];
  const waits = [];
  const tool = createSelectAll({ doc: win.document, win, enabled: () => true, toast: (text) => toasts.push(text), setTimer: (fn, ms) => { waits.push(ms); timers.push(fn); } });
  const flush = async () => {
    for (let i = 0; i < 500; i++) {
      await new Promise((done) => setImmediate(done));
      if (!timers.length) break;
      timers.shift()();
    }
  };
  return { tool, toasts, flush, waits };
}

const listed = (doc) => [...doc.querySelectorAll('[role="row"] a, [role="checkbox"] a')].map((a) => a.getAttribute('href'));

test('Archive shows beside Select all only while a chat is ticked', () => {
  const { win, doc } = chats([{ id: 1, name: 'Ann' }, { id: 2, name: 'Bo' }]);
  const { tool } = archiver(win);
  tool.sync();
  assert.equal(tool.state().archive, null, 'nothing ticked, no Archive');
  chatBoxes(doc)[0].click();
  tool.sync();
  assert.equal(tool.state().text, 'Select all');
  assert.equal(tool.state().archive, 'Archive');
});

test('Archive leaves select mode with Done and archives each ticked chat through its menu, a second apart', async () => {
  const { win, doc, log } = chats([{ id: 1, name: 'Ann', ticked: true }, { id: 2, name: 'Bo' }, { id: 3, name: 'Cy', ticked: true }]);
  const { tool, toasts, flush, waits } = archiver(win);
  tool.sync();
  tool.archive();
  assert.equal(tool.state().archive, 'Stop', 'Stop while it runs');
  await flush();
  assert.equal(log.done, 1);
  assert.deepEqual(log.menus, ['More options for Ann', 'More options for Cy']);
  assert.deepEqual(listed(doc), ['/messages/e2ee/t/2/'], 'the chat left unticked stays');
  assert.deepEqual(toasts, ['Archived 2 chats.']);
  assert.equal(waits.filter((ms) => ms === ARCHIVE_GAP).length, 1, 'one pause, between the two');
  assert.equal(log.deletes, 0, 'Delete is never pressed');
  assert.equal(tool.archived(), 2);
  assert.equal(tool.state().archive, null, 'select mode is over, so the buttons go');
});

test("Archive chat is known by its icon, so Russian words work and an English label with another icon doesn't", async () => {
  const ru = chats([{ id: 1, name: 'Ann', ticked: true }], { done: 'Готово', archiveWords: 'Архивировать чат' });
  assert.equal(doneButton(ru.doc)?.textContent, 'Готово', 'Done by its place beside the heading');
  const one = archiver(ru.win);
  one.tool.sync();
  one.tool.archive();
  await one.flush();
  assert.deepEqual(listed(ru.doc), []);
  assert.deepEqual(one.toasts, ['Archived 1 chat.']);

  const other = chats([{ id: 1, name: 'Ann', ticked: true }, { id: 2, name: 'Bo', ticked: true }], { archivePath: 'M1 1h18v18H1z' });
  const two = archiver(other.win);
  two.tool.sync();
  two.tool.archive();
  await two.flush();
  assert.deepEqual(listed(other.doc), ['/messages/e2ee/t/1/', '/messages/e2ee/t/2/'], 'no archive icon, nothing archived');
  assert.equal(other.doc.querySelectorAll('[role="menu"]').length, 0, 'and each menu it opened is closed again');
  assert.deepEqual(two.toasts, ['Archived 0 of 2 chats.']);
});

test('Stop ends an Archive run before the next chat', async () => {
  const { win, doc } = chats([{ id: 1, name: 'Ann', ticked: true }, { id: 2, name: 'Bo', ticked: true }, { id: 3, name: 'Cy', ticked: true }]);
  const { tool, toasts, flush } = archiver(win);
  tool.sync();
  tool.archive();
  tool.archive();
  await flush();
  assert.equal(listed(doc).length, 3, 'stopped before the first chat');
  assert.deepEqual(toasts, ['Archived 0 of 3 chats.']);
});

test('archiveItem and chatRow read only what Facebook draws for them', () => {
  const { doc } = chats([{ id: 1, name: 'Ann' }]);
  assert.equal(archiveItem(doc), null, 'no menu open');
  assert.equal(chatRow(doc, '/messages/e2ee/t/1/'), null, 'select-mode rows have no menu');
});

test('select-all-chats anchors above the bar via bottom and sets lang/dir', async (t) => {
  const { setLanguage } = await import('../src/core/i18n.js');
  t.after(() => setLanguage('en'));
  setLanguage('ar');
  const { win, doc } = chats([{ id: 1, name: 'Ann', ticked: true }]);
  let shadow = null;
  const origAttach = win.HTMLElement.prototype.attachShadow;
  win.HTMLElement.prototype.attachShadow = function (init) {
    shadow = origAttach.call(this, init);
    return shadow;
  };
  const bar = doc.getElementById('inbox-bulk-actions-buttons');
  bar.getBoundingClientRect = () => ({ left: 10, top: 700, right: 310, bottom: 750, width: 300, height: 50 });
  win.happyDOM.setViewport({ width: 1200, height: 800 });
  const tool = createSelectAll({ doc, win, enabled: () => true });
  tool.sync();
  const [selectBtn, archiveBtn] = [...shadow.querySelectorAll('button')];
  assert.equal(selectBtn.style.top, 'auto');
  assert.equal(selectBtn.style.bottom, '108px');
  assert.equal(archiveBtn.style.bottom, '108px');
  assert.equal(selectBtn.getAttribute('lang'), 'ar');
  assert.equal(selectBtn.getAttribute('dir'), 'rtl');
});
