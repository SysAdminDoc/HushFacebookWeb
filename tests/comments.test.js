// Default comment order and Show every reply. Facebook's order menu is simulated the way it
// behaved live on 2026-10-11: a button titled with the current order opens a role=menu with
// three role=menuitem rows (title, then a description), and picking one refetches.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { fixtureLines, parseLine } from './helpers/fixtures.js';
import commentOrder, { createOrderDriver } from '../src/features/comments/comment-order.js';
import { createOrderTitles, ORDERS } from '../src/features/comments/orders.js';
import showAllReplies, { createReplyExpander, REPLY_BUTTON } from '../src/features/comments/show-all-replies.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(html, href = 'https://www.facebook.com/') {
  const win = testWindow(href);
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

const ENGLISH = [['Most relevant', "Show friends' comments and the most engaging comments first."], ['Newest', 'Show all comments with the newest comments first.'], ['All comments', 'Show all comments, including potential spam.']];
const GERMAN = [['Relevanteste', 'Kommentare von Freunden zuerst.'], ['Neueste', 'Neueste zuerst.'], ['Alle Kommentare', 'Auch möglichen Spam.']];

// A comment order button that opens Facebook's menu, and a log of what was picked.
function orderMenu(doc, button, rows, delay = 20) {
  const picked = [];
  button.addEventListener('click', () => {
    const open = doc.querySelector('[role="menu"]');
    if (open) {
      open.remove();
      return;
    }
    const menu = doc.createElement('div');
    menu.setAttribute('role', 'menu');
    rows.forEach(([title, description], index) => {
      const item = doc.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.innerHTML = `<span>${title}</span><span>${description}</span>`;
      item.addEventListener('click', () => {
        picked.push(index);
        menu.remove();
        button.textContent = title;
      });
      menu.append(item);
    });
    // Facebook opens the menu a moment later, in a layer of its own.
    setTimeout(() => doc.body.append(menu), delay);
  });
  return picked;
}

const intents = (rows) => ({
  selected_intent: { title: rows[0][0], intent_token: ORDERS[0].token },
  selectable_intents: rows.map(([title, description], i) => ({ title, description, intent_token: ORDERS[i].token })),
});

function driver(doc, { titles = createOrderTitles(), order = 'newest', page: pageKey = null, menuWait } = {}) {
  const done = [];
  const warnings = [];
  const details = [];
  const fallbacks = [];
  const drive = createOrderDriver({
    doc, titles, menuWait,
    wanted: () => ORDERS.find((o) => o.value === order) ?? null,
    pageKey: () => pageKey,
    log: { warn: (m, detail) => { warnings.push(m); details.push(detail); } },
    onDone: () => done.push(order),
    onFallback: (from, to) => fallbacks.push(`${from.value}>${to.value}`),
  });
  return { drive, done, warnings, details, fallbacks };
}

test('the titles come from a captured post page, and English stands in until then', async () => {
  const titles = createOrderTitles();
  assert.equal(titles.title(ORDERS[1]), 'Newest');
  titles.learn({ data: { a: [intents(GERMAN)] } });
  assert.equal(titles.title(ORDERS[0]), 'Relevanteste');
  assert.equal(titles.title(ORDERS[2]), 'Alle Kommentare');
  // The order list from a post page captured live on 2026-10-11.
  const captured = createOrderTitles();
  for (const line of await fixtureLines('comment-order-intents.jsonl')) captured.learn(parseLine(line));
  assert.equal(captured.size(), 3);
  assert.deepEqual(ORDERS.map((o) => captured.title(o)), ['Most relevant', 'Newest', 'All comments']);
});

// A group post's order list, live 2026-12-08: All comments there has a token of its own.
test("a group post's All comments is learned under its own token too", () => {
  const titles = createOrderTitles();
  titles.learn({ data: { a: [{
    selected_intent: { title: GERMAN[0][0], intent_token: ORDERS[0].token },
    selectable_intents: [
      { title: GERMAN[0][0], intent_token: 'RANKED_FILTERED_INTENT_V1' },
      { title: GERMAN[1][0], intent_token: 'REVERSE_CHRONOLOGICAL_UNFILTERED_INTENT_V1' },
      { title: GERMAN[2][0], intent_token: 'CHRONOLOGICAL_UNFILTERED_INTENT_V1' },
    ],
  }] } });
  assert.deepEqual(ORDERS.map((o) => titles.title(o)), ['Relevanteste', 'Neueste', 'Alle Kommentare']);
});

