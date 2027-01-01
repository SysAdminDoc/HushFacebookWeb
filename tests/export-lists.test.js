// Export lists (#21): the lists read from Facebook's data and from the drawn page, the .txt and
// .csv files, and the bar with Load all. Markup and data follow the live captures of
// 2026-11-30 (the profile Following list, the blocked list's data), names made up.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createActions } from '../src/core/actions.js';
import { createDiagnostics } from '../src/core/diagnostics.js';
import { rulesFor } from '../src/core/net/payload.js';
import exportLists, {
  NUMBER_ATTR,
  FRIENDS_SNAPSHOT_KEY, LIST_MARKERS, REFRESH_MS, buildFriendsSnapshot, collectionOf, createListBook, diffFriendsSnapshot,
  drawnPeople, findBlockedList, isOwnFriendsKey, listRoute, personLink, readLists,
  sameLabelRows, savedItems, savedLink, scrollerOf, startExportLists, tabStops,
} from '../src/features/downloads/export-lists.js';
import { createMemoryStorage } from '../src/core/storage.js';
import { createLoader } from '../src/features/downloads/export-bar.js';
import { COLUMNS, csvField, exportFileName, guardFormula, toCsv, toTxt } from '../src/features/downloads/export-format.js';
import { SECTIONS } from '../src/features/sections.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(html, href) {
  const win = testWindow(href);
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

// One card of a profile's Following list, as drawn live: the picture link and the name link
// share an href, and the info line is the block after the name's block.
const card = (href, name, info = '') => `<div>
  <div><span><a aria-hidden="true" href="${href}" role="link" tabindex="-1"><img height="80" width="80" alt="" aria-hidden="true" src="https://scontent.example.invalid/p.jpg"><span></span><div role="none"></div></a></span></div>
  <div>
    <div><span><a href="${href}" role="link" tabindex="0"><span dir="auto">${name}</span></a></span></div>
    ${info ? `<div><span dir="auto"><div><div dir="auto">${info}</div></div></span></div>` : ''}
  </div>
  <div><div><div><div aria-expanded="false" aria-haspopup="dialog" aria-label="More options for ${name}" role="button" tabindex="0"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M5 14a2 2 0 1 0 0-4"></path></svg><div role="none"></div></div></div></div></div>
</div>`;
const profileMain = (cards) => `<div role="main"><div><h1>Pat Owner</h1><a href="/profile.php?id=1&amp;sk=following">Following</a></div><div class="list">${cards}</div></div>`;

// One edge of the Following list's data, as live.
const item = (id, name, url, info = '', type = 'User') => ({
  node: {
    id: 'YXBwX2l0ZW06MQ==',
    node: { __typename: type, id, is_verified: true, __isEntity: type, url },
    image_v2: { uri: 'https://scontent.example.invalid/a.jpg' },
    title: { text: name },
    subtitle_text: { ranges: [], text: info },
    url,
    actions_renderer: { __typename: 'TimelineAppCollectionItemFollowersListActionsRenderer', profile_actions: [{ __typename: 'ProfileActionManageFollower', profile_owner: { name, subscribe_status: 'IS_SUBSCRIBED', id } }] },
    __typename: 'TimelineAppCollectionItem',
  },
  cursor: 'AQHT1',
});
const followingPage = (...edges) => ({ data: { node: { pageItems: { edges, page_info: { has_next_page: true } } } } });

// One row of the blocked list's data, as live.
const blockedEdge = (id, name) => ({
  __typename: 'XFBUserBlockSettingBlockeesEdge',
  node: { id, gender: 'NEUTER', name, short_name: name, profile_picture: { uri: 'https://scontent.example.invalid/b.jpg' }, __typename: 'BlockedUser' },
  __isXFBPrivacyBlockSettingBlockeesEdge: 'XFBUserBlockSettingBlockeesEdge',
  cursor: 'AQHT2',
});

// The blocked list's dialog: a header with Back and Close, then rows of a name and Unblock.
const blockedRow = (name, label = 'Unblock') => `<div><div><img alt="" src="https://scontent.example.invalid/b.jpg"><span dir="auto">${name}</span></div><div role="button" tabindex="0"><span>${label}</span></div></div>`;
const blockedDialog = (rows, extra = '') => `<div role="dialog" aria-label="Block profiles and Pages"><div><div role="button" aria-label="Back" tabindex="0"><svg></svg></div><h2>Blocked</h2><div role="button" aria-label="Close" tabindex="0"><svg></svg></div></div>${extra}<div class="scroller" style="overflow-y: auto">${rows}</div></div>`;

const FOLLOWING = 'https://www.facebook.com/profile.php?id=1&sk=following';

