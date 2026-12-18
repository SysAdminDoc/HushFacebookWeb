// Hide old posts (#20), against feed answers captured from facebook.com (scrubbed, so their times
// are stand-ins, set here on a copy): Home's first page fetched, a share streamed in after it, and
// the first screen inline in the page.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { fixtureLines, parseLine } from './helpers/fixtures.js';
import { walk } from '../src/core/json-walk.js';
import { rulesFor, transformDocumentLine } from '../src/core/net/payload.js';
import { storyFields } from '../src/core/filters/story.js';
import hideOldPosts, { AGES, DAY, DEFAULT_AGE, MARKERS, ageDays, cutoffFor, feedOf, hideOldDrawn, oldPostsRule, pruneOld, storyTime } from '../src/features/feed/hide-old-posts.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const NOW = 1_800_000_000;
const FRESH = NOW - 3600;
const OLD = NOW - 10 * DAY;
const HOME = { type: 'home', path: '/', href: 'https://www.facebook.com/', permalink: false };
const FETCHED = { transport: 'xhr', method: 'POST', url: '', host: 'www.facebook.com', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
const INLINE = { transport: 'json-parse', method: '', url: '', host: '', path: '', friendlyName: '' };

// Every time in a story set to others, then the story's own (and its header's) to own.
function retime(node, own, others = own) {
  walk(node, (value) => {
    if (!Array.isArray(value) && 'creation_time' in value) value.creation_time = others;
  });
  node.creation_time = own;
  if (node.comet_sections?.timestamp?.story) node.comet_sections.timestamp.story.creation_time = own;
  return node;
}

const rule = ({ on = () => true, days = 3, route = () => HOME, onDrop, onDrawn, diagnostics } = {}) => oldPostsRule({
  enabled: on, cutoff: () => cutoffFor(days, NOW), days: () => days, route, onDrop, onDrawn, diagnostics,
});
const run = (doc, rules, ctx = FETCHED) => JSON.parse(transformDocumentLine(JSON.stringify(doc), rules, ctx));

async function feed() {
  const [first, share] = (await fixtureLines('CometNewsFeedPaginationQuery.jsonl')).map(parseLine);
  return { first, share };
}
const edgeOf = (doc) => doc.data.viewer.news_feed.edges[0];

test("an old story's edge loses what Facebook draws and keeps its cursor, so paging goes on", async () => {
  const { first } = await feed();
  retime(edgeOf(first).node, OLD);
  const before = edgeOf(first);
  const drops = [];
  const decisions = [];
  const out = edgeOf(run(first, [rule({ onDrop: (n) => drops.push(n), diagnostics: { decide: (d) => decisions.push(d) } })]));
  assert.equal(out.node, undefined);
  assert.equal(out.rendering_strategy, undefined);
  assert.equal(out.cursor, before.cursor);
  assert.deepEqual(Object.keys(out), Object.keys(before).filter((key) => key !== 'node' && key !== 'rendering_strategy'), 'every other key stays');
  assert.deepEqual(drops, [1]);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].rule, 'Old');
  assert.equal(decisions[0].signal, 'over 3 days');
  assert.equal(decisions[0].layer, 'data');
  assert.equal(decisions[0].post, before.node.post_id ?? before.node.id);
});

test('a story newer than the age picked is left exactly as it came', async () => {
  const { first } = await feed();
  retime(edgeOf(first).node, FRESH, OLD);
  const line = JSON.stringify(first);
  let dropped = 0;
  assert.equal(transformDocumentLine(line, [rule({ onDrop: () => dropped++ })], FETCHED), line);
  assert.equal(dropped, 0);
  assert.equal(storyTime(edgeOf(first).node), FRESH);
});

test("a share counts from when it was shared, never from the post it shares", async () => {
  const { share } = await feed();
  assert.ok(share.data.node.attached_story, 'the capture is a share');
  const oldShare = structuredClone(share);
  retime(oldShare.data.node, OLD, FRESH);
  assert.equal(run(oldShare, [rule()]).data.node, undefined, 'an old share of a new post goes');
  const newShare = structuredClone(share);
  retime(newShare.data.node, FRESH, OLD);
  assert.ok(run(newShare, [rule()]).data.node, 'a new share of an old post stays');
});