test('a post opened over the feed gets the order picked once, and a later change by hand sticks', async () => {
  const win = page('<div role="dialog"><div role="button">Most relevant</div></div>');
  const doc = win.document;
  const button = doc.querySelector('[role="button"]');
  const picked = orderMenu(doc, button, ENGLISH);
  const { drive, done } = driver(doc);
  assert.equal(await drive.scan(), true);
  assert.deepEqual(picked, [1], 'Newest');
  assert.equal(button.textContent, 'Newest');
  assert.deepEqual(done, ['newest']);
  // Picked back by hand: the same dialog isn't touched again.
  button.textContent = 'Most relevant';
  assert.equal(await drive.scan(), null);
  assert.deepEqual(picked, [1]);
});

test('the page language comes from the data, and the place in the menu when the titles are unknown', async () => {
  const win = page('<div role="dialog"><div role="button">Relevanteste</div></div><div role="dialog" class="b"><div role="button">Most relevant</div></div>');
  const doc = win.document;
  const [german, other] = doc.querySelectorAll('[role="button"]');
  const titles = createOrderTitles();
  titles.learn(intents(GERMAN));
  const pickedGerman = orderMenu(doc, german, GERMAN);
  assert.equal(await driver(doc, { titles, order: 'all' }).drive.scan(), true);
  assert.deepEqual(pickedGerman, [2], 'Alle Kommentare');
  // English button, menu rows the script can't read: the third row is All comments.
  const pickedOther = orderMenu(doc, other, [['?', ''], ['??', ''], ['???', '']]);
  assert.equal(await driver(doc, { order: 'all' }).drive.scan(), true);
  assert.deepEqual(pickedOther, [2]);
});

test("the feed's own comments are left alone, and a post's own page is done once", async () => {
  const win = page('<div role="feed"><div role="button">Most relevant</div></div>');
  const doc = win.document;
  const button = doc.querySelector('[role="button"]');
  const picked = orderMenu(doc, button, ENGLISH);
  assert.equal(await driver(doc).drive.scan(), null, 'not on the feed');
  const onPost = driver(doc, { page: 'https://www.facebook.com/Page/posts/pfbid0abc' });
  assert.equal(await onPost.drive.scan(), true);
  button.textContent = 'Most relevant';
  assert.equal(await onPost.drive.scan(), null);
  assert.deepEqual(picked, [1]);
  assert.equal(await driver(doc, { order: 'relevant', page: 'x' }).drive.scan(), null, "Facebook's own order needs nothing");
});

// The scan runs every 300 ms while Home scrolls, and Home has hundreds of buttons.
test("on the feed, a scan reads only the buttons in a post opened over it, and none with no post open", async () => {
  const win = page(`<div role="feed">${'<div role="button">Like</div>'.repeat(40)}</div>`);
  const doc = win.document;
  let read = 0;
  for (const button of doc.querySelectorAll('[role="button"]')) {
    Object.defineProperty(button, 'textContent', { get: () => { read++; return 'Like'; } });
  }
  assert.equal(await driver(doc).drive.scan(), null);
  assert.equal(read, 0, 'no post open, so nothing on the page is in reach');
  doc.body.insertAdjacentHTML('beforeend', '<div role="dialog"><div role="button">Most relevant</div></div>');
  const picked = orderMenu(doc, doc.querySelector('[role="dialog"] [role="button"]'), ENGLISH);
  assert.equal(await driver(doc).drive.scan(), true);
  assert.deepEqual(picked, [1]);
  assert.equal(read, 0, "the feed's buttons behind the post are out of reach too");
  // A post's own page still reads them all, since its comments are on the page itself.
  doc.querySelector('[role="dialog"]').remove();
  assert.equal(await driver(doc, { page: 'https://www.facebook.com/Page/posts/pfbid0abc' }).drive.scan(), null);
  assert.equal(read, 40);
});

test("a post opened from its link over Home is done in its dialog, and the feed's copy behind it is left alone", async () => {
  const win = page('<div role="feed"><div role="button">Most relevant</div></div><div role="dialog"><div role="button">Most relevant</div></div>');
  const doc = win.document;
  const [behind, shown] = doc.querySelectorAll('[role="button"]');
  let behindClicks = 0;
  behind.addEventListener('click', () => behindClicks++);
  const picked = orderMenu(doc, shown, ENGLISH);
  const onPost = driver(doc, { page: 'https://www.facebook.com/Page/posts/pfbid0abc', menuWait: 150 });
  assert.equal(await onPost.drive.scan(), true);
  assert.deepEqual(picked, [1]);
  // The dialog now reads Newest, and the copy behind it still isn't touched.
  assert.equal(await onPost.drive.scan(), null);
  assert.equal(behindClicks, 0);
  assert.deepEqual(onPost.warnings, []);
});