function fakeRouter(href) {
  const listeners = new Set();
  return {
    href,
    current() { return { href: this.href }; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    go(next) { this.href = next; for (const listener of listeners) listener(); },
  };
}

// The feature on a page, with its rule, toasts and saved files caught.
function start(win, { href = win.location.href, net = true, on = true, storage = null, options = {} } = {}) {
  const rules = [];
  const toasts = [];
  const saved = [];
  const router = fakeRouter(href);
  const diagnostics = createDiagnostics();
  const actions = createActions();
  const state = { on };
  const timers = fakeTimers();
  const ctl = startExportLists({
    win, doc: win.document, router, diagnostics, actions: actions.for('exportLists'), storage, timers,
    net: net ? { transformResponses: (rule) => rules.push(rule) } : null,
    log: { warn() {}, error() {} },
    toast: (message, options) => toasts.push({ message, options }),
    enabled: () => state.on,
    settings: { subscribe() {} },
    option: (key) => options[key],
    now: () => new Date(2026, 10, 30, 9, 5),
    save: (blob, name) => saved.push({ blob, name }),
  });
  return { ctl, rule: rules[0], toasts, saved, router, diagnostics, actions, state, timers };
}

test('the feature is web only, off to start, in Downloads, and runs in content mode too', () => {
  assert.equal(exportLists.id, 'exportLists');
  assert.equal(exportLists.webOnly, true);
  assert.equal(exportLists.default, false);
  assert.equal(exportLists.section, 'downloads');
  assert.ok(!exportLists.needsPage);
  assert.ok(SECTIONS.some((section) => section.id === exportLists.section));
});

test('list addresses: the Friends tab lists, /me/following, Settings and Saved, and nothing else', () => {
  assert.deepEqual(listRoute(FOLLOWING), { kind: 'following', key: 'following:1:following' });
  assert.deepEqual(listRoute('https://www.facebook.com/me/following'), { kind: 'following', key: 'following:me:following' });
  // The address #21's reporter gave, which Facebook serves to some accounts: the same list.
  assert.deepEqual(listRoute('https://www.facebook.com/profile.php?id=1&sk=followings'), { kind: 'following', key: 'following:1:following' });
  assert.deepEqual(listRoute('https://www.facebook.com/Pat.Example/followings'), { kind: 'following', key: 'following:pat.example:following' });
  assert.deepEqual(listRoute('https://www.facebook.com/Pat.Example/followers'), { kind: 'followers', key: 'followers:pat.example:followers' });
  assert.deepEqual(listRoute('https://www.facebook.com/profile.php?id=1&sk=friends_mutual'), { kind: 'friends', key: 'friends:1:friends_mutual' });
  assert.deepEqual(listRoute('https://www.facebook.com/pat.example?sk=friends'), { kind: 'friends', key: 'friends:pat.example:friends' });
  assert.deepEqual(listRoute('https://www.facebook.com/settings/?tab=blocking'), { kind: 'blocked', key: 'blocked' });
  assert.deepEqual(listRoute('https://www.facebook.com/saved/'), { kind: 'saved', key: 'saved:' });
  assert.deepEqual(listRoute('https://www.facebook.com/saved/?list_id=42'), { kind: 'saved', key: 'saved:42' });
  for (const href of ['https://www.facebook.com/', 'https://www.facebook.com/profile.php?id=1', 'https://www.facebook.com/profile.php?id=1&sk=photos',
    'https://www.facebook.com/friends/list', 'https://www.facebook.com/groups/1/members', 'https://www.facebook.com/pat.example/about', 'https://example.com/me/following']) {
    assert.equal(listRoute(href), null, href);
  }
});

test("data: a Following item gives its type, id, name, link and info line, and Pages count as well as people", () => {
  const { people, blocked } = readLists(followingPage(
    item('100000000000001', 'Example Weather', 'https://www.facebook.com/ExampleWeather?__tn__=x'),
    item('100000000000002', 'Pat Example', 'https://www.facebook.com/profile.php?id=100000000000002&sk=about', 'Founder at Example Co'),
    item('100000000000003', 'Garden Club', 'https://www.facebook.com/GardenClub', '', 'Page'),
    // Another of the profile's collections (a photo) is no one to export.
    { __typename: 'TimelineAppCollectionItem', node: { __typename: 'Photo', id: '5' }, title: { text: 'A photo' }, url: 'https://www.facebook.com/photo/?fbid=5' },
  ));
  assert.deepEqual(blocked, []);
  assert.deepEqual(people, [
    { type: 'User', id: '100000000000001', name: 'Example Weather', link: 'https://www.facebook.com/ExampleWeather', info: '', collection: '' },
    { type: 'User', id: '100000000000002', name: 'Pat Example', link: 'https://www.facebook.com/profile.php?id=100000000000002', info: 'Founder at Example Co', collection: '' },
    { type: 'Page', id: '100000000000003', name: 'Garden Club', link: 'https://www.facebook.com/GardenClub', info: '', collection: '' },
  ]);
});

test('data: a blocked edge gives an id, a name and a profile link', () => {
  const answer = { data: { viewer: { blocking: { blockees: { edges: [blockedEdge('100000000000009', 'Loud News'), blockedEdge('100000000000010', 'Sam Spam')] } } } } };
  assert.deepEqual(readLists(answer).blocked, [
    { id: '100000000000009', name: 'Loud News', link: 'https://www.facebook.com/profile.php?id=100000000000009' },
    { id: '100000000000010', name: 'Sam Spam', link: 'https://www.facebook.com/profile.php?id=100000000000010' },
  ]);
  assert.ok(LIST_MARKERS.every((marker) => typeof marker === 'string'));
  assert.equal(rulesFor(JSON.stringify(answer), [{ markers: LIST_MARKERS }]).length, 1, 'the marker finds the blocked answer');
  assert.equal(rulesFor(JSON.stringify(followingPage(item('1', 'A', 'https://www.facebook.com/a'))), [{ markers: LIST_MARKERS }]).length, 1, 'and the Following one');
  assert.equal(rulesFor('{"__typename":"TimelineAppCollectionItemFollowersListActionsRenderer"}', [{ markers: LIST_MARKERS }]).length, 0, 'not a longer type name');
});

test('data: the same person sent twice, once nested in another copy, is on the list once', () => {
  const edge = item('100000000000001', 'Example Weather', 'https://www.facebook.com/ExampleWeather');
  const nested = { ...edge.node, extra: { again: structuredClone(edge.node) } };
  const found = readLists({ a: [edge, { node: nested }], b: structuredClone(edge) });
  assert.equal(found.people.length, 3, 'read where it sits, the copy inside the item not searched again');
  const book = createListBook();
  const here = { kind: 'following', key: 'following:1:following' };
  assert.equal(book.learn(found, here), 1);
  assert.equal(book.count(here.key), 1);
  const blocked = readLists({ edges: [blockedEdge('9', 'Sam Spam')], again: { node: blockedEdge('9', 'Sam Spam').node } });
  assert.equal(book.learn(blocked, null), 1);
  assert.equal(book.count('blocked'), 1);
});

test('the drawn cards give name, link and info line, and a card without an info line has none', () => {
  const win = page(profileMain(card('https://www.facebook.com/ExampleWeather?__cft__[0]=a&amp;__tn__=R', 'Example Weather')
    + card('https://www.facebook.com/profile.php?id=100000000000002', 'Pat Example', 'Founder at Example Co &amp; More')), FOLLOWING);
  const seen = new WeakMap();
  const main = win.document.querySelector('[role="main"]');
  assert.deepEqual(drawnPeople(main, seen), [
    { type: '', id: '', name: 'Example Weather', link: 'https://www.facebook.com/ExampleWeather', info: '' },
    { type: '', id: '100000000000002', name: 'Pat Example', link: 'https://www.facebook.com/profile.php?id=100000000000002', info: 'Founder at Example Co & More' },
  ]);
  assert.deepEqual(drawnPeople(main, seen), [], 'cards already read are skipped');
  // A picture whose name isn't drawn yet waits.
  const half = page('<div role="main"><div><a href="/x.y" aria-hidden="true" tabindex="-1"><img alt=""></a></div></div>', FOLLOWING);
  assert.deepEqual(drawnPeople(half.document.querySelector('[role="main"]')), []);
  assert.equal(personLink('/groups/1'), '');
  assert.equal(personLink('https://www.facebook.com/people/Pat-Example/100000000000002/?sk=x'), 'https://www.facebook.com/people/Pat-Example/100000000000002');
});

test("with Facebook's data coming in, only cards it sent count, and the data's fields win", () => {
  const book = createListBook();
  const here = { kind: 'following', key: 'following:1:following' };
  // Fetched before the address changed to the list: known, but not on it yet.
  book.learn(readLists(followingPage(item('100000000000001', 'Example Weather', 'https://www.facebook.com/ExampleWeather'))), null);
  assert.equal(book.count(here.key), 0);
  assert.equal(book.drawnPerson(here, { type: '', id: '', name: 'Example Weather', link: 'https://www.facebook.com/ExampleWeather', info: 'Weather news' }), 1);
  assert.equal(book.drawnPerson(here, { type: '', id: '', name: 'Suggested Person', link: 'https://www.facebook.com/suggested.person', info: '' }), 0, 'a card the data never sent stays out');
  assert.deepEqual(book.entries(here.key), [{ type: 'User', id: '100000000000001', name: 'Example Weather', link: 'https://www.facebook.com/ExampleWeather', info: 'Weather news' }]);
  // With no data at all (content mode), every drawn card counts.
  const bare = createListBook();
  assert.equal(bare.drawnPerson(here, { type: '', id: '', name: 'Suggested Person', link: 'https://www.facebook.com/suggested.person', info: '' }), 1);
});

test('csv: a header row, RFC 4180 quoting, a byte order mark and CRLF line ends', () => {
  const csv = toCsv('following', [
    { type: 'User', id: '1', name: 'Pat "PJ" Example', link: 'https://www.facebook.com/pat', info: 'Cook, baker\nand writer' },
    { type: 'Page', id: '2', name: 'Plain', link: 'https://www.facebook.com/plain', info: '' },
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv.slice(1), 'type,id,name,link,info\r\nUser,1,"Pat ""PJ"" Example",https://www.facebook.com/pat,"Cook, baker and writer"\r\nPage,2,Plain,https://www.facebook.com/plain,\r\n');
  assert.equal(toCsv('blocked', [{ id: '9', name: 'Sam', link: 'https://www.facebook.com/profile.php?id=9' }]).slice(1), 'id,name,link\r\n9,Sam,https://www.facebook.com/profile.php?id=9\r\n');
  assert.equal(toCsv('saved', [{ title: 'A, B', link: 'https://example.org/a' }]).slice(1), 'title,link\r\n"A, B",https://example.org/a\r\n');
  assert.deepEqual(COLUMNS.saved, ['title', 'link']);
  assert.equal(csvField('a\r\nb'), '"a\r\nb"');
  assert.throws(() => toCsv('nothing', []));
});

test('csv: a field a spreadsheet would run as a formula gets a quote in front', () => {
  for (const start of ['=', '+', '-', '@', '\t', '\r']) assert.equal(guardFormula(`${start}1+1`), `'${start}1+1`);
  assert.equal(guardFormula('1+1'), '1+1');
  assert.equal(guardFormula(''), '');
  const csv = toCsv('following', [{ type: 'User', id: '1', name: '=HYPERLINK("http://example.invalid","x")', link: 'https://www.facebook.com/a', info: '  @team' }]);
  assert.equal(csv.split('\r\n')[1], `User,1,"'=HYPERLINK(""http://example.invalid"",""x"")",https://www.facebook.com/a,'@team`);
  assert.equal(csvField('-5'), "'-5");
});

test('txt: a name and its link per line, links only for Saved, and the name alone when there is no link', () => {
  assert.equal(toTxt('following', [
    { name: 'Pat Example', link: 'https://www.facebook.com/pat' },
    { name: 'Two\nLines', link: 'https://www.facebook.com/two' },
  ]), 'Pat Example\thttps://www.facebook.com/pat\nTwo Lines\thttps://www.facebook.com/two\n');
  assert.equal(toTxt('saved', [{ title: 'A post', link: 'https://www.facebook.com/a/posts/1' }, { title: 'No link', link: '' }]), 'https://www.facebook.com/a/posts/1\n');
  assert.equal(toTxt('blocked', [{ id: '', name: 'Sam Spam', link: '' }]), 'Sam Spam\n');
  assert.equal(toTxt('blocked', []), '');
  assert.equal(exportFileName('following', 'csv', new Date(2026, 10, 3, 23, 59)), 'Facebook following 2026-11-03.csv');
});

test('the bar comes up on a list and stays away everywhere else', () => {
  const win = page(profileMain(card('https://www.facebook.com/ExampleWeather', 'Example Weather', 'Weather news')), 'https://www.facebook.com/');
  const { ctl, router } = start(win, { href: 'https://www.facebook.com/', net: false });
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, false, 'not on Home');
  router.go('https://www.facebook.com/profile.php?id=1');
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, false, "not on a profile's posts");
  router.go(FOLLOWING);
  ctl.refresh();
  assert.deepEqual(ctl.bar.state(), { shown: true, count: '1 on this list', buttons: ['Load all', 'Save .txt', 'Save .csv'], loading: false, label: 'Export this list', place: { bottom: '', maxWidth: '' } });
  assert.ok(win.document.querySelector('[data-hushfacebook-web="export"]'), 'its own box, at the end of the page');
  assert.equal(win.document.querySelector('[role="main"]').querySelector('[data-hushfacebook-web]'), null, "nothing goes into Facebook's markup");
  router.go('https://www.facebook.com/settings/?tab=blocking');
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, false, 'Settings without the blocked list open');
  assert.equal(win.document.querySelector('[data-hushfacebook-web="export"]'), null);
});

