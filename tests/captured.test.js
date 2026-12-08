// The shipped rules against scrubbed captures of what facebook.com really sends (2026-10-10).
// Shapes come from the site, so a rule that only matched the hand-built fixtures would fail here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureLines, parseLine } from './helpers/fixtures.js';
import { AD_MARKERS, adRule, pruneAds as pruneRows } from '../src/features/feed/ad-markers.js';
import { parseRoute } from '../src/core/route.js';
import { createDiagnostics } from '../src/core/diagnostics.js';
import hideSponsoredReels from '../src/features/reels/hide-sponsored-reels.js';
import { SEEN_MUTATIONS } from '../src/features/stories/anonymous-stories.js';
import { describeRequest, installNetworkHooks } from '../src/core/net/hooks.js';
import { rulesFor, transformDocumentLine } from '../src/core/net/payload.js';

// The ad rows only. Suggested posts have their own test below, since the organic feed capture
// holds one.
const AD_ROWS = AD_MARKERS.filter((row) => row.feature.startsWith('hideSponsored'));
const AD_ROW_TEXT = [...new Set(AD_ROWS.flatMap((row) => row.text))];
const pruneAds = (doc) => pruneRows(doc, AD_ROWS);
const rule = { id: 'hideSponsoredPosts', enabled: () => true, markers: AD_ROW_TEXT, match: () => true, transform: (doc) => pruneAds(doc).length > 0 };
// The quotes matter: a cursor's logging JSON counts a LATE_DEPENDENT_SEARCH_ADS role, which is not an ad.
const AD_TEXT = /MarketplaceFeedAdStory|"SEARCH_ADS"|CometStorySponsoredLabelStrategy|"th_dat_spo":\{|"sponsored_data":\{/;

function countMatches(value, predicate, seen = { n: 0 }) {
  if (value && typeof value === 'object') {
    if (predicate(value)) seen.n++;
    for (const child of Object.values(value)) countMatches(child, predicate, seen);
  }
  return seen.n;
}

test('a feed page with no ad goes through untouched, and only a page with stories is parsed, for their categories', async () => {
  const lines = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  assert.equal(lines.length, 3);
  const first = parseLine(lines[0]);
  assert.equal(first.data.viewer.news_feed.edges.length, 1);
  assert.ok('th_dat_spo' in first.data.viewer.news_feed.edges[0].node, 'the renamed sponsored_data field is in the capture');
  assert.ok('cat_sensitive' in first.data.viewer.news_feed.edges[0], 'the hashed category is in the capture');
  const withStories = lines.filter((line) => line.includes('"cat_sensitive":{"enc":"'));
  assert.equal(withStories.length, 2);
  for (const line of lines) {
    assert.equal(rulesFor(line, [rule]).length, withStories.includes(line) ? 1 : 0, 'an organic page carries no ad markers, only the hashed category');
    assert.equal(transformDocumentLine(line, [rule]), line);
    const doc = parseLine(line);
    const before = structuredClone(doc);
    assert.deepEqual(pruneAds(doc), []);
    assert.deepEqual(doc, before);
  }
});

test("the home page's inline feed data reaches the JSON.parse hook and comes back whole", async () => {
  const lines = await fixtureLines('home-data-sjs.jsonl');
  assert.equal(lines.length, 2);
  const win = { JSON: { parse: JSON.parse }, location: { href: 'https://www.facebook.com/' } };
  const net = installNetworkHooks({ win, log: { error: () => {}, warn() {}, info() {}, debug() {} } });
  let transforms = 0;
  let pruned = 0;
  net.transformResponses({ ...rule, match: (ctx) => ctx.transport === 'json-parse', transform: (doc) => { transforms++; pruned += pruneAds(doc).length; return false; } });
  for (const line of lines) {
    const hooked = win.JSON.parse(line);
    assert.deepEqual(hooked, JSON.parse(line));
    const cache = JSON.stringify(hooked).includes('RelayPrefetchedStreamCache');
    assert.ok(cache, 'the blob carries a RelayPrefetchedStreamCache entry');
  }
  assert.equal(transforms, lines.length, "each blob's stories carry a hashed category, so the first screen is walked");
  assert.equal(pruned, 0, 'and nothing in the organic first screen goes');
  assert.match(lines[0], /"news_feed":\{"edges":\[\{/);
  assert.match(lines[0], /"th_dat_spo":null/);
});

test('Marketplace: the ad card loses its node, listings and paging stay', async () => {
  const lines = await fixtureLines('MarketplaceCometBrowseFeedLightPaginationQuery.jsonl');
  assert.equal(lines.length, 6);
  const adLines = lines.filter((line) => line.includes('"MarketplaceFeedAdStory"'));
  assert.equal(adLines.length, 1);
  for (const line of lines) {
    const out = transformDocumentLine(line, [rule]);
    assert.notEqual(out, null, 'the line is never dropped');
    if (!adLines.includes(line)) {
      assert.equal(out, line, 'listing chunks are byte for byte what Facebook sent');
      continue;
    }
    const before = parseLine(line);
    const after = parseLine(out);
    assert.deepEqual(pruneAds(parseLine(line)), ['MarketplaceFeedAdStory'], 'the Marketplace row catches it');
    assert.equal(before.data.node.__typename, 'MarketplaceFeedAdStory');
    assert.equal(before.label, after.label);
    assert.deepEqual(before.path, after.path);
    assert.deepEqual(after.data, { cursor: before.data.cursor });
    assert.deepEqual(after.extensions, before.extensions);
    assert.doesNotMatch(out, AD_TEXT);
  }
  const first = parseLine(lines[0]);
  assert.equal(first.data.marketplace_home_feed.edges[0].node.__typename, 'MarketplaceFeedGeneralListingObject');
});

// Home's right column, captured 2026-10-21: the inline CometRightSideHeaderCardsQuery blob lists
// the Sponsored box (two ads) and then Friend requests.
test("the right column's Sponsored box leaves Facebook's inline data, Friend requests stays", async () => {
  const [line] = await fixtureLines('home-right-column.jsonl');
  const units = (doc) => {
    let found = null;
    countMatches(doc, (value) => {
      if (Array.isArray(value.auxColumnUnits?.nodes)) found = value.auxColumnUnits.nodes;
      return false;
    });
    return found.map((unit) => unit.__typename);
  };
  assert.deepEqual(units(parseLine(line)), ['AdsSideFeedUnit', 'FriendingRequestsSideFeedUnit']);
  assert.deepEqual(pruneAds(parseLine(line)), ['AdsSideFeedUnit'], 'the column row catches it, and nothing else does');
  const win = { JSON: { parse: JSON.parse }, location: { href: 'https://www.facebook.com/' } };
  const net = installNetworkHooks({ win, log: { error: () => {}, warn() {}, info() {}, debug() {} } });
  const fired = [];
  net.transformResponses(adRule('hideSponsoredPosts', () => true, (ids) => fired.push(...ids)));
  const after = win.JSON.parse(line);
  assert.deepEqual(units(after), ['FriendingRequestsSideFeedUnit']);
  assert.doesNotMatch(JSON.stringify(after), /"rhc_ad"|"AdsSideFeedUnit"/);
  assert.deepEqual(fired, ['AdsSideFeedUnit']);
});

// The same capture: Friend requests is drawn from viewer.side_feed, with its request in it.
test("Friend requests leaves Facebook's inline data under its own switch, and only then", async () => {
  const [line] = await fixtureLines('home-right-column.jsonl');
  const lists = (doc) => {
    const found = {};
    countMatches(doc, (value) => {
      for (const key of ['side_feed', 'auxColumnUnits']) if (Array.isArray(value[key]?.nodes)) found[key] = value[key].nodes.map((unit) => unit.__typename);
      return false;
    });
    return found;
  };
  assert.deepEqual(lists(parseLine(line)), { side_feed: ['FriendingRequestsSideFeedUnit'], auxColumnUnits: ['AdsSideFeedUnit', 'FriendingRequestsSideFeedUnit'] });
  for (const on of [false, true]) {
    const win = { JSON: { parse: JSON.parse }, location: { href: 'https://www.facebook.com/' } };
    const net = installNetworkHooks({ win, log: { error: () => {}, warn() {}, info() {}, debug() {} } });
    const fired = [];
    net.transformResponses(adRule('hideFriendRequestsColumn', () => on, (ids) => fired.push(...ids), { route: () => ({ type: 'home' }) }));
    const after = win.JSON.parse(line);
    if (on) {
      assert.deepEqual(lists(after), { side_feed: [], auxColumnUnits: ['AdsSideFeedUnit'] });
      assert.doesNotMatch(JSON.stringify(after), /"highlighted_requests"/);
      assert.deepEqual(fired, ['FriendingRequestsSideFeedUnit', 'FriendingRequestsSideFeedUnit']);
    } else {
      assert.deepEqual(after, parseLine(line), 'switched off, the page gets what Facebook sent');
      assert.deepEqual(fired, []);
    }
    net.teardown();
  }
});

// The captured Home page's second line is a friend's share. It carries the shared post four
// times: the story's own attached_story, another under content.story, the section that draws it
// and that section's own copy. A sponsored label in any of them is the shared post's, so the share
// and its paging cursor stay, by XHR and through the JSON.parse hook. A label on the share itself
// still takes it out, and Hide AI-labeled posts still looks inside the share as it says it does.
test("a sponsored label anywhere inside a shared post leaves the friend's share and its cursor alone", async () => {
  const [, shareLine] = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
  const ads = adRule('hideSponsoredPosts', () => true);
  const label = () => ({ __typename: 'CometStorySponsoredLabelStrategy', label: 'Ad' });
  const content = (doc) => doc.data.node.comet_sections.content.story;
  const places = {
    'the story': (doc) => doc.data.node.attached_story,
    'content.story': (doc) => content(doc).attached_story,
    'the section': (doc) => content(doc).comet_sections.attached_story.story,
    "the section's copy": (doc) => content(doc).comet_sections.attached_story.story.attached_story,
  };
  const hooked = () => {
    const win = { JSON: { parse: JSON.parse }, location: { href: 'https://www.facebook.com/' } };
    const net = installNetworkHooks({ win, log: { error: () => {}, warn() {}, info() {}, debug() {} } });
    net.transformResponses(ads);
    return win.JSON;
  };
  const labeled = (place) => {
    const doc = parseLine(shareLine);
    const target = place(doc);
    assert.ok(target && typeof target === 'object', 'the capture has a shared post there');
    target.sponsored_label = label();
    return JSON.stringify(doc);
  };
  for (const [name, place] of Object.entries(places)) {
    const line = labeled(place);
    assert.equal(transformDocumentLine(line, [ads], ctx), line, name);
    assert.deepEqual(hooked().parse(line), JSON.parse(line), `${name}, inline`);
  }
  const outer = parseLine(shareLine);
  outer.data.node.sponsored_label = label();
  const line = JSON.stringify(outer);
  for (const after of [parseLine(transformDocumentLine(line, [ads], ctx)), hooked().parse(line)]) {
    assert.equal(after.data.node, undefined, 'a label on the share itself is an ad');
    assert.equal(after.data.cursor, outer.data.cursor);
  }
  const ai = parseLine(shareLine);
  places['content.story'](ai).ai_label = { __typename: 'CometFeedStoryGenAIContentTransparencyStrategy', was_detected_as_ai_generated: true };
  const aiRule = adRule('hideAiPosts', () => true, undefined, { route: () => parseRoute('https://www.facebook.com/') });
  assert.equal(parseLine(transformDocumentLine(JSON.stringify(ai), [aiRule], ctx)).data.node, undefined, 'a share of an AI-labeled post still goes');
});

test('search: the ad edge is emptied beside the organic results', async () => {
  const [line] = await fixtureLines('SearchCometResultsPaginatedResultsQuery.jsonl');
  const before = parseLine(line);
  const roles = before.data.serpResponse.results.edges.map((edge) => edge.node.role);
  assert.deepEqual(roles, ['POST_INTEREST_KEYWORDS', 'FEED_POSTS', 'SEARCH_ADS', 'POST_SILVER_TORCH']);
  const ad = before.data.serpResponse.results.edges[2];
  assert.equal(ad.rendering_strategy.__typename, 'SearchResultsAdRenderingStrategy');
  assert.ok(JSON.stringify(ad.rendering_strategy).includes('CometStorySponsoredLabelStrategy'), 'the ad keeps its story in rendering_strategy');

  assert.deepEqual(pruneAds(parseLine(line)), ['SEARCH_ADS'], 'the search row catches it, and nothing else does');
  const out = transformDocumentLine(line, [rule]);
  const after = parseLine(out);
  const edges = after.data.serpResponse.results.edges;
  assert.equal(edges.length, 4);
  assert.deepEqual(edges.map((edge) => edge.node?.role ?? null), ['POST_INTEREST_KEYWORDS', 'FEED_POSTS', null, 'POST_SILVER_TORCH']);
  assert.deepEqual(Object.keys(edges[2]).sort(), Object.keys(ad).filter((key) => key !== 'node' && key !== 'rendering_strategy').sort());
  for (const i of [0, 1, 3]) assert.deepEqual(edges[i], before.data.serpResponse.results.edges[i]);
  assert.deepEqual(after.data.serpResponse.results.page_info, before.data.serpResponse.results.page_info);
  assert.doesNotMatch(out, AD_TEXT);
  assert.ok(countMatches(before, (value) => value.__typename === 'CometStorySponsoredLabelStrategy') >= 1, 'the capture carries the ad label section');
  assert.equal(countMatches(after, (value) => value.__typename === 'CometStorySponsoredLabelStrategy'), 0);
});

test('a video with no in-stream ads: the live answer is left alone and never parsed', async () => {
  const [line] = await fixtureLines('useInstreamAdsHaloFetcherQuery.jsonl');
  const doc = parseLine(line);
  assert.deepEqual(doc.data.scrubber, { instream_video_ad_breaks: [], post_roll_ad_break: null });
  assert.equal(rulesFor(line, [rule]).length, 0, 'empty breaks carry none of the markers');
  assert.deepEqual(pruneAds(doc), []);
  // The same answer with a break in it is emptied back to this shape.
  const filled = parseLine(line);
  filled.data.scrubber.instream_video_ad_breaks.push({ id: 'break-1' });
  const out = transformDocumentLine(JSON.stringify(filled), [rule]);
  assert.deepEqual(parseLine(out), doc);
});

test('a feed video with mid-roll breaks loses its schedule, and one without is never parsed', async () => {
  const [filledLine, emptyLine] = await fixtureLines('video-ad-breaks.jsonl');
  const reels = adRule('hideSponsoredReels', () => true);
  const ctx = { transport: 'fetch', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
  const before = parseLine(filledLine);
  assert.deepEqual(before.data.instream_video_ad_breaks_comet.mid_rolls.map((roll) => roll.instream_placement), ['MID_ROLL', 'MID_ROLL']);
  const after = parseLine(transformDocumentLine(filledLine, [reels], ctx));
  assert.equal(after.data.instream_video_ad_breaks_comet, null);
  // Everything else in the chunk is as it was: the id, the halo config, the path and the prefetch list.
  assert.deepEqual({ ...after.data, instream_video_ad_breaks_comet: 'x' }, { ...before.data, instream_video_ad_breaks_comet: 'x' });
  assert.deepEqual(after.path, before.path);
  assert.deepEqual(after.extensions, before.extensions);
  // It now has the shape of the video Facebook sent without breaks.
  const empty = parseLine(emptyLine);
  assert.equal(empty.data.instream_video_ad_breaks_comet, null);
  assert.deepEqual(Object.keys(after.data), Object.keys(empty.data));
  assert.equal(rulesFor(emptyLine, [reels]).length, 0);
  assert.equal(transformDocumentLine(emptyLine, [reels], ctx), emptyLine);
});

test('the story seen request is the one View stories anonymously holds back', async () => {
  const lines = await fixtureLines('storiesUpdateSeenStateMutation.request.jsonl');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const record = parseLine(line);
    assert.equal(record.method, 'POST');
    assert.equal(record.path, '/api/graphql/');
    const body = new URLSearchParams({ fb_api_req_friendly_name: record.friendly, doc_id: record.doc_id, variables: record.variables }).toString();
    const ctx = describeRequest({ transport: 'xhr', url: record.path, method: record.method, body, headers: {}, base: 'https://www.facebook.com/' });
    assert.ok(SEEN_MUTATIONS.has(ctx.friendlyName), `${ctx.friendlyName} should be blocked`);
    const variables = JSON.parse(record.variables);
    assert.deepEqual(Object.keys(variables.input), ['bucket_id', 'story_id', 'actor_id', 'client_mutation_id']);
    assert.equal(variables.scale, 1);
  }
});

test('the suggested post in the captured Home page goes, the rest of the page stays', async () => {
  const lines = await fixtureLines('CometNewsFeedPaginationQuery.jsonl');
  const fired = [];
  const suggested = adRule('hideSuggestedPosts', () => true, (ids) => fired.push(...ids), { route: () => parseRoute('https://www.facebook.com/') });
  const ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
  let pruned = 0;
  for (const line of lines) {
    const out = transformDocumentLine(line, [suggested], ctx);
    if (out === line) continue;
    pruned++;
    const before = parseLine(line).data.viewer.news_feed.edges;
    const after = parseLine(out).data.viewer.news_feed.edges;
    assert.equal(after.length, before.length, 'the edge stays, with its cursor');
    assert.deepEqual(after.map((edge) => edge.cursor), before.map((edge) => edge.cursor));
    assert.ok(after.every((edge) => !('node' in edge)));
  }
  assert.equal(pruned, 1);
  assert.deepEqual(fired, ['follow_button']);
  const search = { ...ctx, friendlyName: 'SearchCometResultsPaginatedResultsQuery' };
  for (const line of lines) assert.equal(transformDocumentLine(line, [suggested], search), line, 'not outside the feeds');
});

// Captured 2026-10-21: each row came as the first edge of a feed page.
for (const [name, id, typename, feature, other] of [
  ['CometNewsFeedPaginationQuery-pymk.jsonl', 'people_you_may_know', 'PaginatedPeopleYouMayKnowFeedUnit', 'hidePeopleYouMayKnow', 'hideSuggestedPosts'],
  ['CometNewsFeedPaginationQuery-group-suggestions.jsonl', 'group_suggestions', 'GroupsYouShouldJoinFeedUnit', 'hideSuggestedPosts', 'hidePeopleYouMayKnow'],
]) {
  test(`the ${id} row in a captured Home page goes, and its edge keeps the cursor`, async () => {
    const [line] = await fixtureLines(name);
    const fired = [];
    const suggested = adRule(feature, () => true, (ids) => fired.push(...ids), { route: () => parseRoute('https://www.facebook.com/') });
    const ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
    const before = parseLine(line).data.viewer.news_feed.edges;
    assert.equal(before[0].node.__typename, typename);
    const after = parseLine(transformDocumentLine(line, [suggested], ctx)).data.viewer.news_feed.edges;
    assert.equal(after.length, before.length);
    assert.deepEqual(after.map((edge) => edge.cursor), before.map((edge) => edge.cursor));
    assert.ok(!('node' in after[0]) && !('rendering_strategy' in after[0]));
    assert.deepEqual(fired, [id]);
    const search = { ...ctx, friendlyName: 'SearchCometResultsPaginatedResultsQuery' };
    assert.equal(transformDocumentLine(line, [suggested], search), line, 'not outside the feeds');
    const otherRule = adRule(other, () => true, null, { route: () => parseRoute('https://www.facebook.com/') });
    assert.equal(transformDocumentLine(line, [otherRule], ctx), line, `${other} leaves it alone`);
  });
}

// Live 2026-10-22: before each feed line Facebook parses this, padded with spaces to a fixed
// length, and checks what comes back (isBoxedParseEffective). A JSON.parse hook that edits
// it shows itself, so every data rule has to leave it exactly as it was. The token is a
// stand-in.
test("Facebook's SponsoredData canary goes through every data rule untouched", () => {
  const node = '{"node":{"s":{"__typename":"SponsoredData"}}}';
  const canary = `{"q7z":{"data":${node},"edges":[${node}],"require":[${node}],"t8":"0123456789abcdef","extensions":{"is_final":true}${' '.repeat(4096)}}}`;
  const home = () => parseRoute('https://www.facebook.com/');
  const features = [...new Set(AD_MARKERS.map((row) => row.feature))];
  const rules = features.map((feature) => adRule(feature, () => true, () => assert.fail(`${feature} fired on the canary`), { route: home }));
  for (const ctx of [{ transport: 'json-parse', path: '', friendlyName: '' }, { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' }]) {
    assert.equal(transformDocumentLine(canary, rules, ctx), canary, ctx.transport);
  }
  const pruner = { id: 'pruner', enabled: () => true, markers: ['"SponsoredData"'], match: () => true, transform: (doc) => delete doc.q7z.edges };
  assert.notEqual(transformDocumentLine(canary, [pruner], { transport: 'json-parse', path: '', friendlyName: '' }), canary, 'an edit would show');
});

test('the AI-labeled story in a captured Home page goes, and the story next to it stays', async () => {
  const lines = await fixtureLines('CometNewsFeedPaginationQuery-ai-label.jsonl');
  assert.equal(lines.length, 2);
  const fired = [];
  const ai = adRule('hideAiPosts', () => true, (ids) => fired.push(...ids), { route: () => parseRoute('https://www.facebook.com/') });
  const ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
  const [plain, labeled] = lines;
  assert.equal(rulesFor(plain, [ai]).length, 0, 'a line without the label is never parsed');
  assert.equal(transformDocumentLine(plain, [ai], ctx), plain);
  const before = parseLine(labeled);
  const after = parseLine(transformDocumentLine(labeled, [ai], ctx));
  assert.ok(before.data.node, 'the capture streams one story per line');
  assert.deepEqual(Object.keys(after.data).sort(), Object.keys(before.data).filter((key) => key !== 'node' && key !== 'rendering_strategy').sort());
  assert.equal(after.data.cursor, before.data.cursor, 'paging still works');
  assert.deepEqual(fired, ['genai_label']);
  const profile = { ...ctx, friendlyName: 'ProfileCometTimelineFeedRefetchQuery' };
  assert.equal(transformDocumentLine(labeled, [ai], profile), labeled, 'not on a profile');
});

// Captured 2026-10-21, the first feed ad the test account was served: one streamed edge.
test('the ad in a captured Home page loses its story, and the edge keeps its cursor', async () => {
  const [line] = await fixtureLines('CometNewsFeedPaginationQuery-ad.jsonl');
  assert.match(line, AD_TEXT);
  const fired = [];
  const ads = adRule('hideSponsoredPosts', () => true, (ids) => fired.push(...ids), { route: () => parseRoute('https://www.facebook.com/') });
  const ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
  const before = parseLine(line);
  assert.deepEqual(before.path, ['viewer', 'news_feed', 'edges', 3]);
  assert.equal(typeof before.data.node.th_dat_spo, 'object');
  const out = transformDocumentLine(line, [ads], ctx);
  assert.doesNotMatch(out, AD_TEXT);
  const after = parseLine(out);
  assert.deepEqual(Object.keys(after.data), Object.keys(before.data).filter((key) => key !== 'node'));
  assert.equal(after.data.cursor, before.data.cursor, 'paging still works');
  assert.deepEqual(fired, ['th_dat_spo']);
});

// Captured 2026-12-08: a Home page whose one edge is an ad, its ad field now named pso_tad_rens
// with the value typed SposnoredDaat. Each of the two new rows takes it on its own, in case the
// label row goes the way of the field names.
test('the renamed ad field in a captured Home page is caught by its own row, and by the typename alone', async () => {
  const [line] = await fixtureLines('CometNewsFeedPaginationQuery-ad-2026-12.jsonl');
  const NEW_AD = /"pso_tad_rens":\{|"SposnoredDaat"/;
  assert.match(line, NEW_AD);
  const before = parseLine(line);
  assert.equal(before.data.viewer.news_feed.edges[0].node.pso_tad_rens.__typename, 'SposnoredDaat');
  assert.equal('th_dat_spo' in before.data.viewer.news_feed.edges[0].node, false, 'the old name is gone');
  const fired = [];
  const ads = adRule('hideSponsoredPosts', () => true, (ids) => fired.push(...ids), { route: () => parseRoute('https://www.facebook.com/') });
  const ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };
  const out = transformDocumentLine(line, [ads], ctx);
  assert.doesNotMatch(out, NEW_AD);
  const [edge] = parseLine(out).data.viewer.news_feed.edges;
  assert.equal('node' in edge, false);
  assert.equal(edge.cursor, before.data.viewer.news_feed.edges[0].cursor, 'paging still works');
  assert.deepEqual(fired, ['pso_tad_rens']);
  for (const id of ['pso_tad_rens', 'ad data']) {
    assert.deepEqual(pruneRows(parseLine(line), AD_MARKERS.filter((row) => row.id === id)), [id], `${id} on its own`);
  }
});

// Captured 2026-11-14 on /reel/ with the script off: the viewer's first answer, its first reel an
// ad, then another ad streamed in as edge 1 and one of that ad's deferred parts.
test('an ad between reels goes on Hide sponsored reels, and Hide sponsored posts leaves it to that switch', async () => {
  const [first, streamed, deferred] = await fixtureLines('FBUnifiedVideoContainerQuery-reel-ad.jsonl');
  const ctx = { transport: 'fetch', path: '/api/graphql/', friendlyName: 'FBUnifiedVideoContainerQuery' };
  const fired = [];
  const reels = adRule('hideSponsoredReels', () => true, (ids) => fired.push(...ids));
  const posts = adRule('hideSponsoredPosts', () => true, () => assert.fail('Hide sponsored posts fired on a reel'), { route: () => parseRoute('https://www.facebook.com/reel/') });

  const page = parseLine(first);
  const [ad] = page.data.viewer.video_feed_unit_feed.edges;
  assert.equal(ad.node.__typename, 'Story');
  assert.equal(ad.node.sponsored_data.__typename, 'SposnoredDaat', 'the capture carries the ad field');
  const pageAfter = parseLine(transformDocumentLine(first, [posts, reels], ctx));
  assert.deepEqual(pageAfter.data.viewer.video_feed_unit_feed.edges, [{ cursor: ad.cursor }], 'the edge keeps its cursor, so paging still works');
  assert.deepEqual(pageAfter.extensions, page.extensions);

  const edge = parseLine(streamed);
  assert.deepEqual(edge.path, ['viewer', 'video_feed_unit_feed', 'edges', 1]);
  const edgeAfter = parseLine(transformDocumentLine(streamed, [posts, reels], ctx));
  assert.equal(edgeAfter.data.node, undefined);
  assert.deepEqual({ ...edgeAfter, data: null }, { ...edge, data: null }, 'the label, path and extensions are as they came');

  // The deferred part is no edge: it lands on the node that's gone, and goes through as it came.
  assert.deepEqual(parseLine(deferred).path, ['viewer', 'video_feed_unit_feed', 'edges', 1, 'node']);
  assert.equal(transformDocumentLine(deferred, [posts, reels], ctx), deferred);
  assert.deepEqual(fired, ['reel_ad', 'reel_ad']);

  // With Hide sponsored reels off the ads stay. Elsewhere, Hide sponsored posts still takes the
  // same kind of ad story, and only that answer's name makes reels its own.
  assert.equal(transformDocumentLine(first, [posts], ctx), first);
  assert.equal(transformDocumentLine(streamed, [posts], ctx), streamed);
  const home = { ...ctx, friendlyName: 'CometNewsFeedPaginationQuery' };
  const taken = [];
  const feed = adRule('hideSponsoredPosts', () => true, (ids) => taken.push(...ids));
  assert.equal(parseLine(transformDocumentLine(streamed, [feed], home)).data.node, undefined);
  assert.deepEqual(taken, ['sponsored_data']);
  assert.equal(transformDocumentLine(streamed, [reels], home), streamed, 'Hide sponsored reels stays off the feeds');
  const inline = { transport: 'json-parse', path: '', friendlyName: '' };
  assert.equal(transformDocumentLine(streamed, [reels], inline), streamed, 'and out of inline page data');
});

test('an ad between reels counts on Overview with the posts taken out before they showed, and an ad break does not', async () => {
  const [first, streamed] = await fixtureLines('FBUnifiedVideoContainerQuery-reel-ad.jsonl');
  const ctx = { transport: 'fetch', path: '/api/graphql/', friendlyName: 'FBUnifiedVideoContainerQuery' };
  const diagnostics = createDiagnostics();
  const rules = [];
  hideSponsoredReels.setup({ net: { transformResponses: (rule) => rules.push(rule) }, enabled: () => true, diagnostics });
  transformDocumentLine(first, rules, ctx);
  transformDocumentLine(streamed, rules, ctx);
  transformDocumentLine(first, rules, ctx);
  assert.equal(diagnostics.dropped(), 2, 'two ads, and the first one sent again counts once');
  const schedule = JSON.stringify({ label: 'x', path: ['node'], data: { id: 'v1', instream_video_ad_breaks_comet: { mid_rolls: [{ offset: 60 }] } } });
  assert.notEqual(transformDocumentLine(schedule, rules, ctx), schedule, 'the ad break is cleared');
  assert.equal(diagnostics.dropped(), 2);
  assert.deepEqual(diagnostics.decisions(), [], 'nothing goes on the decision list');
  const row = (label) => diagnostics.rows().find((entry) => entry.label === label)?.value;
  assert.equal(row('Reel ads taken out of the data'), '3');
  assert.equal(row('Videos cleared of ad breaks'), '1');
});