test("a menu that doesn't open is noted, and one without the order is closed again", async () => {
  const quietPage = page('<div role="dialog"><div role="button">Most relevant</div></div>');
  const quietButton = quietPage.document.querySelector('[role="button"]');
  let clicks = 0;
  quietButton.addEventListener('click', () => clicks++);
  const quiet = driver(quietPage.document, { menuWait: 150 });
  assert.equal(await quiet.drive.scan(), false);
  assert.equal(clicks, 1, "nothing to close when the menu didn't open");
  assert.equal(quiet.done.length, 0);
  assert.match(quiet.warnings[0], /Newest/);
  // Facebook's own title, in the page's language, stays out of the message Copy report keeps.
  const germanPage = page('<div role="dialog"><div role="button">Relevanteste</div></div>');
  const germanTitles = createOrderTitles();
  germanTitles.learn(intents(GERMAN));
  const german = driver(germanPage.document, { titles: germanTitles, menuWait: 150 });
  assert.equal(await german.drive.scan(), false);
  assert.equal(german.warnings[0], `Couldn't find "Newest" in Facebook's comment order menu`);
  assert.equal(german.details[0], GERMAN[1][0]);

  const shortPage = page('<div role="dialog"><div role="button">Most relevant</div></div>');
  const doc = shortPage.document;
  const button = doc.querySelector('[role="button"]');
  let opened = 0;
  button.addEventListener('click', () => opened++);
  const picked = orderMenu(doc, button, [['Most relevant', ''], ['All comments', '']]);
  const short = driver(doc, { order: 'newest', menuWait: 150 });
  assert.equal(await short.drive.scan(), false);
  assert.deepEqual(picked, []);
  assert.equal(opened, 2, 'opened, then clicked again to close');
  assert.ok(!doc.querySelector('[role="menu"]'), 'the menu was closed again');
  assert.match(short.warnings[0], /Newest/);
  assert.deepEqual(short.fallbacks, [], 'Newest has nothing to fall back to');
});

// Since about 2026-11-21 some posts offer only Most relevant and Newest. Newest is the other
// order that shows every comment, so a section that can't have All comments gets that.
test('All comments missing from the menu falls back to Newest, in any language, and says so', async () => {
  const win = page('<div role="dialog"><div role="button">Most relevant</div></div><div role="dialog" class="b"><div role="button">Relevanteste</div></div>');
  const doc = win.document;
  const [english, german] = doc.querySelectorAll('[role="button"]');
  const picked = orderMenu(doc, english, [ENGLISH[0], ENGLISH[1]]);
  const short = driver(doc, { order: 'all', menuWait: 300 });
  assert.equal(await short.drive.scan(), true);
  assert.deepEqual(picked, [1], 'Newest');
  assert.equal(english.textContent, 'Newest');
  assert.deepEqual(short.done, ['all']);
  assert.deepEqual(short.fallbacks, ['all>newest']);
  assert.deepEqual(short.warnings, []);
  // German titles learned from the page's data.
  const titles = createOrderTitles();
  titles.learn(intents(GERMAN));
  const pickedGerman = orderMenu(doc, german, [GERMAN[0], GERMAN[1]]);
  const inGerman = driver(doc, { titles, order: 'all', menuWait: 300 });
  english.closest('[role="dialog"]').remove();
  assert.equal(await inGerman.drive.scan(), true);
  assert.deepEqual(pickedGerman, [1]);
  assert.deepEqual(inGerman.fallbacks, ['all>newest']);
  // Two unknown rows aren't guessed at: the menu is closed again and the miss noted.
  const unknown = page('<div role="dialog"><div role="button">Most relevant</div></div>');
  const pickedUnknown = orderMenu(unknown.document, unknown.document.querySelector('[role="button"]'), [['?', ''], ['??', '']]);
  const guess = driver(unknown.document, { order: 'all', menuWait: 300 });
  assert.equal(await guess.drive.scan(), false);
  assert.deepEqual(pickedUnknown, []);
  assert.deepEqual(guess.fallbacks, []);
  assert.match(guess.warnings[0], /All comments/);
});