test('the bar goes when the switch goes off', () => {
  const win = page(profileMain(card('https://www.facebook.com/ExampleWeather', 'Example Weather')), FOLLOWING);
  const { ctl, state } = start(win, { net: false });
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, true);
  state.on = false;
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, false);
});

test("content mode: the blocked list's dialog is found by its rows of matching buttons, names only", () => {
  const rows = blockedRow('Loud News') + blockedRow('Sam Spam') + blockedRow('Pat Troll');
  const win = page(`<div role="main">Settings</div>${blockedDialog(rows)}`, 'https://www.facebook.com/settings/?tab=blocking');
  const { ctl, saved } = start(win, { net: false });
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, true);
  assert.equal(ctl.bar.state().count, '3 on this list');
  ctl.bar.press('csv');
  assert.equal(saved[0].name, 'Facebook blocked 2026-11-30.csv');
  assert.deepEqual(ctl.book.entries('blocked').map((entry) => entry.name), ['Loud News', 'Sam Spam', 'Pat Troll']);
  // The search for someone new to block looks the same, but has a text field.
  const search = page(blockedDialog(blockedRow('Ann', 'Block') + blockedRow('Bo', 'Block'), '<input type="search">'), 'https://www.facebook.com/settings/?tab=blocking');
  assert.deepEqual(sameLabelRows(search.document.querySelector('[role="dialog"]')), []);
  // One name twice is not a list.
  const twice = page(blockedDialog(blockedRow('Ann') + blockedRow('Ann')), 'https://www.facebook.com/settings/?tab=blocking');
  assert.deepEqual(sameLabelRows(twice.document.querySelector('[role="dialog"]')), []);
});

