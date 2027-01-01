// Fixtures here are synthetic. The first set follows uBlock Origin's old Facebook rules;
// the 2026 set copies the field names and shapes of the 2026-10-10 live capture, with
// every id, name and token replaced. tests/captured.test.js runs the same table against
// scrubbed captures.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AD_MARKERS, AD_MARKER_TEXT, adMarkerFor, adRule, FEEDS, groupInHref, hasAiLabel, hasSponsoredLabel, inScope, joinGroups, markersFor, ownGroupPosts, REELS,
  ownGroupsRule, pruneAds, titleHas,
} from '../src/features/feed/ad-markers.js';
import { parseRoute } from '../src/core/route.js';
import { features } from '../src/features/index.js';
import { installNetworkHooks } from '../src/core/net/hooks.js';
import { rulesFor, transformDocumentLine } from '../src/core/net/payload.js';
import { categoryHash } from '../src/features/feed/feed-category.js';

const rule = { id: 'hideSponsoredPosts', markers: AD_MARKER_TEXT, transform: (doc) => pruneAds(doc).length > 0 };

const feed = () => ({
  data: {
    viewer: {
      news_feed: {
        edges: [
          { node: { __typename: 'Story', id: 'organic-1' }, cursor: 'a' },
          { category: 'SPONSORED', node: { __typename: 'Story', id: 'ad-1', sponsored_data: { ad_id: '9' } }, cursor: 'b' },
          { category: 'ORGANIC', node: { __typename: 'Story', id: 'organic-2', sponsored_data: null }, cursor: 'c' },
          { node: { __typename: 'Story', id: 'ad-2', sponsored_data: { ad_id: '10' } }, cursor: 'd' },
        ],
      },
    },
  },
});

// 2026 shapes: renamed fields (th_dat_spo, cat_sensitive) on every feed edge.
const edge2026 = (id, extra = {}, node = {}) => ({
  brs_content_label: 0,
  cat_sensitive: { enc: 'f'.repeat(64), cat: null },
  is_ad_eligible_for_ad_pod: false,
  sposnsor_new_distac_action: null,
  node: { __typename: 'Story', id, th_dat_spo: null, attached_story: null, ...node },
  cursor: `c-${id}`,
  ...extra,
});
const adLabel = { sponsored_label: { __typename: 'CometStorySponsoredLabelStrategy', label: 'Ad', story: { th_dat_spo: { is_demo_ad: false } } } };
const labelOnly = () => {
  const edge = edge2026('ad', {}, { comet_sections: { context_layout: { story: { comet_sections: { metadata: [adLabel] } } } } });
  delete edge.node.th_dat_spo;
  return edge;
};

// A story with Facebook's category hashed from its post id, as every Home story came on
// 2026-10-22, and a unit with a plain one.
const categorized = (id, category, postId, node = {}) => edge2026(id, { cat_sensitive: { enc: categoryHash(postId, category), cat: null } }, { post_id: postId, ...node });
const plainCategory = (id, category, node = {}) => edge2026(id, { cat_sensitive: { enc: null, cat: category } }, { __typename: 'FeedUnit', ...node });

// The title section of a story, where the Follow and Join buttons live (2026-10-11 capture).
const titled = (id, title) => edge2026(id, {}, { comet_sections: { context_layout: { story: { comet_sections: { title } } } } });
const followTitle = { __typename: 'CometFeedStoryTitleWithActorStrategy', story: { comet_sections: { follow_button: { __typename: 'CometFeedStoryFollowButtonStrategy' } } } };
const joinTitle = { __typename: 'CometFeedStoryCommunityAttributionTitleStrategy', if_viewer_can_join_group: { join_action: { __typename: 'GroupJoinForumAction' } } };

// The AI label section as captured on 2026-10-11, in the story's header metadata.
const aiLabel = (detected = true, disclosed = false) => ({
  __typename: 'CometFeedStoryGenAIContentTransparencyStrategy',
  is_prod_eligible: true,
  was_detected_as_ai_generated: detected,
  was_self_disclosed_as_ai_generated: disclosed,
  ai_generated_detected_info: detected ? { gen_ai_transparency_type: 'PROVENANCE_DETECTED_CREATED' } : null,
});
const labeled = (id, label = aiLabel()) => edge2026(id, {}, { comet_sections: { context_layout: { story: { comet_sections: { metadata: [{ __typename: 'CometFeedStoryMinimizedTimestampStrategy' }, label] } } } } });

// One edge per row, caught by that row before any other of its switch. Another switch's row
// may catch it too only where the two split the answers between them (scope and except).
const SAMPLES = {
  category: () => ({ category: 'SPONSORED', node: { __typename: 'Story', id: 'ad' }, cursor: 'c' }),
  cat_sensitive: () => edge2026('ad', { cat_sensitive: { enc: 'e'.repeat(64), cat: 'SPONSORED' } }),
  sponsored_data: () => ({ node: { __typename: 'Story', id: 'ad', sponsored_data: { ad_id: '1' } }, cursor: 'c' }),
  th_dat_spo: () => edge2026('ad', {}, { th_dat_spo: { is_demo_ad: false } }),
  // The 2026-12-08 name, with the value's own typename as Facebook spells it.
  pso_tad_rens: () => edge2026('ad', {}, { pso_tad_rens: { __typename: 'SposnoredDaat', ad_id: '1', client_token: 't', lbl_adv_iden: '1' } }),
  qrz_ctx_seg: () => edge2026('ad', {}, { qrz_ctx_seg: { __typename: 'SposnoredDaat', ad_id: '1', lbl_adv_iden: '1' } }),
  // A name no row knows yet: the value's typename or ad identifier still says what it is.
  'ad data': () => edge2026('ad', {}, { rotated_ad_field: { __typename: 'SposnoredDaat', ad_id: '1' } }),
  'sponsored label': labelOnly,
  // Home's right column as captured on 2026-10-21 (tests/fixtures/home-right-column.jsonl).
  AdsSideFeedUnit: () => ({
    nodes: [
      { __typename: 'AdsSideFeedUnit', item_collection: { nodes: [{ rhc_ad: { title: 'Shop', subtitle: 'shop.example' }, sponsored_data: { ad_id: '1' }, id: 'ad-1' }] } },
      { __typename: 'FriendingRequestsSideFeedUnit' },
    ],
  }),
  AdsSideFeedPaneTiles: () => ({
    paneTiles: [
      { __typename: 'RotatedSideAdUnit', ads: { nodes: [{ sponsored_data: { ad_id: '2' }, id: 'ad-2' }] } },
      { __typename: 'BirthdaysSideFeedUnit' },
    ],
  }),
  AdsSideFeedSillTablets: () => ({
    sillTablets: [
      { __typename: 'RotatedSideAdUnit', item_collection: { nodes: [{ sponsored_data: { ad_id: '3' }, id: 'ad-3' }] } },
      { __typename: 'ContactsSideFeedUnit' },
    ],
  }),
  // The same capture's Friend requests box, under viewer.side_feed.
  FriendingRequestsSideFeedUnit: () => ({
    nodes: [{ __typename: 'FriendingRequestsSideFeedUnit', is_hidden: false, highlighted_requests: [{ id: 'r1', is_seen: false, user: { id: '1' } }] }],
  }),
  MarketplaceFeedAdStory: () => ({ node: { __typename: 'MarketplaceFeedAdStory', id: 'ad', ad_id_string: '1' }, cursor: 'm' }),
  SEARCH_ADS: () => ({ cursor: 's', node: { __typename: 'SearchRenderable', role: 'SEARCH_ADS' }, rendering_strategy: { __typename: 'SearchResultsAdRenderingStrategy' } }),
  // The shape is the live empty answer (tests/fixtures/useInstreamAdsHaloFetcherQuery.jsonl) with one break in it.
  instream_video_ad_breaks: () => ({ instream_video_ad_breaks: [{ id: 'break-1', start_time_ms: 30000 }], post_roll_ad_break: { id: 'post-roll' } }),
  // The schedule a video part carries (tests/fixtures/video-ad-breaks.jsonl).
  instream_video_ad_breaks_comet: () => ({
    id: 'v1',
    instream_extra_config: { instream_halo_delay_time_seconds: 16 },
    instream_video_ad_breaks_comet: { mid_rolls: [{ index: 0, instream_placement: 'MID_ROLL', time_offset_in_ms: 60000 }], pre_roll: null },
  }),
  reels_showcase: () => ({
    __typename: 'ShowcaseFeedUnit', showcase_story_type: 'SHOWCASE_SHORT_VIDEO',
    showcase_item: [{ id: 'reel-1', attachment: { __typename: 'ShowcaseShortVideoAttachment' } }],
  }),
  follow_button: () => titled('suggested', followTitle),
  group_join: () => titled('suggested', joinTitle),
  // Their own feed edges, as captured on 2026-10-21 (the -pymk and -group-suggestions fixtures).
  people_you_may_know: () => edge2026('pymk', {}, { __typename: 'PaginatedPeopleYouMayKnowFeedUnit', title: { text: 'People you may know' }, all_users: { edges: [] } }),
  group_suggestions: () => edge2026('groups', {}, { __typename: 'GroupsYouShouldJoinFeedUnit', title: { text: 'Your group suggestions' }, items: [] }),
  genai_label: () => labeled('ai'),
  'sponsored category': () => categorized('ad', 'SPONSORED', '1000000000000201'),
  'suggested category': () => categorized('suggested', 'ENGAGEMENT', '1000000000000202'),
  'promotion category': () => categorized('promotion', 'PROMOTION', '1000000000000203'),
  // An ad between reels as captured on 2026-11-14 (tests/fixtures/FBUnifiedVideoContainerQuery-reel-ad.jsonl).
  reel_ad: () => ({ node: { __typename: 'Story', id: 'reel-ad', sponsored_data: { __typename: 'SposnoredDaat', ad_id: '1', ad_attachment_type: 'video_ad' } }, cursor: 'r' }),
};

