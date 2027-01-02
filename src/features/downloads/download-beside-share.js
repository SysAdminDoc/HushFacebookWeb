// Download beside Share (#21): a Download button in the row under a post, right after Share, for a
// post with a photo or video that a Download switch that's on covers. It saves what the floating
// Download button would, and stays put in the row instead of floating over the media.
//
// What Facebook draws (live 2026-11-30, Home): the row under a post is a box whose children are, in
// order, Like (a box holding Like and React), Comment, Share, and the reactions summary (a
// role=toolbar "See who reacted to this" holding the reaction pictures) when the post has any.
// Like, Comment and Share are role=button boxes, and each holds a marker of Facebook's own that
// reads the same in every language: data-ad-rendering-role="like_button", "comment_button" and
// "share_button". Their words are only in aria-labels ("Share <name>'s post"), so nothing here
// reads words. The row is found from the Share marker: the nearest box above it that also holds a
// Like or Comment marker, and Share's box is that row's child holding the marker.
//
// The button is the script's own box (data-hushfacebook-web="download-row") with a closed shadow
// root, put right after Share's box, so the reactions summary stays at the end of the row. It takes
// Share's button's height and Facebook's own secondary text, icon and hover colors, which reach
// into a shadow root since custom properties inherit, with the panel's colors for the page's mode
// as a fallback. It reads like its neighbors: Facebook draws Like, Comment and Share as icons alone
// (live 2026-12-05, Home, the counts beside them are digits), and then Download is its icon alone
// too. Where Share shows its word, Download shows its own. It can shrink and never pushes the row
// wider: when the row runs out of room (it overflows, the word gets cut, or the button drops below
// Share), only the icon shows, and the word comes back when the row is wide enough again. One per
// row: a row Facebook draws again gets a new one, and one left anywhere else goes.
//
// React #418: a page load's first posts are drawn by the server, and React takes that markup over
// a moment later. A node put into it before then makes React throw #418 and draw the page again
// (Show full post dates 2026-11-05, the seller box 2026-11-15, CLAUDE.md). So a row seen before the
// page's load event, or in the first look when the switch comes on later, waits until React has
// taken it. Facebook's React sets no fiber keys, but a node it has attached event handles to gets
// __reactHandles$ and __reactListeners$ keys, which happens after React has committed it (the top
// bar's links, 1 to 3 seconds in, pin-tabs.js). React also gives a picture or video a
// __reactListeners$ key, but while it's still walking the server's markup, so one of those only
// counts after Share's box (the reaction pictures), where React has already gone past the spot the
// button goes into. Those keys are only visible from the page's own world. In content mode, or if
// Facebook's React stops leaving them, a row seen early gets its button SETTLE_MS after the load
// event, well past the 1 to 3 seconds React took live. Rows drawn later are React's own from the
// start and get the button at once.

import { whenBodyReady } from '../../core/env.js';
import { POST } from '../../core/dom/post-menu.js';
import { isComment } from '../../core/dom/posts.js';
import { language, t } from '../../core/i18n.js';
import { uiLightTokens, uiTokens } from '../../ui/styles.js';
import { watchPageTheme } from '../../ui/page-theme.js';
import { DOWNLOAD_ICON } from './button.js';
import { mediaOf } from './download-menu.js';
import { downloads } from './shared.js';

export const SHARE = '[data-ad-rendering-role="share_button"]';
const LIKE_OR_COMMENT = '[data-ad-rendering-role="like_button"], [data-ad-rendering-role="comment_button"]';
export const HOST_NAME = 'download-row';
export const HOST = `[data-hushfacebook-web="${HOST_NAME}"]`;
const ROW_LEVELS = 8;
export const SETTLE_MS = 10000;
const POLL_MS = 500;
const SCAN_MS = 150;
const HEIGHT = 36; // px, Facebook's row buttons, when Share's can't be measured
const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING
const SVG_NS = 'http://www.w3.org/2000/svg';
// Elements React gives a listeners key while it's still hydrating them, not after.
const HYDRATING_TAGS = new Set(['img', 'image', 'video', 'audio', 'source', 'link', 'iframe', 'embed', 'object', 'dialog', 'details', 'input', 'select', 'textarea']);