test("page mode: the blocked list comes from the data, and only a dialog showing those names gets the bar", async () => {
  const win = page(`<div role="main">Settings</div>${blockedDialog(blockedRow('Ann Other', 'Unblock') + blockedRow('Bo Other', 'Unblock'))}`, 'https://www.facebook.com/settings/?tab=blocking');
  const { ctl, rule, saved } = start(win);
  assert.equal(rule.match({ transport: 'json-parse' }), true);
  assert.equal(rule.match({ transport: 'fetch' }), false);
  assert.equal(rule.observe, true);
  const answer = { data: { edges: [blockedEdge('100000000000009', 'Loud News'), blockedEdge('100000000000010', 'Sam Spam')] } };
  assert.equal(rule.transform(answer), false, 'it only reads');
  assert.equal(answer.data.edges.length, 2);
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, false, 'another list of people (Block messages, say) gets no bar');
  win.document.querySelector('.scroller').insertAdjacentHTML('beforeend', blockedRow('Loud News') + blockedRow('Sam Spam'));
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, true);
  assert.equal(ctl.bar.state().count, '2 on this list', 'the names drawn without data are left out');
  ctl.bar.press('txt');
  assert.equal(saved[0].name, 'Facebook blocked 2026-11-30.txt');
  assert.equal(await saved[0].blob.text(), 'Loud News\thttps://www.facebook.com/profile.php?id=100000000000009\nSam Spam\thttps://www.facebook.com/profile.php?id=100000000000010\n');
  const found = findBlockedList(win.document, new Set(['Loud News']));
  assert.equal(found.fromData, true);
});

test('page mode: people come from the data that arrives on the list, and Save writes them', async () => {
  const win = page(profileMain(card('https://www.facebook.com/ExampleWeather', 'Example Weather', 'Weather news')), FOLLOWING);
  const { ctl, rule, saved, toasts, diagnostics } = start(win);
  rule.transform(followingPage(
    item('100000000000001', 'Example Weather', 'https://www.facebook.com/ExampleWeather'),
    item('100000000000002', 'Pat Example', 'https://www.facebook.com/profile.php?id=100000000000002', '=cmd|calc'),
  ));
  ctl.refresh();
  assert.equal(ctl.bar.state().count, '2 on this list', 'drawn or not yet drawn');
  ctl.bar.press('csv');
  assert.equal(saved[0].name, 'Facebook following 2026-11-30.csv');
  const bytes = new Uint8Array(await saved[0].blob.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'the file starts with the byte order mark (text() would hide it)');
  assert.equal(saved[0].blob.type, 'text/csv;charset=utf-8');
  assert.equal(await saved[0].blob.text(), 'type,id,name,link,info\r\n'
    + 'User,100000000000001,Example Weather,https://www.facebook.com/ExampleWeather,Weather news\r\n'
    + "User,100000000000002,Pat Example,https://www.facebook.com/profile.php?id=100000000000002,'=cmd|calc\r\n");
  assert.equal(toasts.at(-1).message, 'Saved Facebook following 2026-11-30.csv');
  assert.deepEqual(diagnostics.rows().find((row) => row.label === 'Lists to export'), { label: 'Lists to export', value: 'following 2', shareable: true });
});

// An item with the id Facebook gives it: base64 of app_item:<owner>:<app>:<collection>::<profile>.
const inCollection = (collection, id, name, url) => {
  const edge = item(id, name, url);
  edge.node.id = btoa(`app_item:1:2356318349:${collection}::${id}`);
  return edge;
};

test("page mode: friends Facebook fetches in the background stay off the Following list (live 2026-11-30)", () => {
  assert.equal(collectionOf(btoa('app_item:61594291470579:2356318349:33::100044360142537')), '61594291470579:2356318349:33');
  assert.equal(collectionOf('YXBwX2l0ZW06MQ=='), '', 'an id without the collection parts');
  assert.equal(collectionOf('not base64!'), '');
  const win = page(profileMain(card('https://www.facebook.com/ExampleWeather', 'Example Weather')), FOLLOWING);
  const { ctl, rule } = start(win);
  rule.transform(followingPage(
    inCollection(33, '100000000000001', 'Example Weather', 'https://www.facebook.com/ExampleWeather'),
    inCollection(33, '100000000000002', 'Pat Example', 'https://www.facebook.com/profile.php?id=100000000000002'),
  ));
  // The profile's Friends tab and places, fetched while Following is on screen.
  rule.transform(followingPage(
    inCollection(2, '100000000000003', 'Sam Friend', 'https://www.facebook.com/sam.friend'),
    inCollection(203, '104023459634857', 'Dayton, Ohio', 'https://www.facebook.com/pages/Dayton-Ohio/104023459634857'),
  ));
  ctl.refresh();
  assert.deepEqual(ctl.book.entries(listRoute(FOLLOWING).key).map((entry) => entry.name), ['Example Weather', 'Pat Example']);
  rule.transform(followingPage(
    inCollection(33, '100000000000004', 'Later Page', 'https://www.facebook.com/later.page'),
    inCollection(2, '100000000000005', 'Other Friend', 'https://www.facebook.com/other.friend'),
  ));
  ctl.refresh();
  assert.equal(ctl.bar.state().count, '3 on this list', 'a later page of Following joins, a later friend does not');
});

test('a profile following no one shows Check-ins below the list, and they never become the list', () => {
  const win = page(profileMain(card('https://www.facebook.com/pages/Dayton-Ohio/104023459634857', 'Dayton, Ohio')), FOLLOWING);
  const { ctl, rule } = start(win);
  rule.transform(followingPage(inCollection(203, '104023459634857', 'Dayton, Ohio', 'https://www.facebook.com/pages/Dayton-Ohio/104023459634857')));
  ctl.refresh();
  assert.equal(ctl.book.count(listRoute(FOLLOWING).key), 0);
});

