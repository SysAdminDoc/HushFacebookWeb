// Every marker the feed cleanup switches act on (ads, posts Facebook suggests, and posts it
// labels as made with AI), one row each.
//
//   id       a short name for tests and Diagnostics
//   feature  the switch that turns it on (one per surface, as on Android)
//   surface  where Facebook sends it
//   seen     the live check behind the row, or "not yet" for a shape kept from older captures
//   text     strings that let a response line past the cheap prefilter (rulesFor in payload.js).
//            A line carrying none of them is never parsed for this rule.
//   kind     edge (default): match gets (edge, node) for objects with a node key, node may be
//            null. object: match gets any object.
//   match    whether this value is one to remove
//   scope    optional: which answers the row may touch. Without one, every GraphQL answer and
//            inline page blob. queries: GraphQL friendly names. routes: page types (route.js)
//            for inline page data, which has no name.
//   except   optional: answers the row leaves to another switch's row, in the same shape as scope
//   action   what happens to a match:
//              drop-node   the edge keeps its cursor and every other key, so paging still works,
//                          and loses node and rendering_strategy, which is what Facebook draws
//                          from (uBlock Origin's old approach; a search ad keeps its story in
//                          rendering_strategy, beside the node)
//              empty-list  the row's `empty` keys are set to what Facebook sends when there's
//                          nothing to show
//              drop-items  the row's `list` key keeps only the items `drop` says no to, in
//                          order, so one box leaves a list of boxes and the rest stay
//
// Facebook renames ad fields per relay provider (GHLShouldChangeSponsoredDataFieldName and
// friends were on in the 2026-10-10 capture): sponsored_data arrives as th_dat_spo and the
// edge category is hashed into cat_sensitive {enc, cat: null}. On 2026-12-08 the field came as
// pso_tad_rens (AdGuard also lists qrz_ctx_seg), and its value's typename as SposnoredDaat,
// which the page's own config maps back to SponsoredData (window.Env, q9k7m2x). Field names
// rotate faster than typenames, so the label section's typename and the ad data's own one are
// the rows that last.
//
// Facebook's own category for an edge (feed-category.js) backs the specific rows up. Every
// category in 250 Home answers on 2026-10-22, against the switch that drops it:
//   ORGANIC                 kept (posts from friends, Pages, people and groups you follow),
//                           even with a Join button: one post from a group the test account
//                           is in came ORGANIC with a Join action, so group_join skips ORGANIC
//                           edges and the page check is told their groups (ownGroupsRule)
//   ENGAGEMENT              Hide suggested posts (Facebook's suggestions, with or without a
//                           Follow or Join button)
//   ENGAGEMENT_QP           Hide suggested posts (the group rows) and Hide People you may know
//   SPONSORED               Hide sponsored posts
//   FB_SHORTS               Hide reels in the feed, by its own row (the row of reels)
//   PROMOTION, HIGH_VALUE_PROMOTION, FRIENDLY_FEED_PROMOTION
//                           Hide Facebook's own cards and tips. Not seen yet, kept from the
//                           names
// The rest are left alone. UNKNOWN, FIXED_POSITION, END_OF_FEED_CONTENT, END_OF_FEED_REELS,
// SHOWCASE, TRENDING, INJECTED_STORY, FB_SHORTS_FALLBACK and FRIENDLY_FEED_MID_CARD say
// where a unit goes rather than whether it's an ad or a suggestion, the FB_STORIES ones and
// MULTI_FB_STORIES_TRAY are the stories tray, and LIMITED_PERSONALIZATION_NOTICE is
// Facebook's notice about the feed itself, which shouldn't be hidden. None of them came up.
// Edges in the groups feed carry no category. No survey, events you may like or Pages top
// card units came up either (FCMF hides those): every edge was a Story, the reels row or one
// of the two suggestion rows, and events only came as attachments inside ordinary posts.

import { walk, SKIP } from '../../core/json-walk.js';
import { later } from '../../core/net/payload.js';
import { storyFields } from '../../core/filters/story.js';
import { feedCategory } from './feed-category.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A node Facebook draws is a Relay record, and every record names its __typename. Facebook's
// anti-adblock code (GHLDetectionUtilsPreludeSafe, live 2026-11-03) first parses a canary whose
// nodes are bare objects carrying th_dat_spo and the label's typename. A node missing from it
// says JSON.parse is hooked, and Facebook then reads the first page's data with a parser of its
// own, out of reach, so every ad on that page gets drawn. The rows keyed on a field take records
// only.
const isRecord = (node) => isObject(node) && typeof node.__typename === 'string';

// The ad data's typename, both spellings: Facebook's misspelled one, sent since about 2026-11-14,
// and the real one the October captures carried.
const AD_DATA_TYPENAMES = new Set(['SposnoredDaat', 'SponsoredData']);
const AD_DATA_TEXT = [...AD_DATA_TYPENAMES, 'lbl_adv_iden'].map((name) => `"${name}"`);
const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0;
// A nested object carrying Facebook's ad-data typename or its sponsored advertiser label id
// (lbl_adv_iden), so a renamed field or rotated typename on a real Relay record still matches
// without tripping on bare anti-adblock canaries (no __typename on node) or misfiring alongside
// field-specific rows when Facebook reuses a field on organic stories.
const isAdDataObject = (value) => isObject(value) && (
  AD_DATA_TYPENAMES.has(value.__typename)
  || isNonEmptyString(value.lbl_adv_iden)
);
// A record with a field of its own holding ad data, whatever the field is called this week.
const hasAdData = (node) => isRecord(node) && Object.values(node).some(isAdDataObject);

