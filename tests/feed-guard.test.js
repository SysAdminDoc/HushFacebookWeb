// The runaway guard (createFeedGuard in ad-markers.js, feed-guard.js): a data row that would take
// most of a feed page stands down there, against the Home captures and against those captures
// with an ad's field or an AI label put on every story.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureLines, parseLine } from './helpers/fixtures.js';
import { AD_MARKERS, adMarkerFor, CATEGORY_ROW, createFeedGuard, feedEdges, GUARD_MIN, GUARD_SHARE, inScope } from '../src/features/feed/ad-markers.js';
import { walk, SKIP } from '../src/core/json-walk.js';
import { parseRoute } from '../src/core/route.js';
import { transformDocumentLine } from '../src/core/net/payload.js';
import hideSponsoredPosts from '../src/features/feed/hide-sponsored-posts.js';
import hideSuggestedPosts from '../src/features/feed/hide-suggested-posts.js';
import hidePeopleYouMayKnow from '../src/features/feed/hide-people-you-may-know.js';
import hideAiPosts from '../src/features/feed/hide-ai-posts.js';
import hideOldPosts, { storyTime } from '../src/features/feed/hide-old-posts.js';
import { categoryHash } from '../src/features/feed/feed-category.js';
import hidePromotions from '../src/features/meta/hide-promotions.js';

const GUARDED = [hideSponsoredPosts, hidePeopleYouMayKnow, hideAiPosts, hidePromotions];
const GUARDED_IDS = new Set(GUARDED.map((feature) => feature.id));
const graphql = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
const inline = { transport: 'json-parse', path: '', friendlyName: '' };
const HOME = [
  ['CometNewsFeedPaginationQuery.jsonl', graphql],
  ['CometNewsFeedPaginationQuery-ad.jsonl', graphql],
  ['CometNewsFeedPaginationQuery-ai-label.jsonl', graphql],
  ['CometNewsFeedPaginationQuery-group-suggestions.jsonl', graphql],
  ['CometNewsFeedPaginationQuery-pymk.jsonl', graphql],
  ['home-data-sjs.jsonl', inline],
  ['reel-row.jsonl', inline],
];
const home = () => parseRoute('https://www.facebook.com/');

// The captured Home story no row takes (the first line of that capture is a Follow suggestion).
async function organicLine() {
  const line = (await fixtureLines('CometNewsFeedPaginationQuery.jsonl'))[1];
  const edge = parseLine(line).data;
  assert.equal(adMarkerFor(edge), null, 'no row takes the captured story as it is');
  return line;
}

async function homeLines() {
  const lines = [];
  for (const [name, ctx] of HOME) for (const line of await fixtureLines(name)) lines.push([line, ctx]);
  return lines;
}

function memoryStorage(values = new Map()) {
  return { values, get: (key, fallback) => (values.has(key) ? values.get(key) : fallback), set: (key, value) => values.set(key, value) };
}

// Every feed switch on and sharing one net, the way boot.js starts them, Hide suggested posts
// (which the guard leaves out) among them. also goes where features/index.js puts Hide old posts.
function startSwitches({ href = 'https://www.facebook.com/', storage = memoryStorage(), also = [], option = () => false, now, page: shown = {} } = {}) {
  const rules = [];
  const warnings = [];
  const details = [];
  const toasts = [];
  const page = { current: parseRoute(href) };
  const net = { transformResponses: (rule) => rules.push(rule) };
  for (const feature of [hideSponsoredPosts, hideSuggestedPosts, hidePeopleYouMayKnow, ...also, hideAiPosts, hidePromotions]) {
    feature.setup({
      net, router: { current: () => page.current }, storage,
      log: { info() {}, warn: (message, detail) => { warnings.push(message); if (detail !== undefined) details.push(detail); }, error() {} },
      toast: (message, options) => toasts.push({ message, options }),
      settings: { subscribe() {} }, enabled: () => true, option, now, ...shown,
    });
  }
  const run = (line, ctx = graphql) => transformDocumentLine(line, rules, ctx);
  return { rules, warnings, details, toasts, storage, page, run };
}