test('#21: a Friends tab that draws only followed Pages (no friends) lists them, and never snapshots them as friends', async () => {
  const FRIENDS = 'https://www.facebook.com/profile.php?id=1&sk=friends';
  const win = page(profileMain(card('https://www.facebook.com/eBotoPH', 'e-Boto') + card('https://www.facebook.com/TheAtlantic', 'The Atlantic')), FRIENDS);
  const { ctl, rule, saved } = start(win, { options: { namesOnly: true } });
  rule.transform(followingPage(
    inCollection(33, '100000000000011', 'e-Boto', 'https://www.facebook.com/eBotoPH'),
    inCollection(33, '100000000000012', 'The Atlantic', 'https://www.facebook.com/TheAtlantic'),
    inCollection(203, '104023459634857', 'Dayton, Ohio', 'https://www.facebook.com/pages/Dayton-Ohio/104023459634857'),
  ));
  ctl.refresh();
  const key = listRoute(FRIENDS).key;
  assert.deepEqual(ctl.book.entries(key).map((entry) => entry.name), ['e-Boto', 'The Atlantic']);
  assert.equal(ctl.bar.state().count, '2 on this list');
  assert.match(ctl.book.collection(key), /:33$/);
  assert.equal(isOwnFriendsKey(key, { cookie: 'c_user=1' }, ctl.book.collection(key)), false, 'followed Pages are no friends snapshot');
  ctl.bar.press('txt');
  assert.equal(await saved[0].blob.text(), 'e-Boto\nThe Atlantic\n', 'Names only writes one name per line');
  assert.equal(toTxt('saved', [{ title: 'Garden tips', link: 'https://www.facebook.com/x' }], { namesOnly: true }), 'Garden tips\n');
});

test('#21: Number the cards puts each card\'s place on it, in the order drawn, and takes the numbers off when turned off', () => {
  const win = page(profileMain(card('https://www.facebook.com/a.page', 'A Page') + card('https://www.facebook.com/b.page', 'B Page')), FOLLOWING);
  const options = { numbers: true };
  const { ctl } = start(win, { net: false, options });
  ctl.refresh();
  const numbered = () => [...win.document.querySelectorAll(`[${NUMBER_ATTR}]`)].map((element) => element.getAttribute(NUMBER_ATTR));
  assert.deepEqual(numbered(), ['1', '2']);
  win.document.querySelector('.list').insertAdjacentHTML('beforeend', card('https://www.facebook.com/c.page', 'C Page'));
  ctl.refresh();
  assert.deepEqual(numbered(), ['1', '2', '3'], 'a card drawn later gets the next number');
  options.numbers = false;
  ctl.refresh();
  assert.deepEqual(numbered(), []);
  options.numbers = true;
  ctl.refresh();
  assert.deepEqual(numbered(), ['1', '2', '3'], 'cards already read get their numbers when it goes back on');
  assert.match(exportLists.css, new RegExp(`content: attr\\(${NUMBER_ATTR}\\)`));
});

test('#21: the bar can be dragged by its count, and stays on screen where it is dropped', () => {
  const win = page(profileMain(card('https://www.facebook.com/a.page', 'A Page')), FOLLOWING);
  const { ctl } = start(win, { net: false });
  ctl.refresh();
  const grip = ctl.bar.grip();
  const pointer = (type, x, y) => grip.dispatchEvent(new win.PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1 }));
  pointer('pointerdown', 10, 10);
  pointer('pointermove', 210, 310);
  pointer('pointerup', 210, 310);
  const { left, top } = ctl.bar.dropped();
  assert.ok(Number.parseFloat(left) >= 8 && Number.parseFloat(top) >= 8, `${left} ${top}`);
  pointer('pointermove', 5000, 5000);
  assert.deepEqual(ctl.bar.dropped(), { left, top }, 'moves only while held');
  pointer('pointerdown', 0, 0);
  pointer('pointermove', 100000, 100000);
  pointer('pointerup', 100000, 100000);
  assert.ok(Number.parseFloat(ctl.bar.dropped().left) <= win.innerWidth - 8, 'never past the window');
  ctl.refresh();
  assert.ok(ctl.bar.dropped().left, 'kept where it was dropped as the bar updates');
});

test('Save with nothing on the list says so and saves nothing', () => {
  const win = page('<div role="main"></div>', 'https://www.facebook.com/saved/');
  const { ctl, saved, toasts } = start(win, { net: false });
  ctl.refresh();
  assert.equal(ctl.bar.state().shown, true);
  ctl.bar.press('txt');
  assert.deepEqual(saved, []);
  assert.equal(toasts.at(-1).message, "There's nothing on this list yet.");
});

test('Saved: one item per card with its title, outside links out of the redirect, collections and posters left out', async () => {
  const main = `<div role="main">
    <div><a href="/saved/?list_id=1"><img alt=""></a><a href="/saved/?list_id=1">Recipes</a></div>
    <div class="items">
      <div><a href="https://www.facebook.com/examplepage/posts/pfbid0abc?__cft__[0]=x&amp;__tn__=R"><img alt=""></a>
        <div><a href="https://www.facebook.com/examplepage/posts/pfbid0abc?__cft__[0]=y"><span>Garden tips</span></a>
        <div>Post · Saved from <a href="https://www.facebook.com/examplepage">Example Page</a>'s <a href="https://www.facebook.com/examplepage/posts/pfbid0abc">post</a></div></div>
        <div role="button" aria-label="More"><svg></svg></div></div>
      <div><a href="https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2Farticle%3Ffbclid%3Dabc&amp;h=AT0"><img alt=""></a>
        <div><a href="https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2Farticle%3Ffbclid%3Dabc&amp;h=AT0">An article</a>
        <div>Link · Saved from <a href="https://www.facebook.com/pat.example">Pat</a>'s <a href="https://www.facebook.com/pat.example/posts/123">post</a></div></div></div>
      <div><a href="https://www.facebook.com/pat.example"><img alt=""></a><a href="https://www.facebook.com/watch/?v=123&amp;__tn__=x">A video</a></div>
    </div></div>`;
  const win = page(main, 'https://www.facebook.com/saved/');
  assert.deepEqual(savedItems(win.document.querySelector('[role="main"]')), [
    { title: 'Garden tips', link: 'https://www.facebook.com/examplepage/posts/pfbid0abc' },
    { title: 'An article', link: 'https://example.org/article' },
    { title: 'A video', link: 'https://www.facebook.com/watch/?v=123' },
  ]);
  const { ctl, saved } = start(win, { net: false });
  ctl.refresh();
  assert.equal(ctl.bar.state().count, '3 on this list');
  ctl.bar.press('txt');
  assert.equal(await saved[0].blob.text(), 'https://www.facebook.com/examplepage/posts/pfbid0abc\nhttps://example.org/article\nhttps://www.facebook.com/watch/?v=123\n');
  assert.equal(savedLink('https://www.facebook.com/groups/1/'), '');
  assert.equal(savedLink('https://www.facebook.com/groups/1/posts/2/'), 'https://www.facebook.com/groups/1/posts/2/');
  assert.equal(savedLink('https://m.facebook.com/events/5'), 'https://www.facebook.com/events/5');
  assert.equal(savedLink('javascript:void(0)'), '');
});