const LABEL_TYPENAME = 'CometStorySponsoredLabelStrategy';
const FOLLOW_TYPENAME = 'CometFeedStoryFollowButtonStrategy';
// Facebook's own code (read 2026-12-12) fills the title's follow_button section from three
// types: the plain one, this one on a post with several authors, and
// CometFeedStoryBoostPostInlineHeaderStrategy, a Page's own Boost button. Someone you follow can
// post with someone you don't, so this one takes no post out. It only tells the suggestion check
// that a story Facebook filed as suggested has its button.
const COLLAB_FOLLOW_TYPENAME = 'CometFeedStoryCollabFollowButtonStrategy';
// The Join button's action is one of three types in that code, with GroupJoinedGroupAction for
// a group you're already in. Every captured Home story carried the first, and a captured group
// suggestions row held 9 of the second among its 20 groups (2026-10-21).
const JOIN_TYPENAMES = new Set(['GroupJoinForumAction', 'GroupJoinGroupAction', 'GroupJoinLOVAction']);
const JOIN_TEXT = [...JOIN_TYPENAMES].map((name) => `"${name}"`);
const isJoinAction = (value) => JOIN_TYPENAMES.has(value.__typename);
// Rows of people or groups Facebook puts between posts, each a feed edge of its own.
const GROUPS_TYPENAME = 'GroupsYouShouldJoinFeedUnit';
// The People you may know row came as a PaginatedPeopleYouMayKnowFeedUnit on 2026-10-21, and
// named the code Facebook draws it with in a __module_component_ field of its own
// (CometPYMKQPFeedUnitStrategy.react). #5's reporter still saw the row on 0.0.45 while their
// reports counted none taken out by that typename, so either name will do: a typename with
// PeopleYouMayKnow anywhere in it, or a component whose name starts CometPYMK.
const PYMK_NAME = 'PeopleYouMayKnow';
const PYMK_RENDERER = 'CometPYMK';
export function isPymkUnit(node) {
  if (!isRecord(node)) return false;
  if (node.__typename.includes(PYMK_NAME)) return true;
  return Object.keys(node).some((key) => key.startsWith('__module_component_') && typeof node[key]?.__dr === 'string' && node[key].__dr.startsWith(PYMK_RENDERER));
}
// Every story on Home carries a hashed category, so a row reading it lets every feed page past
// the prefilter. Its plain names are added for the edges that carry one.
const HASHED = '"cat_sensitive":{"enc":"';
const SUGGESTED = new Set(['ENGAGEMENT', 'ENGAGEMENT_QP']);
const PROMOTED = new Set(['PROMOTION', 'HIGH_VALUE_PROMOTION', 'FRIENDLY_FEED_PROMOTION']);

// Looks for a value inside one story. Nested edges and a shared post's attached story speak
// for themselves, so a friend's share of an ad or a group page holding an ad doesn't count
// as an ad. A share carries its post more than once (the story's own attached_story, another
// under content.story, and the section that draws it), so every attached_story is left out,
// however deep.
export function storyMatches(node, test) {
  let found = false;
  const shared = new Set();
  walk(node, (value) => {
    if (found || shared.has(value)) return SKIP;
    if (value !== node && 'node' in value && 'cursor' in value) return SKIP;
    if (isObject(value.attached_story)) shared.add(value.attached_story);
    if (test(value)) found = true;
    return undefined;
  });
  return found;
}

export const storyHas = (node, typename) => storyMatches(node, (value) => value.__typename === typename);

export const hasSponsoredLabel = (node) => storyHas(node, LABEL_TYPENAME);

// The Follow and Join buttons that mark a suggestion sit in the story's title, next to the
// author's name. Elsewhere in a story (a shared post's layout, a group you're in) they mean
// something else. When Facebook moves the title, the whole story is searched instead.
const titleOf = (node) => node?.comet_sections?.context_layout?.story?.comet_sections?.title;
const titleMatches = (node, test) => storyMatches(isObject(titleOf(node)) ? titleOf(node) : node, test);
export const titleHas = (node, typename) => titleMatches(node, (value) => value.__typename === typename);
const hasJoin = (node) => titleMatches(node, isJoinAction);