// Every story in a line: its id, or null where a row took it.
const kept = (line) => {
  const ids = [];
  walk(parseLine(line), (value) => {
    if (Array.isArray(value) || !('cursor' in value)) return undefined;
    ids.push(value.node ? value.node.post_id ?? value.node.id ?? 'kept' : null);
    return SKIP;
  });
  return ids;
};
const sponsored = (node, n) => { node.th_dat_spo = { ad_id: `misfire-${n}` }; };
const aiLabeled = (node) => {
  const label = { __typename: 'CometFeedStoryGenAIContentTransparencyStrategy', was_detected_as_ai_generated: true };
  const metadata = node.comet_sections?.context_layout?.story?.comet_sections?.metadata;
  if (Array.isArray(metadata)) metadata.push(label);
  else node.genai = label;
};
// The line with every story changed by mark, each given a cursor of its own.
const withField = (line, n = 0, mark = sponsored) => {
  const doc = parseLine(line);
  walk(doc, (value) => {
    if (Array.isArray(value) || !('cursor' in value)) return undefined;
    value.cursor = `${value.cursor}-${n}`;
    if (value.node && typeof value.node === 'object') mark(value.node, n);
    return SKIP;
  });
  return JSON.stringify(doc);
};
// A line's first story. The follow capture is a whole answer and the organic one a streamed edge.
const firstStory = (line) => {
  let edge;
  walk(parseLine(line), (value) => {
    if (Array.isArray(value) || !('cursor' in value)) return undefined;
    edge ??= value;
    return SKIP;
  });
  return edge;
};
const answerOf = (edges) => JSON.stringify({ data: { viewer: { news_feed: { edges } } } });

test("the Home captures' highest share for one guarded row is 1 of 10 stories, far under the guard's, and they never trip it", async () => {
  const lines = await homeLines();
  let stories = 0;
  const hits = new Map();
  for (const [line, ctx] of lines) {
    const doc = parseLine(line);
    stories += feedEdges(doc);
    const rows = AD_MARKERS.filter((row) => row.action === 'drop-node' && inScope(row, ctx, home));
    walk(doc, (value) => {
      if (Array.isArray(value) || !('cursor' in value)) return undefined;
      for (const row of rows) if ('node' in value && row.match(value, value.node)) hits.set(row.id, (hits.get(row.id) ?? 0) + 1);
      return SKIP;
    });
  }
  const guarded = [...hits].filter(([id]) => GUARDED_IDS.has(AD_MARKERS.find((row) => row.id === id).feature));
  const highest = Math.max(...guarded.map(([, count]) => count));
  assert.equal(stories, 10);
  assert.equal(highest, 1, JSON.stringify(guarded));
  assert.ok(highest / stories <= GUARD_SHARE / 2, 'well under the share that trips it');
  // Suggestion rows go higher here (group_join 3 of 10) and to about half of Home live, so they aren't guarded.
  assert.equal(hits.get('group_join'), 3);

  // Three passes over them on one Home page, past GUARD_MIN stories.
  const switches = startSwitches();
  for (let pass = 0; pass < 3; pass++) for (const [line, ctx] of lines) switches.run(line, ctx);
  assert.deepEqual(switches.toasts, []);
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), []);
});

test("every story carrying an ad's field: the row drops the first ones, then stands down for the page, once", async () => {
  const organic = await organicLine();
  const switches = startSwitches();
  const answers = Array.from({ length: GUARD_MIN + 4 }, (_, n) => withField(organic, n));
  const outs = answers.map((line) => kept(switches.run(line)));
  assert.equal(outs.slice(0, GUARD_MIN - 1).flat().every((id) => id === null), true, 'dropped while fewer than GUARD_MIN stories came');
  assert.equal(outs.slice(GUARD_MIN - 1).flat().every((id) => id !== null), true, 'kept from the answer that tripped it on');
  assert.equal(switches.toasts.length, 1);
  assert.match(switches.toasts[0].message, /^Hide sponsored posts was about to hide 12 of the 12 posts here\./);
  assert.equal(switches.toasts[0].options.tone, 'error');
  assert.deepEqual(switches.toasts[0].options.actions.map((action) => action.label), ['Keep hiding']);
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), ['Data row th_dat_spo of Hide sponsored posts matched 12 of 12 posts on this page, so it\'s paused here']);
});

test('a row stands down under its own switch, whichever switch reads the answer first', async () => {
  const organic = await organicLine();
  const switches = startSwitches();
  for (let n = 0; n < GUARD_MIN + 2; n++) switches.run(withField(organic, n, aiLabeled));
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide AI-detected posts was about to hide 12 of the 12 posts here']);
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), ['Data row genai_label of Hide AI-detected posts matched 12 of 12 posts on this page, so it\'s paused here']);
});