// Timers the loop runs on, ticked by hand.
function fakeTimers() {
  let next = 0;
  let clock = 0;
  const jobs = new Map();
  return {
    set: (fn, ms) => { jobs.set(++next, { fn, at: clock + ms }); return next; },
    clear: (id) => jobs.delete(id),
    tick(ms) {
      const end = clock + ms;
      for (;;) {
        const due = [...jobs.entries()].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        jobs.delete(due[0]);
        clock = due[1].at;
        due[1].fn();
      }
      clock = end;
    },
    pending: () => jobs.size,
  };
}

test('Load all scrolls until two quiet rounds bring nothing new, then says so', () => {
  const timers = fakeTimers();
  let more = 2;
  let scrolls = 0;
  const counts = [1];
  const loader = createLoader({
    timers,
    scroll() {
      scrolls++;
      if (more-- > 0) counts.push(counts.at(-1) + 3);
    },
    measure: () => ({ count: counts.at(-1), height: counts.at(-1) * 100 }),
    onDone: (reason) => counts.push(reason),
  });
  loader.start();
  assert.equal(scrolls, 1, 'the first scroll goes at once');
  timers.tick(2000);
  timers.tick(2000);
  assert.equal(loader.running(), true, 'still growing');
  timers.tick(2000);
  assert.equal(loader.running(), true, 'one quiet round is not enough');
  timers.tick(2000);
  assert.equal(loader.running(), false);
  assert.equal(counts.at(-1), 'done');
  assert.equal(scrolls, 4);
  assert.equal(timers.pending(), 0);
});

test('Load all on the page: Stop ends it, the button flips back, and a finished load says how many', () => {
  const timers = fakeTimers();
  const win = page(profileMain(card('https://www.facebook.com/a.one', 'A One')), FOLLOWING);
  let added = 0;
  let scrolls = 0;
  win.scrollTo = () => {
    scrolls++;
    if (added >= 4) return;
    added += 2;
    win.document.querySelector('.list').insertAdjacentHTML('beforeend', card(`https://www.facebook.com/p.${added}`, `P ${added}`) + card(`https://www.facebook.com/q.${added}`, `Q ${added}`));
  };
  const toasts = [];
  const ctl = startExportLists({
    win, doc: win.document, router: fakeRouter(FOLLOWING), net: null, timers, toast: (message) => toasts.push(message),
    enabled: () => true, now: () => new Date(2026, 10, 30), save: () => {},
  });
  ctl.refresh();
  ctl.bar.press('load');
  assert.equal(ctl.loading(), true);
  assert.equal(ctl.bar.state().buttons[0], 'Stop');
  assert.equal(ctl.bar.state().loading, true);
  timers.tick(2000);
  assert.equal(ctl.bar.state().count, '3 on this list');
  ctl.bar.press('load');
  assert.equal(ctl.loading(), false, 'Stop stops it');
  assert.equal(ctl.bar.state().buttons[0], 'Load all');
  const before = scrolls;
  timers.tick(10000);
  assert.equal(scrolls, before, 'no more scrolling after Stop');
  assert.deepEqual(toasts, [], 'a stop needs no notice');

  ctl.bar.press('load');
  timers.tick(20000);
  assert.equal(ctl.loading(), false);
  assert.equal(ctl.bar.state().count, '5 on this list');
  assert.deepEqual(toasts, ['Nothing more to load. 5 on this list.']);
});

test('Load all stops when the list goes away', () => {
  const timers = fakeTimers();
  const win = page(profileMain(card('https://www.facebook.com/a.one', 'A One')), FOLLOWING);
  win.scrollTo = () => {};
  const router = fakeRouter(FOLLOWING);
  const toasts = [];
  const ctl = startExportLists({ win, doc: win.document, router, net: null, timers, toast: (message) => toasts.push(message), enabled: () => true });
  ctl.refresh();
  ctl.bar.press('load');
  router.go('https://www.facebook.com/');
  timers.tick(2000);
  assert.equal(ctl.loading(), false);
  assert.equal(ctl.bar.state().shown, false);
  assert.deepEqual(toasts, []);
});

test("the blocked list's dialog scrolls its own box, and Tab steps from the dialog to the bar and back", () => {
  const timers = fakeTimers();
  const win = page(blockedDialog(blockedRow('Loud News') + blockedRow('Sam Spam')), 'https://www.facebook.com/settings/?tab=blocking');
  const dialog = win.document.querySelector('[role="dialog"]');
  const box = win.document.querySelector('.scroller');
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 900 });
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 400 });
  assert.equal(scrollerOf(box.querySelector('span'), dialog, win), box);
  assert.equal(scrollerOf(dialog.querySelector('h2'), dialog, win), null);

  const ctl = startExportLists({ win, doc: win.document, router: fakeRouter(win.location.href), net: null, timers, enabled: () => true });
  ctl.refresh();
  assert.equal(ctl.surface().scroller, box);
  ctl.bar.press('load');
  assert.equal(box.scrollTop, 900, 'the box, not the window');
  ctl.bar.press('load');

  const stops = tabStops(dialog);
  assert.deepEqual(stops.map((stop) => stop.getAttribute('aria-label') ?? stop.textContent), ['Back', 'Close', 'Unblock', 'Unblock']);
  const tab = (shiftKey = false) => {
    const event = new win.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
    ctl.onKey(event);
    return event.defaultPrevented;
  };
  stops.at(-1).focus();
  assert.equal(tab(), true);
  assert.equal(ctl.bar.focused(), 'first', "from the dialog's last control to the bar");
  ctl.bar.focus('last');
  assert.equal(tab(), true);
  assert.equal(win.document.activeElement, stops[0], "from the bar's last button back into the dialog");
  assert.equal(tab(true), true);
  assert.equal(ctl.bar.focused(), 'last', 'Shift+Tab goes the other way');
  stops[1].focus();
  assert.equal(tab(), false, 'Tab in the middle of the dialog is left alone');
});