test('every row says where it was seen, what lets it past the prefilter and what it does', () => {
  const ids = AD_MARKERS.map((row) => row.id);
  const switches = new Set(features.map((feature) => feature.id));
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const row of AD_MARKERS) {
    assert.ok(row.surface && row.seen, `${row.id} names its surface and live check`);
    assert.ok(switches.has(row.feature), `${row.id} belongs to a real switch`);
    assert.ok(row.text.length > 0 && row.text.every((text) => AD_MARKER_TEXT.includes(text)), `${row.id} has prefilter text`);
    assert.equal(typeof row.match, 'function');
    assert.ok(['drop-node', 'empty-list', 'drop-items'].includes(row.action), `${row.id} has a known action`);
    if (row.action !== 'drop-node') assert.equal(row.kind, 'object', `${row.id}: ${row.action} works on objects`);
    if (row.action === 'drop-items') assert.ok(row.list && typeof row.drop === 'function', `${row.id} names its list and what leaves it`);
  }
});

test("the right column loses its Sponsored box and keeps the boxes around it, in order", () => {
  const column = SAMPLES.AdsSideFeedUnit();
  column.nodes.unshift({ __typename: 'BirthdaysSideFeedUnit' });
  const answer = { data: { viewer: { auxColumnUnits: column } }, extensions: { is_final: true } };
  const line = JSON.stringify(answer);
  const posts = adRule('hideSponsoredPosts', () => true);
  assert.equal(rulesFor(line, [posts]).length, 1, 'the line gets past the prefilter');
  for (const ctx of [{ transport: 'json-parse', friendlyName: '' }, { transport: 'fetch', path: '/api/graphql/', friendlyName: 'CometRightSideHeaderCardsQuery' }]) {
    const out = JSON.parse(transformDocumentLine(line, [posts], ctx));
    assert.deepEqual(out.data.viewer.auxColumnUnits.nodes.map((unit) => unit.__typename), ['BirthdaysSideFeedUnit', 'FriendingRequestsSideFeedUnit'], ctx.transport);
  }
  assert.equal(transformDocumentLine(line, [adRule('hideSponsoredSearch', () => true)]), line, 'only Hide sponsored posts takes it');
  // A column with no ad box, and the ads' own list inside the box, are no match.
  const quiet = { nodes: [{ __typename: 'FriendingRequestsSideFeedUnit' }] };
  assert.deepEqual(pruneAds(structuredClone(quiet), markersFor('hideSponsoredPosts').rows), []);
  assert.equal(adMarkerFor(SAMPLES.AdsSideFeedUnit().nodes[0].item_collection), null);
});

test('Friend requests leaves both lists under its own switch, and every other box stays in order', () => {
  const column = SAMPLES.AdsSideFeedUnit();
  column.nodes.unshift({ __typename: 'BirthdaysSideFeedUnit' });
  const answer = { data: { viewer: { side_feed: SAMPLES.FriendingRequestsSideFeedUnit(), auxColumnUnits: column } }, extensions: { is_final: true } };
  const line = JSON.stringify(answer);
  let route = { type: 'home' };
  const friends = adRule('hideFriendRequestsColumn', () => true, undefined, { route: () => route });
  assert.equal(rulesFor(line, [friends]).length, 1, 'the line gets past the prefilter');
  const fetched = (friendlyName) => ({ transport: 'fetch', path: '/api/graphql/', friendlyName });
  for (const ctx of [{ transport: 'json-parse', friendlyName: '' }, fetched('CometRightSideHeaderCardsQuery'), fetched('CometHomeRightSideEgoRefetchQuery')]) {
    const out = JSON.parse(transformDocumentLine(line, [friends], ctx));
    assert.deepEqual(out.data.viewer.side_feed.nodes, [], ctx.friendlyName || ctx.transport);
    assert.deepEqual(out.data.viewer.auxColumnUnits.nodes.map((unit) => unit.__typename), ['BirthdaysSideFeedUnit', 'AdsSideFeedUnit'], ctx.transport);
  }
  // Only Home's right column: another answer, or inline data on another page, keeps it.
  assert.equal(transformDocumentLine(line, [friends], fetched('FriendingCometRootContentQuery')), line, 'another answer');
  route = { type: 'friends' };
  assert.equal(transformDocumentLine(line, [friends], { transport: 'json-parse', friendlyName: '' }), line, 'inline on the Friends page');
  assert.equal(transformDocumentLine(line, [adRule('hideFriendRequestsColumn', () => true)], { transport: 'json-parse', friendlyName: '' }), line, 'inline, with no page known');
  route = { type: 'home' };
  // With Hide sponsored posts too, each takes only its own box.
  const both = JSON.parse(transformDocumentLine(line, [adRule('hideSponsoredPosts', () => true), friends], { transport: 'json-parse', friendlyName: '' }));
  assert.deepEqual(both.data.viewer.auxColumnUnits.nodes.map((unit) => unit.__typename), ['BirthdaysSideFeedUnit']);
  assert.deepEqual(both.data.viewer.side_feed.nodes, []);
  assert.equal(transformDocumentLine(line, [adRule('hideSponsoredPosts', () => true)]).includes('"highlighted_requests"'), true, 'Hide sponsored posts alone leaves it');
  // The Friends page's own request list isn't a side feed unit, so nothing there matches.
  const friendsPage = { data: { viewer: { friending_possibilities: { edges: [{ node: { __typename: 'User', id: '1' } }] } } } };
  assert.deepEqual(pruneAds(structuredClone(friendsPage), markersFor('hideFriendRequestsColumn').rows), []);
});