test('the Newest fallback toast shows once, and is remembered across page loads', async () => {
  const kept = new Map();
  const storage = { get: (key, fallback) => (kept.has(key) ? kept.get(key) : fallback), set: (key, value) => kept.set(key, value) };
  for (const round of [1, 2]) {
    const win = page('<div role="dialog"><div role="button">Most relevant</div></div>');
    const doc = win.document;
    const picked = orderMenu(doc, doc.querySelector('[role="button"]'), [ENGLISH[0], ENGLISH[1]]);
    const toasts = [];
    let on = true;
    commentOrder.setup({ doc, win, storage, toast: (message) => toasts.push(message), enabled: () => on, option: () => 'all' });
    doc.body.append(doc.createElement('div'));
    await new Promise((resolve) => setTimeout(resolve, 450));
    on = false;
    assert.deepEqual(picked, [1], `round ${round}: Newest`);
    if (round === 1) {
      assert.equal(toasts.length, 1);
      assert.match(toasts[0], /All comments/);
      assert.match(toasts[0], /Newest/);
    } else {
      assert.deepEqual(toasts, [], 'already told');
    }
  }
});

test("another menu already open is never mistaken for the order menu", async () => {
  const win = page(`<div role="menu"><div role="menuitem">Edit</div><div role="menuitem">Hide</div><div role="menuitem">Report</div></div>
    <div role="dialog"><div role="button">Most relevant</div></div>`);
  const doc = win.document;
  const rows = [...doc.querySelectorAll('[role="menuitem"]')];
  let wrong = 0;
  for (const row of rows) row.addEventListener('click', () => wrong++);
  const quiet = driver(doc, { order: 'all', menuWait: 150 });
  assert.equal(await quiet.drive.scan(), false);
  assert.equal(wrong, 0);
  assert.equal(quiet.warnings.length, 1);
});

test("while a post's dialog is still drawing, the copy behind it is left alone", async () => {
  // Only the dialog's Close button is there yet; the order button behind belongs to the feed.
  const win = page('<div role="feed"><div role="button">Most relevant</div></div><div role="dialog"><div role="button" aria-label="Close"></div></div>');
  const doc = win.document;
  const behind = doc.querySelector('[role="feed"] [role="button"]');
  let clicks = 0;
  behind.addEventListener('click', () => clicks++);
  assert.equal(await driver(doc, { page: 'https://www.facebook.com/Page/posts/pfbid0abc' }).drive.scan(), null);
  assert.equal(clicks, 0);
});

test('a dialog Facebook reuses for the next post gets that post put in order too', async () => {
  const win = page('<div role="dialog"><div role="button">Most relevant</div></div>', 'https://www.facebook.com/photo/?fbid=1');
  const doc = win.document;
  const button = doc.querySelector('[role="button"]');
  const picked = orderMenu(doc, button, ENGLISH);
  const { drive } = driver(doc);
  assert.equal(await drive.scan(), true);
  button.textContent = 'Most relevant';
  assert.equal(await drive.scan(), null, 'same post, left as it is');
  win.history.pushState({}, '', '/photo/?fbid=2');
  assert.equal(await drive.scan(), true, 'next photo in the same dialog');
  assert.deepEqual(picked, [1, 1]);
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a menu still on its way when something changes gets no click, and a later try picks the order', async () => {
  const changes = [
    ['switched off or paused', ({ state }) => { state.on = false; }, ({ state }) => { state.on = true; }, [1]],
    ['another order', ({ state }) => { state.order = 'all'; }, () => {}, [2]],
    ['a settings change', ({ drive }) => drive.cancel(), () => {}, [1]],
    ['the next photo in the same dialog', ({ win }) => win.history.pushState({}, '', '/photo/?fbid=2'), () => {}, [1]],
    ['the button moved to another dialog', ({ doc, button }) => doc.querySelector('.other').append(button), () => {}, [1]],
  ];
  for (const [name, change, undo, after] of changes) {
    const win = page('<div role="dialog"><div role="button">Most relevant</div></div><div role="dialog" class="other"></div>', 'https://www.facebook.com/photo/?fbid=1');
    const doc = win.document;
    const button = doc.querySelector('[role="button"]');
    const picked = orderMenu(doc, button, ENGLISH, 150);
    const state = { on: true, order: 'newest' };
    const done = [];
    const drive = createOrderDriver({
      doc, titles: createOrderTitles(), menuWait: 600,
      wanted: () => (state.on ? ORDERS.find((o) => o.value === state.order) : null),
      pageKey: () => null,
      onDone: () => done.push(state.order),
    });
    const scanning = drive.scan();
    await wait(30);
    change({ state, drive, win, doc, button });
    await wait(200);
    assert.equal(await scanning, null, name);
    assert.deepEqual(picked, [], `${name}: nothing picked`);
    assert.ok(doc.querySelector('[role="menu"]'), `${name}: the menu it opened is left as it is`);
    assert.deepEqual(done, []);
    // Closed by hand. Once it's wanted again the order is picked after all.
    doc.querySelector('[role="menu"]').remove();
    undo({ state });
    assert.equal(await drive.scan(), true, `${name}: tried again`);
    assert.deepEqual(picked, after, name);
    assert.equal(button.textContent, ENGLISH[after[0]][0]);
  }
});

