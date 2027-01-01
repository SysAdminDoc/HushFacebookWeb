// Hide AI-detected posts, as Hushfacebook's patch does on Android: posts Facebook labels as
// made with AI come out of Home, your groups feed and search results before they're drawn,
// along with shares of them. The label is a section of the story's header in Facebook's data
// (ad-markers.js, row genai_label), so this works from the data only and needs page mode.
// A post opened from its link, a profile and a group you're browsing are left alone. One Facebook
// drew on the server stays in the data and is hidden on the page (drawn-posts.js).
//
// Since late November 2026 Facebook also draws an "AI content" button in the header of such a
// post (Social Fixer hides by it from 2026-11-26). A post whose data came in a shape the rule
// doesn't know is hidden by that button on the page, wherever it's drawn.

import { watchPostChecks } from '../../core/dom/post-checks.js';
import { normalizeText } from '../../core/dom/visible-text.js';
import { adRule } from './ad-markers.js';
import { hideDrawnPosts } from './drawn-posts.js';
import { feedGuard } from './feed-guard.js';
import { headerTest } from './sponsored-dom.js';

// The button's own words, matched whole. Only one in the post's own header counts, so one in a
// comment or a shared post's text never hides the post around it.
const AI_BUTTON_WORDS = new Set(['ai content']);
export function hasAiContentButton(post) {
  const inHeader = headerTest(post);
  return [...post.querySelectorAll('[role="button"]')]
    .some((button) => AI_BUTTON_WORDS.has(normalizeText(button.textContent).toLowerCase()) && inHeader(button));
}

export default {
  id: 'hideAiPosts',
  section: 'feed',
  android: 'Hide AI-detected posts',
  title: 'Hide AI-detected posts',
  description: 'Hides posts Facebook labels as made with AI, and shares of them, from Home, your groups feed and search results. It goes by the AI info label and the AI content button, whether Facebook detected it or the author added it.',
  default: false,
  needsPage: true,

  setup({ net, router, posts, hider, log, toast, storage, settings, diagnostics, enabled }) {
    let dropped = 0;
    if (net) {
      // One word: the hider lists a post's reasons in its mark, split on spaces.
      const onDrawn = hideDrawnPosts({ posts, hider, router, settings, enabled, reason: 'AI-labeled', onHide: () => {
        dropped++;
        diagnostics?.changed();
      } });
      net.transformResponses(adRule('hideAiPosts', enabled, (fired) => {
        dropped += fired.length;
        diagnostics?.changed();
      }, { route: () => router?.current(), diagnostics, reason: 'AI label', onDrawn, ...feedGuard({ net, router, storage, log, toast, title: 'Hide AI-detected posts' }) }));
    }
    if (posts && hider) {
      const buttons = watchPostChecks({
        posts,
        enabled,
        // The header can draw its button after the post, so no button yet means look again.
        check(element) {
          if (!hasAiContentButton(element)) return false;
          if (hider.hide(element, 'AI-labeled')) {
            dropped++;
            diagnostics?.changed();
          }
          return true;
        },
      });
      let on = enabled();
      settings?.subscribe(() => {
        if (enabled() === on) return;
        on = enabled();
        buttons.recheckAll();
        if (!on) hider.showAll('AI-labeled');
      });
    }
    diagnostics?.add('AI-labeled posts taken out of the data', () => (net ? String(dropped) : "Off: the script can't reach the page's data"));
  },
};