test('a row only fires under its own switch', () => {
  const doc = () => ({ data: { serpResponse: { results: { edges: [SAMPLES.SEARCH_ADS()] } }, news_feed: { edges: [SAMPLES.th_dat_spo()] } } });
  assert.deepEqual(pruneAds(doc(), markersFor('hideSponsoredSearch').rows), ['SEARCH_ADS']);
  assert.deepEqual(pruneAds(doc(), markersFor('hideSponsoredPosts').rows), ['th_dat_spo']);
  assert.deepEqual(markersFor('hideSponsoredMarketplace').text, ['"MarketplaceFeedAdStory"']);
  const search = adRule('hideSponsoredSearch', () => true);
  const fired = [];
  const withReport = adRule('hideSponsoredPosts', () => true, (ids) => fired.push(...ids));
  const line = JSON.stringify(doc());
  assert.equal(rulesFor(line, [search]).length, 1);
  const out = JSON.parse(transformDocumentLine(line, [search, withReport]));
  assert.equal(out.data.serpResponse.results.edges[0].node, undefined);
  assert.equal(out.data.news_feed.edges[0].node, undefined);
  assert.deepEqual(fired, ['th_dat_spo']);
  assert.equal(search.match({ transport: 'xhr', path: '/api/graphql/' }), true);
  assert.equal(search.match({ transport: 'xhr', path: '/ajax/bz' }), false);
});

test('in-stream ad breaks are emptied to what Facebook sends when there are none', () => {
  const answer = { data: { scrubber: SAMPLES.instream_video_ad_breaks() }, extensions: { is_final: true } };
  assert.deepEqual(pruneAds(answer), ['instream_video_ad_breaks']);
  assert.deepEqual(answer.data.scrubber, { instream_video_ad_breaks: [], post_roll_ad_break: null });
  const onlyPostRoll = { scrubber: { instream_video_ad_breaks: [], post_roll_ad_break: { id: 'p' } } };
  assert.deepEqual(pruneAds(onlyPostRoll), ['instream_video_ad_breaks']);
  assert.equal(onlyPostRoll.scrubber.post_roll_ad_break, null);
  const none = { scrubber: { instream_video_ad_breaks: [], post_roll_ad_break: null } };
  assert.deepEqual(pruneAds(none), []);
  // Half the pair isn't the answer's shape, so it's left alone.
  const half = { scrubber: { instream_video_ad_breaks: [{ id: 'break-1' }] } };
  assert.deepEqual(pruneAds(half), []);
  assert.equal(half.scrubber.instream_video_ad_breaks.length, 1);
});

test('the ads fetched for a break are only emptied in the answer that fetches them', () => {
  const reels = adRule('hideSponsoredReels', () => true);
  const line = JSON.stringify({ data: { scrubber: SAMPLES.instream_video_ad_breaks() } });
  const ctx = (friendlyName) => ({ transport: 'xhr', path: '/api/graphql/', friendlyName });
  const own = JSON.parse(transformDocumentLine(line, [reels], ctx('useInstreamAdsHaloFetcherQuery')));
  assert.deepEqual(own.data.scrubber, { instream_video_ad_breaks: [], post_roll_ad_break: null });
  assert.equal(transformDocumentLine(line, [reels], ctx('FBUnifiedVideoContainerQuery')), line, 'another answer with the same keys is left alone');
  assert.equal(transformDocumentLine(line, [reels], { transport: 'json-parse', friendlyName: '' }), line, 'never in inline page data');
});

test('a video ad break schedule is set to what Facebook sends for a video without breaks', () => {
  const reels = adRule('hideSponsoredReels', () => true);
  const doc = { label: 'x', path: ['viewer', 'news_feed', 'edges', 2, 'node'], data: SAMPLES.instream_video_ad_breaks_comet() };
  const line = JSON.stringify(doc);
  for (const ctx of [{ transport: 'json-parse', friendlyName: '' }, { transport: 'fetch', path: '/api/graphql/', friendlyName: 'FBUnifiedVideoContainerQuery' }]) {
    const out = JSON.parse(transformDocumentLine(line, [reels], ctx));
    assert.deepEqual(out.data, { id: 'v1', instream_extra_config: { instream_halo_delay_time_seconds: 16 }, instream_video_ad_breaks_comet: null }, ctx.transport);
    assert.deepEqual(out.path, doc.path);
  }
  // A schedule with neither part is some other object of the same name, and stays.
  const other = { instream_video_ad_breaks_comet: { __dr: 'InstreamVideoAdBreaksPlayerImpl_adBreaks$normalization.graphql' } };
  assert.deepEqual(pruneAds(structuredClone(other)), []);
});

test('every row has a sample, and its line gets past the prefilter and is pruned by that row', () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), AD_MARKERS.map((row) => row.id).sort());
  for (const row of AD_MARKERS) {
    if (row.action !== 'drop-node') continue;
    const edge = SAMPLES[row.id]();
    assert.equal(adMarkerFor(edge, markersFor(row.feature).rows)?.id, row.id, `${row.id} catches its own sample first`);
    for (const other of AD_MARKERS.filter((each) => each.feature !== row.feature && adMarkerFor(edge, [each]))) {
      const split = (row.except && other.scope === row.except) || (other.except && other.except === row.scope);
      assert.ok(split, `${row.id} and ${other.id} (${other.feature}) split the answers between them`);
    }
    const line = JSON.stringify({ data: { viewer: { news_feed: { edges: [edge2026('o1'), edge] } } } });
    assert.ok(row.text.some((text) => line.includes(text)), `${row.id}: its own text is in the line`);
    assert.equal(rulesFor(line, [rule]).length, 1, `${row.id}: the line isn't skipped`);
    const out = JSON.parse(transformDocumentLine(line, [rule]));
    const [kept, pruned] = out.data.viewer.news_feed.edges;
    assert.equal(kept.node.id, 'o1');
    assert.equal('node' in pruned || 'rendering_strategy' in pruned, false, `${row.id}: what Facebook draws from is gone`);
    assert.equal(pruned.cursor, edge.cursor, `${row.id}: the cursor stays`);
  }
});

test('sponsored edges lose their node but keep their cursor', () => {
  const doc = feed();
  assert.deepEqual(pruneAds(doc), ['category', 'sponsored_data']);
  const edges = doc.data.viewer.news_feed.edges;
  assert.equal(edges.length, 4);
  assert.deepEqual(edges[1], { category: 'SPONSORED', cursor: 'b' });
  assert.deepEqual(edges[3], { cursor: 'd' });
  assert.equal(edges[0].node.id, 'organic-1');
  assert.equal(edges[2].node.id, 'organic-2');
});

test('a feed without ads is left exactly as it was', () => {
  const doc = feed();
  doc.data.viewer.news_feed.edges = [doc.data.viewer.news_feed.edges[0], doc.data.viewer.news_feed.edges[2]];
  const before = structuredClone(doc);
  assert.deepEqual(pruneAds(doc), []);
  assert.deepEqual(doc, before);
});

test('streamed @stream chunks are pruned too', () => {
  const chunk = { label: 'CometNewsFeed_viewer$stream$CometNewsFeed_viewer_news_feed', path: ['viewer', 'news_feed', 'edges', 4], data: { category: 'SPONSORED', node: { id: 'ad' }, cursor: 'e' } };
  assert.deepEqual(pruneAds(chunk), ['category']);
  assert.deepEqual(chunk.data, { category: 'SPONSORED', cursor: 'e' });
});

test('inline page data (ScheduledServerJS / RelayPrefetchedStreamCache) is reached', () => {
  const inline = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], ['id', { __bbox: { result: feed() } }]]] } }]]] };
  assert.deepEqual(pruneAds(inline), ['category', 'sponsored_data']);
  const edges = inline.require[0][3][0].__bbox.require[0][3][1].__bbox.result.data.viewer.news_feed.edges;
  assert.equal(edges.filter((edge) => edge.node).length, 2);
});

test('adMarkerFor rejects things that are not edges', () => {
  assert.equal(adMarkerFor(null), null);
  assert.equal(adMarkerFor([]), null);
  assert.equal(adMarkerFor({ category: 'SPONSORED' }), null);
  assert.equal(adMarkerFor({ node: null }), null);
  assert.equal(adMarkerFor({ node: { sponsored_data: null } }), null);
  assert.equal(adMarkerFor({ node: null, category: 'SPONSORED' })?.id, 'category');
});