test("Home's first screen keeps its edges, and the page gets every drawn story's place, time and posters", async () => {
  const [inline, streamed] = (await fixtureLines('home-data-sjs.jsonl')).map(parseLine);
  // Feed edges: a cursor, and a node until one is taken out.
  const edgesOf = (doc) => {
    const found = [];
    walk(doc, (value) => {
      if (!Array.isArray(value) && typeof value.cursor === 'string' && 'deduplication_key' in value) found.push(value);
    });
    return found;
  };
  const [drawnEdge] = edgesOf(inline);
  retime(drawnEdge.node, OLD);
  const posters = storyFields(drawnEdge.node).posters;
  const drawn = [];
  let dropped = 0;
  const rules = [rule({ onDrawn: (stories) => drawn.push(...stories), onDrop: (n) => { dropped += n; } })];
  const out = run(inline, rules, INLINE);
  assert.ok(edgesOf(out)[0].node, 'the drawn edge keeps its node, or React throws #418');
  assert.deepEqual(drawn, [{ place: 1, time: OLD, posters }]);
  assert.equal(dropped, 0);

  // The next edge, streamed in inline with a path of its own, is React's to draw, so it goes.
  const [next] = edgesOf(streamed);
  retime(next.node, OLD);
  const [gone] = edgesOf(run(streamed, rules, INLINE));
  assert.equal(gone.node, undefined);
  assert.equal(gone.cursor, next.cursor);
  assert.equal(dropped, 1);
  assert.equal(drawn.length, 1, 'and is no drawn place');

  // Without a page to hide it on, the drawn edge still stays.
  const bare = run(inline, [rule()], INLINE);
  assert.ok(edgesOf(bare)[0].node);
});

test('a fetched answer parsed by the page is never taken for the first screen', async () => {
  const { first } = await feed();
  retime(edgeOf(first).node, OLD);
  const drawn = [];
  const out = run(first, [rule({ onDrawn: (stories) => drawn.push(...stories) })], INLINE);
  assert.equal(edgeOf(out).node, undefined, 'dropped, whatever the answer is called');
  assert.deepEqual(drawn, []);
});

test('the cutoff follows the age picked, and an unknown one falls back to 3 days', () => {
  assert.deepEqual(AGES, [1, 3, 7, 30]);
  for (const days of AGES) assert.equal(cutoffFor(days, NOW), NOW - days * DAY);
  assert.equal(cutoffFor('7', NOW), NOW - 7 * DAY, 'as stored');
  assert.equal(ageDays(2), DEFAULT_AGE);
  assert.equal(ageDays(undefined), 3);
  const [option] = hideOldPosts.options;
  assert.equal(option.default, 3);
  assert.deepEqual(option.choices.map((choice) => [choice.value, choice.label]), [[1, '1 day'], [3, '3 days'], [7, '7 days'], [30, '30 days']]);

  // One story 2 days old: gone at 1 day, kept at 3.
  const edge = () => ({ cursor: 'c', node: { __typename: 'Story', id: 's', creation_time: NOW - 2 * DAY, comet_sections: {} } });
  const doc = (e) => ({ data: { viewer: { news_feed: { edges: [e] } } }, extensions: {} });
  assert.equal(run(doc(edge()), [rule({ days: 1 })]).data.viewer.news_feed.edges[0].node, undefined);
  assert.ok(run(doc(edge()), [rule({ days: 3 })]).data.viewer.news_feed.edges[0].node);
});

test('switched off, or away from Home, nothing changes', async () => {
  const { first } = await feed();
  retime(edgeOf(first).node, OLD);
  const line = JSON.stringify(first);
  assert.equal(transformDocumentLine(line, [rule({ on: () => false })], FETCHED), line, 'off');
  assert.equal(transformDocumentLine(line, [rule()], { ...FETCHED, friendlyName: 'GroupsCometCrossGroupFeedPaginationQuery' }), line, 'the groups feed');
  const groups = { type: 'groups', path: '/groups/feed/', href: 'https://www.facebook.com/groups/feed/', permalink: false };
  assert.equal(transformDocumentLine(line, [rule({ route: () => groups })], INLINE), line, 'inline on the groups feed');
  const post = { ...HOME, permalink: true };
  assert.equal(transformDocumentLine(line, [rule({ route: () => post })], INLINE), line, 'a post opened by its link');
  assert.deepEqual(rulesFor(line, [rule()]).length, 1, 'feed answers get past the prefilter');
  assert.deepEqual(MARKERS, ['"creation_time":']);
});

test("units with no time of their own and anything inside a story stay", () => {
  const nested = { cursor: 'inner', node: { __typename: 'Story', id: 'n', creation_time: OLD, comet_sections: {} } };
  const doc = {
    data: { viewer: { news_feed: { edges: [
      { cursor: 'p', node: { __typename: 'PaginatedPeopleYouMayKnowFeedUnit', id: 'pymk' } },
      { cursor: 'r', node: { __typename: 'Story', id: 'reels', comet_sections: {} } },
      { cursor: 'f', node: { __typename: 'Story', id: 'f', creation_time: FRESH, comet_sections: { feedback: { edges: [nested] } } } },
    ] } } },
    extensions: {},
  };
  assert.equal(pruneOld(doc, cutoffFor(3, NOW)), 0);
  assert.ok(nested.node, "a fresh story's own edges aren't feed edges");
  assert.equal(storyTime({ __typename: 'Story', comet_sections: { timestamp: { story: { creation_time: OLD } } } }), OLD, "the header's time when the story leaves its own out");
  assert.equal(storyTime({ __typename: 'Story', creation_time: OLD }), null, 'not a feed story');
});

