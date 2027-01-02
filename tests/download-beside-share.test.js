// Download beside Share (#21), on the row under a post as drawn live 2026-11-30: Like (with React),
// Comment, Share, then the reactions summary, each button holding Facebook's own marker.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import downloadBesideShare, { HOST, createShareDownloads, crowded, rowClaimed, shareSpot, shareWorded, stacked } from '../src/features/downloads/download-beside-share.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const ROW = '<div class="row">'
  + '<div class="likes"><div aria-label="React with Like to Pat\'s post" role="button" tabindex="0"><div><div><span><i data-visualcompletion="css-img"></i></span><div data-ad-rendering-role="like_button"></div></div></div></div>'
  + '<div aria-label="React to Pat\'s post" role="button" tabindex="0"><svg viewBox="0 0 16 16"><path d="M4 6"></path></svg></div></div>'
  + '<div class="comment"><div aria-label="Comment on Pat\'s post" role="button" tabindex="0"><div><div><i data-visualcompletion="css-img"></i><div data-ad-rendering-role="comment_button"></div></div></div></div></div>'
  + '<div class="share"><div aria-label="Share Pat\'s post" role="button" tabindex="0"><div><div><i data-visualcompletion="css-img"></i><div data-ad-rendering-role="share_button"></div></div></div></div></div>'
  + '<div class="who"><span aria-label="See who reacted to this" role="toolbar"><span><div aria-label="Like" role="button" tabindex="0"><img class="reaction" height="18" width="18" role="presentation"></div></span></span></div>'
  + '</div>';
const PHOTO = '<a href="/photo/?fbid=1"><img class="photo"></a>';
const post = (place, media = PHOTO) => `<div aria-posinset="${place}" class="post${place}"><h4><a href="/pat">Pat</a></h4>${media}${ROW}</div>`;

