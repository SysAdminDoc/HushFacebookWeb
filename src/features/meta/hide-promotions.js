// Hide the Get Messenger card, as Hushfacebook does on Android, and the rest of Facebook's own
// cards and tips. Facebook calls them quick promotions, and its answers carry them as
// eligible_promotions.nodes or jewel_qp.nodes (captured 2026-10-10 and 2026-10-11):
//   MWQuickPromotionThreadlistBannerQuery            the banner over your chat list
//   CometMessagingJewelDropdownEBUpsellContainerQuery the Messenger menu in the top bar
//   StoriesSuspenseContentPaneRootWithEntryPointQuery qp_viewer, a tip in the story viewer
//                                                    (trigger fb_stories_www_tofu_nux)
// The script empties those lists before Facebook reads them, so there's nothing to draw. Each
// node is one promotion with its surface and trigger, and an empty list is what Facebook sends
// when it has none for you. Every list goes, whatever the surface: an account reminder sent as
// a quick promotion is taken out too, and the description says so. Needs the script running
// in the page.
// Home's own promotion units go too, by the category Facebook gives their feed edge (row
// promotion category in ad-markers.js). None has come up on the test account yet.

import { later } from '../../core/net/payload.js';
import { adRule } from '../feed/ad-markers.js';
import { hideDrawnPosts } from '../feed/drawn-posts.js';
import { feedGuard } from '../feed/feed-guard.js';

export const MARKERS = ['"eligible_promotions"', '"jewel_qp"'];
const LISTS = ['eligible_promotions', 'jewel_qp'];

// Every promotion list in an answer emptied in place. The number of promotions taken out.
export function emptyPromotions(data) {
  let removed = 0;
  (function visit(value, depth) {
    if (!value || typeof value !== 'object' || depth > 60) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const key of LISTS) {
      const nodes = value[key]?.nodes;
      if (Array.isArray(nodes) && nodes.length) {
        removed += nodes.length;
        value[key].nodes = [];
      }
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  })(data, 0);
  return removed;
}

export default {
  id: 'hidePromotions',
  section: 'promotions',
  android: 'Hide the Get Messenger card',
  title: "Hide Facebook's own cards and tips",
  description: 'Takes out the cards Facebook puts up for its own things. That includes Get the Messenger app over your chats or in the Messenger menu, the tips in stories and the promotions it puts between posts on Home. Reminders Facebook sends the same way go too.',
  default: false,
  needsPage: true,

  setup({ net, router, posts, hider, log, toast, storage, settings, enabled, diagnostics }) {
    let removed = 0;
    net.transformResponses({
      // Its own id: the hooks log a rule's first failure only, by id, and the Home rule below
      // takes the switch's.
      id: 'hidePromotions:lists',
      enabled,
      markers: MARKERS,
      // Facebook parses every answer with JSON.parse, so one place covers them all.
      match: (ctx) => ctx.transport === 'json-parse',
      transform(data, ctx, stage) {
        const count = emptyPromotions(data);
        if (!count) return false;
        later(stage, () => {
          removed += count;
          diagnostics?.changed();
        });
        return true;
      },
    });
    // A promotion Facebook drew on the server as Home's first post stays in the data and is
    // hidden on the page (drawn-posts.js).
    const onDrawn = hideDrawnPosts({ posts, hider, router, settings, enabled, reason: 'Promotion', onHide: () => {
      removed++;
      diagnostics?.changed();
    } });
    net.transformResponses(adRule('hidePromotions', enabled, (fired) => {
      removed += fired.length;
      diagnostics?.changed();
    }, { route: () => router?.current(), diagnostics, reason: 'Promotion', onDrawn, ...feedGuard({ net, router, storage, log, toast, title: "Hide Facebook's own cards and tips" }) }));
    diagnostics?.add('Cards and tips held back', () => String(removed));
  },
};
