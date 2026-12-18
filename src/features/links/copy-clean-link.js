// Copy clean link in post menus: adds a one-click "Copy clean link" row to a post's three-dot
// menu so you can copy the post's own tracking-free address without opening Facebook's Share
// sheet. Works in content mode and never talks to Facebook.

import { whenBodyReady } from '../../core/env.js';
import { createPostMenuRow, menuPost } from '../../core/dom/post-menu.js';
import { MESSAGE_REGION, ownLinks, withoutCommentParams } from '../../core/dom/posts.js';
import { t } from '../../core/i18n.js';
import { cleanUrl, isFacebookHost } from '../../core/url.js';

export const ROW_MARK = 'data-hfw-menu-copy-link';
// Chain link icon, drawn in the same stroke style as Download and Hide posts by.
const LINK_ICON = 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71';

const LINK_RUNGS = [
  /\/(?:posts|permalink)\/(?:pfbid0[A-Za-z0-9]+|\d+)/,
  /[?&]story_fbid=(?:pfbid0[A-Za-z0-9]+|\d+)/,
  /pfbid0[A-Za-z0-9]+/,
  /\/(?:reels?|videos)\/(?:[^/?#]+\/)?\d{6,}/,
  /\/(?:watch(?:\/live)?|video\.php)\/?\?(?:[^#]*&)?v=\d{6,}/,
  /\/photo(?:\.php)?\/?\?(?:[^#]*&)?fbid=\d{6,}|\/photos\/[^/?#]+\/\d{6,}/,
];

function normalizePostUrl(href, base) {
  let url;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !isFacebookHost(url.hostname)) return null;
  url.hash = '';
  return cleanUrl(withoutCommentParams(url.href), { unwrap: false, base });
}

// The cleanest permalink belonging to post itself, outside its message text and comments, or null.
export function postPermalink(post, base = 'https://www.facebook.com/') {
  if (!post) return null;
  const hrefs = ownLinks(post)
    .filter((link) => {
      const region = link.closest(MESSAGE_REGION);
      return !region || !post.contains(region);
    })
    .map((link) => link.getAttribute('href'))
    .filter(Boolean);
  const candidates = [];
  for (const href of hrefs) {
    const clean = normalizePostUrl(href, base);
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  }
  for (const rung of LINK_RUNGS) {
    const hit = candidates.find((url) => rung.test(url));
    if (hit) return hit;
  }
  return null;
}

export async function copyToClipboard(text, { win, doc }) {
  const writeText = win?.navigator?.clipboard?.writeText;
  if (typeof writeText === 'function') {
    try {
      await writeText.call(win.navigator.clipboard, text);
      return true;
    } catch {
      // Fall through to execCommand when permissions or focus block async clipboard.
    }
  }
  if (!doc?.body || typeof doc.execCommand !== 'function') return false;
  const previousFocus = doc.activeElement;
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
  doc.body.append(area);
  try {
    area.select();
    return Boolean(doc.execCommand('copy'));
  } catch {
    return false;
  } finally {
    area.remove();
    if (previousFocus && previousFocus !== doc.body && previousFocus.isConnected) {
      previousFocus.focus?.({ preventScroll: true });
    }
  }
}

export function createMenuCopyLink({ doc, win = doc.defaultView, enabled, toast, log, setTimer, copy = copyToClipboard, onChange }) {
  let copied = 0;
  const base = () => win?.location?.href || 'https://www.facebook.com/';
  const row = createPostMenuRow({
    doc,
    enabled,
    setTimer,
    mark: ROW_MARK,
    icon: LINK_ICON,
    failed: (error) => log?.error("Couldn't add Copy clean link to the post menu", error),
    pick() {
      const post = menuPost(doc);
      const url = post && postPermalink(post, base());
      return url ? { post, url } : null;
    },
    label: () => t('Copy clean link'),
    run({ post, url }) {
      const target = (post.isConnected && postPermalink(post, base())) || url;
      Promise.resolve(copy(target, { win, doc })).then((ok) => {
        if (ok) {
          copied++;
          onChange?.();
          toast?.(t('Copied clean link'), { small: true });
        } else {
          toast?.(t("Couldn't copy the link."), { tone: 'error' });
        }
      }, (error) => {
        log?.warn("Couldn't copy a clean post link", error);
        toast?.(t("Couldn't copy the link."), { tone: 'error' });
      });
    },
  });
  return {
    apply: row.apply,
    sync: row.sync,
    state: () => ({ added: row.added(), copied }),
  };
}

export default {
  id: 'copyCleanLink',
  section: 'links',
  webOnly: true,
  title: 'Copy clean link in post menus',
  description: "Adds a Copy clean link row to each post's three-dot menu. Copies its tracking-free address in one click, without opening the Share menu.",
  default: false,

  setup({ doc, win, settings, enabled, toast, log, diagnostics }) {
    if (!doc) return;
    const entry = createMenuCopyLink({ doc, win: win ?? doc.defaultView, enabled, toast, log, onChange: () => diagnostics?.changed() });
    whenBodyReady(() => entry.apply(), doc);
    settings?.subscribe(() => entry.apply());
    diagnostics?.add('Clean links copied from post menus', () => {
      const { added, copied } = entry.state();
      return `Offered in ${added} ${added === 1 ? 'menu' : 'menus'}, copied ${copied}`;
    });
  },
};