test('a section whose menu never opens is tried twice, then left alone', async () => {
  const win = page('<div role="dialog"><div role="button">Most relevant</div></div>');
  const button = win.document.querySelector('[role="button"]');
  let clicks = 0;
  button.addEventListener('click', () => clicks++);
  const quiet = driver(win.document, { menuWait: 100 });
  assert.equal(await quiet.drive.scan(), false);
  assert.equal(await quiet.drive.scan(), false);
  assert.equal(await quiet.drive.scan(), null);
  assert.equal(clicks, 2);
  assert.equal(quiet.warnings.length, 2);
});

test('switching it off and on, or pausing, while the menu is on its way stops that try', async () => {
  const win = page('<div role="dialog"><div role="button">Most relevant</div></div>');
  const doc = win.document;
  const button = doc.querySelector('[role="button"]');
  const picked = orderMenu(doc, button, ENGLISH, 450);
  const listeners = [];
  let on = true;
  commentOrder.setup({
    doc, win,
    settings: { subscribe: (listener) => listeners.push(listener) },
    enabled: () => on,
    option: () => 'newest',
  });
  // A change on the page starts a scan a moment later, and that opens the menu.
  doc.body.append(doc.createElement('div'));
  await wait(350);
  for (const listener of listeners) listener({ keys: ['paused'] });
  for (const listener of listeners) listener({ keys: ['paused'] });
  await wait(500);
  assert.deepEqual(picked, []);
  assert.ok(doc.querySelector('[role="menu"]'));
  // Other settings don't stop it.
  doc.querySelector('[role="menu"]').remove();
  await wait(350);
  for (const listener of listeners) listener({ keys: ['hideSponsored'] });
  await wait(600);
  assert.deepEqual(picked, [1]);
  on = false;
});

test('every folded reply is opened, new ones too, and the rounds rest after five with nothing', async () => {
  const win = page(`<div role="dialog">
    <div role="button">View all 3 replies</div><div role="button">View 1 reply</div><div role="button">Reply</div>
    <div role="button">Like</div><div role="button">12 Replies</div><div role="button">View more replies</div></div>
    <div role="feed"><div role="button">View 2 replies</div></div>`);
  const doc = win.document;
  const clicked = [];
  // Facebook swaps a reply button for the replies once they load.
  for (const button of doc.querySelectorAll('[role="button"]')) {
    button.addEventListener('click', () => {
      clicked.push(button.textContent);
      if (button.textContent === 'View all 3 replies') {
        const more = doc.createElement('div');
        more.setAttribute('role', 'button');
        more.textContent = 'View 2 more replies';
        more.addEventListener('click', () => {
          clicked.push(more.textContent);
          more.remove();
        });
        button.after(more);
      }
      if (REPLY_BUTTON.test(button.textContent)) button.remove();
    });
  }
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5 });
  expander.wake();
  // About eight rounds of 5 ms, but Windows can stretch each timer to its 15.6 ms tick, so the
  // wait is for the rounds to rest rather than a fixed time.
  for (const end = Date.now() + 3000; expander.state().running && Date.now() < end;) await wait(10);
  assert.deepEqual(clicked.sort(), ['12 Replies', 'View 1 reply', 'View 2 more replies', 'View all 3 replies', 'View more replies']);
  assert.equal(expander.state().running, false, 'resting');
  assert.equal(expander.state().idle, 5);
  assert.equal(expander.state().total, 5);
  expander.wake();
  assert.equal(expander.state().running, true, 'woken by a change on the page');
  expander.stop();
  assert.ok(!REPLY_BUTTON.test('Reply') && !REPLY_BUTTON.test('Replying to Pat'), 'the Reply link is no reply thread');
});