test('2026 feed: organic edges with the renamed fields set to null are kept', () => {
  const doc = { data: { viewer: { news_feed: { edges: [edge2026('o1'), edge2026('o2')] } } } };
  const before = structuredClone(doc);
  assert.deepEqual(pruneAds(doc), []);
  assert.deepEqual(doc, before);
});

test('2026 feed: the sponsored label section marks an ad even when field names change again', () => {
  const doc = { data: { viewer: { news_feed: { edges: [edge2026('o1'), labelOnly()] } } } };
  assert.deepEqual(pruneAds(doc), ['sponsored label']);
  assert.deepEqual(doc.data.viewer.news_feed.edges.map((e) => e.node?.id ?? null), ['o1', null]);
});

test('a friend sharing an ad is not an ad', () => {
  const share = edge2026('share', {}, { attached_story: { __typename: 'Story', id: 'shared-ad', comet_sections: adLabel } });
  assert.equal(hasSponsoredLabel(share.node), false);
  assert.equal(adMarkerFor(share), null);
});

test("a story without a title section isn't a suggestion because of a Follow button inside the post it shares", () => {
  const follow = { __typename: 'CometFeedStoryFollowButtonStrategy' };
  const share = { __typename: 'Story', id: 'share', comet_sections: { content: { story: { attached_story: { __typename: 'Story', id: 'page-post', comet_sections: { follow } } } } } };
  assert.equal(titleHas(share, follow.__typename), false);
  assert.equal(titleHas({ ...share, follow }, follow.__typename), true, 'its own button still counts');
});

test('a page wrapper holding an ad deep inside keeps its node', () => {
  const group = { data: { node: { __typename: 'Group', group_feed: { edges: [edge2026('g1'), edge2026('g-ad', {}, { comet_sections: adLabel })] } } } };
  assert.equal(adMarkerFor(group.data), null);
  assert.deepEqual(pruneAds(group), ['sponsored label']);
  assert.equal(group.data.node.__typename, 'Group');
  assert.deepEqual(group.data.node.group_feed.edges.map((e) => e.node?.id ?? null), ['g1', null]);
});

test('Marketplace ad cards go, listings stay', () => {
  const doc = { data: { viewer: { marketplace_feed_stories: { edges: [
    { node: { __typename: 'MarketplaceFeedGeneralListingObject', id: 'l1' }, cursor: 'm1' },
    { node: { __typename: 'MarketplaceFeedAdStory', id: 'ad', ad_id_string: '1', ad_impression_client_token: 'x' }, cursor: 'm2' },
  ] } } } };
  assert.deepEqual(pruneAds(doc), ['MarketplaceFeedAdStory']);
  assert.deepEqual(doc.data.viewer.marketplace_feed_stories.edges.map((e) => e.node?.id ?? null), ['l1', null]);
});

test('search ads go with the story beside their node, other search modules stay', () => {
  // Live shape 2026-10-10: the ad's story sits in rendering_strategy, next to node, not in it.
  const post = (role) => ({ cursor: role, logging_unit_id: 'u', node: { __typename: 'SearchRenderable', role }, rendering_strategy: { __typename: 'SearchRichPostRenderingStrategy', click_model: {} } });
  const ad = {
    cursor: 'ad', logging_unit_id: 'u', node: { __typename: 'SearchRenderable', role: 'SEARCH_ADS' },
    rendering_strategy: { __typename: 'SearchResultsAdRenderingStrategy', view_model: { story: { th_dat_spo: { x: 1 }, comet_sections: adLabel } } },
  };
  const doc = { data: { serpResponse: { results: { edges: [post('FEED_POSTS'), ad, post('POST_SILVER_TORCH')] } } } };
  assert.deepEqual(pruneAds(doc), ['SEARCH_ADS']);
  const edges = doc.data.serpResponse.results.edges;
  assert.deepEqual(edges.map((e) => e.node?.role ?? null), ['FEED_POSTS', null, 'POST_SILVER_TORCH']);
  assert.deepEqual(edges[1], { cursor: 'ad', logging_unit_id: 'u' });
  assert.equal(edges[0].rendering_strategy.__typename, 'SearchRichPostRenderingStrategy');
  assert.doesNotMatch(JSON.stringify(doc), /th_dat_spo|CometStorySponsoredLabelStrategy/);
});

test('markers: a 2026 ad line is picked up, and an organic line only for its category, which leaves it as it was', () => {
  const organic = JSON.stringify({ data: { viewer: { news_feed: { edges: [edge2026('o1')] } } } });
  const ad = JSON.stringify({ data: { viewer: { news_feed: { edges: [SAMPLES.th_dat_spo()] } } } });
  assert.equal(rulesFor(ad, [rule]).length, 1);
  assert.equal(rulesFor(organic, [rule]).length, 1, 'every Home story carries a hashed category to read');
  assert.equal(transformDocumentLine(organic, [rule]), organic);
  const uncategorized = JSON.stringify({ data: { viewer: { news_feed: { edges: [{ ...edge2026('o1'), cat_sensitive: null }] } } } });
  assert.equal(rulesFor(uncategorized, [rule]).length, 0);
  for (const feature of ['hideSponsoredMarketplace', 'hideSponsoredSearch', 'hideSponsoredReels', 'hideAiPosts', 'hideReelsInFeed']) {
    assert.equal(rulesFor(organic, [adRule(feature, () => true)]).length, 0, `${feature} doesn't read categories`);
  }
});

test("Facebook's category backs up the rows that name an ad, a suggestion or a promotion", () => {
  const home = { route: () => parseRoute('https://www.facebook.com/') };
  const run = (feature, edges, ctx = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' }) => {
    const doc = { data: { viewer: { news_feed: { edges } } } };
    const fired = [];
    adRule(feature, () => true, (ids) => fired.push(...ids), home).transform(doc, ctx);
    return { fired, kept: doc.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null) };
  };
  // Two people's photo posts on 2026-10-22 were ENGAGEMENT with no Follow or Join button.
  const photo = { comet_sections: { content: { story: { attachments: [{ __typename: 'PhotoAttachment' }] } } } };
  const feed = () => [
    categorized('friend', 'ORGANIC', '1000000000000210', photo),
    categorized('photo', 'ENGAGEMENT', '1000000000000211', photo),
    plainCategory('qp', 'ENGAGEMENT_QP'),
    categorized('ad', 'SPONSORED', '1000000000000212'),
    plainCategory('plain-ad', 'SPONSORED'),
    categorized('high', 'HIGH_VALUE_PROMOTION', '1000000000000213'),
    plainCategory('friendly', 'FRIENDLY_FEED_PROMOTION'),
  ];
  assert.deepEqual(run('hideSuggestedPosts', feed()), {
    fired: ['suggested category', 'suggested category'],
    kept: ['friend', null, null, 'ad', 'plain-ad', 'high', 'friendly'],
  });
  assert.deepEqual(run('hideSponsoredPosts', feed()), {
    fired: ['sponsored category', 'cat_sensitive'],
    kept: ['friend', 'photo', 'qp', null, null, 'high', 'friendly'],
  });
  assert.deepEqual(run('hidePromotions', feed()), {
    fired: ['promotion category', 'promotion category'],
    kept: ['friend', 'photo', 'qp', 'ad', 'plain-ad', null, null],
  });
  const search = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'SearchCometResultsPaginatedResultsQuery' };
  assert.deepEqual(run('hideSuggestedPosts', feed(), search).fired, [], 'suggestions stay in search, as with the buttons');
  assert.deepEqual(run('hidePromotions', feed(), search).fired, []);
  assert.deepEqual(run('hideSponsoredPosts', feed(), search).fired, ['sponsored category', 'cat_sensitive'], 'ads go everywhere');
});