test('stories Hide suggested posts takes are off the count, so a row on every story of a Home that is half suggestions still stands down', async () => {
  const [follow, organic] = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const switches = startSwitches();
  const shown = [];
  for (let n = 0; n < GUARD_MIN * 2 + 4; n++) {
    const out = kept(switches.run(withField(n % 2 ? organic : follow, n, aiLabeled)));
    if (n % 2) shown.push(...out);
    else assert.deepEqual(out, [null], `suggestion ${n} still goes`);
  }
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide AI-detected posts was about to hide 12 of the 12 posts here']);
  assert.equal(shown.slice(0, GUARD_MIN - 1).every((id) => id === null), true, 'dropped while fewer than GUARD_MIN ordinary stories came');
  assert.equal(shown.slice(GUARD_MIN - 1).every((id) => id !== null), true, 'the ordinary stories come back');
});

test('suggestions in the same answer are off the count before Hide suggested posts reads it, so ordinary stories carrying an ad field all stay', async () => {
  const [follow, organic] = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const edges = [];
  for (let n = 0; n < GUARD_MIN; n++) edges.push({ ...firstStory(withField(organic, n)), cursor: `o${n}` });
  for (let n = 0; n < 8; n++) edges.push({ ...firstStory(follow), cursor: `f${n}` });
  const switches = startSwitches();
  const out = kept(switches.run(answerOf(edges)));
  assert.equal(out.slice(0, GUARD_MIN).every((id) => id !== null), true, 'every ordinary story stays');
  assert.equal(out.slice(GUARD_MIN).every((id) => id === null), true, 'the suggestions still go');
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide sponsored posts was about to hide 12 of the 12 posts here']);
});

test("two rows of one switch standing down on the same answer give one notice, and Keep hiding keeps both", async () => {
  const organic = await organicLine();
  const storage = memoryStorage();
  const switches = startSwitches({ storage });
  // Facebook's plain SPONSORED category on every story: the cat_sensitive row and the category row both read it.
  const plain = (n) => {
    const doc = parseLine(organic);
    walk(doc, (value) => {
      if (Array.isArray(value) || !('cursor' in value)) return undefined;
      value.cursor = `${value.cursor}-${n}`;
      value.cat_sensitive = { enc: null, cat: 'SPONSORED' };
      return SKIP;
    });
    return JSON.stringify(doc);
  };
  let n = 0;
  while (n < GUARD_MIN + 2) switches.run(plain(n++));
  const paused = switches.warnings.filter((message) => message.includes('paused'));
  assert.deepEqual(paused.map((message) => message.split(' of ')[0]), ['Data row cat_sensitive', 'Data row sponsored category']);
  assert.equal(switches.toasts.length, 1);
  assert.match(switches.toasts[0].message, /^Hide sponsored posts was about to hide 12 of the 12 posts here\./);
  switches.toasts[0].options.actions[0].run();
  assert.deepEqual(storage.values.get('feedGuard.kept'), ['cat_sensitive', 'sponsored category']);
  assert.deepEqual(kept(switches.run(plain(n))), [null], 'dropping again here');
});

// The line with every story filed as a suggestion by Facebook's category, each given a cursor of its own.
const filedAsSuggested = (line, n) => {
  const doc = parseLine(line);
  walk(doc, (value) => {
    if (Array.isArray(value) || !('cursor' in value)) return undefined;
    value.cursor = `${value.cursor}-${n}`;
    value.cat_sensitive = { enc: null, cat: 'ENGAGEMENT' };
    return SKIP;
  });
  return JSON.stringify(doc);
};

test("the Home captures' stories filed as suggested carry a Follow or Join button, so they never trip Hide suggested posts' own check", async () => {
  const lines = await homeLines();
  let filed = 0;
  let bare = 0;
  for (const [line] of lines) {
    walk(parseLine(line), (value) => {
      if (Array.isArray(value) || !('cursor' in value)) return undefined;
      if (value.node && AD_MARKERS.find((row) => row.id === CATEGORY_ROW).match(value, value.node)) {
        filed++;
        if (!['follow_button', 'group_join', 'group_suggestions'].some((id) => AD_MARKERS.find((row) => row.id === id).match(value, value.node))) bare++;
      }
      return SKIP;
    });
  }
  assert.ok(filed > 0, 'the captures hold stories filed as suggested');
  assert.equal(bare, 0);
  const switches = startSwitches();
  for (let pass = 0; pass < GUARD_MIN; pass++) for (const [line, ctx] of lines) switches.run(line, ctx);
  assert.deepEqual(switches.toasts, []);
});

