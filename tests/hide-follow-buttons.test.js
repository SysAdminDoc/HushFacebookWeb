// Hide Follow and Join buttons, against post headers shaped like Facebook's (live 2026-10-12).

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import hideFollowButtons, { MARK, createFollowHider, followCss, labelName, markFollowButtons, markPageButtons, pageButtonKind } from '../src/features/feed/hide-follow-buttons.js';
import { features } from '../src/features/index.js';
import { createDiagnostics } from '../src/core/diagnostics.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const dotted = (verb, label) => `<span dir="auto"><span><span>&nbsp;</span><span aria-hidden="true"> · </span></span><div aria-label="${label}" role="button" tabindex="0">${verb}</div></span>`;

function page(body) {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  win.document.body.innerHTML = body;
  return win;
}

const post = (header, rest = '') => `<div aria-posinset="1"><h4><a href="/groups/venice">Venice Beach Florida</a></h4>
  <div><span><a href="/cynthia">Cynthia Ravinski</a></span>${header}</div>
  <div><a href="/x/posts/1">2h</a></div>${rest}
  <div role="button" aria-label="Like">Like</div></div>`;

const marked = (doc) => [...doc.querySelectorAll(`[${MARK}]`)].map((node) => node.querySelector('[role="button"]').textContent);

test("a post's Follow and Join beside names are marked, dot and all", () => {
  const win = page(post(dotted('Follow', 'Follow Cynthia Ravinski'), `<h4>${dotted('Join', 'Join Venice Beach Florida')}</h4>`));
  assert.equal(markFollowButtons(win.document), 2);
  assert.deepEqual(marked(win.document), ['Follow', 'Join']);
  assert.ok(win.document.querySelector(`[${MARK}]`).textContent.includes('·'), 'the dot goes with it');
  assert.equal(markFollowButtons(win.document), 0, 'once each');
});

test('any language: the rest of the label only has to be a name the post shows', () => {
  const win = page(post(dotted('Seguir', 'Seguir a Cynthia Ravinski')));
  markFollowButtons(win.document);
  assert.deepEqual(marked(win.document), ['Seguir']);
  assert.equal(labelName(win.document.querySelector('[aria-label^="Seguir"]')), 'a cynthia ravinski');
});

// Live 2026-12-12, in English and six more languages: the button carries no label any more and
// sits in a span of its own after the dot's, in the heading (h4 for the post's own header, h5 for
// a shared post's).
const bare = (verb) => `<span dir="auto"><span><span>&nbsp;</span><span aria-hidden="true"> · </span></span><span><div role="button" tabindex="0"><span>${verb}</span></div></span></span>`;
const BADGE = '<div role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false" aria-label="Verified account"></div>';

test('a Follow or Join with no label goes by where it sits: after the dot, in a heading that links the name', () => {
  const win = page(`<div aria-posinset="1"><h4><span><a href="/cynthia">Cynthia Ravinski</a>${BADGE}${bare('Obserwuj')}</span></h4>
      <div><h5><span><a href="/groups/venice">Venice Beach Florida</a></span>${bare('Dołącz')}</h5></div>
      <div><span><a href="/x">Someone Else</a></span>${bare('More')}</div></div>
    <h4><a href="/y">Yet Another</a>${bare('Follow')}</h4>
    <div aria-posinset="2"><h4>${bare('Follow')}</h4></div>
    <div aria-posinset="3"><h4><a href="/z">Zed Page</a><span><span><span aria-hidden="true"> · </span></span><span><div role="button" tabindex="0" aria-haspopup="menu"><span>More</span></div></span></span></h4></div>`);
  assert.equal(markFollowButtons(win.document), 2);
  assert.deepEqual(marked(win.document), ['Obserwuj', 'Dołącz'], 'not outside a heading, outside a post, in a heading with no name, or a button that opens something');
  assert.ok(win.document.querySelector(`[${MARK}]`).textContent.includes('·'), 'the dot goes with it');
});