// The group an address points at, the part after /groups/ (an id or the name in its
// address), or null.
export function groupInHref(href) {
  const match = /\/groups\/([^/?#]+)/.exec(String(href ?? ''));
  return match ? match[1].toLowerCase() : null;
}

// The groups a story's Join action is for, the way its heading links them. The action names
// its group by id (if_viewer_can_join_group.join_action.group.id), and the story's `to`, the
// group it went to, gives the address too (2026-10-21 capture, all 15 group_join stories).
export function joinGroups(node) {
  const groups = new Set();
  const title = titleOf(node);
  titleMatches(node, (value) => {
    if (isJoinAction(value) && value.group?.id != null) groups.add(String(value.group.id).toLowerCase());
    return false;
  });
  for (const to of [node?.to, title?.story?.to]) {
    if (!isObject(to) || to.__typename !== 'Group') continue;
    if (to.id != null) groups.add(String(to.id).toLowerCase());
    const name = groupInHref(to.url);
    if (name) groups.add(name);
  }
  return groups;
}

// A post from a group you're in that Facebook still gives a Join action, as it did once in
// 250 Home answers on 2026-10-22. Facebook's own category says it isn't a suggestion.
const isOwnGroupPost = (edge, node) => hasJoin(node) && feedCategory(edge) === 'ORGANIC';

// The groups of each such post in an answer, one set per post. A post inside another is read
// on its own, the way pruneAds judges it.
export function ownGroupPosts(doc) {
  const posts = [];
  walk(doc, (value) => {
    if ('cursor' in value && isObject(value.node) && isOwnGroupPost(value, value.node)) posts.push(joinGroups(value.node));
    return undefined;
  });
  return posts;
}

// Home and the groups feed, where Facebook mixes in what you don't follow. Search results,
// a Page's own timeline and a group you're browsing carry the same Follow and Join buttons,
// so the suggestion rows stay off there.
export const FEEDS = {
  queries: /^(?:CometNewsFeedPaginationQuery|GroupsCometCrossGroupFeedPaginationQuery)$/,
  routes: (route) => route?.type === 'home' || /^\/groups\/feed\/?$/.test(route?.path ?? ''),
};

// The feeds plus search results: everywhere posts come from all over. A post opened from its
// link, a profile and a group you're browsing aren't included.
export const FEEDS_AND_SEARCH = {
  queries: /^(?:CometNewsFeedPaginationQuery|GroupsCometCrossGroupFeedPaginationQuery|SearchCometResultsPaginatedResultsQuery)$/,
  routes: (route) => FEEDS.routes(route) || route?.type === 'search',
};

// The answer that fetches the ads for a video's breaks. It has never come inline with a page.
export const INSTREAM_ADS = {
  queries: /^useInstreamAdsHaloFetcherQuery$/,
  routes: () => false,
};

// The video viewer's answer, behind Reels and a video opened from the Video tab (live
// 2026-11-14). It streams each reel as an edge of viewer.video_feed_unit_feed, an ad now and then
// among them. Inline page data isn't part of it: no reel ad came inline, so one there stays with
// Hide sponsored posts' own rows, which know about posts the server drew.
export const REELS = {
  queries: /^FBUnifiedVideoContainerQuery$/,
  routes: () => false,
};

// Facebook's AI label, a section of the story's header (live 2026-10-11, all 5 labeled
// stories on Home, the groups feed and search): {__typename: GENAI_TYPENAME,
// was_detected_as_ai_generated: true, was_self_disclosed_as_ai_generated: false,
// ai_generated_detected_info: {gen_ai_transparency_type: 'PROVENANCE_DETECTED_CREATED'}}.
// It only counts when it says the post was made with AI, either way.
const GENAI_TYPENAME = 'CometFeedStoryGenAIContentTransparencyStrategy';
const isAiLabel = (value) => isObject(value) && value.__typename === GENAI_TYPENAME
  && (value.was_detected_as_ai_generated === true
    || value.was_self_disclosed_as_ai_generated === true
    || Boolean(value.ai_generated_detected_info?.gen_ai_transparency_type));

// A story carrying the label in its header, or a share of one. When Facebook moves the
// header, the whole story is searched instead.
export function hasAiLabel(story) {
  if (!isObject(story)) return false;
  const metadata = story.comet_sections?.context_layout?.story?.comet_sections?.metadata;
  const own = Array.isArray(metadata) ? metadata.some(isAiLabel) : storyMatches(story, isAiLabel);
  if (own) return true;
  const shared = story.comet_sections?.content?.story?.attached_story ?? story.attached_story;
  return shared !== story && isObject(shared) && hasAiLabel(shared);
}

// Home's right column (live 2026-10-21; rotated container shapes tracked via AdGuard 2409b8d7
// on 2026-12-21, sillTablets via d8ebf772 on 2026-12-24):
// viewer.{auxColumnUnits,sdieFede,gutterPanes,sideFeed}.{nodes,paneTiles,sillTablets} lists
// its boxes in order, an AdsSideFeedUnit (or a renamed unit holding item_collection/ads nodes
// with sponsored_data.ad_id) for the Sponsored box and a FriendingRequestsSideFeedUnit for
// Friend requests. Without the ad unit in the list Facebook draws the column the way it does for
// someone it has no ads for.
const SIDE_AD_TYPENAME = 'AdsSideFeedUnit';
const SIDE_AD_LISTS = ['item_collection', 'ads'];
// A container can hold more than one of these lists, and the walk stops at the first row that
// matches it, so each right-column row cleans all of them.
const SIDE_COLUMN_LISTS = ['nodes', 'paneTiles', 'sillTablets'];
const isSideAdUnit = (value) => isObject(value) && (
  value.__typename === SIDE_AD_TYPENAME
  || SIDE_AD_LISTS.some((key) => {
    const list = value[key]?.nodes;
    return Array.isArray(list) && list.some((entry) => isObject(entry?.sponsored_data) && isNonEmptyString(entry.sponsored_data.ad_id));
  })
);
// The Friend requests box is drawn from viewer.side_feed.nodes in the same answer (its requests
// under highlighted_requests), and the column's own list holds a bare one after the ad unit.
const FRIEND_REQUESTS_TYPENAME = 'FriendingRequestsSideFeedUnit';
const isFriendRequestsUnit = (value) => isObject(value) && value.__typename === FRIEND_REQUESTS_TYPENAME;

// Home's right column: the inline answer on a fresh load and the one when Home is drawn again
// (CLAUDE.md, 2026-10-21). Hide Friend requests on Home stays to these, so no other page's
// answer loses a request. The box drawn from anything else is still hidden on the page.
export const HOME_RIGHT_COLUMN = {
  queries: /^(?:CometRightSideHeaderCardsQuery|CometHomeRightSideEgoRefetchQuery)$/,
  routes: (route) => route?.type === 'home',
};

// The story an edge draws: its node in a feed, or the story behind a search result.
const storyOf = (edge, node) => (isObject(node) && node.__typename === 'Story'
  ? node
  : edge.rendering_strategy?.view_model?.click_model?.story ?? edge.rendering_strategy?.view_model?.story ?? null);

// mark names which of Facebook's separate marks of an ad a feed row reads: the ad's data (under
// whatever field name it has this week), the Sponsored label, or the feed category. A story two
// of them agree on is an ad, so the runaway guard leaves it out of every row's misfire count
// (createFeedGuard).
export const AD_MARKERS = [
  {
    id: 'category',
    feature: 'hideSponsoredPosts',
    surface: 'news feed (older shape)',
    seen: 'not yet',
    text: ['"SPONSORED"'],
    mark: 'category',
    match: (edge) => edge.category === 'SPONSORED',
    action: 'drop-node',
  },
  {
    id: 'cat_sensitive',
    feature: 'hideSponsoredPosts',
    surface: 'news feed',
    seen: '2026-10-10: on every feed edge, cat null on organic stories',
    text: ['"SPONSORED"'],
    mark: 'category',
    match: (edge) => isObject(edge.cat_sensitive) && edge.cat_sensitive.cat === 'SPONSORED',
    action: 'drop-node',
  },
  {
    id: 'sponsored_data',
    feature: 'hideSponsoredPosts',
    surface: 'news feed (older shape)',
    seen: "not yet on a feed story. 2026-11-03: Home's document carries a sponsored_data object only as an ad link's click tracking ({client_token}), never on a node. 2026-11-14: on every ad between reels, which reel_ad takes",
    text: ['"sponsored_data":{'],
    except: REELS,
    mark: 'ad data',
    match: (edge, node) => isRecord(node) && node.sponsored_data != null,
    action: 'drop-node',
  },
  {
    id: 'th_dat_spo',
    feature: 'hideSponsoredPosts',
    surface: 'news feed',
    seen: '2026-10-10: null on every organic feed story, set inside a search ad',
    text: ['"th_dat_spo":{'],
    except: REELS,
    mark: 'ad data',
    match: (edge, node) => isRecord(node) && node.th_dat_spo != null,
    action: 'drop-node',
  },
  {
    id: 'pso_tad_rens',
    feature: 'hideSponsoredPosts',
    surface: 'news feed',
    seen: '2026-12-08: set on all 10 ads in 105 Home edges ({__typename: SposnoredDaat, ad_id, client_token, ...}) and null on every other story; th_dat_spo and qrz_ctx_seg were not sent',
    text: ['"pso_tad_rens":{'],
    except: REELS,
    mark: 'ad data',
    match: (edge, node) => isRecord(node) && node.pso_tad_rens != null,
    action: 'drop-node',
  },
  {
    id: 'qrz_ctx_seg',
    feature: 'hideSponsoredPosts',
    surface: 'news feed',
    seen: 'not yet on the test account; tracked in AdguardTeam/AdguardFilters 2409b8d7 (2026-12-21) alongside th_dat_spo and pso_tad_rens',
    text: ['"qrz_ctx_seg":{'],
    except: REELS,
    mark: 'ad data',
    match: (edge, node) => isRecord(node) && node.qrz_ctx_seg != null,
    action: 'drop-node',
  },
  // The next rename, before anyone has seen it: any field of the story whose value is ad data.
  {
    id: 'ad data',
    feature: 'hideSponsoredPosts',
    surface: 'news feed',
    seen: '2026-12-08: the value of pso_tad_rens on every Home ad, and of sponsored_data on every ad between reels',
    text: AD_DATA_TEXT,
    except: REELS,
    mark: 'ad data',
    match: (edge, node) => hasAdData(node),
    action: 'drop-node',
  },
  {
    id: 'sponsored label',
    feature: 'hideSponsoredPosts',
    surface: 'news feed',
    seen: '2026-10-10: the "Ad" label section of a search ad',
    text: [`"${LABEL_TYPENAME}"`],
    mark: 'label',
    // Only on real edges (with a cursor): a wrapper holding an ad deep inside isn't an ad.
    match: (edge, node) => isRecord(node) && 'cursor' in edge && hasSponsoredLabel(node),
    action: 'drop-node',
  },
  // After the rows above, which name the drop when they see it too.
  {
    id: 'sponsored category',
    feature: 'hideSponsoredPosts',
    surface: "news feed (Facebook's category for the edge)",
    seen: '2026-10-22: 41 hashed SPONSORED stories and 2 plain ones in 250 Home answers, every one caught by th_dat_spo or cat_sensitive as well',
    text: [HASHED, '"SPONSORED"'],
    mark: 'category',
    match: (edge, node) => isObject(node) && feedCategory(edge) === 'SPONSORED',
    action: 'drop-node',
  },
  {
    id: 'AdsSideFeedUnit',
    feature: 'hideSponsoredPosts',
    surface: "Home's right column (the Sponsored box)",
    seen: '2026-10-21: inline CometRightSideHeaderCardsQuery data on every Home load, the Sponsored box first in viewer.auxColumnUnits.nodes with two ads, Friend requests after it',
    text: [`"${SIDE_AD_TYPENAME}"`, '"sponsored_data":'],
    kind: 'object',
    match: (value) => Array.isArray(value.nodes) && value.nodes.some(isSideAdUnit),
    action: 'drop-items',
    list: 'nodes',
    lists: SIDE_COLUMN_LISTS,
    drop: isSideAdUnit,
  },
  {
    id: 'AdsSideFeedPaneTiles',
    feature: 'hideSponsoredPosts',
    surface: "Home's right column (rotated paneTiles container)",
    seen: 'not yet on the test account; tracked in AdguardTeam/AdguardFilters 2409b8d7 (2026-12-21) for rotated right-rail containers (sdieFede, gutterPanes, sideFeed)',
    text: ['"paneTiles":'],
    kind: 'object',
    match: (value) => Array.isArray(value.paneTiles) && value.paneTiles.some(isSideAdUnit),
    action: 'drop-items',
    list: 'paneTiles',
    lists: SIDE_COLUMN_LISTS,
    drop: isSideAdUnit,
  },
  {
    id: 'AdsSideFeedSillTablets',
    feature: 'hideSponsoredPosts',
    surface: "Home's right column (rotated sillTablets container)",
    seen: 'not yet on the test account; AdguardTeam/AdguardFilters d8ebf772 (2026-12-24) added sillTablets beside nodes and paneTiles',
    text: ['"sillTablets":'],
    kind: 'object',
    match: (value) => Array.isArray(value.sillTablets) && value.sillTablets.some(isSideAdUnit),
    action: 'drop-items',
    list: 'sillTablets',
    lists: SIDE_COLUMN_LISTS,
    drop: isSideAdUnit,
  },
  {
    id: 'FriendingRequestsSideFeedUnit',
    feature: 'hideFriendRequestsColumn',
    surface: "Home's right column (Friend requests)",
    seen: '2026-10-21: inline CometRightSideHeaderCardsQuery data on Home, the box with its request in viewer.side_feed.nodes and a bare one after the ad unit in viewer.auxColumnUnits.nodes',
    scope: HOME_RIGHT_COLUMN,
    text: [`"${FRIEND_REQUESTS_TYPENAME}"`],
    kind: 'object',
    match: (value) => Array.isArray(value.nodes) && value.nodes.some(isFriendRequestsUnit),
    action: 'drop-items',
    list: 'nodes',
    drop: isFriendRequestsUnit,
  },
  {
    id: 'MarketplaceFeedAdStory',
    feature: 'hideSponsoredMarketplace',
    surface: 'Marketplace',
    seen: '2026-10-10: 8 ad cards pruned in the page, grid intact',
    text: ['"MarketplaceFeedAdStory"'],
    match: (edge, node) => isObject(node) && node.__typename === 'MarketplaceFeedAdStory',
    action: 'drop-node',
  },
  {
    id: 'SEARCH_ADS',
    feature: 'hideSponsoredSearch',
    surface: 'search results',
    seen: '2026-10-10: the ad result pruned with its story',
    text: ['"SEARCH_ADS"'],
    match: (edge, node) => isObject(node) && node.role === 'SEARCH_ADS',
    action: 'drop-node',
  },
  {
    id: 'instream_video_ad_breaks_comet',
    feature: 'hideSponsoredReels',
    surface: 'videos and reels in the feed, search, Marketplace and video pages (the ad break schedule)',
    seen: '2026-10-10: each video part comes as {id, instream_extra_config, instream_video_ad_breaks_comet}, in feed pages, video containers, Marketplace, search and inline page data; filled with MID_ROLL breaks (60 s, 120 s) on longer videos and null on the rest',
    text: ['"instream_video_ad_breaks_comet":{'],
    kind: 'object',
    match: (value) => {
      const schedule = value.instream_video_ad_breaks_comet;
      return isObject(schedule) && ('mid_rolls' in schedule || 'pre_roll' in schedule);
    },
    action: 'empty-list',
    empty: { instream_video_ad_breaks_comet: null },
  },
  {
    id: 'instream_video_ad_breaks',
    feature: 'hideSponsoredReels',
    surface: 'videos and reels (the ads fetched for a break)',
    seen: '2026-10-11: useInstreamAdsHaloFetcherQuery sent {scrubber: {instream_video_ad_breaks: [], post_roll_ad_break: null}} for all 31 videos and reels the test account opened; a filled answer not seen yet. Both keys only ever came in that answer',
    text: ['"instream_video_ad_breaks":[{', '"post_roll_ad_break":{'],
    scope: INSTREAM_ADS,
    kind: 'object',
    match: (value) => 'instream_video_ad_breaks' in value && 'post_roll_ad_break' in value
      && ((Array.isArray(value.instream_video_ad_breaks) && value.instream_video_ad_breaks.length > 0) || isObject(value.post_roll_ad_break)),
    action: 'empty-list',
    empty: { instream_video_ad_breaks: [], post_roll_ad_break: null },
  },
  // An ad between reels is a Story whose sponsored_data reads {__typename: 'SposnoredDaat' (their
  // spelling), ad_id, ad_attachment_type: 'video_ad', ...}, as the page's first reel or streamed
  // in as an edge with a path of its own. Its later parts come deferred, with that edge's node in
  // their path, and land on nothing once the node is gone: with it gone the player never asked
  // for the ad's video (useInstreamAdsHaloFetcherQuery). th_dat_spo and pso_tad_rens are the same
  // field renamed, as Facebook does on the feeds, and the value's typename catches the next name.
  {
    id: 'reel_ad',
    feature: 'hideSponsoredReels',
    surface: 'Reels and the video viewer (ads between reels)',
    seen: '2026-11-14: 4 of 35 reels on /reel/ were ads with the script off, each a Story in viewer.video_feed_unit_feed carrying sponsored_data; none of 35 with it on, none with Hide sponsored posts off, and 1 of 35 with this switch off. 2026-12-08: still sponsored_data, on 8 of 39 reels',
    text: ['"sponsored_data":{', '"th_dat_spo":{', '"pso_tad_rens":{', '"qrz_ctx_seg":{', ...AD_DATA_TEXT],
    scope: REELS,
    match: (edge, node) => isRecord(node) && (node.sponsored_data != null || node.th_dat_spo != null || node.pso_tad_rens != null || node.qrz_ctx_seg != null || hasAdData(node)),
    action: 'drop-node',
  },
  // The row comes streamed in with a path of its own (live 2026-11-04: news_feed.edges[2] on two
  // loads), never in the answer the server drew, so emptying it needs no onDrawn: three loads of
  // Home with it emptied threw no #418.
  {
    id: 'reels_showcase',
    feature: 'hideReelsInFeed',
    surface: 'news feed and groups feed (rows of reels)',
    seen: "2026-11-03: Home's document carried one on every load, drawn as the second feed unit (a 409 px row of six reels). With it emptied that unit draws at 0 px with no links, and a friend's reel post further down stays",
    text: ['"ShowcaseFeedUnit"'],
    scope: FEEDS,
    kind: 'object',
    match: (value) => value.__typename === 'ShowcaseFeedUnit' && value.showcase_story_type === 'SHOWCASE_SHORT_VIDEO'
      && Array.isArray(value.showcase_item) && value.showcase_item.length > 0,
    action: 'empty-list',
    empty: { showcase_item: [] },
  },
  // Before follow_button and group_join: the group row's cards carry Join buttons too, and the
  // first row that matches names the drop.
  {
    id: 'people_you_may_know',
    feature: 'hidePeopleYouMayKnow',
    surface: 'news feed (the People you may know row)',
    seen: '2026-10-21: 6 in two Home scrolls, each the first edge of a feed page, titled "People you may know" with 7 people; none in 84 units on 2026-10-11 or 140 posts on 2026-10-22',
    text: [PYMK_NAME, PYMK_RENDERER],
    scope: FEEDS,
    match: (edge, node) => 'cursor' in edge && isPymkUnit(node),
    action: 'drop-node',
  },
  {
    id: 'group_suggestions',
    feature: 'hideSuggestedPosts',
    surface: 'news feed (the Your group suggestions row)',
    seen: '2026-10-21: 15 in three Home scrolls, each the first edge of a feed page, titled "Your group suggestions" with 20 groups',
    text: [`"${GROUPS_TYPENAME}"`],
    scope: FEEDS,
    match: (edge, node) => isObject(node) && 'cursor' in edge && node.__typename === GROUPS_TYPENAME,
    action: 'drop-node',
  },
  {
    id: 'follow_button',
    feature: 'hideSuggestedPosts',
    surface: "news feed and groups feed (Pages and people you don't follow)",
    seen: '2026-10-11: 36 of 137 captured Home stories, always in the title section, drawn as "Name · Follow"',
    text: [`"${FOLLOW_TYPENAME}"`],
    scope: FEEDS,
    match: (edge, node) => isObject(node) && 'cursor' in edge && titleHas(node, FOLLOW_TYPENAME),
    action: 'drop-node',
  },
  {
    id: 'group_join',
    feature: 'hideSuggestedPosts',
    surface: "news feed and groups feed (groups you aren't in)",
    seen: '2026-10-11: 17 of 137 captured Home stories, always in the title section, drawn as "Group · Join"; 2026-10-22: one ORGANIC story in 250 Home answers carried it too, and stays; 2026-12-12: all GroupJoinForumAction so far, the other two join actions go by what Facebook draws the button from',
    text: JOIN_TEXT,
    scope: FEEDS,
    match: (edge, node) => isObject(node) && 'cursor' in edge && hasJoin(node) && !isOwnGroupPost(edge, node),
    action: 'drop-node',
  },
  {
    id: 'suggested category',
    feature: 'hideSuggestedPosts',
    surface: "news feed (Facebook's category for the edge)",
    seen: "2026-10-22: 269 hashed ENGAGEMENT stories in 250 Home answers, 267 with a Follow or Join button and 2 people's photo posts with neither; ENGAGEMENT_QP plain on every People you may know and group suggestions row",
    text: [HASHED, '"ENGAGEMENT"', '"ENGAGEMENT_QP"'],
    scope: FEEDS,
    // People you may know carries ENGAGEMENT_QP too, and has a switch of its own.
    match: (edge, node) => isObject(node) && !isPymkUnit(node) && SUGGESTED.has(feedCategory(edge)),
    action: 'drop-node',
  },
  {
    id: 'genai_label',
    feature: 'hideAiPosts',
    surface: 'news feed, groups feed and search results (posts labeled as made with AI)',
    seen: '2026-10-11: 5 labeled stories, 1 on Home, 1 in the groups feed and 3 in search results, all detected rather than disclosed',
    text: [`"${GENAI_TYPENAME}"`],
    scope: FEEDS_AND_SEARCH,
    match: (edge, node) => 'cursor' in edge && hasAiLabel(storyOf(edge, node)),
    action: 'drop-node',
  },
  {
    id: 'promotion category',
    feature: 'hidePromotions',
    surface: "news feed (Facebook's category for the edge: its own promotions)",
    seen: 'not yet: none in 250 Home answers on 2026-10-22',
    text: [HASHED, '"PROMOTION"', '"HIGH_VALUE_PROMOTION"', '"FRIENDLY_FEED_PROMOTION"'],
    scope: FEEDS,
    match: (edge, node) => isObject(node) && PROMOTED.has(feedCategory(edge)),
    action: 'drop-node',
  },
];

const DROPPED_BY = { 'drop-node': ['node', 'rendering_strategy'] };

const textOf = (rows) => [...new Set(rows.flatMap((row) => row.text))];

// The prefilter strings for every row, once each.
export const AD_MARKER_TEXT = textOf(AD_MARKERS);

// The rows one switch owns, and their prefilter strings.
export function markersFor(feature) {
  const rows = AD_MARKERS.filter((row) => row.feature === feature);
  return { rows, text: textOf(rows) };
}

const rowMatches = (row, value) => ((row.kind ?? 'edge') === 'edge' ? 'node' in value && row.match(value, value.node) : row.match(value));

// The first row that says this value is an ad, or null.
export function adMarkerFor(value, rows = AD_MARKERS) {
  if (!isObject(value)) return null;
  return rows.find((row) => rowMatches(row, value)) ?? null;
}

// Whether a row may touch this answer. route() is the page the inline data arrived on. A row
// steps aside on the answers its except names, which another switch's row takes.
export function inScope(row, ctx, route) {
  if (row.except && inScope({ scope: row.except }, ctx, route)) return false;
  if (!row.scope) return true;
  if (ctx?.transport === 'json-parse') return Boolean(route && row.scope.routes(route()));
  return row.scope.queries.test(ctx?.friendlyName ?? '');
}

// The id a match is known by: the story's for an edge, the object's own otherwise.
export const matchId = (value) => value.node?.post_id ?? value.node?.id ?? value.id ?? null;

// The feed edges Facebook already drew on the server, each with its place in the feed (1 for
// the first). React hydrates those posts from the page's inline data, so taking one out there
// leaves the drawn post with nothing to match: React throws #418 and draws the page again. Live
// 2026-11-03 on the groups feed, that happened on every load whose first post was a suggestion
// and on none without one. They're the edges in an inline blob's own answer ({data, extensions}).
// Edges streamed in after it come as blobs of their own with a path, and React draws those itself.
// Search results aren't drawn on the server even inline (live 2026-11-03, /search/posts/: a story
// taken out of the inline answer threw nothing), and the page numbers only the results still
// there, so after a pruned ad a place would name the next post. They're dropped like the rest.
// A GraphQL answer Facebook fetched can go through JSON.parse too, as {data, extensions} itself (a
// line too long for the network hook, or one it already let go). React draws those, so none count.
export function drawnEdges(doc) {
  const places = new Map();
  if (isObject(doc) && 'data' in doc && 'extensions' in doc) return places;
  walk(doc, (value) => {
    if (!isObject(value) || !isObject(value.data) || !('extensions' in value) || 'path' in value) return undefined;
    walk(value.data, (inner) => {
      if (!isObject(inner) || !Array.isArray(inner.edges)) return undefined;
      inner.edges.forEach((edge, i) => {
        if (isObject(edge) && 'node' in edge && edge.node?.__typename !== 'SearchRenderable') places.set(edge, i + 1);
      });
      return undefined;
    });
    return SKIP;
  });
  return places;
}

// The runaway guard. A row that would take most of a feed is far more likely Facebook putting a
// field the row reads on ordinary stories (field names rotate, see the top of this file) than a
// feed that really is mostly ads, and it would leave Home empty with no word. Once GUARD_MIN
// stories have come on one feed page and a row has matched more than GUARD_SHARE of them, the row
// stops dropping there until another feed page, and the switch says so
// (cm68/facebook-sponsored-filter stands down at 70%). The Home captures' highest share for one
// guarded row is in tests/feed-guard.test.js. Hide suggested posts isn't guarded: suggestions
// were 269 of 517 live Home stories (2026-10-22, the suggested category row), so a feed that's
// mostly suggestions is ordinary and a share can't tell it from a misfire. It has a check of its
// own that goes by the Follow and Join buttons (createSuggestionGuard). A post opened over the
// feed keeps the page's count, as the filter fuse does (filters.js).
export const GUARD_SHARE = 0.6;
export const GUARD_MIN = 12;

// A story or unit of a feed: Home sends Facebook's feed category on every edge (feed-category.js),
// and a Story covers a feed that sends none. Notification rows and other lists carry cursors too.
export const isFeedEdge = (value) => 'cat_sensitive' in value || 'category' in value || value.node?.__typename === 'Story';

// The feed edges in one answer, not looking inside one, since a story's comments and attachments
// carry cursors of their own. Live answers carry one edge each, streamed with a path, or a few in
// the first page.
function storiesIn(doc) {
  const stories = [];
  walk(doc, (value) => {
    if (Array.isArray(value) || !('cursor' in value)) return undefined;
    if (isFeedEdge(value)) stories.push(value);
    return SKIP;
  });
  return stories;
}
export const feedEdges = (doc) => storiesIn(doc).length;

// The stories drawn on the server (drawnEdges) that a switch keeps in the data for the page to
// hide instead. They won't show either, so the runaway guard counts them as gone. Returns true, so
// a prune's keep can mark and keep in one call.
const onPage = new WeakSet();
export const hideOnPage = (edge) => {
  onPage.add(edge);
  return true;
};

// Calls reset when a new feed page comes. A page that isn't a feed (a post opened over Home)
// keeps the one before.
function feedPage(route, reset) {
  let page = null;
  return () => {
    const now = route?.();
    if (!FEEDS.routes(now)) return;
    const key = `${now.path}:${now.feed}`;
    if (key === page) return;
    page = key;
    reset();
  };
}

// One tab's guard, shared by the switches it covers. Each switch's rule only reads the answers
// carrying its own markers (an AI label, a sponsored field), so the stories are counted by the
// guard's own rule, which reads every feed answer and has to run before theirs. A story another
// rule takes (Hide suggested posts, a filter) would never show, so it comes off the count:
// suggestions are about half of Home, and counting them would let a row take every other story
// and stay under the share. A switch the guard leaves out says which stories it takes
// (alsoTakes), so those come off even before it reads the answer or when the page hides one.
// see(found, own, stage) takes one switch's matches in one answer, [edge, ids of the rows that
// matched it, sure], and returns [id, { dropped, checked }] for each of own, that switch's rows,
// that stands down because of them. Only the answer's own stories count, never one nested in a
// story. sure says rows reading two separate marks of an ad matched it (AD_MARKERS' mark): such
// a story is in a row's dropped but never puts it past the share. A field Facebook moves onto
// ordinary stories matches them alone, while with every other switch on, a Home whose stories
// are nearly all ads stays an ad-heavy page, not a misfire (live 2026-12-08: 11 of the 12 stories
// left were ads, and the label and category rows paused while the ad data rows, which a few of
// those ads didn't carry, stayed under the share).
// Counts and stand-downs come undone with the answer when a rule fails on it (stage.undo), so a
// pause always reaches the page with its notice. A switch that reads the answer later (Hide old
// posts, a filter) can still take some of its stories, so once every rule has read it,
// recheck(own) stands down a row the smaller count puts past the share and returns it the same
// way. kept(id) names a row that never stands down.
export function createFeedGuard({ route, share = GUARD_SHARE, min = GUARD_MIN, kept = () => false } = {}) {
  let checked = 0;
  // The stories of the answer being read, and every story a guarded row took.
  let current = null;
  const taken = new WeakSet();
  // What switches the guard leaves out say they take (alsoTakes, given the stories still showing
  // and returning the ones it takes): such a story won't show either, even before that switch
  // reads the answer (Hide suggested posts runs after Hide sponsored posts) or when the page
  // hides it instead. mine holds the stories the calling switch takes. A story drawn on the server
  // keeps its node, so one a switch leaves for the page to hide is marked instead (hideOnPage).
  const others = new Set();
  const gone = (stories, mine) => {
    if (!stories) return 0;
    const open = [...stories].filter((edge) => !taken.has(edge) && !mine?.has(edge));
    const away = new Set(open.filter((edge) => !('node' in edge) || onPage.has(edge)));
    const showing = open.filter((edge) => !away.has(edge));
    for (const takes of others) for (const edge of takes(showing)) away.add(edge);
    return away.size;
  };
  // Every story each row matched, and the ones it matched with no second mark (see's sure).
  const hits = new Map();
  const alone = new Map();
  const down = new Map();
  const turn = feedPage(route, () => {
    checked = 0;
    hits.clear();
    alone.clear();
    down.clear();
  });
  const add = (counts, id, stage) => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
    stage?.undo(() => counts.set(id, counts.get(id) - 1));
  };
  const standDown = (own, counted, stage) => {
    const fresh = [];
    if (counted < min) return fresh;
    for (const id of new Set(own)) {
      if ((alone.get(id) ?? 0) <= counted * share || down.has(id) || kept(id)) continue;
      const counts = { dropped: hits.get(id) ?? 0, checked: counted };
      down.set(id, counts);
      stage?.undo(() => down.delete(id));
      fresh.push([id, counts]);
    }
    return fresh;
  };
  return {
    rule: {
      id: 'feedGuard',
      enabled: () => true,
      markers: ['"cursor":'],
      match: (ctx) => ctx.transport === 'json-parse' || ctx.path.startsWith('/api/graphql'),
      transform(doc, ctx, stage) {
        current = null;
        if (!inScope({ scope: FEEDS }, ctx, route)) return false;
        turn();
        const stories = new Set(storiesIn(doc));
        current = stories;
        checked += stories.size;
        stage?.undo(() => {
          checked -= stories.size;
          current = null;
        });
        // Once every rule has read the answer, what the others took comes off.
        stage?.defer(() => {
          checked -= gone(stories);
          current = null;
        });
        return false;
      },
    },
    see(found, own, stage) {
      turn();
      const stories = [];
      for (const [edge, ids, sure] of found) {
        if (!current?.has(edge) || !ids.length) continue;
        stories.push([edge, ids]);
        for (const id of ids) {
          add(hits, id, stage);
          if (!sure) add(alone, id, stage);
        }
      }
      const mine = new Set(stories.filter(([, ids]) => ids.some((id) => !down.has(id))).map(([edge]) => edge));
      const fresh = standDown(own, checked - gone(current, mine), stage);
      // A story a row still drops is the guard's to count, whatever reads the answer after.
      for (const [edge, ids] of stories) if (ids.some((id) => !down.has(id))) taken.add(edge);
      return fresh;
    },
    // Called once every rule has read the answer, when the stories the later ones took are off.
    recheck(own) {
      turn();
      return standDown(own, checked);
    },
    // The rows standing down on this feed page.
    paused() {
      turn();
      return down;
    },
    // Puts a row back on this page (Keep hiding).
    resume(id) {
      down.delete(id);
    },
    // takes(stories) returns the ones another switch takes, so they come off the count.
    alsoTakes(takes) {
      others.add(takes);
    },
  };
}

// Hide suggested posts' own runaway check, which goes by the button instead of a share. Live,
// 267 of the 269 stories Facebook filed as suggested carried a Follow or Join button
// (2026-10-22), and the other 2 were people's photo posts. Once GUARD_MIN stories filed as
// suggested have come on one feed page and more than half of them had no button (nor are a
// group suggestions row), the category looks wrong, and the suggested category row stands
// down there. The rows that go by the button keep going. Same see, paused and resume as
// createFeedGuard. takes(edges, rows) answers the feed guard's alsoTakes before the switch reads
// the answer: the edges its rows will take, this check's own verdict on them included, so a row
// it's about to pause gives its stories back to the count. kept(id) names a row that never
// stands down.
export const CATEGORY_ROW = 'suggested category';
const isButton = (value) => value.__typename === FOLLOW_TYPENAME || value.__typename === COLLAB_FOLLOW_TYPENAME || isJoinAction(value);
const hasButton = (node) => node.__typename === GROUPS_TYPENAME || titleMatches(node, isButton);

// What a story with no button carries where one would be, for the log: the type names in its
// title section, and whether a Follow or Join type sits somewhere else in the story. Type names
// are Facebook's own words for kinds of things (User, Group, the code that draws a section), so
// nothing of the post's is in it.
const SHAPE_NAMES = 8;
const SHAPES_SHOWN = 3;
export function titleShape(node) {
  const title = titleOf(node);
  if (!isObject(title)) return 'no title section';
  const names = new Set();
  storyMatches(title, (value) => {
    if (typeof value.__typename === 'string' && /^\w{1,80}$/.test(value.__typename)) names.add(value.__typename);
    return false;
  });
  const shown = [...names].sort().slice(0, SHAPE_NAMES).join('+') || 'no types';
  return storyMatches(node, isButton) ? `${shown} with a Follow or Join type outside the title` : shown;
}
const shapeSummary = (shapes) => [...shapes].filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).slice(0, SHAPES_SHOWN)
  .map(([shape, count]) => `${shape} (${count})`).join(', ');