test("the rows that see an ad or a suggestion themselves still name the drop, and an edge with nothing to draw isn't counted", () => {
  const ad = categorized('ad', 'SPONSORED', '1000000000000220', { th_dat_spo: { is_demo_ad: false } });
  const suggestion = categorized('suggested', 'ENGAGEMENT', '1000000000000221', titled('x', followTitle).node);
  assert.equal(adMarkerFor(ad)?.id, 'th_dat_spo');
  assert.equal(adMarkerFor(suggestion)?.id, 'follow_button');
  const doc = { data: { viewer: { news_feed: { edges: [ad, suggestion, plainCategory('qp', 'ENGAGEMENT_QP'), plainCategory('plain-ad', 'SPONSORED')] } } } };
  assert.deepEqual(pruneAds(doc), ['th_dat_spo', 'follow_button', 'suggested category', 'cat_sensitive']);
  assert.deepEqual(pruneAds(doc), [], 'a second pass changes nothing');
  for (const category of ['ENGAGEMENT_QP', 'PROMOTION']) {
    assert.equal(adMarkerFor({ ...plainCategory('x', category), node: null }), null, `${category} with a null node`);
  }
});

test('categories that only say where a unit goes are left alone by every row', () => {
  const others = ['UNKNOWN', 'ORGANIC', 'FIXED_POSITION', 'END_OF_FEED_CONTENT', 'FB_STORIES', 'FB_STORIES_ENGAGEMENT', 'SHOWCASE', 'FB_SHORTS', 'TRENDING',
    'MULTI_FB_STORIES_TRAY', 'END_OF_FEED_REELS', 'FB_SHORTS_FALLBACK', 'FRIENDLY_FEED_MID_CARD', 'INJECTED_STORY', 'LIMITED_PERSONALIZATION_NOTICE'];
  others.forEach((category, n) => {
    assert.equal(adMarkerFor(categorized('story', category, `10000000000003${String(n).padStart(2, '0')}`)), null, `${category}, hashed`);
    assert.equal(adMarkerFor(plainCategory('unit', category)), null, `${category}, plain`);
  });
});

test('the network rule prunes a GraphQL line end to end', () => {
  const out = JSON.parse(transformDocumentLine(JSON.stringify(feed()), [rule]));
  assert.deepEqual(out.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null), ['organic-1', null, 'organic-2', null]);
});

test('suggested posts go only on Home and the groups feed, never in search or on a Page', () => {
  const answer = () => ({ data: { viewer: { news_feed: { edges: [edge2026('friend'), SAMPLES.follow_button(), SAMPLES.group_join(), SAMPLES.people_you_may_know(), SAMPLES.group_suggestions()] } } } });
  const fired = [];
  const route = { current: parseRoute('https://www.facebook.com/') };
  const suggested = adRule('hideSuggestedPosts', () => true, (ids) => fired.push(...ids), { route: () => route.current });
  const kept = (doc) => doc.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null);
  const run = (ctx) => {
    const doc = answer();
    suggested.transform(doc, ctx);
    return kept(doc);
  };
  const query = (friendlyName) => ({ transport: 'xhr', path: '/api/graphql/', friendlyName });
  // People you may know has its own switch (#16), so this one leaves that row in.
  const gone = ['friend', null, null, 'pymk', null];
  const untouched = ['friend', 'suggested', 'suggested', 'pymk', 'groups'];
  assert.deepEqual(run(query('CometNewsFeedPaginationQuery')), gone);
  assert.deepEqual(run(query('GroupsCometCrossGroupFeedPaginationQuery')), gone);
  for (const name of ['SearchCometResultsPaginatedResultsQuery', 'ProfileCometTimelineFeedRefetchQuery', 'GroupsCometFeedRegularStoriesPaginationQuery', '']) {
    assert.deepEqual(run(query(name)), untouched, name || 'no name');
  }
  const inline = { transport: 'json-parse', path: '', friendlyName: '' };
  assert.deepEqual(run(inline), gone, 'inline data on Home');
  for (const [href, expected] of [['/groups/feed/', null], ['/groups/123/', 'suggested'], ['/search/top/?q=x', 'suggested'], ['/somepage', 'suggested'], ['/home.php', null]]) {
    route.current = parseRoute(`https://www.facebook.com${href}`);
    assert.equal(run(inline)[1], expected, href);
  }
  assert.deepEqual(fired.slice(0, 3), ['follow_button', 'group_join', 'group_suggestions']);
  assert.equal(inScope({ scope: FEEDS }, inline, null), false, 'no router, no inline pruning');
  assert.equal(inScope({}, query('anything'), null), true, 'a row without a scope runs everywhere');
});

test("a row with an except steps aside on that answer only, and inline data isn't one", () => {
  const query = (friendlyName) => ({ transport: 'xhr', path: '/api/graphql/', friendlyName });
  const inline = { transport: 'json-parse', path: '', friendlyName: '' };
  const reel = () => parseRoute('https://www.facebook.com/reel/');
  assert.equal(inScope({ except: REELS }, query('FBUnifiedVideoContainerQuery'), null), false);
  for (const name of ['CometNewsFeedPaginationQuery', 'FBUnifiedVideoContainerPaginationQuery', '']) {
    assert.equal(inScope({ except: REELS }, query(name), null), true, name || 'no name');
  }
  assert.equal(inScope({ except: REELS }, inline, reel), true, 'inline data on /reel/ stays with the row');
  assert.equal(inScope({ scope: REELS }, inline, reel), false);
  assert.equal(inScope({ scope: FEEDS, except: REELS }, query('FBUnifiedVideoContainerQuery'), null), false);
  const owners = AD_MARKERS.filter((row) => row.except === REELS).map((row) => row.id);
  assert.deepEqual(owners, ['sponsored_data', 'th_dat_spo', 'pso_tad_rens', 'qrz_ctx_seg', 'ad data'], 'the rows reel_ad reads for step aside on its answer');
});

test('an ad between reels is caught under any of its names, and by the typename alone', () => {
  const rows = markersFor('hideSponsoredReels').rows;
  const reel = (field, value) => ({ node: { __typename: 'Story', id: 'reel-ad', [field]: value }, cursor: 'r' });
  for (const field of ['sponsored_data', 'th_dat_spo', 'pso_tad_rens', 'qrz_ctx_seg']) {
    for (const typename of ['SposnoredDaat', 'SponsoredData']) {
      assert.equal(adMarkerFor(reel(field, { __typename: typename, ad_id: '1' }), rows)?.id, 'reel_ad', `${field} as ${typename}`);
    }
  }
  assert.equal(adMarkerFor(reel('pso_tad_rens', null), rows), null, 'an organic reel carries it empty');
  assert.equal(adMarkerFor(reel('rotated_ad_field', { ad_id: '1' }), rows), null, 'an unknown field without the typename is left alone');
  const text = markersFor('hideSponsoredReels').text;
  assert.ok(['"pso_tad_rens":{', '"qrz_ctx_seg":{', '"SposnoredDaat"', '"SponsoredData"', '"lbl_adv_iden"'].every((marker) => text.includes(marker)), 'the prefilter lets each through');
});

// Home on 2026-12-08: the ad field arrived as pso_tad_rens on all 10 ads in 105 edges and was null
// on every other story; th_dat_spo and qrz_ctx_seg weren't sent at all.
test('the renamed ad field and the ad typename drop ads, and leave the empty field on organic posts alone', () => {
  const rows = markersFor('hideSponsoredPosts').rows;
  assert.equal(adMarkerFor(SAMPLES.pso_tad_rens(), rows)?.id, 'pso_tad_rens');
  assert.equal(adMarkerFor(SAMPLES.qrz_ctx_seg(), rows)?.id, 'qrz_ctx_seg');
  assert.equal(adMarkerFor(edge2026('organic', {}, { pso_tad_rens: null, qrz_ctx_seg: null }), rows), null);
  for (const typename of ['SposnoredDaat', 'SponsoredData']) {
    assert.equal(adMarkerFor(edge2026('ad', {}, { rotated_ad_field: { __typename: typename } }), rows)?.id, 'ad data', typename);
  }
  assert.equal(adMarkerFor(edge2026('ad', {}, { rotated_ad_field: { __typename: 'RenamedAdInfo', lbl_adv_iden: 'adv-1' } }), rows)?.id, 'ad data', 'lbl_adv_iden on rotated typename');
  // Other parts of an organic story are left alone, typename or not, and so is a bare node.
  assert.equal(adMarkerFor(edge2026('organic', {}, { rotated_ad_field: { __typename: 'Something' } }), rows), null);
  assert.equal(adMarkerFor({ node: { s: { __typename: 'SposnoredDaat' } }, cursor: 'c' }, rows), null, 'a bare node is never a record');
});