test('when most of what Facebook files as suggested has no Follow or Join button, the suggested category row stands down there with a notice, and the buttons still go', async () => {
  const [follow, organic] = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const storage = memoryStorage();
  const switches = startSwitches({ storage });
  const shown = [];
  let n = 0;
  while (n < GUARD_MIN + 4) shown.push(...kept(switches.run(filedAsSuggested(organic, n++))));
  assert.equal(shown.slice(0, GUARD_MIN - 1).every((id) => id === null), true, 'dropped while fewer than GUARD_MIN came');
  assert.equal(shown.slice(GUARD_MIN - 1).every((id) => id !== null), true, 'kept from the answer that tripped it on');
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide suggested posts was about to hide 12 posts here with no Follow or Join button']);
  assert.deepEqual(switches.toasts[0].options.actions.map((action) => action.label), ['Keep hiding']);
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), ["Data row suggested category of Hide suggested posts read 12 suggested posts on this page and 12 had no Follow or Join button, so it's paused here"]);
  assert.deepEqual(kept(switches.run(filedAsSuggested(follow, n++))), [null], 'a Follow suggestion still goes');
  switches.toasts[0].options.actions[0].run();
  assert.deepEqual(storage.values.get('feedGuard.kept'), [CATEGORY_ROW]);
  assert.deepEqual(kept(switches.run(filedAsSuggested(organic, n))), [null], 'dropping again here');
});

test("a suggested category row Hide suggested posts' check pauses in the same answer gives its stories back before Hide sponsored posts counts them", async () => {
  const organic = await organicLine();
  const edges = [];
  for (let n = 0; n < GUARD_MIN; n++) edges.push({ ...firstStory(withField(organic, n)), cursor: `o${n}` });
  for (let n = 0; n < GUARD_MIN; n++) edges.push({ ...firstStory(filedAsSuggested(organic, n)), cursor: `b${n}` });
  const switches = startSwitches();
  const out = kept(switches.run(answerOf(edges)));
  assert.equal(out.slice(0, GUARD_MIN).every((id) => id === null), true, '12 of the 24 that show is under the share, so the ad field still goes');
  assert.equal(out.slice(GUARD_MIN).every((id) => id !== null), true, 'the stories filed as suggested with no button stay');
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide suggested posts was about to hide 12 posts here with no Follow or Join button']);
});

// A story filed as suggested by a plain category, with the title section given.
const suggestedWith = (n, title, more = {}) => ({
  cat_sensitive: { enc: null, cat: 'ENGAGEMENT' },
  cursor: `t${n}`,
  node: { __typename: 'Story', id: `t${n}`, post_id: `880${n}`, comet_sections: { context_layout: { story: { comet_sections: { title } } }, ...more } },
});
const actorTitle = (section) => ({ __typename: 'CometFeedStoryTitleWithActorStrategy', story: { actors: [{ __typename: 'User', id: '1', name: 'Pat Example' }], comet_sections: { follow_button: section } } });
const groupTitle = (typename) => ({ __typename: 'CometFeedStoryCommunityAttributionTitleStrategy', if_viewer_can_join_group: { join_action: { __typename: typename, group: { id: '5' } } } });

// #22: the check only knew one of the join actions and one of the Follow sections Facebook's own
// code draws those buttons from, so a feed of the others read as a feed with no buttons.
test('a suggestion with any join action Facebook draws the button for, or the Follow section of a post with several authors, has its button, so the check never pauses over them', () => {
  for (const title of [groupTitle('GroupJoinGroupAction'), groupTitle('GroupJoinLOVAction'), actorTitle({ __typename: 'CometFeedStoryCollabFollowButtonStrategy' })]) {
    const switches = startSwitches();
    for (let n = 0; n < GUARD_MIN + 4; n++) assert.deepEqual(kept(switches.run(answerOf([suggestedWith(n, title)]))), [null], `story ${n}`);
    assert.deepEqual(switches.toasts, []);
  }
});

test("the pause's log line comes with what the posts with no button hold in their title, in Facebook's type names and nothing of the post's", () => {
  const switches = startSwitches();
  const elsewhere = { content: { story: { follow: { __typename: 'CometFeedStoryFollowButtonStrategy' } } } };
  let n = 0;
  for (; n < 4; n++) switches.run(answerOf([suggestedWith(n, actorTitle(null), elsewhere)]));
  for (; n < GUARD_MIN; n++) switches.run(answerOf([suggestedWith(n, actorTitle({ __typename: 'CometFeedStoryBoostPostInlineHeaderStrategy' }))]));
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), ["Data row suggested category of Hide suggested posts read 12 suggested posts on this page and 12 had no Follow or Join button, so it's paused here"]);
  assert.deepEqual(switches.details, ['Their titles hold: CometFeedStoryBoostPostInlineHeaderStrategy+CometFeedStoryTitleWithActorStrategy+User (8), CometFeedStoryTitleWithActorStrategy+User with a Follow or Join type outside the title (4)']);
});