export function createSuggestionGuard({ route, min = GUARD_MIN, kept = () => false } = {}) {
  let filed = 0;
  let bare = 0;
  const down = new Map();
  // What the stories with no button carry in their title on this page, each shape with its count.
  const shapes = new Map();
  // The stories the check has counted, so the look ahead doesn't count them twice.
  const seen = new WeakSet();
  const turn = feedPage(route, () => {
    filed = 0;
    bare = 0;
    down.clear();
    shapes.clear();
  });
  // The stories of found filed as suggested that aren't counted yet, and the ones with no button.
  const tally = (found) => {
    const stories = found.filter(([edge, ids]) => ids.includes(CATEGORY_ROW) && !seen.has(edge)).map(([edge]) => edge);
    return [stories, stories.filter((edge) => !hasButton(edge.node))];
  };
  const note = (plain, by) => {
    for (const edge of plain) {
      const shape = titleShape(edge.node);
      shapes.set(shape, (shapes.get(shape) ?? 0) + by);
    }
  };
  const trips = (count, plain) => count >= min && plain > count / 2 && !down.has(CATEGORY_ROW) && !kept(CATEGORY_ROW);
  return {
    see(found, own, stage) {
      turn();
      const [stories, plain] = tally(found);
      filed += stories.length;
      bare += plain.length;
      note(plain, 1);
      for (const edge of stories) seen.add(edge);
      stage?.undo(() => {
        filed -= stories.length;
        bare -= plain.length;
        note(plain, -1);
        for (const edge of stories) seen.delete(edge);
      });
      if (!trips(filed, bare)) return [];
      const counts = { dropped: bare, checked: filed, shapes: shapeSummary(shapes) };
      down.set(CATEGORY_ROW, counts);
      stage?.undo(() => down.delete(CATEGORY_ROW));
      return [[CATEGORY_ROW, counts]];
    },
    takes(edges, rows) {
      turn();
      const found = edges.map((edge) => [edge, rows.filter((row) => row.action === 'drop-node' && rowMatches(row, edge)).map((row) => row.id)]);
      const [stories, plain] = tally(found);
      const pausing = trips(filed + stories.length, bare + plain.length) ? new Set([...down.keys(), CATEGORY_ROW]) : down;
      return found.filter(([, ids]) => ids.some((id) => !pausing.has(id))).map(([edge]) => edge);
    },
    paused() {
      turn();
      return down;
    },
    resume(id) {
      down.delete(id);
    },
  };
}

