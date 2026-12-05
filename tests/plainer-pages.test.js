// Plainer pages, against colored posts, story rings and Friends list cards shaped like Facebook's
// (live 2026-11-30). How the CSS draws them is checked in a real engine, since happy-dom reads a
// chain inside :has() as any one of its parts.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import plainerPages, { COLORED_CSS, DETAIL_CSS, MARK, RING_CSS, cardDetails, coloredParts, createPlainMarker, markPlain, onPeopleList, plainCss } from '../src/features/appearance/plainer-pages.js';
import { parseRoute } from '../src/core/route.js';
import { createDiagnostics } from '../src/core/diagnostics.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(body, url = 'https://www.facebook.com/') {
  const win = testWindow(url);
  windows.push(win);
  win.document.body.innerHTML = body;
  return win.document;
}

const marks = (doc, kind) => [...doc.querySelectorAll(`[${MARK}="${kind}"]`)];

// Colored posts: the two live samples from the groups feed.
const DARK = 'background-color: rgb(17, 17, 17); background-image: linear-gradient(rgb(17, 17, 17), rgb(17, 17, 17));';
const PHOTO = 'background-color: rgb(149, 163, 228); background-image: url(&quot;https://scontent.xx.fbcdn.net/v/t39.10873-6/1.jpg&quot;); background-position: center center; background-size: cover;';
const WHITE_24 = 'color: rgb(255, 255, 255); font-size: 24px; font-style: normal; font-weight: bold; text-align: center;';
const BLACK_30 = 'color: rgb(0, 0, 0); font-size: 30px; font-style: normal; font-weight: bold; text-align: center;';
const copy = (style, text, id) => `<div><div class="${id}" style="${style}"><div>${text}</div></div></div>`;
const coloredBox = (box, text, words = 'Who else is up early?', extra = '') => `<div class="box" style="${box}">
  <div aria-hidden="true"><div></div><div style="padding-top: 382.5px; width: 0px;"></div>${copy(text, words, 'sizing')}</div>
  ${copy(text, words, 'shown')}${extra}
  <div></div></div>`;
const message = (inner) => `<div data-ad-rendering-role="story_message"><div>${inner}</div></div>`;
const post = (inner, n = 1) => `<div aria-posinset="${n}"><h4><a href="/pat">Pat Lee</a></h4>${inner}<div aria-label="Like" role="button">Like</div></div>`;
const feed = (...posts) => `<div role="main"><div role="feed">${posts.join('')}</div></div>`;

test('a colored post is marked: the box, the copy shown and the measuring copy', () => {
  for (const [box, text] of [[DARK, WHITE_24], [PHOTO, BLACK_30]]) {
    const doc = page(feed(post(message(coloredBox(box, text)))));
    assert.deepEqual(markPlain(doc), { colored: 1, detail: 0 });
    assert.ok(marks(doc, 'colored')[0] === doc.querySelector('.box'));
    assert.ok(marks(doc, 'text')[0] === doc.querySelector('.shown'), 'the copy outside aria-hidden is the one shown');
    assert.ok(marks(doc, 'copy')[0] === doc.querySelector('.sizing'));
    assert.deepEqual(markPlain(doc), { colored: 1, detail: 0 }, 'once each');
  }
});

test('a colored post in the post preview and one with an emoji are marked too', () => {
  const emoji = '<img alt="🙂" height="24" src="https://static.xx.fbcdn.net/images/emoji.php/v9/t4c/1/24/1f642.png" width="24">';
  const doc = page(feed(post(`<div data-ad-preview="message">${coloredBox(DARK, WHITE_24, `Morning ${emoji}`)}</div>`)));
  assert.equal(markPlain(doc).colored, 1);
});