test('other dotted buttons, the name itself and buttons outside posts stay', () => {
  const win = page(`${post(dotted('More', 'More options for in'), dotted('Like', 'Like'))}
    <footer><a href="/privacy">Privacy</a>${dotted('More', 'More footer links')}</footer>
    <div>${dotted('Follow', 'Follow Cynthia Ravinski')}</div>
    <div aria-posinset="2"><a href="/rin">in</a>${dotted('Follow', 'Follow Ravinski')}</div>
    <div aria-posinset="3"><a href="/p">Pat Lee</a><span><span><span aria-hidden="true"> · </span></span><a href="/p">Pat Lee</a><div role="button" aria-label="Follow Pat Lee">Follow</div></span></div>`);
  assert.equal(markFollowButtons(win.document), 0);
});

test('the switch starts off, hides through its style, and marks new posts as they come', async () => {
  assert.equal(hideFollowButtons.default, false);
  assert.equal(hideFollowButtons.section, 'reading');
  assert.ok(features.includes(hideFollowButtons));
  const defaults = Object.fromEntries(hideFollowButtons.options.map(({ key, default: on }) => [`hideFollowButtons.${key}`, on]));
  assert.equal(hideFollowButtons.css((key) => defaults[key]), '[data-hfw-follow="post"] { display: none !important; }', 'only the posts choice starts on');
  const win = page('');
  let on = false;
  const timers = [];
  const hider = createFollowHider({ doc: win.document, enabled: () => on, setTimer: (fn) => timers.push(fn) });
  hider.start();
  win.document.body.innerHTML = post(dotted('Follow', 'Follow Cynthia Ravinski'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(timers.length, 0, 'nothing while off');
  on = true;
  win.document.body.insertAdjacentHTML('beforeend', post(dotted('Join', 'Join Venice Beach Florida')));
  await new Promise((resolve) => setTimeout(resolve, 0));
  timers.splice(0).forEach((run) => run());
  assert.equal(hider.marked(), 2);
});

// Add friend, Follow and Subscribe past posts, as Facebook drew them live on 2026-11-30 (icon paths
// shortened). A profile's People you may know card: picture and name link to the same place, and
// the button holds a person-and-plus icon and is labelled with its words and the name.
const ICON = '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M7.25 1a3.25 3.2 0 1 0 0 6.5"></path></svg>';
const iconButton = (words, label) => `<div aria-label="${label}" role="button" tabindex="0"><div role="none"><div><div role="none">${ICON}</div><div role="none"><span dir="auto"><span>${words}</span></span></div></div><div role="none" data-visualcompletion="ignore"></div></div></div>`;
const wordsButton = (words, label = words) => `<div aria-label="${label}" role="button" tabindex="0"><div role="none"><div><div role="none"><span dir="auto"><span>${words}</span></span></div></div><div role="none" data-visualcompletion="ignore"></div></div></div>`;
const card = (name, button) => `<div><div><a href="/friends/suggestions/?profile_id=${name.length}"><img src="https://scontent.xx.fbcdn.net/v/p.jpg" alt=""></a></div>
  <div><a href="/friends/suggestions/?profile_id=${name.length}"><span dir="auto">${name}</span></a></div><div><span>1 mutual friend</span></div>
  <div><div>${button}</div></div></div>`;
// A search result: picture, name, a line about them, and one button drawn with words only.
const result = (name, button) => `<div role="article"><a href="/${name.length}"><svg><image></image></svg></a><a href="/${name.length}"><span>${name}</span></a><span>Lives in Venice</span><div>${button}</div></div>`;
const kindsOn = (doc) => [...doc.querySelectorAll(`[${MARK}]`)].map((node) => `${node.getAttribute(MARK)}:${node.textContent.trim()}`);

test("Add friend on a profile's People you may know cards goes by its icon and a label of its words and the card's name, in any language", () => {
  const win = page(`<div role="main"><h2>People you may know</h2><div>
    ${card('William Harris', iconButton('Add friend', 'Add Friend William Harris'))}
    ${card('Иван Петров', iconButton('Добавить в друзья', 'Добавить в друзья Иван Петров'))}
    ${card('Edith Rawlings', iconButton('Ajouter', 'Ajouter Edith Rawlings'))}</div></div>`);
  const buttons = [...win.document.querySelectorAll('[role="button"]')];
  assert.deepEqual(buttons.map(pageButtonKind), ['friend', 'friend', 'friend']);
  assert.deepEqual(markPageButtons(win.document, ['friend']), { post: 0, friend: 3, follow: 0, subscribe: 0 });
  const holder = win.document.querySelector(`[${MARK}]`);
  assert.ok(holder.contains(buttons[0]) && !holder.querySelector('a'), "the button goes with the box it sits alone in, not the card's name");
  assert.deepEqual(markPageButtons(win.document, ['friend']), { post: 0, friend: 3, follow: 0, subscribe: 0 }, 'a second pass changes nothing');
});

test("the icon never counts alone: Friends, a name the card doesn't show, extra words around the name, or no name stay", () => {
  const win = page(`<div role="main">
    ${card('William Harris', iconButton('Friends', 'Friends'))}
    ${card('William Harris', iconButton('Friends', 'Friends with William Harris'))}
    ${card('William Harris', iconButton('Ajouter', 'Ajouter Jake Jude'))}
    ${card('William Harris', iconButton('Ajouter', 'Ajouter William Harris comme ami'))}
    ${card('William Harris', iconButton('Ajouter', 'Ajouter'))}</div>`);
  assert.deepEqual([...win.document.querySelectorAll('[role="button"]')].map(pageButtonKind), [null, null, null, null, null]);
});

test("search results' Add friend and Follow, drawn with words only, go by the English words, and Message, Following and Friends stay", () => {
  const win = page(`<div role="main"><div role="feed">
    ${result('Pat Lee', wordsButton('Add friend'))}
    ${result('Sam Roe', wordsButton('Follow'))}
    ${result('Kim Wu', wordsButton('Message'))}
    ${result('Lou Fay', wordsButton('Friends'))}
    ${result('Ann Bee', wordsButton('Following'))}
    ${result('Bo Cee', wordsButton('Seguir'))}</div></div>`);
  assert.deepEqual([...win.document.querySelectorAll('[role="button"]')].map(pageButtonKind), ['friend', 'follow', null, null, null, null],
    'Seguir is left alone, since only the English words are known for buttons drawn with words alone');
  const posts = page(`${post(wordsButton('Follow'))}
    <div role="article"><h4><a href="/v">Venice Beach</a></h4>${dotted('Follow', 'Follow Venice Beach')}</div>
    <div role="article" aria-label="Comment by Pat Lee"><a href="/pat">Pat Lee</a>${wordsButton('Follow')}</div>`);
  assert.deepEqual([...posts.document.querySelectorAll('[role="button"]')].map(pageButtonKind), [null, null, null, null],
    "a feed post's buttons, a post header's dotted Follow and a comment's are left alone");
  const cards = page(`<div role="main"><div role="list">
    <div role="listitem">${card('Sam Roe', wordsButton('Follow'))}</div>
    <div role="listitem">${card('Ann Bee', wordsButton('Following'))}</div>
    <div role="listitem">${card('Kim Wu', wordsButton('Message', 'Message Kim Wu'))}</div>
    <div role="listitem">${card('Jo Dee', wordsButton('Subscribe', 'Subscribe to Jo Dee'))}</div>
    <div role="listitem">${card('Al Eff', wordsButton('Subscribed'))}</div></div></div>`);
  assert.deepEqual([...cards.document.querySelectorAll('[role="button"]')].map(pageButtonKind), ['follow', null, null, 'subscribe', null]);
});

test("a Page's header Follow and Subscribe go, Following with its picture stays, and nothing in the top bar or left column is touched", () => {
  const header = `<div role="main"><h1>Matt Devitt Weather</h1><div>
    <div>${wordsButton('Follow')}</div><div>${wordsButton('Subscribe')}</div>
    <div><div aria-label="Following" role="button"><img height="16" width="16" src="https://static.xx.fbcdn.net/rsrc.php/v4/follow.png"><span>Following</span></div></div>
    <div>${wordsButton('Message')}</div></div></div>
    <div role="banner">${wordsButton('Add friend')}${wordsButton('Follow')}</div>
    <div role="navigation">${iconButton('Add friend', 'Add Friend William Harris')}<a href="/w">William Harris</a></div>`;
  const win = page(header);
  assert.deepEqual(markPageButtons(win.document), { post: 0, friend: 0, follow: 1, subscribe: 1 });
  assert.deepEqual(kindsOn(win.document), ['follow:Follow', 'subscribe:Subscribe']);
});

test("a post header's Follow is left to the posts choice, and a header the posts choice marked is never marked again", () => {
  const win = page(post(dotted('Follow', 'Follow Cynthia Ravinski')));
  assert.deepEqual(markPageButtons(win.document), { post: 0, friend: 0, follow: 0, subscribe: 0 });
  markFollowButtons(win.document);
  assert.deepEqual(markPageButtons(win.document), { post: 1, friend: 0, follow: 0, subscribe: 0 });
  // The 2026-12-12 header, on a post opened by itself (an article, with no place in a feed).
  const opened = page(`<div role="article"><h4><span><a href="/cynthia">Cynthia Ravinski</a>${bare('Follow')}</span></h4><div>Text</div></div>`);
  assert.deepEqual(markPageButtons(opened.document), { post: 0, friend: 0, follow: 0, subscribe: 0 }, 'with the posts choice off it stays');
  markFollowButtons(opened.document);
  assert.deepEqual(markPageButtons(opened.document), { post: 1, friend: 0, follow: 0, subscribe: 0 });
});

test('each choice hides its own kind, only the kinds that are on are looked for, and a mark comes off when the button changes', () => {
  const values = { 'hideFollowButtons.posts': false, 'hideFollowButtons.addFriend': true, 'hideFollowButtons.follow': false, 'hideFollowButtons.subscribe': true };
  assert.equal(followCss((key) => values[key]), '[data-hfw-follow="friend"],\n[data-hfw-follow="subscribe"] { display: none !important; }');
  assert.equal(followCss(() => false), '');
  const win = page(`<div role="main">${card('William Harris', iconButton('Add friend', 'Add Friend William Harris'))}<div>${wordsButton('Follow')}</div></div>`);
  let wanted = ['friend'];
  const hider = createFollowHider({ doc: win.document, enabled: () => true, kinds: () => wanted, setTimer: () => {} });
  hider.sync();
  assert.deepEqual(hider.tally(), { post: 0, friend: 1, follow: 0, subscribe: 0 });
  wanted = ['friend', 'follow'];
  hider.sync();
  assert.deepEqual(hider.tally(), { post: 0, friend: 1, follow: 1, subscribe: 0 });
  // Facebook redraws the same button as Cancel request after a click.
  const add = win.document.querySelector('[aria-label="Add Friend William Harris"]');
  add.setAttribute('aria-label', 'Cancel Request William Harris');
  add.querySelector('svg').remove();
  add.querySelector('span span').textContent = 'Cancel request';
  hider.sync();
  assert.deepEqual(hider.tally(), { post: 0, friend: 0, follow: 1, subscribe: 0 });
  wanted = [];
  hider.sync();
  assert.equal(win.document.querySelectorAll(`[${MARK}]`).length, 0, 'every mark comes off when the choices go off');
});

test('Diagnostics says how many of each kind are hidden', () => {
  const win = page(post(dotted('Follow', 'Follow Cynthia Ravinski')) + `<div role="main">${card('William Harris', iconButton('Add friend', 'Add Friend William Harris'))}</div>`);
  const diagnostics = createDiagnostics();
  const on = { posts: true, addFriend: true, follow: false, subscribe: false };
  hideFollowButtons.setup({ doc: win.document, diagnostics, enabled: () => true, option: (key) => on[key] });
  const row = diagnostics.rows().find(({ label }) => label === 'Follow buttons hidden');
  assert.equal(row.value, 'posts 1, add friend 1, follow 0, subscribe 0');
});