test("the card's links open each list, and Diagnostics counts what each list holds", () => {
  const win = page('<div role="main"></div>', 'https://www.facebook.com/');
  const { actions, diagnostics, rule } = start(win);
  const { items } = actions.links('exportLists');
  assert.deepEqual(items.map((entry) => entry.href), [
    'https://www.facebook.com/me/following', 'https://www.facebook.com/me/followers', 'https://www.facebook.com/me/friends',
    'https://www.facebook.com/settings/?tab=blocking', 'https://www.facebook.com/saved/',
  ]);
  assert.ok(items.every((entry) => entry.label));
  assert.equal(diagnostics.rows().find((row) => row.label === 'Lists to export').value, 'none yet');
  rule.transform({ edges: [blockedEdge('9', 'Sam Spam')] });
  assert.equal(diagnostics.rows().find((row) => row.label === 'Lists to export').value, 'blocked 1');
});

test('the refresh waits a moment after a change on the page', () => {
  const timers = fakeTimers();
  const win = page(profileMain(card('https://www.facebook.com/a.one', 'A One')), FOLLOWING);
  const ctl = startExportLists({ win, doc: win.document, router: fakeRouter(FOLLOWING), net: null, timers, enabled: () => true });
  assert.equal(ctl.bar.state().shown, false);
  timers.tick(REFRESH_MS);
  assert.equal(ctl.bar.state().shown, true, 'the first look comes once the body is there');
});

test("the bar keeps clear of the blocked list's dialog and its close button (live 2026-11-30)", () => {
  const win = page(`<div role="main">Settings</div>${blockedDialog(blockedRow('Loud News') + blockedRow('Sam Spam'))}`, 'https://www.facebook.com/settings/?tab=blocking');
  const dialog = win.document.querySelector('[role="dialog"]');
  let rect = { left: 526, right: 1074, top: 56, bottom: 1000 };
  dialog.getBoundingClientRect = () => rect;
  win.happyDOM.setViewport({ width: 1600, height: 1000 });
  const { ctl } = start(win, { net: false });
  ctl.refresh();
  assert.deepEqual(ctl.bar.state().place, { bottom: '', maxWidth: '494px' }, 'in the room past the dialog, wrapping to fit');
  rect = { left: 176, right: 724, top: 56, bottom: 1000 };
  win.happyDOM.setViewport({ width: 900, height: 1000 });
  win.dispatchEvent(new win.Event('resize'));
  assert.deepEqual(ctl.bar.state().place, { bottom: '16px', maxWidth: '' }, 'too narrow beside it: the bottom corner');
  const following = page(profileMain(card('https://www.facebook.com/a.one', 'A One')), FOLLOWING);
  const people = start(following, { net: false }).ctl;
  people.refresh();
  assert.deepEqual(people.bar.state().place, { bottom: '', maxWidth: '' }, 'a list on the page keeps the top corner');
});

test("the export bar follows Facebook's light and dark theme", async () => {
  const win = page(profileMain(card('https://www.facebook.com/a.one', 'A One')), FOLLOWING);
  win.document.documentElement.classList.add('__fb-light-mode');
  const { ctl } = start(win, { net: false });
  ctl.refresh();
  const host = win.document.querySelector('[data-hushfacebook-web="export"]');
  assert.equal(host?.dataset.theme, 'light');
  win.document.documentElement.classList.remove('__fb-light-mode');
  win.document.documentElement.classList.add('__fb-dark-mode');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(host?.dataset.theme, undefined);
});

test('export bar detaches resize listener when beside clears or bar is removed', () => {
  const win = page(`<div role="main">Settings</div>${blockedDialog(blockedRow('Sam Spam'))}`, 'https://www.facebook.com/settings/?tab=blocking');
  const dialog = win.document.querySelector('[role="dialog"]');
  let rects = 0;
  dialog.getBoundingClientRect = () => { rects++; return { left: 526, right: 1074, top: 56, bottom: 1000 }; };
  win.happyDOM.setViewport({ width: 1600, height: 1000 });
  const { ctl } = start(win, { net: false });
  ctl.bar.show({ count: 1, loading: false, beside: dialog });
  const afterShow = rects;
  win.dispatchEvent(new win.Event('resize'));
  assert.ok(rects > afterShow, 'resize runs place() while beside is active');

  // Switching to beside: null without hiding detaches resize.
  ctl.bar.show({ count: 1, loading: false, beside: null });
  const afterClear = rects;
  win.dispatchEvent(new win.Event('resize'));
  assert.equal(rects, afterClear, 'resize detached when beside cleared');

  // Re-attaching beside and calling remove() also detaches resize.
  ctl.bar.show({ count: 1, loading: false, beside: dialog });
  ctl.bar.remove();
  const afterRemove = rects;
  win.dispatchEvent(new win.Event('resize'));
  assert.equal(rects, afterRemove, 'resize detached on remove()');
});