// The host's own place in the row. Inline, so it holds whatever the page's styles say.
const HOST_STYLE = 'display: flex; align-items: center; align-self: center; flex: 0 1 auto; min-width: 0; max-width: 100%; margin: 0; padding: 0;';

const CSS = `
:host { ${uiTokens} --hfw-ink: var(--secondary-text, var(--subtext)); --hfw-icon: var(--secondary-icon, var(--subtext)); }
:host([data-theme="light"]) { ${uiLightTokens} }
button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  box-sizing: border-box; height: var(--hfw-height, ${HEIGHT}px); min-width: 0; max-width: 100%;
  margin: 0; padding: 0 12px; border: 0; border-radius: 6px; background: transparent;
  color: var(--hfw-ink); font-family: inherit; font-size: 0.9375rem; font-weight: 600; line-height: 1.3334;
  white-space: nowrap; overflow: hidden; cursor: pointer;
  transition: background 0.12s ease, opacity 0.12s ease;
}
button:hover { background: var(--hover-overlay, var(--selected)); }
button:active { background: var(--press-overlay, var(--selected)); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
button[aria-busy="true"] { cursor: progress; opacity: 0.7; }
svg { flex: none; width: 20px; height: 20px; fill: none; stroke: var(--hfw-icon); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.word { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
:host([data-compact]) .word { display: none; }
:host([data-compact]) button { padding: 0 8px; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
/* High contrast forces the word's color but not the icon's stroke, which would stay Facebook's pale gray. */
@media (forced-colors: active) { svg { stroke: ButtonText; } button:focus-visible { outline-color: Highlight; } }
`;

// The row a Share marker sits in, and Share's box in it (the row's child holding the marker), or
// null when no box close above it holds Like or Comment too.
export function shareSpot(marker) {
  let item = marker;
  for (let level = 0; level < ROW_LEVELS && item.parentElement; level++) {
    const row = item.parentElement;
    if (row.querySelector(LIKE_OR_COMMENT)) return { row, item };
    item = row;
  }
  return null;
}

// Like, Comment and Share stacked in a column (laid out, Share below Like or Comment) rather than
// side by side. That's no row to add to.
export function stacked({ row, item }) {
  const other = [...row.children].find((child) => child !== item && child.querySelector(LIKE_OR_COMMENT));
  if (!other) return false;
  const a = other.getBoundingClientRect();
  const b = item.getBoundingClientRect();
  return a.height > 0 && b.height > 0 && b.top >= a.bottom - 1;
}

// Whether React has taken a server-drawn row over, by the keys it leaves (see the top). item is
// Share's box.
export function rowClaimed({ row, item }) {
  for (const node of [row, ...row.querySelectorAll('*')]) {
    const keys = Object.getOwnPropertyNames(node);
    if (keys.some((key) => key.startsWith('__reactHandles$'))) return true;
    if (!keys.some((key) => key.startsWith('__reactListeners$'))) continue;
    if (!HYDRATING_TAGS.has(node.localName)) return true;
    if (!item.contains(node) && item.compareDocumentPosition(node) & FOLLOWING) return true;
  }
  return false;
}

// Whether Share's box shows a word, in any language, rather than its icon alone. A count beside the
// icon has digits, and a big one has letters too ("1.1K" live 2026-12-05, "1,1 тыс." in Russian),
// so letters with no digit at all are the word.
export function shareWorded(item) {
  const shows = item.innerText ?? item.textContent ?? '';
  return /\p{L}/u.test(shows) && !/\p{Nd}/u.test(shows);
}

// Whether the row has no room for the button with its word: the row overflows, the word is cut,
// or the button wrapped below Share.
export function crowded(row, host, item) {
  if (row.scrollWidth > row.clientWidth + 1 || host.scrollWidth > host.clientWidth + 1) return true;
  const mine = host.getBoundingClientRect();
  const share = item.getBoundingClientRect();
  return mine.height > 0 && share.height > 0 && mine.top >= share.bottom - 1;
}