test('plain posts, photos, link cards, comments and styled text without a background are left alone', () => {
  const plain = message('<div dir="auto" style="text-align: start;">Just words</div>');
  const centered = message(`<div>${copy(WHITE_24, 'Big words', 'shown')}</div>`);
  const notCentered = message(`<div style="${DARK}"><div><div style="color: white; font-size: 24px;">Words</div></div></div>`);
  const photo = message(coloredBox(DARK, WHITE_24, 'Look', '<a href="/photo/?fbid=1"><img src="https://scontent.xx.fbcdn.net/1.jpg"></a>'));
  const picture = message(coloredBox(DARK, WHITE_24, 'Look', '<img src="https://scontent.xx.fbcdn.net/1.jpg">'));
  const video = message(coloredBox(DARK, WHITE_24, 'Look', '<video></video>'));
  const card = `<div style="${DARK}">${copy(WHITE_24, 'A link card title', 'shown')}</div>`;
  const comment = `<div aria-label="Comment by Sam Roe" role="article">${message(coloredBox(DARK, WHITE_24))}</div>`;
  const doc = page(feed(post(plain, 1), post(centered, 2), post(notCentered, 3), post(photo, 4), post(picture, 5), post(video, 6), post(card, 7), post(comment, 8)));
  assert.deepEqual(markPlain(doc), { colored: 0, detail: 0 });
  assert.equal(doc.querySelectorAll(`[${MARK}]`).length, 0);
});

test('a drawing with no copy shown, or two, is left alone', () => {
  const none = message(`<div style="${DARK}"><div aria-hidden="true">${copy(WHITE_24, 'Hidden', 'a')}</div></div>`);
  const two = message(`<div style="${DARK}">${copy(WHITE_24, 'One', 'a')}${copy(WHITE_24, 'Two', 'b')}</div>`);
  const hidden = message(`<div style="${DARK}">${copy(`${WHITE_24} visibility: hidden;`, 'Sizing', 'a')}${copy(WHITE_24, 'Shown', 'b')}</div>`);
  const doc = page(feed(post(none, 1), post(two, 2)));
  assert.equal(markPlain(doc).colored, 0);
  const sized = page(feed(post(hidden)));
  assert.equal(markPlain(sized).colored, 1, 'a visibility:hidden copy is the measuring one');
  assert.ok(marks(sized, 'text')[0] === sized.querySelector('.b'));
});

test('only the outermost box is marked', () => {
  const doc = page(feed(post(message(`<div style="background-color: rgb(1, 2, 3);">${coloredBox(DARK, WHITE_24)}</div>`))));
  assert.equal(markPlain(doc).colored, 1);
  assert.equal(marks(doc, 'colored')[0].getAttribute('style'), 'background-color: rgb(1, 2, 3);');
  assert.ok(coloredParts(doc.querySelector('.box')), 'the inner box alone would do');
});

// Friends lists: the card from sk=following, as live.
const CARD = (name = 'Matt Matthews', href = 'https://www.facebook.com/TheMobKiller', line = 'Chief Executive Officer (CEO) &amp; Founder at Facebook Jail', picture = href) => `<div class="card">
  <div><span><a aria-hidden="true" href="${picture}" role="link" tabindex="-1"><img height="80" width="80" alt="" aria-hidden="true" src="https://scontent.xx.fbcdn.net/p.jpg"><span></span><div role="none"></div></a></span></div>
  <div>
    <div class="name"><span><a href="${href}" role="link" tabindex="0"><span dir="auto">${name}</span></a></span></div>
    ${line ? `<div class="line"><span dir="auto"><div><div dir="auto">${line}</div></div></span></div>` : ''}
  </div>
  <div><div><div><div aria-expanded="false" aria-haspopup="dialog" aria-label="More options for ${name}" role="button" tabindex="0"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M5 14a2 2 0 1 0 0-4"></path></svg><div role="none"></div></div></div></div></div>
</div>`;
const list = (...cards) => `<div role="main"><div><h2>Following</h2><div aria-haspopup="menu" aria-label="More" role="button"></div></div><div>${cards.join('')}</div></div>`;