test('friends snapshot diff identifies accounts absent since the previous snapshot, enforces caps, and verifies ownership', () => {
  const prev = buildFriendsSnapshot([
    { id: '101', name: 'Alice', link: 'https://www.facebook.com/profile.php?id=101' },
    { id: '102', name: 'Bob', link: 'https://www.facebook.com/bob' },
    { id: '103', name: 'Carol', link: 'https://www.facebook.com/carol' },
  ], 1000);
  // profileLink(id) is compacted to '' on disk and hydrated back on diff.
  assert.equal(prev.list[0].link, '');
  const removed = diffFriendsSnapshot(prev, [
    { id: '101', name: 'Alice Renamed', link: 'https://www.facebook.com/profile.php?id=101' },
    { id: '103', name: 'Carol', link: 'https://www.facebook.com/carol' },
  ]);
  assert.deepEqual(removed, [{ id: '102', name: 'Bob', link: 'https://www.facebook.com/bob' }]);
  assert.deepEqual(diffFriendsSnapshot(prev, [
    { id: '102', name: 'Bob', link: 'https://www.facebook.com/bob' },
    { id: '103', name: 'Carol', link: 'https://www.facebook.com/carol' },
  ]), [{ id: '101', name: 'Alice', link: 'https://www.facebook.com/profile.php?id=101' }], 'omitted profileLink is hydrated on export');

  // Enforces both maxFriends and maxBytes caps cleanly.
  const many = Array.from({ length: 5050 }, (_, i) => ({ id: String(i + 1), name: `User ${i}`, link: `https://www.facebook.com/profile.php?id=${i + 1}` }));
  const capped = buildFriendsSnapshot(many, 2000);
  assert.ok(capped.list.length <= 5000);
  assert.ok(Buffer.byteLength(JSON.stringify(capped)) <= 393_216);
  const tight = buildFriendsSnapshot(many, 2000, { maxBytes: 512 });
  assert.ok(tight.list.length > 0 && tight.list.length < 30);
  assert.ok(Buffer.byteLength(JSON.stringify(tight)) <= 512);

  assert.equal(isOwnFriendsKey('friends:1:friends', { cookie: 'c_user=1' }), true);
  assert.equal(isOwnFriendsKey('friends:me:friends', { cookie: 'c_user=1' }), true);
  assert.equal(isOwnFriendsKey('friends:2:friends', { cookie: 'c_user=1' }), false, 'another numeric profile is not snapshotted');
  assert.equal(isOwnFriendsKey('friends:janedoe:friends', { cookie: 'c_user=1' }), false, 'vanity profile without matching collection or header link is not snapshotted');
  assert.equal(isOwnFriendsKey('friends:myhandle:friends', { cookie: 'c_user=1' }, '1:2356318349:2'), true, 'vanity profile with own collection is snapshotted');
  assert.equal(isOwnFriendsKey('friends:janedoe:friends', { cookie: 'c_user=1' }, '2:2356318349:2'), false, 'vanity profile with other owner collection is rejected');
  assert.equal(isOwnFriendsKey('friends:myhandle:friends', { cookie: 'c_user=1', querySelector: (sel) => (sel.includes('/friends/requests') ? {} : null) }), true, 'content-mode vanity profile with own /friends/requests link is snapshotted');
  assert.equal(isOwnFriendsKey('friends:me:friends', { cookie: '' }), false, 'signed-out browsing is not snapshotted');
  assert.equal(isOwnFriendsKey('friends:1:friends_mutual', { cookie: 'c_user=1' }), false, 'partial sub-list is not snapshotted');
  assert.equal(isOwnFriendsKey('friends:2:friends', { cookie: 'c_user=2' }, '', '1'), false, 'account mismatch after switch is rejected');
});

test('completing Load all on Friends saves a snapshot, detects in-tab removal, handles zero-removed, stop, disable, and account switch', async () => {
  const FRIENDS = 'https://www.facebook.com/profile.php?id=1&sk=friends';
  const storage = createMemoryStorage();
  const listeners = new Map();
  let switchHandler = null;
  const wrappedStorage = {
    get: (...a) => storage.get(...a),
    set: (...a) => storage.set(...a),
    remove: (...a) => storage.remove(...a),
    onChange(key, fn) { listeners.set(key, fn); },
    onAccountChange(fn) { switchHandler = fn; },
  };

  // Run 1: initial snapshot with 2 friends (Stop early does NOT save a partial snapshot).
  const win1 = page(profileMain(card('https://www.facebook.com/alice', 'Alice') + card('https://www.facebook.com/bob', 'Bob')), FRIENDS);
  win1.document.cookie = 'c_user=1';
  const run1 = start(win1, { net: false, storage: wrappedStorage });
  run1.ctl.refresh();
  run1.ctl.bar.press('load');
  run1.ctl.bar.press('load'); // Stop early
  assert.equal(storage.get(FRIENDS_SNAPSHOT_KEY), undefined, 'stopping Load all early never saves a partial snapshot');

  // Complete Load all -> saves initial snapshot.
  run1.ctl.bar.press('load');
  for (let i = 0; i < 6; i++) run1.timers.tick(5000);
  await Promise.resolve();
  assert.equal(storage.get(FRIENDS_SNAPSHOT_KEY).list.length, 2);
  assert.match(run1.toasts.at(-1).message, /Saved friends snapshot \(2\)/);

  // Run again with identical list -> zero-removed toast.
  run1.ctl.bar.press('load');
  for (let i = 0; i < 6; i++) run1.timers.tick(5000);
  await Promise.resolve();
  assert.match(run1.toasts.at(-1).message, /No friends left since your last snapshot\. 2 on this list\./);

  // Unfriend Bob in-place in the SAME tab and run Load all again -> book resets and detects Bob gone!
  win1.document.querySelector('[role="main"]').innerHTML = card('https://www.facebook.com/alice', 'Alice');
  run1.ctl.bar.press('load');
  for (let i = 0; i < 6; i++) run1.timers.tick(5000);
  await Promise.resolve();
  assert.deepEqual(run1.ctl.removed().map((e) => e.name), ['Bob']);
  assert.match(run1.toasts.at(-1).message, /1 friend is no longer on your list\./);
  run1.ctl.bar.press('removed');
  assert.equal(run1.saved.length, 1);
  assert.match(run1.saved[0].name, /^Facebook removed-friends 2026-11-30\.csv$/);
  const csv = await run1.saved[0].blob.text();
  assert.match(csv, /Bob/);

  // Disabling Export lists clears stale removed state.
  run1.state.on = false;
  run1.ctl.refresh();
  assert.deepEqual(run1.ctl.removed(), []);
  run1.state.on = true;

  // Cross-tab snapshot change clears in-tab removed button.
  listeners.get(FRIENDS_SNAPSHOT_KEY)?.();
  assert.deepEqual(run1.ctl.removed(), []);

  // Clear friends snapshot action removes the snapshot.
  const clearAction = run1.actions.list('exportLists').find((action) => action.label === 'Clear friends snapshot');
  assert.ok(clearAction, 'Clear friends snapshot action is offered when a snapshot exists');
  await clearAction.run();
  assert.equal(storage.get(FRIENDS_SNAPSHOT_KEY), undefined);
  assert.equal(run1.actions.list('exportLists').some((action) => action.label === 'Clear friends snapshot'), false);

  // Account switch blocks further snapshot saves and false toasts.
  switchHandler?.();
  win1.document.cookie = 'c_user=2';
  const beforeToasts = run1.toasts.length;
  run1.ctl.refresh();
  run1.ctl.bar.press('load');
  for (let i = 0; i < 6; i++) run1.timers.tick(5000);
  await Promise.resolve();
  assert.equal(storage.get(FRIENDS_SNAPSHOT_KEY), undefined, 'no snapshot saved after account switch');
  assert.doesNotMatch(run1.toasts[beforeToasts]?.message ?? '', /Saved friends snapshot/);
});