// A story posted a month before the capture, which Hide old posts at 3 days takes.
const aged = (node) => {
  const month = 30 * 86400;
  if (typeof node.creation_time === 'number') node.creation_time -= month;
  if (node.comet_sections?.timestamp?.story) node.comet_sections.timestamp.story.creation_time -= month;
};
const threeDays = (key) => (key === 'days' ? 3 : false);

test('stories a switch reading the answer after the row takes come off the count once every switch has read it, so a row past the share still stands down with its notice', async () => {
  const organic = await organicLine();
  const posted = storyTime(parseLine(organic).data.node);
  const switches = startSwitches({ also: [hideOldPosts], option: threeDays, now: () => posted + 3600 });
  const edges = [];
  for (let n = 0; n < GUARD_MIN; n++) edges.push({ ...firstStory(withField(organic, n)), cursor: `o${n}` });
  for (let n = 0; n < 8; n++) edges.push({ ...firstStory(withField(organic, n, aged)), cursor: `x${n}` });
  assert.deepEqual(kept(switches.run(answerOf(edges))), edges.map(() => null), 'the ad field took its 12 before the count knew Hide old posts takes the other 8');
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide sponsored posts was about to hide 12 of the 12 posts here']);
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), ["Data row th_dat_spo of Hide sponsored posts matched 12 of 12 posts on this page, so it's paused here"]);
  assert.equal(kept(switches.run(withField(organic, GUARD_MIN))).every((id) => id !== null), true, 'the next one stays');
  // What's left after Hide old posts, 4 of 12, is under the share, so nothing pauses.
  const quiet = startSwitches({ also: [hideOldPosts], option: threeDays, now: () => posted + 3600 });
  const mixed = [
    ...Array.from({ length: 4 }, (_, n) => ({ ...firstStory(withField(organic, n)), cursor: `q${n}` })),
    ...Array.from({ length: 8 }, (_, n) => ({ ...firstStory(withField(organic, n, aged)), cursor: `a${n}` })),
    ...Array.from({ length: 8 }, (_, n) => ({ ...firstStory(organic), cursor: `p${n}` })),
  ];
  assert.equal(kept(quiet.run(answerOf(mixed))).filter((id) => id !== null).length, 8);
  assert.deepEqual(quiet.toasts, []);
});

// An ad the way Home sent them on 2026-12-08: Facebook's hashed SPONSORED category and the
// Sponsored label, with the ad's data under pso_tad_rens unless data is false.
const labelOn = (edge) => {
  edge.node.sponsored_label = { __typename: 'CometStorySponsoredLabelStrategy' };
  return edge;
};
const homeAd = (line, n, data = true) => {
  const edge = labelOn(firstStory(line));
  edge.cursor = `ad${n}`;
  edge.node.post_id = `9000${n}`;
  edge.cat_sensitive = { enc: categoryHash(edge.node.post_id, 'SPONSORED'), cat: null };
  if (data) edge.node.pso_tad_rens = { __typename: 'SposnoredDaat', ad_id: `${n}` };
  return edge;
};

test('with every other switch on, a Home whose stories left are nearly all ads keeps dropping them, ads without ad data included', async () => {
  // Live 2026-12-08 with every switch on, the switches left 12 of Home's stories and 11 were ads.
  // The label and category rows paused at 11 of 12 while pso_tad_rens didn't, so a few of those
  // ads carried no ad data, and the next one like them got through to the page check.
  const organic = await organicLine();
  const posted = storyTime(parseLine(organic).data.node);
  const switches = startSwitches({ also: [hideOldPosts], option: threeDays, now: () => posted + 3600 });
  const edges = [
    ...Array.from({ length: 11 }, (_, n) => homeAd(organic, n, n < 7)),
    { ...firstStory(organic), cursor: 'p0' },
    ...Array.from({ length: 28 }, (_, n) => ({ ...firstStory(withField(organic, n, aged)), cursor: `x${n}` })),
  ];
  const out = kept(switches.run(answerOf(edges)));
  assert.equal(out.slice(0, 11).every((id) => id === null), true, 'the ads go');
  assert.notEqual(out[11], null, 'the ordinary story stays');
  assert.equal(out.slice(12).every((id) => id === null), true, 'Hide old posts takes the other 28');
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), []);
  assert.deepEqual(switches.toasts, []);
  assert.deepEqual(kept(switches.run(answerOf([homeAd(organic, 11, false)]))), [null], 'the next ad without ad data goes too');
});