// A Home post as drawn: its place, then the poster's name in the heading.
const homePost = (place, name, id) => `<div id="${id}" aria-posinset="${place}"><h4><a href="/someone">${name}</a></h4><div>Hello</div></div>`;

test('the page hides a drawn post that is too old by its place, and shows it again for a longer age', () => {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  const listeners = new Map();
  const current = [];
  const posts = {
    on: (event, fn) => {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
    current: () => current,
  };
  const add = (html) => {
    const box = win.document.createElement('div');
    box.innerHTML = html;
    win.document.body.append(box);
    const element = box.firstElementChild;
    current.push({ element });
    listeners.get('post/add')({ element });
    return element;
  };
  const hidden = new Map();
  const names = [];
  const hider = {
    hide: (element, reason, detail, signal, name) => {
      names.push(typeof name === 'function' ? name() : name);
      hidden.set(element.id, reason);
      return true;
    },
    showAll: (reason) => {
      for (const [id, why] of hidden) if (why === reason) hidden.delete(id);
    },
  };
  let days = 3;
  let on = true;
  let route = HOME;
  let counted = 0;
  const page = hideOldDrawn({
    posts, hider, router: { current: () => route }, enabled: () => on, cutoff: () => cutoffFor(days, NOW),
    name: () => 'Old post', onHide: () => counted++, schedule: () => 0, cancel: () => {},
  });
  add(homePost(1, 'Sam Example', 'first'));
  add(homePost(2, 'Pat Friend', 'second'));
  add(homePost(3, 'Lee Other', 'third'));
  assert.equal(hidden.size, 0, 'nothing before the data says when they went up');
  page.onDrawn([
    { place: 1, time: NOW - 5 * DAY, posters: ['Sam Example'] },
    { place: 2, time: FRESH, posters: ['Pat Friend'] },
    { place: 3, time: OLD, posters: ['Someone Else'] },
  ]);
  assert.deepEqual([...hidden.keys()], ['first'], "the 5 day old post goes, the new one stays, and a post that isn't the drawn one stays");
  assert.deepEqual(names, ['Old post']);
  assert.equal(counted, 1);

  days = 7;
  page.recheck();
  assert.equal(hidden.size, 0, 'back at 7 days');
  days = 1;
  page.recheck();
  assert.deepEqual([...hidden.keys()], ['first'], 'gone again at 1 day');
  assert.equal(counted, 1, 'counted once');
  on = false;
  page.recheck();
  assert.equal(hidden.size, 0, 'switched off, it comes back');

  on = true;
  route = { ...HOME, href: 'https://www.facebook.com/?filter=friends&sk=h_chr' };
  page.recheck();
  add(homePost(1, 'Sam Example', 'filtered'));
  assert.equal(hidden.has('filtered'), false, "a Feeds filter numbers its posts from 1 too, and isn't the feed that loaded");
  assert.notEqual(feedOf(route), feedOf(HOME));
  assert.equal(hideOldDrawn({ posts: null, hider, router: {} }), null);
});

test('the switch adds its rule and a Diagnostics row counting what it kept out', async () => {
  const rules = [];
  const rows = new Map();
  const subscribers = [];
  let days = 3;
  hideOldPosts.setup({
    net: { transformResponses: (r) => rules.push(r) },
    router: { current: () => HOME },
    posts: null,
    hider: null,
    settings: { subscribe: (fn) => subscribers.push(fn) },
    diagnostics: { add: (label, read) => rows.set(label, read), changed: () => {}, decide: () => {} },
    enabled: () => true,
    option: () => days,
    now: () => NOW,
  });
  assert.equal(rules.length, 1);
  const { first } = await feed();
  retime(edgeOf(first).node, NOW - 2 * DAY);
  run(first, rules);
  assert.equal(rows.get('Old posts kept out')(), '0 taken out of the data, 0 hidden on the page');
  days = 1;
  run(first, rules);
  assert.equal(rows.get('Old posts kept out')(), '1 taken out of the data, 0 hidden on the page');
  assert.equal(subscribers.length, 1);
  hideOldPosts.setup({ net: null, enabled: () => true, option: () => 3 });
});