function page(html) {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

// The button's shadow root is closed. Kept open here so a test can reach the button.
function openShadows(win) {
  const attach = win.HTMLElement.prototype.attachShadow;
  win.HTMLElement.prototype.attachShadow = function (init) {
    return attach.call(this, { ...init, mode: 'open' });
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hosts = (doc) => [...doc.querySelectorAll(HOST)];
// React's key on a node, as its event handles leave it.
const claim = (node, kind = '__reactHandles$') => Object.defineProperty(node, `${kind}x1y2`, { value: new Set(), enumerable: false });

function setup(win, { on = () => true, find = (media) => (media.classList.contains('photo') ? { what: media.className } : null), run = async () => {}, missing, settleMs = 60000 } = {}) {
  return createShareDownloads({ doc: win.document, win, enabled: on, find, run, missing, settleMs });
}

test("the button goes right after Share, and only once React has the row Facebook's server drew", async () => {
  const win = page(post(1));
  const doc = win.document;
  const rows = setup(win);
  rows.scan();
  assert.equal(hosts(doc).length, 0, 'drawn before the script looked: it waits');
  assert.equal(rows.state().waiting, 1);

  // A reaction picture's listeners key before Share would mean React is still walking the row.
  const before = doc.createElement('img');
  doc.querySelector('.likes').append(before);
  claim(before, '__reactListeners$');
  rows.scan();
  assert.equal(hosts(doc).length, 0, "a picture before Share isn't enough");

  claim(doc.querySelector('img.reaction'), '__reactListeners$');
  rows.scan();
  const [host] = hosts(doc);
  assert.ok(host, 'the reaction picture after Share is');
  assert.ok(host.previousElementSibling === doc.querySelector('.share'), 'after Share');
  assert.ok(host.nextElementSibling === doc.querySelector('.who'), 'before the reactions summary');
  assert.equal(rows.state().waiting, 0);
  assert.equal(rows.state().added, 1);

  // A post drawn after the page loaded is React's from the start.
  await wait(30);
  assert.equal(doc.readyState, 'complete');
  const box = doc.createElement('div');
  box.innerHTML = post(2);
  doc.body.append(box.firstElementChild);
  rows.scan();
  assert.ok(doc.querySelector('.post2 .share').nextElementSibling.matches(HOST), 'at once');
  rows.stop();
});

test("React's handle keys on Like, Comment or Share count, and so does the wait after the page loads", async () => {
  const win = page(post(1));
  const doc = win.document;
  const rows = setup(win);
  rows.scan();
  claim(doc.querySelector('.comment [role="button"]'));
  rows.scan();
  assert.equal(hosts(doc).length, 1);
  rows.stop();

  // Content mode sees no keys at all: the row gets its button once the page has settled.
  const other = page(post(1));
  const late = setup(other, { settleMs: 50 });
  late.scan();
  assert.equal(hosts(other.document).length, 0);
  late.apply();
  await wait(150);
  assert.equal(hosts(other.document).length, 1);
  late.stop();
});

test('one button per row, however often it looks, and wherever React moves things', () => {
  const win = page(`${post(1)}<div class="stray"></div>`);
  const doc = win.document;
  // Left by an earlier run of the script.
  const old = doc.createElement('div');
  old.setAttribute('data-hushfacebook-web', 'download-row');
  doc.querySelector('.stray').append(old);
  const rows = setup(win, { settleMs: 0 });
  rows.scan();
  claim(doc.querySelector('.row'));
  for (let i = 0; i < 3; i++) rows.scan();
  assert.equal(hosts(doc).length, 1, 'the stray one went');
  const [host] = hosts(doc);
  assert.ok(host.previousElementSibling === doc.querySelector('.share'));

  // React adds the reactions summary back after the button, and moves the button to the end.
  doc.querySelector('.row').append(host);
  rows.scan();
  assert.ok(host.previousElementSibling === doc.querySelector('.share'), 'back after Share');
  assert.equal(hosts(doc).length, 1);
  assert.ok(hosts(doc)[0] === host, 'the same box');
  rows.stop();
});

test('Facebook drawing the row again gets the new row its own button, through the page watch', async () => {
  const win = page(post(1));
  const doc = win.document;
  const rows = setup(win);
  rows.scan();
  claim(doc.querySelector('.row'));
  rows.apply();
  await wait(50);
  assert.equal(hosts(doc).length, 1);
  const copy = doc.createElement('div');
  copy.innerHTML = ROW;
  doc.querySelector('.row').replaceWith(copy.firstElementChild);
  await wait(400);
  const all = hosts(doc);
  assert.equal(all.length, 1);
  assert.ok(all[0].previousElementSibling === doc.querySelector('.share'), 'in the new row');
  rows.stop();
});

test('no button for a post with nothing a switch that is on would save', () => {
  const win = page(post(1, '<img class="avatar">') + post(2, '') + post(3));
  const doc = win.document;
  let photos = true;
  const rows = setup(win, { settleMs: 0, find: (media) => (photos && media.classList.contains('photo') ? {} : null) });
  rows.scan();
  for (const row of doc.querySelectorAll('.row')) claim(row);
  rows.scan();
  assert.deepEqual(hosts(doc).map((host) => host.closest('[aria-posinset]').getAttribute('aria-posinset')), ['3']);
  photos = false;
  rows.scan();
  assert.equal(hosts(doc).length, 0, 'Download photos off takes it away');
  rows.stop();
});

test('switched off, every button goes, and on again they come back', async () => {
  const win = page(post(1) + post(2));
  const doc = win.document;
  let on = true;
  const rows = setup(win, { on: () => on });
  rows.scan();
  for (const row of doc.querySelectorAll('.row')) claim(row);
  rows.apply();
  await wait(50);
  assert.equal(hosts(doc).length, 2);
  on = false;
  rows.apply();
  assert.equal(hosts(doc).length, 0);
  assert.equal(rows.state().added, 0);
  on = true;
  rows.apply();
  await wait(50);
  assert.equal(hosts(doc).length, 2);
  rows.stop();
  assert.equal(hosts(doc).length, 0);
});

test("a click saves the post's photo as it is then, keeps Facebook from hearing it, and says when nothing is there", async () => {
  const win = page(post(1));
  openShadows(win);
  const doc = win.document;
  const saved = [];
  let missing = 0;
  let finish = null;
  const rows = setup(win, {
    settleMs: 0,
    run: (found, container) => {
      saved.push([found.what, Boolean(container)]);
      return new Promise((resolve) => { finish = resolve; });
    },
    missing: () => missing++,
  });
  rows.scan();
  claim(doc.querySelector('.row'));
  rows.scan();
  let heard = 0;
  doc.querySelector('.post1').addEventListener('click', () => heard++);
  const button = () => hosts(doc)[0].shadowRoot.querySelector('button');
  assert.equal(button().textContent, 'Download');
  assert.equal(button().getAttribute('aria-label'), 'Download');
  assert.ok(button().querySelector('svg path'), 'with the download icon');
  button().click();
  assert.deepEqual(saved, [['photo', true]], 'saved, with its temporary link kept in the shadow root');
  assert.equal(heard, 0);
  assert.equal(button().textContent, 'Saving');
  button().click();
  assert.equal(saved.length, 1, 'one save at a time');
  finish();
  await wait(10);
  assert.equal(button().textContent, 'Download');
  assert.equal(rows.state().clicked, 1);

  doc.querySelector('img.photo').classList.remove('photo');
  button().click();
  assert.equal(missing, 1);
  assert.equal(saved.length, 1);
  rows.stop();
});

// Share drawn with its word beside the icon, as Facebook did on some accounts and widths.
const worded = (doc) => {
  const word = doc.createElement('span');
  word.textContent = 'Share';
  doc.querySelector('.share [role="button"] div div').append(word);
};

test('Download reads like Share: its icon alone beside an icon-only Share, and its word beside a worded one', () => {
  const iconOnly = page(post(1));
  let rows = setup(iconOnly, { settleMs: 0 });
  rows.apply();
  claim(iconOnly.document.querySelector('.row'));
  rows.scan();
  assert.equal(hosts(iconOnly.document)[0].hasAttribute('data-compact'), true, 'Share is an icon, so Download is too');
  rows.stop();

  const words = page(post(1));
  worded(words.document);
  rows = setup(words, { settleMs: 0 });
  rows.apply();
  claim(words.document.querySelector('.row'));
  rows.scan();
  assert.equal(hosts(words.document)[0].hasAttribute('data-compact'), false, 'Share has its word and the row has room');
  rows.stop();

  // A count beside an icon is no word, big ones written short included, in any script a word is.
  const box = (text) => ({ innerText: text });
  assert.equal(shareWorded(box('12')), false);
  assert.equal(shareWorded(box(' ')), false);
  assert.equal(shareWorded(box('1.1K')), false);
  assert.equal(shareWorded(box('1,1 тыс.')), false);
  assert.equal(shareWorded(box('٣')), false);
  assert.equal(shareWorded(box('Поделиться')), true);
  assert.equal(shareWorded(box('مشاركة')), true);
});

test("a narrow row shows the icon alone, and the button takes Share's height and the page's mode", () => {
  const win = page(post(1));
  const doc = win.document;
  worded(doc);
  doc.documentElement.classList.add('__fb-light-mode');
  const row = doc.querySelector('.row');
  Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 520 });
  Object.defineProperty(row, 'clientWidth', { configurable: true, value: 500 });
  const shareButton = doc.querySelector('.share [role="button"]');
  shareButton.getBoundingClientRect = () => ({ left: 300, top: 10, right: 380, bottom: 46, width: 80, height: 36 });
  const rows = setup(win, { settleMs: 0 });
  rows.apply();
  rows.scan();
  claim(row);
  rows.scan();
  const [host] = hosts(doc);
  assert.equal(host.hasAttribute('data-compact'), true, 'the row would overflow: icon only');
  assert.equal(host.style.getPropertyValue('--hfw-height'), '36px');
  assert.equal(host.getAttribute('data-theme'), 'light');
  assert.match(host.getAttribute('style'), /min-width: 0/);
  assert.match(host.shadowRoot.querySelector('style').textContent, /@media \(forced-colors: active\) \{ svg \{ stroke: ButtonText; \}/, 'high contrast colors the icon too');

  // Wrapped under Share counts as no room too, and side by side with room is fine.
  const rect = (top) => ({ left: 0, top, right: 80, bottom: top + 36, width: 80, height: 36 });
  const item = doc.querySelector('.share');
  const fake = { scrollWidth: 100, clientWidth: 100 };
  const mine = { scrollWidth: 90, clientWidth: 90, getBoundingClientRect: () => rect(50) };
  item.getBoundingClientRect = () => rect(10);
  assert.equal(crowded(fake, mine, item), true);
  mine.getBoundingClientRect = () => rect(10);
  assert.equal(crowded(fake, mine, item), false);
  assert.equal(crowded(fake, { ...mine, scrollWidth: 120 }, item), true, 'the word cut off');
  rows.stop();
});

test('the row is found from the Share marker, never from words, and a column of buttons is no row', () => {
  const win = page(post(1));
  const doc = win.document;
  const spot = shareSpot(doc.querySelector('[data-ad-rendering-role="share_button"]'));
  assert.ok(spot.row === doc.querySelector('.row'));
  assert.ok(spot.item === doc.querySelector('.share'));
  assert.equal(stacked(spot), false, 'no layout, no column');
  doc.querySelector('.likes').getBoundingClientRect = () => ({ left: 0, top: 0, right: 40, bottom: 40, width: 40, height: 40 });
  spot.item.getBoundingClientRect = () => ({ left: 0, top: 100, right: 40, bottom: 140, width: 40, height: 40 });
  assert.equal(stacked(spot), true);
  assert.equal(rowClaimed(spot), false);
  const lone = page('<div><div><div data-ad-rendering-role="share_button"></div></div></div>');
  assert.equal(shareSpot(lone.document.querySelector('[data-ad-rendering-role="share_button"]')), null, 'Share on its own');
});

test('Download beside Share updates aria-label, lang and dir during saves and language switches', async (t) => {
  const { setLanguage } = await import('../src/core/i18n.js');
  t.after(() => setLanguage('en'));
  const win = page(post(1));
  const doc = win.document;
  let shadow = null;
  const origAttach = win.HTMLElement.prototype.attachShadow;
  win.HTMLElement.prototype.attachShadow = function (init) {
    shadow = origAttach.call(this, init);
    return shadow;
  };
  let releaseSave;
  const rows = setup(win, {
    settleMs: 0,
    run: () => new Promise((resolve) => { releaseSave = resolve; }),
  });
  rows.apply();
  claim(doc.querySelector('.row'));
  rows.scan();
  const btn = shadow.querySelector('button');
  assert.equal(btn.getAttribute('aria-label'), 'Download');
  btn.click();
  assert.equal(btn.getAttribute('aria-label'), 'Saving');
  releaseSave();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(btn.getAttribute('aria-label'), 'Download');

  setLanguage('ar');
  rows.scan();
  assert.equal(btn.getAttribute('lang'), 'ar');
  assert.equal(btn.getAttribute('dir'), 'rtl');
  assert.notEqual(btn.getAttribute('aria-label'), 'Download');
  rows.stop();
});

test('the switch sits with the downloads, web only, off at first, and counts what it did', () => {
  assert.equal(downloadBesideShare.id, 'downloadBesideShare');
  assert.equal(downloadBesideShare.section, 'downloads');
  assert.equal(downloadBesideShare.webOnly, true);
  assert.equal(downloadBesideShare.default, false);
  assert.equal(downloadBesideShare.needsPage, undefined, 'works in content mode too');
  const win = page(post(1));
  const rows = new Map();
  downloadBesideShare.setup({
    win, doc: win.document, net: null, router: null, settings: { subscribe: () => {} }, enabled: () => false, log: null,
    diagnostics: { add: (label, read) => rows.set(label, read), changed: () => {} },
  });
  assert.equal(rows.get('Download beside Share')(), 'Added to 0 posts, clicked 0');
});