test('a Sponsored label Facebook puts on ordinary stories still pauses the label row, and ads carrying their data keep going', async () => {
  const organic = await organicLine();
  const switches = startSwitches();
  const edges = [
    ...Array.from({ length: GUARD_MIN }, (_, n) => ({ ...labelOn(firstStory(organic)), cursor: `l${n}` })),
    homeAd(organic, 0),
    homeAd(organic, 1),
  ];
  const out = kept(switches.run(answerOf(edges)));
  assert.equal(out.slice(0, GUARD_MIN).every((id) => id !== null), true, 'the ordinary stories stay');
  assert.deepEqual(out.slice(GUARD_MIN), [null, null], 'the ads still go by their data');
  assert.deepEqual(switches.warnings.filter((message) => message.includes('paused')), ["Data row sponsored label of Hide sponsored posts matched 14 of 14 posts on this page, so it's paused here"]);
});

// A page the switches can hide drawn posts on, so they keep the drawn stories' nodes.
const drawingPage = {
  posts: { on: () => () => {}, current: () => [] },
  hider: { hide: () => true, show() {}, showAll() {} },
  doc: { defaultView: { MutationObserver: class { observe() {} disconnect() {} } }, documentElement: null, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, removeEventListener() {} },
};
// The first screen's inline blob: Facebook drew these, so every switch leaves them to the page.
const drawnOf = (edges) => JSON.stringify({ require: [['RelayPrefetchedStreamCache', 'next', [], ['k', { __bbox: { complete: true, result: { data: { viewer: { news_feed: { edges } } }, extensions: {} } } }]]] });

test('stories drawn on the server that a switch leaves for the page to hide come off the count like ones taken out of the data', async () => {
  const organic = await organicLine();
  const posted = storyTime(parseLine(organic).data.node);
  const edges = [
    ...Array.from({ length: GUARD_MIN }, (_, n) => ({ ...firstStory(withField(organic, n)), cursor: `o${n}` })),
    ...Array.from({ length: GUARD_MIN }, (_, n) => ({ ...firstStory(withField(organic, n, aged)), cursor: `x${n}` })),
  ];
  const switches = startSwitches({ also: [hideOldPosts], option: threeDays, now: () => posted + 3600, page: drawingPage });
  assert.equal(kept(switches.run(drawnOf(edges), inline)).every((id) => id !== null), true, 'drawn stories keep their nodes');
  assert.deepEqual(switches.toasts.map(({ message }) => message.split('.')[0]), ['Hide sponsored posts was about to hide 12 of the 12 posts here']);
});

test("a drawn story an earlier switch leaves for the page isn't counted by a later guarded row that matches it too", async () => {
  const organic = await organicLine();
  const posted = storyTime(parseLine(organic).data.node);
  // Old and AI-labeled: Hide old posts reads the answer before Hide AI-detected posts.
  const both = (node) => { aged(node); aiLabeled(node); };
  const edges = () => [
    ...Array.from({ length: GUARD_MIN }, (_, n) => ({ ...firstStory(withField(organic, n, both)), cursor: `b${n}` })),
    ...Array.from({ length: 6 }, (_, n) => ({ ...firstStory(organic), cursor: `p${n}` })),
  ];
  const fetched = startSwitches({ also: [hideOldPosts], option: threeDays, now: () => posted + 3600, page: drawingPage });
  assert.equal(kept(fetched.run(answerOf(edges()))).filter((id) => id === null).length, GUARD_MIN, 'Hide old posts takes the 12');
  assert.deepEqual(fetched.toasts, []);
  const drawn = startSwitches({ also: [hideOldPosts], option: threeDays, now: () => posted + 3600, page: drawingPage });
  assert.equal(kept(drawn.run(drawnOf(edges()), inline)).every((id) => id !== null), true, 'drawn stories keep their nodes');
  assert.deepEqual(drawn.toasts, [], 'the same answer drawn gives the same verdict as fetched');
});

test('a feed page where half of what Facebook files as suggested has a button keeps dropping all of it', async () => {
  const [follow, organic] = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const switches = startSwitches();
  for (let n = 0; n < GUARD_MIN * 2 + 2; n++) assert.deepEqual(kept(switches.run(filedAsSuggested(n % 2 ? organic : follow, n))), [null], `story ${n}`);
  assert.deepEqual(switches.toasts, []);
});