test("a list card's line under the name is marked, and a card with no line has nothing to mark", () => {
  const doc = page(list(CARD(), CARD('Matt Devitt Weather', 'https://www.facebook.com/MattDevittWeather', ''), CARD('Sam Roe', '/profile.php?id=4', 'Lives in Tampa', 'https://www.facebook.com/profile.php?id=4&__tn__=%3C')));
  assert.deepEqual(markPlain(doc), { colored: 0, detail: 2 });
  assert.deepEqual(marks(doc, 'detail').map((node) => node.textContent.trim()), ['Chief Executive Officer (CEO) & Founder at Facebook Jail', 'Lives in Tampa']);
  assert.equal(doc.querySelectorAll(`.name[${MARK}]`).length, 0, 'the name stays');
  const button = doc.querySelectorAll('[aria-haspopup="dialog"]')[1];
  assert.deepEqual(cardDetails(button), [], 'a verified Page with no line');
});

test('cards in posts, a picture and name going different places, or a button before the name are no list card', () => {
  const inPost = `<div role="main"><div aria-posinset="1">${CARD()}</div><div aria-label="Comment by Sam" role="article">${CARD()}</div></div>`;
  const elsewhere = list(CARD('Pat Lee', '/pat', 'Works at Somewhere', '/pat/photos'));
  const flipped = list(`<div class="card"><div><span><a aria-hidden="true" href="/pat" tabindex="-1"><img src="p.jpg"></a></span></div>
    <div><div aria-haspopup="dialog" aria-label="More options for Pat Lee" role="button"></div></div>
    <div><div><span><a href="/pat"><span dir="auto">Pat Lee</span></a></span></div><div>Works at Somewhere</div></div></div>`);
  for (const body of [inPost, elsewhere, flipped]) {
    const doc = page(body);
    assert.equal(markPlain(doc).detail, 0, body.slice(0, 80));
  }
});

test('list lines count only on Friends tab lists, by sk or by path', () => {
  const on = ['https://www.facebook.com/profile.php?id=4&sk=following', 'https://www.facebook.com/pat?sk=followers', 'https://www.facebook.com/pat/friends', 'https://www.facebook.com/me/following', 'https://www.facebook.com/pat/friends_mutual', 'https://www.facebook.com/profile.php?id=4&sk=friends_all', 'https://www.facebook.com/profile.php?id=4&sk=followings', 'https://www.facebook.com/pat/followings'];
  const off = ['https://www.facebook.com/pat', 'https://www.facebook.com/profile.php?id=4&sk=map', 'https://www.facebook.com/pat/photos', 'https://www.facebook.com/friends', 'https://www.facebook.com/search/people/?q=following', 'https://www.facebook.com/groups/1/followers', 'https://www.facebook.com/'];
  for (const href of on) assert.ok(onPeopleList(parseRoute(href)), href);
  for (const href of off) assert.ok(!onPeopleList(parseRoute(href)), href);
});

test('the marker follows the route and the choices, taking stale marks off', () => {
  const doc = page(list(CARD()) + feed(post(message(coloredBox(DARK, WHITE_24)))));
  let href = 'https://www.facebook.com/pat/following';
  const choices = { coloredPosts: true, listDetails: true };
  const marker = createPlainMarker({ doc, enabled: () => true, option: (key) => choices[key], route: () => parseRoute(href), setTimer: () => 1 });
  marker.sync();
  assert.deepEqual(marker.marked(), { colored: 1, detail: 1 });
  href = 'https://www.facebook.com/search/top/?q=pat';
  marker.sync();
  assert.deepEqual(marker.marked(), { colored: 1, detail: 0 }, 'search results are never touched');
  href = 'https://www.facebook.com/pat/following';
  choices.coloredPosts = false;
  marker.sync();
  assert.deepEqual(marker.marked(), { colored: 0, detail: 1 });
  assert.equal(marks(doc, 'text').length + marks(doc, 'copy').length, 0, 'the copies go back too');
  choices.listDetails = false;
  marker.sync();
  assert.equal(doc.querySelectorAll(`[${MARK}]`).length, 0);
});