test("replies on a post's own page are opened too, never on the feed, and it stops at its limit", async () => {
  const win = page('<div role="main"><div role="button">View 4 replies</div><div role="button">View 5 replies</div></div>');
  const doc = win.document;
  let clicks = 0;
  for (const button of doc.querySelectorAll('[role="button"]')) button.addEventListener('click', () => clicks++);
  const feed = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5 });
  feed.wake();
  await wait(60);
  assert.equal(clicks, 0);
  const post = createReplyExpander({ doc, win: globalThis, inPage: () => true, enabled: () => true, delay: 5, maxClicks: 1 });
  post.wake();
  await wait(60);
  assert.equal(clicks, 1);
});

test("with a post open over Home, the feed's copy behind it keeps its replies folded", async () => {
  const win = page(`<div role="feed"><div role="button">View 3 replies</div></div>
    <div role="dialog"><div role="article" aria-label="Comment by Pat Example"><div role="button">View 2 replies</div></div></div>`);
  const doc = win.document;
  const clicked = [];
  for (const button of doc.querySelectorAll('[role="button"]')) button.addEventListener('click', () => clicked.push(button.textContent));
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => true, enabled: () => true, delay: 5 });
  expander.wake();
  await wait(60);
  assert.deepEqual(clicked, ['View 2 replies']);
  expander.stop();
});

// A reply button as drawn live on 2026-10-11: the arrow's svg in one span, the words in another,
// outside the comment it belongs to. Here in Spanish and French.
const arrowButton = (words) => `<div role="button" tabindex="0"><span><svg viewBox="0 0 16 16"><path d="M6.94 10.354a1.5 1.5 0 0 0 2.12 0l3.5-3.5"></path></svg></span><span>${words}</span></div>`;

test('reply buttons in any language are found by the reply arrow, and only outside a comment', async () => {
  const win = page(`<div role="dialog">
    <div role="article" aria-label="Comentario de Pat Example">${arrowButton('Responder')}<div role="button">Me gusta</div></div>
    <div>${arrowButton('Ver 1 respuesta')}</div>
    <div role="article" aria-label="Commentaire de Pat Example"></div>
    <div>${arrowButton('Afficher les 12 réponses')}</div>
    <div><div role="button">Ver más comentarios</div></div></div>`);
  const doc = win.document;
  const clicked = [];
  for (const button of doc.querySelectorAll('[role="button"]')) button.addEventListener('click', () => clicked.push(button.textContent));
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5 });
  expander.wake();
  await wait(60);
  assert.deepEqual(clicked.sort(), ['Afficher les 12 réponses', 'Ver 1 respuesta']);
  expander.stop();
});

// Under a reply, Facebook draws the next reply button with no arrow (live in Italian on
// 2026-12-12): the words in a span, nothing else, outside the comments.
const bareButton = (words) => `<div role="button" tabindex="0"><span><span dir="auto">${words}</span></span></div>`;

test("replies to replies open in any language: a button that words its count like the page's arrow buttons", async () => {
  const win = page(`<div role="dialog">
    <div role="article" aria-label="Commento di Pat Example"></div>
    <div class="thread-a">${arrowButton('Visualizza 3 risposte')}</div>
    <div role="article" aria-label="Commento di Sam Example"></div>
    <div class="thread-b">${arrowButton('Visualizza 1 risposta')}</div>
    <div>${bareButton('Visualizza altri commenti')}</div>
    <div role="article" aria-label="Risposta di Lee Example">${bareButton('Visualizza 9 risposte')}</div></div>`);
  const doc = win.document;
  const clicked = [];
  const listen = (button) => button.addEventListener('click', () => clicked.push(button.textContent));
  // Opening a thread swaps its arrow button for the replies, and under them a bare button for theirs.
  const opens = { 'Visualizza 3 risposte': 'Visualizza 2 risposte', 'Visualizza 1 risposta': 'Visualizza 1 risposta' };
  for (const button of doc.querySelectorAll('[role="button"]')) {
    listen(button);
    const next = opens[button.textContent];
    if (next) {
      button.addEventListener('click', () => {
        const holder = button.parentElement;
        holder.innerHTML = `<div role="article" aria-label="Risposta di Kim Example"></div>${bareButton(next)}`;
        listen(holder.querySelector('[role="button"]'));
      });
    }
  }
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5, idleLimit: 20 });
  expander.wake();
  await wait(200);
  expander.stop();
  assert.deepEqual(clicked.sort(), ['Visualizza 1 risposta', 'Visualizza 1 risposta', 'Visualizza 2 risposte', 'Visualizza 3 risposte'],
    'each thread and the one under it once, never the comments button or a button inside a comment');
  assert.equal(doc.querySelectorAll('.thread-a [role="button"], .thread-b [role="button"]').length, 2, 'both bare buttons were drawn');
});