// The network rule for one switch: its rows, on every GraphQL answer and inline page blob
// their scope allows. onPrune gets the ids of the rows that fired. With diagnostics and a
// reason, each match goes on the Diagnostics decision list too. Both wait until the page gets
// the pruned answer, and the decision's id is read before the match is changed. posts names the
// rows whose matches are posts, when some aren't (an ad break schedule), and listed: false counts
// them for Overview without putting them on the decision list.
// With onDrawn, an edge the server drew (drawnEdges) keeps its node, and onDrawn gets
// [{ place, signal, posters }] for the page to hide those posts instead (drawn-posts.js). Without
// it they're dropped too. With guard (createFeedGuard), the rows that drop posts are counted on
// the feeds, a row that would take most of one steps aside there, and onStandDown gets what
// guard.see returned, with what guard.recheck returns once every rule has read the answer.
export function adRule(feature, enabled, onPrune, { route, diagnostics, reason, onDrawn, posts, listed = true, guard, onStandDown } = {}) {
  const { rows, text } = markersFor(feature);
  const noting = Boolean(diagnostics && reason);
  return {
    id: feature,
    enabled,
    markers: text,
    match: (ctx) => ctx.transport === 'json-parse' || ctx.path.startsWith('/api/graphql'),
    transform(doc, ctx, stage) {
      const active = rows.filter((row) => inScope(row, ctx, route));
      if (!active.length) return false;
      const decisions = [];
      const report = noting ? (row, value) => {
        if (!posts || posts.includes(row.id)) decisions.push({ post: matchId(value), rule: reason, signal: row.id, layer: 'data', listed });
      } : undefined;
      const drawn = onDrawn && ctx.transport === 'json-parse' ? drawnEdges(doc) : null;
      const kept = [];
      const keep = drawn?.size ? (row, value) => {
        const place = row.action === 'drop-node' ? drawn.get(value) : undefined;
        if (!place) return false;
        kept.push({ place, signal: row.id, posters: storyFields(value.node).posters });
        return hideOnPage(value);
      } : undefined;
      let fresh = [];
      const aside = guard && inScope({ scope: FEEDS }, ctx, route) ? (found) => {
        const dropping = active.filter((row) => row.action === 'drop-node');
        // A story an earlier switch left for the page to hide isn't this row's to count, as when
        // that switch takes it out of the data and the row never sees it. Its own keep comes after.
        const open = found.filter((value) => !onPage.has(value));
        fresh = guard.see(open.map((value) => {
          const matching = dropping.filter((row) => rowMatches(row, value));
          const marks = new Set(matching.map((row) => row.mark).filter(Boolean));
          return [value, matching.map((row) => row.id), marks.size > 1];
        }), dropping.map((row) => row.id), stage);
        return guard.paused();
      } : undefined;
      const fired = pruneAds(doc, active, report, keep, aside);
      if (!fired.length && !kept.length && !fresh.length) return false;
      const own = aside && guard.recheck ? active.filter((row) => row.action === 'drop-node').map((row) => row.id) : null;
      later(stage, () => {
        for (const decision of decisions) diagnostics.decide(decision);
        if (fired.length) onPrune?.(fired);
        if (kept.length) onDrawn(kept);
        // Every rule has read the answer by now, so what the later ones took is off the count.
        const standing = own && (fired.length || kept.length) ? [...fresh, ...guard.recheck(own)] : fresh;
        if (standing.length) onStandDown?.(standing);
      });
      return fired.length > 0;
    },
  };
}