test('the marker does nothing while off', () => {
  const doc = page(feed(post(message(coloredBox(DARK, WHITE_24)))));
  const marker = createPlainMarker({ doc, enabled: () => false, setTimer: () => 1 });
  marker.sync();
  assert.equal(doc.querySelectorAll(`[${MARK}]`).length, 0);
});

// Story rings: CSS only. The parts the rules reach, without the :has() gate happy-dom can't read.
const AVATAR = '<svg aria-label="William Luster" role="img" style="height: 40px; width: 40px;"><mask id="_r_13_"><circle cx="20" cy="20" fill="white" r="20"></circle></mask><g mask="url(#_r_13_)"><image x="0" y="0" height="100%" width="100%" preserveAspectRatio="xMidYMid slice" style="height: 40px; width: 40px;"></image><circle cx="20" cy="20" r="20"></circle></g></svg>';
const STORY = '<svg aria-label="BrickHouse Nutrition, view story" role="img" style="height: 40px; width: 40px;"><mask id="_r_2n_"><circle cx="20" cy="20" fill="white" r="20"></circle><circle cx="20" cy="20" fill="transparent" r="17" stroke="black" stroke-width="2"></circle></mask><g mask="url(#_r_2n_)"><image x="4" y="4" height="100%" width="100%" preserveAspectRatio="xMidYMid slice" style="height: 32px; width: 32px;"></image><circle cx="20" cy="20" r="20"></circle><circle cx="20" cy="20" fill="transparent" r="19" stroke-width="2"></circle></g></svg>';

test("the ring rules reach the story's gap and ring and nothing in a plain picture", () => {
  const doc = page(`<a href="/stories/1/">${STORY}</a><a href="/william">${AVATAR}</a>`);
  const [story, plain] = doc.querySelectorAll('svg');
  assert.ok(RING_CSS.includes('svg:has(> mask > circle[fill="transparent"][stroke])'), 'gated on the gap in the mask');
  const parts = (svg) => [...svg.querySelectorAll('mask > circle[fill="transparent"][stroke], g[mask] > circle[fill="transparent"][stroke-width]')];
  assert.equal(parts(story).length, 2);
  assert.equal(parts(plain).length, 0);
  assert.ok(/image \{ x: 0 !important; y: 0 !important; width: 100% !important; height: 100% !important; \}/.test(RING_CSS));
  assert.equal(doc.querySelectorAll(`[${MARK}]`).length, markPlain(doc).colored, 'nothing is written on the page');
});

test('every choice starts on, and each one brings only its own CSS', () => {
  assert.equal(plainerPages.id, 'plainerPages');
  assert.equal(plainerPages.default, false);
  assert.deepEqual(plainerPages.options.map(({ key, default: on }) => [key, on]), [['coloredPosts', true], ['storyRings', true], ['listDetails', true]]);
  const all = Object.fromEntries(plainerPages.options.map(({ key }) => [`plainerPages.${key}`, true]));
  assert.equal(plainerPages.css((key) => all[key]), [COLORED_CSS, RING_CSS, DETAIL_CSS].join('\n'));
  assert.equal(plainCss((key) => key === 'plainerPages.storyRings'), RING_CSS);
  assert.equal(plainCss(() => false), '');
  assert.ok(DETAIL_CSS.startsWith('html[data-hfw-route="profile"] '), 'a mark left behind elsewhere hides nothing');
});

test('diagnostics count colored posts and list lines', () => {
  const doc = page(list(CARD()) + feed(post(message(coloredBox(DARK, WHITE_24)))), 'https://www.facebook.com/pat/following');
  const diagnostics = createDiagnostics();
  const route = parseRoute('https://www.facebook.com/pat/following');
  plainerPages.setup({ doc, diagnostics, enabled: () => true, option: () => true, router: { current: () => route, subscribe() {} }, settings: { subscribe() {} } });
  const row = diagnostics.rows().find(({ label }) => label === 'Plainer pages');
  assert.equal(row.value, 'colored posts 1, list lines 1');
});