test('Hide suggested posts is left out of the share: a feed of nothing but suggestions stays hidden, with no notice', async () => {
  const [follow] = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const takenBy = [];
  walk(parseLine(follow), (value) => {
    if (Array.isArray(value) || !('cursor' in value)) return undefined;
    takenBy.push(adMarkerFor(value)?.feature);
    return SKIP;
  });
  assert.deepEqual(takenBy, ['hideSuggestedPosts'], 'the capture opens on a Follow suggestion');
  const switches = startSwitches();
  for (let n = 0; n < GUARD_MIN * 2; n++) assert.deepEqual(kept(switches.run(withField(follow, n, () => {}))), [null], `suggestion ${n}`);
  assert.deepEqual(switches.toasts, []);
});

test('an answer holding more than GUARD_MIN such stories trips it before any is dropped', async () => {
  const edge = parseLine(await organicLine()).data;
  const many = { data: { viewer: { news_feed: { edges: Array.from({ length: GUARD_MIN + 2 }, (_, n) => ({ ...structuredClone(edge), cursor: `c${n}` })) } } } };
  const switches = startSwitches();
  const out = kept(switches.run(withField(JSON.stringify(many))));
  assert.equal(out.length, GUARD_MIN + 2);
  assert.equal(out.every((id) => id !== null), true);
  assert.equal(switches.toasts.length, 1);
});

test('an answer a rule fails on takes its counts and its stand-down back, so the next one stands down with the notice', async () => {
  const organic = await organicLine();
  const switches = startSwitches();
  let failing = false;
  switches.rules.push({ id: 'boom', enabled: () => true, markers: ['"cursor":'], match: () => true, transform() { if (failing) throw new Error('boom'); return false; } });
  for (let n = 0; n < GUARD_MIN - 1; n++) switches.run(withField(organic, n));
  failing = true;
  const tripping = withField(organic, GUARD_MIN);
  assert.equal(switches.run(tripping), tripping, 'the page got the answer as it came');
  assert.deepEqual(switches.toasts, [], 'no notice for an answer that never reached the page');
  failing = false;
  assert.notDeepEqual(kept(switches.run(withField(organic, GUARD_MIN + 1))), [null], 'stood down on the next one');
  assert.equal(switches.toasts.length, 1);
  assert.match(switches.toasts[0].message, /about to hide 12 of the 12 posts/, 'the failed answer counted for nothing');
});

test("with one row stood down a real ad still goes by the next row that sees it, and the guard stays off answers outside the feeds", async () => {
  const organic = await organicLine();
  const [ad] = await fixtureLines('CometNewsFeedPaginationQuery-ad.jsonl');
  const switches = startSwitches();
  for (let n = 0; n < GUARD_MIN; n++) switches.run(withField(organic, n));
  assert.equal(switches.toasts.length, 1);
  assert.deepEqual(kept(switches.run(ad)), [null], 'the captured ad is still dropped');

  const search = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'SearchCometResultsPaginatedResultsQuery' };
  const elsewhere = startSwitches({ href: 'https://www.facebook.com/search/top/?q=x' });
  for (let n = 0; n < GUARD_MIN * 2; n++) assert.deepEqual(kept(elsewhere.run(withField(organic, n), search)), [null], `search answer ${n}`);
  assert.deepEqual(elsewhere.toasts, []);
});

test('Keep hiding puts the row back on this page and it never stands down again', async () => {
  const first = await organicLine();
  const storage = memoryStorage();
  const switches = startSwitches({ storage });
  let n = 0;
  while (!switches.toasts.length) switches.run(withField(first, n++));
  assert.notDeepEqual(kept(switches.run(withField(first, n++))), [null], 'stood down');
  switches.toasts[0].options.actions[0].run();
  assert.deepEqual(storage.values.get('feedGuard.kept'), ['th_dat_spo']);
  assert.deepEqual(kept(switches.run(withField(first, n))), [null], 'dropping again here');

  const later = startSwitches({ storage });
  for (let m = 0; m < GUARD_MIN * 2; m++) assert.deepEqual(kept(later.run(withField(first, m))), [null]);
  assert.deepEqual(later.toasts, []);
});

test('another feed page starts the count over, a post opened over Home keeps it, and the switches share one counter', async () => {
  const first = await organicLine();
  const switches = startSwitches();
  assert.equal(switches.rules.filter((rule) => rule.id === 'feedGuard').length, 1);
  assert.equal(switches.rules[0].id, 'feedGuard', 'it counts before any switch reads the answer');
  let n = 0;
  while (!switches.toasts.length) switches.run(withField(first, n++));
  switches.page.current = parseRoute('https://www.facebook.com/photo/?fbid=1');
  assert.notDeepEqual(kept(switches.run(withField(first, n++))), [null], 'still standing down under a photo');
  switches.page.current = parseRoute('https://www.facebook.com/groups/feed/');
  assert.deepEqual(kept(switches.run(withField(first, n++))), [null], 'a new feed page drops again');
  switches.page.current = parseRoute('https://www.facebook.com/');
  assert.deepEqual(kept(switches.run(withField(first, n))), [null], 'and so does Home, counted again');
});