test('People you may know goes on its own switch, on Home and the groups feed only, and takes nothing else (#16)', () => {
  const answer = () => ({ data: { viewer: { news_feed: { edges: [edge2026('friend'), SAMPLES.follow_button(), SAMPLES.people_you_may_know(), SAMPLES.group_suggestions()] } } } });
  const fired = [];
  const people = adRule('hidePeopleYouMayKnow', () => true, (ids) => fired.push(...ids));
  const run = (friendlyName) => {
    const doc = answer();
    people.transform(doc, { transport: 'xhr', path: '/api/graphql/', friendlyName });
    return doc.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null);
  };
  assert.deepEqual(run('CometNewsFeedPaginationQuery'), ['friend', 'suggested', null, 'groups']);
  assert.deepEqual(run('GroupsCometCrossGroupFeedPaginationQuery'), ['friend', 'suggested', null, 'groups']);
  assert.deepEqual(run('SearchCometResultsPaginatedResultsQuery'), ['friend', 'suggested', 'pymk', 'groups']);
  assert.deepEqual(fired, ['people_you_may_know', 'people_you_may_know']);
  assert.equal(adRule('hidePeopleYouMayKnow', () => false, null).enabled(), false, 'the switch gates the rule');
});

test('People you may know under a new typename still goes, by the typename or the code it is drawn with (#5)', () => {
  const QP = { cat_sensitive: { enc: null, cat: 'ENGAGEMENT_QP' } };
  const drawnWith = (dr) => ({ __module_component_CometFeedUnitContainerSection_feedUnit: { __dr: dr } });
  const edges = () => [
    edge2026('friend'),
    // The row as captured on 2026-10-21, renderer included.
    edge2026('captured', QP, { __typename: 'PaginatedPeopleYouMayKnowFeedUnit', ...drawnWith('CometPYMKQPFeedUnitStrategy.react') }),
    edge2026('renamed', QP, { __typename: 'PeopleYouMayKnowFeedUnit' }),
    edge2026('renderer', QP, { __typename: 'FriendingSuggestionsFeedUnit', ...drawnWith('CometPYMKQPFeedUnitStrategy.react') }),
    // A row of groups is drawn by other code and keeps its typename.
    edge2026('groups', QP, { __typename: 'GroupsYouShouldJoinFeedUnit', ...drawnWith('CometGroupsYouShouldJoinFeedUnitStrategy.react') }),
  ];
  const ids = (doc) => doc.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null);
  const HOME = { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' };

  const fired = [];
  const people = adRule('hidePeopleYouMayKnow', () => true, (found) => fired.push(...found));
  const doc = { data: { viewer: { news_feed: { edges: edges() } } } };
  assert.equal(people.markers.some((marker) => JSON.stringify(doc).includes(marker)), true, 'the prefilter lets the answer through');
  people.transform(doc, HOME);
  assert.deepEqual(ids(doc), ['friend', null, null, null, 'groups']);
  assert.deepEqual(fired, ['people_you_may_know', 'people_you_may_know', 'people_you_may_know']);

  // Hide suggested posts reads the same rows as people, so with People you may know off they stay.
  const suggested = adRule('hideSuggestedPosts', () => true, null);
  const kept = { data: { viewer: { news_feed: { edges: edges() } } } };
  suggested.transform(kept, HOME);
  assert.deepEqual(ids(kept), ['friend', 'captured', 'renamed', 'renderer', null]);
  // A stand-in that only reads like the canary (no typename) is left to the field rows.
  assert.equal(adMarkerFor({ node: { ...drawnWith('CometPYMKQPFeedUnitStrategy.react') }, cursor: 'c' }), null);
});

test("a friend sharing a suggested Page's post is not a suggestion", () => {
  const share = edge2026('share', {}, { attached_story: titled('page-post', followTitle).node });
  assert.equal(adMarkerFor(share), null);
  assert.equal(adMarkerFor(titled('page-post', followTitle))?.id, 'follow_button', 'the same post on its own is one');
});

test('a Follow or Join button outside the title is not a suggestion', () => {
  const plainTitle = { __typename: 'CometFeedStoryTitleWithActorStrategy', story: { comet_sections: {} } };
  const elsewhere = (button) => edge2026('friend', {}, { comet_sections: {
    context_layout: { story: { comet_sections: { title: plainTitle } } },
    content: { story: { comet_sections: { attached_story_layout: { story: { button } } } } },
  } });
  assert.equal(adMarkerFor(elsewhere(followTitle.story.comet_sections.follow_button)), null);
  assert.equal(adMarkerFor(elsewhere(joinTitle.if_viewer_can_join_group.join_action)), null);
});

// A post from a group the account is in, filed ORGANIC with a Join action anyway, as one in
// 250 Home answers came on 2026-10-22. The action names its group by id, `to` by address too.
const groupJoinTitle = { ...joinTitle, if_viewer_can_join_group: { join_action: { __typename: 'GroupJoinForumAction', group: { id: '123' } } } };
const groupPost = (id, category, postId) => categorized(id, category, postId, {
  to: { __typename: 'Group', id: '123', url: 'https://www.facebook.com/groups/Bakers/' },
  comet_sections: { context_layout: { story: { comet_sections: { title: groupJoinTitle } } } },
});

test('a post Facebook files as ORGANIC keeps its Join button, and its group is read for the page', () => {
  assert.equal(adMarkerFor(groupPost('own', 'ORGANIC', '501')), null);
  assert.equal(adMarkerFor(groupPost('other', 'ENGAGEMENT', '502'))?.id, 'group_join');
  const unread = { ...groupPost('unread', 'ORGANIC', '503'), cat_sensitive: { enc: 'f'.repeat(64), cat: null } };
  assert.equal(adMarkerFor(unread)?.id, 'group_join', "a category that doesn't read back");
  assert.deepEqual([...joinGroups(groupPost('own', 'ORGANIC', '501').node)].sort(), ['123', 'bakers']);
  assert.deepEqual([...joinGroups(titled('action', groupJoinTitle).node)], ['123'], 'the action alone');
  const storyTo = { ...joinTitle, story: { to: { __typename: 'Group', id: '77', url: 'https://www.facebook.com/groups/seventy/' } } };
  assert.deepEqual([...joinGroups(titled('to', storyTo).node)].sort(), ['77', 'seventy'], "the title story's group");
  assert.deepEqual([...joinGroups(edge2026('page', {}, { to: { __typename: 'User', id: '9', url: '/groups/x/' } }).node)], [], 'not a group');
  const otherJoin = { ...joinTitle, if_viewer_can_join_group: { join_action: { __typename: 'GroupJoinForumAction', group: { id: '999' } } } };
  const sharing = edge2026('share', {}, { to: groupPost('own', 'ORGANIC', '501').node.to, attached_story: titled('shared', otherJoin).node });
  assert.deepEqual([...joinGroups(sharing.node)].sort(), ['123', 'bakers'], "a shared post's Join action is for its own group");
  const sharingOwn = edge2026('share2', {}, { if_viewer_can_join_group: { join_action: { __typename: 'GroupJoinForumAction', group: { id: '555' } } }, attached_story: titled('shared', otherJoin).node });
  assert.deepEqual([...joinGroups(sharingOwn.node)], ['555'], "and the sharing post's own Join action counts");

  const answer = () => ({ data: { viewer: { news_feed: { edges: [groupPost('own', 'ORGANIC', '501'), groupPost('other', 'ENGAGEMENT', '502'), edge2026('friend')] } } } });
  assert.deepEqual(ownGroupPosts(answer()).map((groups) => [...groups].sort()), [['123', 'bakers']]);
  // A post inside another is read on its own, whatever its holder is, and never adds to it.
  const inner = () => categorized('inner', 'ORGANIC', '504', {
    to: { __typename: 'Group', id: '444' },
    comet_sections: { context_layout: { story: { comet_sections: { title: { ...joinTitle, if_viewer_can_join_group: { join_action: { __typename: 'GroupJoinForumAction', group: { id: '444' } } } } } } } },
  });
  const holding = (outer) => {
    outer.node.items = { edges: [inner()] };
    return ownGroupPosts({ data: { viewer: { news_feed: { edges: [outer] } } } }).map((groups) => [...groups].sort());
  };
  assert.deepEqual(holding(edge2026('friend')), [['444']], 'inside a post that stays');
  assert.deepEqual(holding(groupPost('other', 'ENGAGEMENT', '502')), [['444']], 'inside a suggestion');
  assert.deepEqual(holding(groupPost('own', 'ORGANIC', '501')), [['123', 'bakers'], ['444']], 'inside another of these');
  const doc = answer();
  adRule('hideSuggestedPosts', () => true, null).transform(doc, { transport: 'xhr', path: '/api/graphql/', friendlyName: 'CometNewsFeedPaginationQuery' });
  assert.deepEqual(doc.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null), ['own', null, 'friend']);

  assert.equal(groupInHref('/groups/123/?__cft__[0]=x'), '123');
  assert.equal(groupInHref('https://www.facebook.com/groups/Bakers/posts/9/'), 'bakers');
  assert.equal(groupInHref('/somepage'), null);
  assert.equal(groupInHref(undefined), null);
});