// find(media) and run(found, container) are the Download button's own (shared.js), missing() says
// there's nothing to save any more.
export function createShareDownloads({
  doc, win = doc.defaultView, enabled, find, run, missing, log,
  setTimer = (fn, ms) => win.setTimeout(fn, ms), clearTimer = (id) => win.clearTimeout(id), settleMs = SETTLE_MS,
}) {
  const entries = new Set();
  const seen = new WeakSet();
  const early = new WeakSet();
  const saving = new WeakSet();
  let first = true;
  let settled = false;
  let timer = null;
  let due = Infinity;
  let observer = null;
  let resizer = null;
  let stopTheme = null;
  let theme = 'dark';
  let clicked = 0;
  let waiting = 0;

  const loaded = () => doc.readyState === 'complete';
  const settle = () => setTimer(() => {
    settled = true;
    if (observer) schedule(0);
  }, settleMs);
  if (loaded()) settle();
  else win?.addEventListener('load', settle, { once: true });

  // A look in ms, unless one is already due sooner.
  function schedule(ms = SCAN_MS) {
    const at = Date.now() + ms;
    if (timer !== null) {
      if (at >= due) return;
      clearTimer(timer);
    }
    due = at;
    timer = setTimer(() => {
      timer = null;
      due = Infinity;
      scan();
    }, ms);
  }

  function label(entry) {
    const busy = saving.has(entry.post);
    if (busy) entry.button.setAttribute('aria-busy', 'true');
    else entry.button.removeAttribute('aria-busy');
    const shown = language();
    entry.button.setAttribute('lang', shown.lang);
    entry.button.setAttribute('dir', shown.dir);
    const text = t(busy ? 'Saving' : 'Download');
    entry.button.setAttribute('aria-label', text);
    entry.word.textContent = text;
    entry.button.title = text;
  }

  function build(spot, post) {
    const host = doc.createElement('div');
    host.setAttribute('data-hushfacebook-web', HOST_NAME);
    host.setAttribute('style', HOST_STYLE);
    host.setAttribute('data-theme', theme);
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', t('Download'));
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', DOWNLOAD_ICON);
    svg.append(path);
    const word = doc.createElement('span');
    word.className = 'word';
    button.append(svg, word);
    shadow.append(style, button);
    const entry = { host, shadow, button, word, row: spot.row, item: spot.item, post };
    // Facebook's own handlers on the post never hear the click.
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      save(entry);
    });
    label(entry);
    return entry;
  }

  async function save(entry) {
    const { post } = entry;
    if (saving.has(post)) return;
    // Asked again, since the post may have changed or a switch gone off since the button came.
    const pick = post.isConnected && enabled() ? mediaOf(post, find) : null;
    if (!pick) {
      missing?.();
      return;
    }
    clicked++;
    saving.add(post);
    label(entry);
    try {
      await run(pick.found, entry.shadow);
    } catch (error) {
      log?.error('The download failed', error);
    } finally {
      saving.delete(post);
      label(entry);
    }
  }

  function fitBatch(list) {
    if (!list.length) return;
    // Phase 1: read Share button heights and worded status before mutating style/attributes.
    const measured = list.map((entry) => {
      const share = entry.item.querySelector('[role="button"]') ?? entry.item;
      return {
        entry,
        height: Math.round(share.getBoundingClientRect().height),
        worded: shareWorded(entry.item),
      };
    });
    // Phase 2: apply height and clear data-compact in one write pass.
    for (const { entry, height } of measured) {
      if (height >= 20) entry.host.style.setProperty('--hfw-height', `${height}px`);
      entry.host.removeAttribute('data-compact');
    }
    // Phase 3: measure overflow/wrapping for worded entries in one read pass, then apply data-compact.
    const compact = measured
      .filter(({ entry, worded }) => !worded || crowded(entry.row, entry.host, entry.item))
      .map(({ entry }) => entry);
    for (const entry of compact) entry.host.setAttribute('data-compact', '');
  }

  function fit(entry) {
    fitBatch([entry]);
  }

  function drop(entry) {
    entries.delete(entry);
    resizer?.unobserve(entry.row);
    entry.host.remove();
  }

  // Every row that should have a button, and whether some wait for React.
  function wanted() {
    const rows = new Map();
    waiting = 0;
    for (const marker of doc.querySelectorAll(SHARE)) {
      // Rows on the page before it loaded were drawn by the server, whatever they hold.
      if (!seen.has(marker)) {
        seen.add(marker);
        if (first || !loaded()) early.add(marker);
      }
      const spot = shareSpot(marker);
      if (!spot || rows.has(spot.row) || stacked(spot)) continue;
      const post = spot.row.closest(POST);
      if (!post || isComment(post) || !mediaOf(post, find)) continue;
      if (early.has(marker) && !settled && !rowClaimed(spot)) {
        waiting++;
        continue;
      }
      rows.set(spot.row, { ...spot, post });
    }
    first = false;
    return rows;
  }

  function scan() {
    if (!enabled() || !doc.body) {
      clear();
      return;
    }
    const rows = wanted();
    const kept = new Set();
    const toFit = [];
    for (const entry of [...entries]) {
      const want = rows.get(entry.row);
      if (!want || kept.has(entry.row) || !entry.row.isConnected) {
        drop(entry);
        continue;
      }
      kept.add(entry.row);
      entry.item = want.item;
      entry.post = want.post;
      label(entry);
      if (entry.host.parentElement !== entry.row || entry.host.previousElementSibling !== want.item) {
        want.item.after(entry.host);
        toFit.push(entry);
      }
    }
    for (const [row, want] of rows) {
      if (kept.has(row)) continue;
      const entry = build(want, want.post);
      entries.add(entry);
      want.item.after(entry.host);
      resizer?.observe(row);
      toFit.push(entry);
    }
    // One left by an earlier run of the script, or anywhere this one didn't put it.
    const ours = new Set([...entries].map((entry) => entry.host));
    for (const stray of doc.querySelectorAll(HOST)) if (!ours.has(stray)) stray.remove();
    fitBatch(toFit);
    if (waiting && !settled && observer) schedule(POLL_MS);
  }

  function clear() {
    for (const entry of [...entries]) drop(entry);
    for (const stray of doc.querySelectorAll(HOST)) stray.remove();
    waiting = 0;
  }

  const ownNode = (node) => node.nodeType === 1 && node.matches?.(HOST);
  const onMutations = (records) => {
    if (records.every((record) => [...record.addedNodes, ...record.removedNodes].every(ownNode))) return;
    schedule();
  };

  function start() {
    if (observer || !doc.body) return;
    const Observer = win?.MutationObserver ?? globalThis.MutationObserver;
    observer = new Observer(onMutations);
    observer.observe(doc.body, { childList: true, subtree: true });
    const Resize = win?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof Resize === 'function') {
      resizer = new Resize((records) => {
        for (const record of records) {
          for (const entry of entries) if (entry.row === record.target) fit(entry);
        }
      });
    }
    stopTheme = watchPageTheme(doc, (next) => {
      theme = next;
      for (const entry of entries) entry.host.setAttribute('data-theme', next);
    });
  }

  function stop() {
    observer?.disconnect();
    observer = null;
    resizer?.disconnect();
    resizer = null;
    stopTheme?.();
    stopTheme = null;
    if (timer !== null) clearTimer(timer);
    timer = null;
    due = Infinity;
    clear();
  }

  return {
    // The switch or a Download switch changed, or the body is ready.
    apply() {
      try {
        if (!enabled()) {
          stop();
          return;
        }
        start();
        schedule(0);
      } catch (error) {
        log?.error("Couldn't add Download beside Share", error);
      }
    },
    scan,
    stop,
    state: () => ({ added: entries.size, clicked, waiting }),
  };
}

export default {
  id: 'downloadBesideShare',
  section: 'downloads',
  webOnly: true,
  title: 'Download beside Share',
  description: 'Adds a Download button after Share under each post with a photo or video to save. It saves the same file as the Download button, so it follows the switches above.',
  default: false,

  setup(ctx) {
    const { doc, win, settings, enabled, log, diagnostics } = ctx;
    if (!doc) return;
    const shared = downloads(ctx);
    const row = createShareDownloads({ doc, win: win ?? doc.defaultView, enabled, find: shared.find, run: shared.run, missing: shared.missing, log });
    whenBodyReady(() => row.apply(), doc);
    settings?.subscribe(() => row.apply());
    diagnostics?.add('Download beside Share', () => {
      const { added, clicked, waiting } = row.state();
      const wait = waiting ? `, ${waiting} waiting for Facebook to finish drawing` : '';
      return `Added to ${added} ${added === 1 ? 'post' : 'posts'}, clicked ${clicked}${wait}`;
    });
  },
};