test("a new feed page's first ad goes even in an answer the counter doesn't read", async () => {
  const first = await organicLine();
  const switches = startSwitches();
  let n = 0;
  while (!switches.toasts.length) switches.run(withField(first, n++));
  switches.page.current = parseRoute('https://www.facebook.com/groups/feed/');
  // A story with no cursor: the counter's marker isn't in it, the sponsored field is.
  const doc = parseLine(withField(first, n));
  delete doc.data.cursor;
  const out = parseLine(switches.run(JSON.stringify(doc)));
  assert.equal(out.data.node, undefined, "the old page's pause didn't carry over");
});

test("the guard trips only past GUARD_MIN stories and on more than GUARD_SHARE of them, and counts only the answer's own stories", async () => {
  const route = home;
  const answer = (count) => ({ data: { viewer: { news_feed: { edges: Array.from({ length: count }, (_, n) => ({ node: { __typename: 'Story', id: `s${n}` }, cursor: `c${n}` })) } } } });
  const edgesOf = (doc) => doc.data.viewer.news_feed.edges;
  const all = (edges, ids = ['row']) => edges.map((edge) => [edge, ids]);
  const guard = createFeedGuard({ route });
  const first = answer(GUARD_MIN - 1);
  guard.rule.transform(first, graphql);
  assert.deepEqual(guard.see(all(edgesOf(first)), ['row']), [], 'every story so far, but too few');
  const second = answer(GUARD_MIN + 9);
  guard.rule.transform(second, graphql);
  // A story nested in one of the answer's stories, or one from an earlier answer, isn't counted.
  const nested = { cursor: 'n', node: { __typename: 'Story', id: 'nested' } };
  assert.deepEqual(guard.see([[nested, ['row']], [edgesOf(first)[0], ['row']]], ['row']), []);
  // 2 * GUARD_MIN + 8 = 32 stories, and exactly GUARD_SHARE of them is not more.
  assert.equal(2 * GUARD_MIN + 8, 32);
  const atShare = Math.round(32 * GUARD_SHARE) - (GUARD_MIN - 1);
  assert.equal((GUARD_MIN - 1 + atShare) / 32 <= GUARD_SHARE, true);
  assert.deepEqual(guard.see(all(edgesOf(second).slice(0, atShare)), ['row']), []);
  assert.deepEqual(guard.see(all(edgesOf(second).slice(atShare, atShare + 1)), ['other']), [], "another switch's call leaves this row alone");
  assert.deepEqual(guard.see([], ['row']), [['row', { dropped: GUARD_MIN + atShare, checked: 32 }]]);
  assert.deepEqual(guard.see(all(edgesOf(second).slice(atShare + 1, atShare + 2)), ['row']), [], 'once a page');
  assert.equal(guard.paused().has('row'), true);
  guard.resume('row');
  assert.equal(guard.paused().has('row'), false);

  const keeping = createFeedGuard({ route, kept: (id) => id === 'row' });
  const third = answer(GUARD_MIN);
  keeping.rule.transform(third, graphql);
  assert.deepEqual(keeping.see(all(edgesOf(third)), ['row']), []);

  // Stories another rule took before this switch read the answer are off the count.
  const taking = createFeedGuard({ route });
  const mixed = answer(GUARD_MIN * 2);
  taking.rule.transform(mixed, graphql);
  for (const edge of edgesOf(mixed).slice(GUARD_MIN)) delete edge.node;
  assert.deepEqual(taking.see(all(edgesOf(mixed).slice(0, GUARD_MIN)), ['row']), [['row', { dropped: GUARD_MIN, checked: GUARD_MIN }]]);

  assert.equal(feedEdges(answer(3)), 3);
  assert.equal(feedEdges({ data: { cursor: 'a', node: { __typename: 'Story', comments: { edges: [{ node: { __typename: 'Story' }, cursor: 'b' }] } } } }), 1, "a story's own connections aren't stories");
  assert.equal(feedEdges({ data: { cursor: 'a', cat_sensitive: { enc: null, cat: 'FB_SHORTS' }, node: { __typename: 'ShowcaseFeedUnit' } } }), 1, 'a unit with its feed category');
  let rows = 0;
  for (const line of await fixtureLines('CometNotificationsRootQuery.jsonl')) rows += feedEdges(parseLine(line));
  assert.equal(rows, 0, 'notification rows carry cursors but are no feed');
});