// Facebook's own code (read 2026-12-12) draws the Join button for three join actions and has a
// fourth for a group you're already in. The captured Home stories only ever carried
// GroupJoinForumAction, and a captured group suggestions row held GroupJoinGroupAction as well.
const joinWith = (typename, group = '123') => ({ ...joinTitle, if_viewer_can_join_group: { join_action: { __typename: typename, group: { id: group } } } });

test("every join action Facebook draws a Join button for marks a group suggestion, and the one for a group you're in doesn't", () => {
  for (const typename of ['GroupJoinForumAction', 'GroupJoinGroupAction', 'GroupJoinLOVAction']) {
    assert.equal(adMarkerFor(titled('g', joinWith(typename)))?.id, 'group_join', typename);
    assert.deepEqual([...joinGroups(titled('g', joinWith(typename)).node)], ['123'], typename);
    const own = () => categorized('own', 'ORGANIC', '701', { comet_sections: { context_layout: { story: { comet_sections: { title: joinWith(typename) } } } } });
    assert.equal(adMarkerFor(own()), null, `${typename} from a group you're in`);
    assert.deepEqual(ownGroupPosts({ data: { viewer: { news_feed: { edges: [own()] } } } }).map((groups) => [...groups]), [['123']], typename);
    assert.ok(markersFor('hideSuggestedPosts').text.includes(`"${typename}"`), `${typename} lets an answer past the prefilter`);
  }
  assert.equal(adMarkerFor(titled('g', joinWith('GroupJoinedGroupAction'))), null);
  assert.deepEqual([...joinGroups(titled('g', joinWith('GroupJoinedGroupAction')).node)], []);
});

test("the Follow section of a post with several authors takes no post out by itself, nor does a Page's own Boost button", () => {
  const section = (typename) => ({ ...followTitle, story: { comet_sections: { follow_button: { __typename: typename } } } });
  assert.equal(adMarkerFor(titled('f', section('CometFeedStoryFollowButtonStrategy')))?.id, 'follow_button');
  assert.equal(adMarkerFor(titled('c', section('CometFeedStoryCollabFollowButtonStrategy'))), null);
  assert.equal(adMarkerFor(titled('b', section('CometFeedStoryBoostPostInlineHeaderStrategy'))), null);
});

test('the own groups rule only reads, and only on Home and the groups feed', () => {
  const seen = [];
  const route = { current: parseRoute('https://www.facebook.com/') };
  const own = ownGroupsRule('own', () => true, (groups) => seen.push([...groups].sort()), { route: () => route.current });
  const answer = () => ({ data: { viewer: { news_feed: { edges: [groupPost('own', 'ORGANIC', '501'), groupPost('other', 'ENGAGEMENT', '502')] } } } });
  const query = (friendlyName) => ({ transport: 'xhr', path: '/api/graphql/', friendlyName });
  const inline = { transport: 'json-parse', path: '', friendlyName: '' };
  assert.equal(own.observe, true);
  const doc = answer();
  assert.equal(own.transform(doc, query('CometNewsFeedPaginationQuery')), false);
  assert.deepEqual(doc, answer(), 'the answer is untouched');
  assert.deepEqual(seen, [['123', 'bakers']]);
  own.transform(answer(), query('GroupsCometCrossGroupFeedPaginationQuery'));
  assert.equal(seen.length, 2, 'the groups feed');
  own.transform(answer(), query('SearchCometResultsPaginatedResultsQuery'));
  route.current = parseRoute('https://www.facebook.com/groups/123/');
  own.transform(answer(), inline);
  assert.equal(seen.length, 2, 'not in search or on a group');
  route.current = parseRoute('https://www.facebook.com/');
  own.transform(answer(), inline);
  assert.equal(seen.length, 3, 'inline data on Home');
  assert.equal(own.match({ transport: 'xhr', path: '/ajax/bulk-route-definitions/' }), false);
});

test('a post labeled as made with AI goes, whether Facebook detected it or the author said so', () => {
  assert.equal(adMarkerFor(labeled('ai'))?.id, 'genai_label');
  assert.equal(adMarkerFor(labeled('ai', aiLabel(false, true)))?.id, 'genai_label', 'disclosed by the author');
  assert.equal(adMarkerFor(labeled('plain', aiLabel(false, false))), null, 'a label section that says no');
  assert.equal(hasAiLabel(null), false);

  const share = edge2026('share', {}, { comet_sections: { content: { story: { attached_story: labeled('original').node } } } });
  assert.equal(adMarkerFor(share)?.id, 'genai_label', 'a share of a labeled post');

  // A search result keeps its story behind the result, as in the 2026-10-11 capture.
  const result = { cursor: 'r', node: { __typename: 'SearchRenderable', role: 'TOP_PUBLIC_POSTS' }, rendering_strategy: { view_model: { click_model: { story: labeled('found').node } } } };
  assert.equal(adMarkerFor(result)?.id, 'genai_label');
  const organic = { cursor: 'o', node: { __typename: 'SearchRenderable', role: 'TOP_PUBLIC_POSTS' }, rendering_strategy: { view_model: { click_model: { story: edge2026('fine').node } } } };
  assert.equal(adMarkerFor(organic), null);
});

test('AI-labeled posts go from the feeds and search, never from a post opened by its link or a profile', () => {
  const route = { current: parseRoute('https://www.facebook.com/') };
  const fired = [];
  const rule = adRule('hideAiPosts', () => true, (ids) => fired.push(...ids), { route: () => route.current });
  const run = (ctx) => {
    const doc = { data: { edges: [edge2026('fine'), labeled('ai')] } };
    rule.transform(doc, ctx);
    return doc.data.edges.map((edge) => edge.node?.id ?? null);
  };
  const query = (friendlyName) => ({ transport: 'xhr', path: '/api/graphql/', friendlyName });
  for (const name of ['CometNewsFeedPaginationQuery', 'GroupsCometCrossGroupFeedPaginationQuery', 'SearchCometResultsPaginatedResultsQuery']) {
    assert.deepEqual(run(query(name)), ['fine', null], name);
  }
  for (const name of ['ProfileCometTimelineFeedRefetchQuery', 'GroupsCometFeedRegularStoriesPaginationQuery', 'CometSinglePostDialogContentQuery', '']) {
    assert.deepEqual(run(query(name)), ['fine', 'ai'], name || 'no name');
  }
  const inline = { transport: 'json-parse', path: '', friendlyName: '' };
  for (const [href, expected] of [['/', null], ['/groups/feed/', null], ['/search/top/?q=x', null], ['/someone/posts/pfbid0P1', 'ai'], ['/groups/123/posts/456/', 'ai'], ['/someone', 'ai']]) {
    route.current = parseRoute(`https://www.facebook.com${href}`);
    assert.equal(run(inline)[1], expected, href);
  }
  assert.ok(fired.length > 0 && fired.every((id) => id === 'genai_label'));
});