// A rule that only reads: the groups of each post from a group you're in (ownGroupPosts) on
// the feeds, for the page check, which sees only the Join button. onPost gets one set each.
export function ownGroupsRule(id, enabled, onPost, { route } = {}) {
  return {
    id,
    enabled,
    observe: true,
    markers: JOIN_TEXT,
    match: (ctx) => ctx.transport === 'json-parse' || ctx.path.startsWith('/api/graphql'),
    transform(doc, ctx) {
      if (inScope({ scope: FEEDS }, ctx, route)) for (const groups of ownGroupPosts(doc)) onPost(groups);
      return false;
    },
  };
}

// Applies each matching row's action. Returns the ids of the rows that fired, one entry per
// match, so an empty list means nothing changed. report(row, value) hears each match before
// it's changed. A match keep(row, value) says yes to is left as it is and not counted.
// aside(matches), given every match before anything changes, returns the ids of rows to leave
// out: a match of one of those goes to the next row that matches it, if any.
export function pruneAds(doc, rows = AD_MARKERS, report, keep, aside) {
  const found = [];
  walk(doc, (value) => {
    const row = adMarkerFor(value, rows);
    if (!row) return undefined;
    found.push([value, row]);
    return SKIP;
  });
  const out = aside?.(found.map(([value]) => value));
  const left = out?.size ? rows.filter((row) => !out.has(row.id)) : rows;
  const fired = [];
  for (const [value, first] of found) {
    const row = left === rows ? first : adMarkerFor(value, left);
    if (!row || keep?.(row, value)) continue;
    report?.(row, value);
    if (row.action === 'empty-list') {
      for (const [key, empty] of Object.entries(row.empty)) if (key in value) value[key] = Array.isArray(empty) ? [] : empty;
    } else if (row.action === 'drop-items') {
      for (const key of row.lists ?? [row.list]) if (Array.isArray(value[key])) value[key] = value[key].filter((item) => !row.drop(item));
    } else {
      for (const key of DROPPED_BY[row.action]) delete value[key];
    }
    fired.push(row.id);
  }
  return fired;
}