test('wording learned on one post still opens replies to replies on the next', async () => {
  const win = page(`<div role="dialog"><div>${arrowButton('Visualizza 4 risposte')}</div></div>`);
  const doc = win.document;
  const clicked = [];
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5, idleLimit: 20 });
  doc.querySelector('[role="button"]').addEventListener('click', () => clicked.push('first post'));
  expander.wake();
  await wait(60);
  // Facebook reuses the dialog for the next post, whose first threads are already open.
  doc.querySelector('[role="dialog"]').innerHTML = `<div role="article" aria-label="Risposta di Kim Example"></div><div>${bareButton('Visualizza 12 risposte')}</div>`;
  doc.querySelector('[role="button"]').addEventListener('click', () => clicked.push('next post'));
  expander.wake();
  await wait(100);
  expander.stop();
  assert.deepEqual(clicked, ['first post', 'next post']);
});

// Facebook's fold for comments it ranks low, drawn live 2026-12-08: a button outside any comment
// with a crossed-out eye in front of its words.
const foldButton = (words) => `<div role="button" tabindex="0"><span><svg viewBox="0 0 16 16"><path d="M2.28 1.22a.75.75 0 0 0-1.06 1.06l12.5 12.5"></path></svg></span><span>${words}</span></div>`;

test("the hidden comments fold is opened once, in any language, and never inside a comment or on the feed", async () => {
  const win = page(`<div role="feed"><div role="button">View hidden comments</div></div>
    <div role="dialog">
      <div role="button">View hidden comments</div>
      <div>${foldButton('Ver comentarios ocultos')}</div>
      <div role="article" aria-label="Comentario de Pat Example">${foldButton('Ocultar')}</div>
      <div role="button">View 2 hidden replies</div>
      <div role="button">Hide</div></div>`);
  const doc = win.document;
  const clicked = [];
  // Each click loads the comments, and the fold stays where it was.
  for (const button of doc.querySelectorAll('[role="button"]')) button.addEventListener('click', () => clicked.push(button.textContent));
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5, idleLimit: 20 });
  expander.wake();
  await wait(200);
  expander.stop();
  assert.deepEqual(clicked.sort(), ['Ver comentarios ocultos', 'View 2 hidden replies', 'View hidden comments'], 'each one once, the feed and the comment left alone');
});

test('a reply button with no count, in any language, is tried again like View more replies', async () => {
  const win = page(`<div role="dialog"><div>${arrowButton('Ver más respuestas')}</div></div>`);
  const doc = win.document;
  let clicks = 0;
  doc.querySelector('[role="button"]').addEventListener('click', () => clicks++);
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5, idleLimit: 20 });
  expander.wake();
  await wait(150);
  expander.stop();
  assert.ok(clicks >= 2 && clicks <= 5, `${clicks} clicks`);
});

// Persian, Arabic and Bengali write the count in their own digits. A counted button opens its
// thread in one click, and a second would fold it back up.
test('a reply count in any digits is a count, so the button is clicked once', async () => {
  const digits = (zero, n) => String(n).replace(/\d/g, (d) => String.fromCodePoint(zero + Number(d)));
  for (const words of [`${digits(0x6f0, 12)} پاسخ`, `عرض ${digits(0x660, 12)} ردًا`, `${digits(0x9e6, 12)}টি উত্তর দেখুন`]) {
    const win = page(`<div role="dialog"><div>${arrowButton(words)}</div></div>`);
    const doc = win.document;
    let clicks = 0;
    doc.querySelector('[role="button"]').addEventListener('click', () => clicks++);
    const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5, idleLimit: 20 });
    expander.wake();
    await wait(150);
    expander.stop();
    assert.equal(clicks, 1, words);
  }
});