// Facebook's anti-adblock code parses a canary before it trusts JSON.parse with the first page's
// data, built as GHLDetectionUtilsPreludeSafe builds it (live 2026-11-03; the __bbox part only
// when window.Env carries ubzald07). If any of its nodes comes back missing it reads the page
// with its own parser instead, and the inline ads never reach the rules.
const DECOY = '{"node":{"s":{"__typename":"SponsoredData"}}}';
const LABEL_DECOY = ',"__bbox":{"result":{"data":{"node":{"s":{"__typename":"CometStorySponsoredLabelStrategy"},"th_dat_spo":{"s":1}}}}}';
const canary = (extra) => `{"data":${DECOY},"edges":[${DECOY}],"require":[${DECOY}],"r2":"3f0a7c1b9e42d685","extensions":{"is_final":true}${extra}${' '.repeat(4079)}}`;
const poisoned = (doc) => doc?.data?.node == null || doc?.edges?.[0]?.node == null || doc?.require?.[0]?.node == null
  || (doc?.__bbox != null && doc.__bbox.result?.data?.node == null);

test("Facebook's parse canary comes back whole, boxed or wrapped, while a real ad parsed the same way still goes", () => {
  const win = { JSON: { parse: JSON.parse }, location: { href: 'https://www.facebook.com/' } };
  const net = installNetworkHooks({ win, log: { error() {}, warn() {}, info() {}, debug() {} } });
  for (const feature of new Set(AD_MARKERS.map((row) => row.feature))) net.transformResponses(adRule(feature, () => true));
  for (const extra of ['', LABEL_DECOY]) {
    const text = canary(extra);
    assert.equal(poisoned(win.JSON.parse(text)), false, `plain ${extra ? 'with' : 'without'} the label part`);
    assert.equal(poisoned(win.JSON.parse(`{"q7z":${text}}`).q7z), false, `boxed ${extra ? 'with' : 'without'} the label part`);
    assert.equal(poisoned(win.JSON.parse(`[${text}]`)[0]), false, `wrapped ${extra ? 'with' : 'without'} the label part`);
  }
  const page = { data: { viewer: { news_feed: { edges: [edge2026('fine'), labelOnly(), SAMPLES.th_dat_spo()] } } } };
  const boxed = win.JSON.parse(`{"q7z":${JSON.stringify(page)}}`).q7z;
  assert.deepEqual(boxed.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null), ['fine', null, null]);
  net.teardown();
});

// The canary as the prelude built it on 2026-12-08: the padding key is picked by window.Env
// (zw7qmx, k2vq or b3) and the label part, padded with tabs, comes when Env carries ubzald07.
// The page's own data spelled the typename SposnoredDaat and named the field pso_tad_rens, so
// the canary is checked with those too, in case the prelude follows.
const LABEL_PART = (field, typename) => `,"__bbox":{"result":{"data":{"node":{"s":{"__typename":"${typename}"},"${field}":{"s":1}}}}}`;
const canary2026 = (key, extra, pad, decoy = DECOY) =>
  `{"data":${decoy},"edges":[${decoy}],"require":[${decoy}],"${key}":"3f0a7c1b9e42d685","extensions":{"is_final":true}${extra}${pad.repeat(4079)}}`;

test("today's canary comes back whole under every padding key, and with the renamed field and typename", () => {
  const win = { JSON: { parse: JSON.parse }, location: { href: 'https://www.facebook.com/' } };
  const net = installNetworkHooks({ win, log: { error() {}, warn() {}, info() {}, debug() {} } });
  for (const feature of new Set(AD_MARKERS.map((row) => row.feature))) net.transformResponses(adRule(feature, () => true));
  const label = 'CometStorySponsoredLabelStrategy';
  const decoys = [DECOY, '{"node":{"s":{"__typename":"SposnoredDaat"}}}', '{"node":{"pso_tad_rens":{"__typename":"SposnoredDaat"}}}'];
  for (const key of ['zw7qmx', 'k2vq', 'b3', 'tp4nqvx', 'hv3xkdm', 'qn5zrwx']) {
    for (const decoy of decoys) {
      const texts = [canary2026(key, '', ' ', decoy)];
      for (const field of ['th_dat_spo', 'pso_tad_rens', 'qrz_ctx_seg']) texts.push(canary2026(key, LABEL_PART(field, label), '\t', decoy));
      for (const text of texts) {
        assert.ok(AD_MARKER_TEXT.some((marker) => text.includes(marker)), 'the canary gets past the prefilter, so the rows do read it');
        assert.equal(poisoned(win.JSON.parse(text)), false, `${key} ${decoy}`);
        assert.equal(poisoned(win.JSON.parse(`[${text}]`)[0]), false, `${key} ${decoy} wrapped`);
      }
    }
  }
  // The same parse still takes real ads under qrz_ctx_seg, rotated typenames with lbl_adv_iden,
  // and rotated right-rail containers (sdieFede, gutterPanes, sideFeed, paneTiles, sillTablets).
  const byLbl = edge2026('ad-by-lbl', {}, { zzz_ad_obj: { __typename: 'RenamedAdInfo', lbl_adv_iden: 'abc' } });
  const page = {
    data: {
      viewer: {
        news_feed: { edges: [edge2026('fine'), SAMPLES.pso_tad_rens(), SAMPLES.qrz_ctx_seg(), SAMPLES['ad data'](), byLbl] },
        sdieFede: { paneTiles: [{ __typename: 'RotatedUnit', item_collection: { nodes: [{ sponsored_data: { ad_id: '7' } }] } }, { __typename: 'BirthdaysSideFeedUnit' }] },
        gutterPanes: { paneTiles: [{ __typename: 'AdsSideFeedUnit' }, { __typename: 'EventsSideFeedUnit' }], sillTablets: [{ __typename: 'EventsSideFeedUnit' }, { __typename: 'BirthdaysSideFeedUnit', ads: { nodes: [{ id: 'not-an-ad' }] } }] },
        sideFeed: { nodes: [{ __typename: 'OtherUnit', ads: { nodes: [{ sponsored_data: { ad_id: '8' } }] } }, { __typename: 'ContactsSideFeedUnit' }], sillTablets: [{ __typename: 'TabletUnit', item_collection: { nodes: [{ sponsored_data: { ad_id: '9' } }] } }, { __typename: 'ContactsSideFeedUnit' }] },
      },
    },
  };
  const out = win.JSON.parse(JSON.stringify(page));
  assert.deepEqual(out.data.viewer.news_feed.edges.map((edge) => edge.node?.id ?? null), ['fine', null, null, null, null]);
  assert.deepEqual(out.data.viewer.sdieFede.paneTiles.map((unit) => unit.__typename), ['BirthdaysSideFeedUnit']);
  assert.deepEqual(out.data.viewer.gutterPanes.paneTiles.map((unit) => unit.__typename), ['EventsSideFeedUnit']);
  assert.deepEqual(out.data.viewer.sideFeed.nodes.map((unit) => unit.__typename), ['ContactsSideFeedUnit']);
  assert.deepEqual(out.data.viewer.sideFeed.sillTablets.map((unit) => unit.__typename), ['ContactsSideFeedUnit'], 'an ad under sillTablets is dropped');
  assert.deepEqual(out.data.viewer.gutterPanes.sillTablets.map((unit) => unit.__typename), ['EventsSideFeedUnit', 'BirthdaysSideFeedUnit'], 'organic sillTablets stay');
  net.teardown();
});