test('a button Facebook reuses for the next page of replies is clicked again, a few times at most', async () => {
  const win = page('<div role="dialog"><div role="button">View 9 replies</div></div>');
  const doc = win.document;
  const button = doc.querySelector('[role="button"]');
  let clicks = 0;
  // Each click loads some replies and the same button offers the rest, the way a long thread pages.
  button.addEventListener('click', () => {
    clicks++;
    button.textContent = `View ${20 - clicks} more replies`;
  });
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5 });
  expander.wake();
  await wait(150);
  assert.equal(clicks, 5, 'five pages, then the button is left alone');
  expander.stop();
  // "View more replies" can keep its words while the next page loads: it's tried again a few
  // rounds later, never in the very next round, and five times at most.
  const still = page('<div role="dialog"><div role="button">View more replies</div></div>');
  const times = [];
  still.document.querySelector('[role="button"]').addEventListener('click', () => times.push(again.state().rounds));
  const again = createReplyExpander({ doc: still.document, win: globalThis, inPage: () => false, enabled: () => true, delay: 5 });
  again.wake();
  await wait(300);
  assert.equal(times.length, 5);
  assert.ok(times.every((round, i) => i === 0 || round - times[i - 1] >= 3), String(times));
  again.stop();
  // A counted button that keeps its words may be a toggle, so it's never clicked twice.
  const toggle = page('<div role="dialog"><div role="button">12 Replies</div></div>');
  let toggles = 0;
  toggle.document.querySelector('[role="button"]').addEventListener('click', () => toggles++);
  const once = createReplyExpander({ doc: toggle.document, win: globalThis, inPage: () => false, enabled: () => true, delay: 5 });
  once.wake();
  await wait(120);
  assert.equal(toggles, 1);
  once.stop();
});

test('each post gets its own click budget, so later posts still open after a long visit', async () => {
  const win = page('<div role="dialog" id="a"><div role="button">View 1 reply</div><div role="button">View 2 replies</div><div role="button">View 3 replies</div></div>');
  const doc = win.document;
  let clicks = 0;
  const count = (root) => root.querySelectorAll('[role="button"]').forEach((b) => b.addEventListener('click', () => clicks++));
  count(doc);
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => false, enabled: () => true, delay: 5, maxClicks: 2 });
  expander.wake();
  await wait(80);
  assert.equal(clicks, 2, 'this post hit its budget');
  doc.getElementById('a').remove();
  doc.body.insertAdjacentHTML('beforeend', '<div role="dialog"><div role="button">View 4 replies</div><div role="button">View 5 replies</div></div>');
  count(doc.querySelector('[role="dialog"]'));
  expander.wake();
  await wait(80);
  assert.equal(clicks, 4, 'the next post has a budget of its own');
  expander.stop();
});

test('a dialog Facebook reuses for the next photo gives it a budget of its own, and going back keeps the first one\'s', async () => {
  const win = page('<div role="feed"><div role="button">View 3 replies</div></div><div role="dialog"></div>', 'https://www.facebook.com/photo/?fbid=1');
  const doc = win.document;
  const dialog = doc.querySelector('[role="dialog"]');
  const clicked = [];
  const listen = (button) => button.addEventListener('click', () => clicked.push(`${new URL(doc.location.href).searchParams.get('fbid')}:${button.textContent}`));
  const add = (text) => {
    const button = doc.createElement('div');
    button.setAttribute('role', 'button');
    button.textContent = text;
    listen(button);
    dialog.append(button);
    return button;
  };
  listen(doc.querySelector('[role="feed"] [role="button"]'));
  add('View 1 reply');
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => true, enabled: () => true, delay: 5, maxClicks: 2 });
  expander.wake();
  await wait(80);
  // The next photo in the same dialog, keeping a button and even its words.
  win.history.pushState({}, '', '/photo/?fbid=2');
  const two = add('View 4 replies');
  const three = add('View 6 replies');
  expander.wake();
  await wait(80);
  // Back to the first photo: it already clicked its own button and has one click left.
  win.history.pushState({}, '', '/photo/?fbid=1');
  two.textContent = 'View 2 replies';
  three.remove();
  add('View 7 replies');
  expander.wake();
  await wait(80);
  expander.stop();
  assert.deepEqual(clicked, ['1:View 1 reply', '2:View 1 reply', '2:View 4 replies', '1:View 2 replies'], 'the feed behind the photo stays folded too');
});

test("while a post's dialog is still drawing, the replies behind it stay folded", async () => {
  const win = page('<div role="feed"><div role="button">View 3 replies</div></div><div role="dialog"><div role="button" aria-label="Close"></div></div>');
  const doc = win.document;
  let clicks = 0;
  doc.querySelector('[role="feed"] [role="button"]').addEventListener('click', () => clicks++);
  const expander = createReplyExpander({ doc, win: globalThis, inPage: () => true, enabled: () => true, delay: 5 });
  expander.wake();
  await wait(60);
  assert.equal(clicks, 0);
  expander.stop();
});

test('both switches start off and sit under Comments', () => {
  for (const feature of [commentOrder, showAllReplies]) {
    assert.equal(feature.section, 'comments');
    assert.equal(feature.default, false);
    assert.ok(!feature.needsPage, 'they work in content mode too');
  }
  assert.deepEqual(commentOrder.options[0].choices.map((c) => c.value), ['newest', 'all']);
});
