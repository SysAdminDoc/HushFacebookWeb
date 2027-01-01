/*! HushFacebook Web: the page-side ad check below follows FB Feed Filter 0.1.0.17
 * (core.js AD_LABEL_KINDS, groupGlyphRecords, candidateGlyphStrings, decodeExactAdLabel,
 * matchesAdDisclosureUrl, isFacebookGroupStoryHref; content.js HEADER_EXCLUSIONS,
 * isHeaderGeometry, glyphRecordsFor, hasScrambledLabelStructure, labelledReferenceLabel,
 * referencedSvgLabel, hasGroupOrigin, hiddenByAncestors).
 *
 * MIT License
 *
 * Copyright (c) 2026 Facebook Feed Filter Companion contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this
 * software and associated documentation files (the "Software"), to deal in the Software
 * without restriction, including without limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
 * to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
 * PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
 * FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

// Ads that reach the page anyway (a shape the data rules don't know yet, or content mode,
// where the data layer can't run) are caught by what Facebook has to show: the ad label in
// the post's header. Signals, first match wins:
//   header label   the exact label as visible text in the header region
//   labelledby     an aria-labelledby target's text, read live or from the label cache
//   svg            an SVG <text>, or where a <use href="#id"> chain ends, live or cached
//   glyph order    letters split into spans and shuffled with flex `order`, put back in
//                  order (live 2026-10-10: the label's letters come scrambled this way, with
//                  absolutely positioned decoys among them)
//   ads link       a link to facebook.com/ads/about in the header, or the bare ?__cft__ query
//                  it's drawn as until it's hovered (isBareCftLink)
//   feed data      the story React drew the post from says it's an ad (feedUnitIsAd, page mode)
// An ad button (data-ad-rendering-role="cta-...") never hides a post by itself: Pages post
// with buttons in groups, and reshares carry the original's button. It only corroborates.
// Labels are matched exactly, never as a substring, and never in headings or the author's
// name, so a post that says "Sponsored by my mom" or a Page called "Ad" stays.

import { CANDIDATE_SELECTOR } from '../../core/dom/posts.js';
import { hasBox, isHidden, normalizeText, ownText, visibleText } from '../../core/dom/visible-text.js';

const AD_LABELS = new Map([
  ['ad', 'Ad'],
  ['advertiser link', 'Ad'],
  ['paid', 'Ad'],
  ['paid partnership', 'Ad'],
  ['sponsored', 'Sponsored'],
]);
// The label on an ad by the page's language, the first part of <html lang>, each read on a live
// ad on 2026-12-12 with the account in that language. A page counts its own language's label
// and the English ones, never another language's.
const AD_LABELS_BY_LANGUAGE = new Map([
  ['pl', 'sponsorowane'],
  ['es', 'publicidad'],
  ['fr', 'sponsorisé'],
  ['de', 'anzeige'],
  ['pt', 'patrocinado'],
  ['it', 'sponsorizzato'],
]);
const ONE_LANGUAGE_ONLY = new Set(AD_LABELS_BY_LANGUAGE.values());
for (const label of ONE_LANGUAGE_ONLY) AD_LABELS.set(label, 'Sponsored');

const languageOf = (lang) => String(lang ?? '').toLowerCase().split(/[-_]/)[0];
export const pageLanguage = (doc) => doc?.documentElement?.lang ?? '';

// The label value reads as on a page in lang (English when it's left out), or null.
export function adLabel(value, lang) {
  const key = normalizeText(value).replace(/^[·•]\s*/, '').replace(/\s*[·•]$/, '').toLowerCase().normalize('NFC');
  if (!AD_LABELS.has(key)) return null;
  return ONE_LANGUAGE_ONLY.has(key) && AD_LABELS_BY_LANGUAGE.get(languageOf(lang)) !== key ? null : key;
}

const HEADER_EXCLUSIONS = [
  'story_message', 'title', 'description', 'like_button', 'comment_button', 'share_button',
].map((role) => `[data-ad-rendering-role="${role}"]`).join(', ') + ', [data-ad-rendering-role^="cta"]';
const BODY_START = '[data-ad-rendering-role="story_message"], [data-ad-rendering-role="title"], video, img[src]';
const NOT_A_LABEL = 'h1, h2, h3, h4, h5, h6, [role="heading"], [data-ad-rendering-role="profile_name"]';
const CTA = '[data-ad-rendering-role^="cta"]';
const MAX_LABEL = 24;
// Decoy letters pad a label's source text, so the cap on it is looser than on the label.
const MAX_SOURCE = 400;

const ownerOf = (element) => element.closest(CANDIDATE_SELECTOR);
// A title or the author's name is never a label, even one that reads "Ad" (a Page can be
// called that).
const namesSomeone = (element) => Boolean(element?.closest(NOT_A_LABEL) || element?.querySelector?.(NOT_A_LABEL));
const within = (element, post, selector) => {
  const found = element.closest(selector);
  return Boolean(found && post.contains(found));
};

// Is this element in the post's header: the author row and its byline? With layout, that's
// the top 115 to 230 px of the post; without (tests, or a post not drawn yet), anything
// before the post's text or first picture.
export function headerTest(post) {
  const postRect = post.getBoundingClientRect();
  const layout = hasBox(postRect);
  const bodyStart = post.querySelector(BODY_START);
  const headerBottom = postRect.top + Math.min(230, Math.max(115, postRect.height * 0.28));
  return (element) => {
    if (ownerOf(element) !== post || within(element, post, HEADER_EXCLUSIONS)) return false;
    if (layout) {
      const rect = element.getBoundingClientRect();
      if (hasBox(rect)) {
        return rect.top >= postRect.top - 4 && rect.top <= headerBottom
          && rect.left >= postRect.left - 8 && rect.right <= postRect.right + 8;
      }
    }
    return !bodyStart || Boolean(element.compareDocumentPosition(bodyStart) & 4) || element.contains(bodyStart);
  };
}

const styleOf = (element) => element.ownerDocument.defaultView.getComputedStyle(element);

// One glyph per leaf span, with where it's drawn and its flex order.
export function glyphRecords(container, { layout, accept = null, memo = new Map() }) {
  const box = layout ? container.getBoundingClientRect() : null;
  const records = [];
  for (const leaf of [...container.querySelectorAll('span, div')].slice(0, 180)) {
    if (leaf.children.length) continue;
    const text = ownText(leaf);
    if (!text || text.length > 3 || isHidden(leaf, container, memo) || (accept && !accept(leaf))) continue;
    const style = styleOf(leaf);
    if (style.position === 'absolute' || style.position === 'fixed') continue;
    const order = Number.parseFloat(style.order);
    const record = { text, left: Number.NaN, top: Number.NaN, order: Number.isFinite(order) ? order : null };
    if (layout) {
      const rect = [...leaf.getClientRects()].find((r) => hasBox(r)
        && r.right >= box.left - 2 && r.left <= box.right + 2 && r.bottom >= box.top - 2 && r.top <= box.bottom + 2);
      if (!rect) continue; // zero size or drawn outside the label: a decoy
      record.left = rect.left;
      record.top = rect.top;
    }
    records.push(record);
    if (records.length > 40) break;
  }
  return records;
}

// The strings the glyphs can spell: each drawn row left to right, each row by flex order,
// and all of them by flex order. Flex order only counts when it actually reorders something:
// Chrome reports 0 for every flex child, and joining a whole header row in page order would
// read any short words in it as one.
export function glyphStrings(records) {
  const strings = new Set();
  const joined = (list, key) => normalizeText(list.slice().sort((a, b) => a[key] - b[key]).map((r) => r.text).join(''));
  const reorders = (list) => list.length >= 2 && new Set(list.map((r) => r.order)).size >= 2;
  const rows = [];
  for (const record of records.filter((r) => Number.isFinite(r.left) && Number.isFinite(r.top))) {
    let row = rows.find((candidate) => Math.abs(candidate.top - record.top) <= 3);
    if (!row) rows.push(row = { top: record.top, records: [] });
    row.records.push(record);
  }
  for (const row of rows) {
    strings.add(joined(row.records, 'left'));
    const ordered = row.records.filter((r) => r.order !== null);
    if (reorders(ordered)) strings.add(joined(ordered, 'order'));
  }
  const ordered = records.filter((r) => r.order !== null);
  if (reorders(ordered)) strings.add(joined(ordered, 'order'));
  return [...strings].filter(Boolean);
}

function isScrambled(element) {
  const style = styleOf(element);
  if (element.children.length < 2 || element.children.length > 96) return false;
  return style.display === 'flex' || style.display === 'inline-flex'
    || [...element.children].some((child) => /(?:^|;)\s*order\s*:/i.test(child.getAttribute('style') ?? ''));
}

function decodeGlyphs(container, layout, memo, lang) {
  const accept = (leaf) => !leaf.closest(NOT_A_LABEL);
  return glyphStrings(glyphRecords(container, { layout, accept, memo })).map((value) => adLabel(value, lang)).find(Boolean) ?? null;
}

// The header's <use href="#a"> can point at <svg id="a"><use href="#b"></svg>, then the next
// link, until a <text> (live 2026-10-21: six links, each a sibling svg in a hidden box under
// body). Collects the texts along the chain, the label cache standing in for a link already
// gone. The first link's next sibling counts too, where the text sat in earlier pages.
const MAX_USE_LINKS = 16;
const useTarget = (use) => {
  const ref = use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '';
  return ref.startsWith('#') ? ref.slice(1) : null;
};

function referencedTexts(use, doc, labelCache) {
  const values = [];
  const seen = new Set();
  let ids = [useTarget(use)];
  for (let link = 0; link < MAX_USE_LINKS && ids.length; link++) {
    const next = [];
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const target = doc.getElementById(id);
      if (!target) {
        values.push(labelCache?.get(id));
        continue;
      }
      for (const source of link ? [target] : [target, target.nextElementSibling]) {
        if (source && !namesSomeone(source)) values.push(source.textContent);
      }
      if (namesSomeone(target)) continue;
      const inner = target.localName === 'use' ? [target] : [...target.querySelectorAll('use')].slice(0, 8);
      next.push(...inner.map(useTarget));
    }
    ids = next;
  }
  return values;
}

function readsAsLabel(element, lang) {
  const values = [element.getAttribute('aria-label'), element.getAttribute('title'), element.innerText, element.textContent];
  return values.map((value) => adLabel(value, lang)).find(Boolean) ?? null;
}

// facebook.com/ads/about, straight or through l.facebook.com/l.php?u=.
export function isAdsAboutLink(href, depth = 0) {
  let url;
  try {
    url = new URL(String(href ?? '').replace(/&amp;/g, '&'), 'https://www.facebook.com/');
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return false;
  if (/^\/ads\/about\/?$/.test(url.pathname)) return true;
  return url.pathname === '/l.php' && depth < 2 && isAdsAboutLink(url.searchParams.get('u'), depth + 1);
}

// The ad label's link is drawn as a query alone, "?__cft__[0]=<token>", and only turns into
// facebook.com/ads/about on hover (FCMF sponsored-header.ts, 2026-12). uBO hides a post by a
// header link whose __cft__ token is 265 characters or more (search) or 290 (feeds). The author's
// and the time's links keep a path, and the author's carries __tn__ too.
const BARE_CFT = /^\?__cft__(?:\[0\]|%5B0%5D)=[-\w]{265,}(?:&|$)/i;
export function isBareCftLink(href) {
  const text = String(href ?? '').replace(/&amp;/g, '&');
  return BARE_CFT.test(text) && !/[?&]__tn__=/.test(text);
}

// In the page's own world a fiber above each feed post holds the story it draws as
// memoizedProps.feedUnit, with sponsored_data null on every ordinary and suggested post and an
// object with ad_id on every ad (Feed Sanity's live check, 2026-12-25: 14 fibers up, on Home and
// the Feeds pages). That's there however the label is drawn. Facebook renames the field per relay
// provider, so the renamed forms the data rules know count too. The page's expandos can't be seen
// from content mode, where this finds nothing.
const FIBER_PREFIX = '__reactFiber$';
const FEED_UNIT_DEPTH = 24;
const AD_DATA_FIELDS = ['sponsored_data', 'th_dat_spo', 'pso_tad_rens', 'qrz_ctx_seg'];
export function feedUnitIsAd(post) {
  const key = Object.keys(post).find((name) => name.startsWith(FIBER_PREFIX));
  let fiber = key ? post[key] : null;
  for (let depth = 0; fiber && typeof fiber === 'object' && depth < FEED_UNIT_DEPTH; depth++, fiber = fiber.return) {
    const unit = fiber.memoizedProps?.feedUnit;
    if (!unit || typeof unit !== 'object') continue;
    // The nearest story above the post is its own; a shared one sits below it.
    return AD_DATA_FIELDS.some((field) => {
      const data = unit[field];
      return Boolean(data) && typeof data === 'object' && Boolean(data.ad_id);
    });
  }
  return false;
}

const GROUP_PAGES = new Set(['category', 'create', 'discover', 'feed', 'for_you', 'joins', 'notifications', 'search']);
function isGroupLink(href) {
  try {
    const match = new URL(href, 'https://www.facebook.com/').pathname.match(/^\/groups\/([^/?#]+)/i);
    return Boolean(match && !GROUP_PAGES.has(match[1].toLowerCase()));
  } catch {
    return false;
  }
}

// Reads one post. Returns { signal, label, corroborated } for an ad, or { adButton } when
// all it found was an ad button nothing else backs up, or null.
export function readAdSignals(post, { labelCache } = {}) {
  const doc = post.ownerDocument;
  const lang = pageLanguage(doc);
  const layout = hasBox(post.getBoundingClientRect());
  const inHeader = headerTest(post);
  // Every element's own hidden or shown, read once for the whole pass (see isHidden).
  const memo = new Map();
  const visible = (element) => !isHidden(element, post, memo) && (!layout || hasBox(element.getBoundingClientRect()));
  const cta = [...post.querySelectorAll(CTA)].find((element) => ownerOf(element) === post) ?? null;
  const groupOrigin = [...post.querySelectorAll('a[href]')].some((a) => inHeader(a) && isGroupLink(a.getAttribute('href')));
  const corroborated = Boolean(cta) && !groupOrigin;
  const found = (signal, label) => ({ signal, label: AD_LABELS.get(label), corroborated });
  // Text inside a header block only counts where it sits in the header itself: not in a
  // title, the author's name, or the post text the block also wraps.
  const headerText = (holder) => inHeader(holder) && !within(holder, post, NOT_A_LABEL);

  for (const element of [...post.querySelectorAll('span, div')].slice(0, 260)) {
    if (!inHeader(element) || within(element, post, NOT_A_LABEL) || !visible(element)) continue;
    // A long block can't be a label, and reading its visible text costs a walk.
    if (element.textContent.length > MAX_SOURCE) continue;
    const values = [ownText(element), element.children.length ? visibleText(element, headerText, memo) : element.textContent];
    for (const value of values) {
      const text = normalizeText(value);
      if (text && text.length <= MAX_LABEL && adLabel(text, lang)) return found('header label', adLabel(text, lang));
    }
  }

  for (const element of post.querySelectorAll('[aria-labelledby]')) {
    if (!inHeader(element)) continue;
    for (const id of normalizeText(element.getAttribute('aria-labelledby')).split(' ')) {
      const target = id && doc.getElementById(id);
      if (namesSomeone(target)) continue;
      const label = target
        ? readsAsLabel(target, lang) ?? (isScrambled(target) ? decodeGlyphs(target, layout, memo, lang) : null)
        : adLabel(labelCache?.get(id), lang);
      if (label) return found('labelledby', label);
    }
  }

  for (const svg of post.querySelectorAll('svg')) {
    if (!inHeader(svg)) continue;
    const values = [...svg.querySelectorAll('text')].map((text) => text.textContent);
    for (const use of svg.querySelectorAll('use')) values.push(...referencedTexts(use, doc, labelCache));
    const label = values.map((value) => adLabel(value, lang)).find(Boolean);
    if (label) return found('svg', label);
  }

  for (const element of [...post.querySelectorAll('span, div')].slice(0, 260)) {
    if (!inHeader(element) || within(element, post, NOT_A_LABEL) || !isScrambled(element) || isHidden(element, post, memo)) continue;
    const label = decodeGlyphs(element, layout, memo, lang);
    if (label) return found('glyph order', label);
  }

  if (feedUnitIsAd(post)) return found('feed data', 'ad');

  for (const a of post.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (inHeader(a) && (isAdsAboutLink(href) || isBareCftLink(href))) return { signal: 'ads link', label: 'Ad', corroborated };
  }

  return corroborated ? { adButton: true } : null;
}

// Runs fn in the first task after the page's next paint, when its layout is fresh. Reading a box
// before then lays the whole page out inside the task: live on 2026-12-08, a retry on a Home that
// had just loaded spent 117 ms in the post's getBoundingClientRect. A hidden tab doesn't paint,
// so fn runs straight away there.
export function afterPaint(view, fn) {
  if (typeof view?.requestAnimationFrame !== 'function' || view.document?.hidden) {
    fn();
    return;
  }
  view.requestAnimationFrame(() => view.setTimeout(fn, 0));
}

// Watches posts and hides the ones that read as ads. Each post is read when it appears and
// a few times after, because Facebook fills in the header after the post itself. Those later
// reads wait for a paint (paint, afterPaint by default).
export function watchSponsoredPosts({ posts, hider, enabled, labelCache, onAd, onAdButton, schedule = setTimeout, cancel = clearTimeout, paint = (element, fn) => afterPaint(element.ownerDocument?.defaultView, fn) }) {
  const RETRIES = [300, 1200, 3000];
  const timers = new Map();
  const settled = new WeakSet();
  // Each post's current round of retries, so a read waiting on a paint after the post went or
  // was tracked again is dropped.
  const rounds = new WeakMap();

  function forget(element) {
    for (const timer of timers.get(element) ?? []) cancel(timer);
    timers.delete(element);
    rounds.delete(element);
    settled.delete(element);
  }

  function check(element, { reportAdButton = true } = {}) {
    if (!enabled() || settled.has(element) || !element.isConnected) return;
    const result = readAdSignals(element, { labelCache });
    if (result?.signal) {
      settled.add(element);
      for (const timer of timers.get(element) ?? []) cancel(timer);
      timers.delete(element);
      if (hider.hide(element, 'Sponsored', undefined, result.signal)) onAd?.(result, element);
      return;
    }
    if (reportAdButton && result?.adButton && !timers.get(element)?.length) onAdButton?.(element);
  }

  // Run an immediate check first so disabled states and instant matches schedule zero retry
  // timers, while deferring adButton reporting until the final retry completes.
  function track({ element }) {
    forget(element);
    if (!enabled()) return;
    check(element, { reportAdButton: false });
    if (settled.has(element) || !element.isConnected) return;
    const round = {};
    rounds.set(element, round);
    timers.set(element, RETRIES.map((delay) => schedule(() => {
      timers.get(element)?.shift();
      paint(element, () => {
        if (rounds.get(element) === round) check(element);
      });
    }, delay)));
  }

  let stops = null;
  function attach() {
    if (stops) return new Set();
    let replayed = new Set();
    stops = [
      posts.on('post/add', (post) => {
        replayed?.add(post.element);
        track(post);
      }),
      posts.on('post/update', ({ element }) => check(element)),
      posts.on('post/remove', ({ element }) => forget(element)),
    ];
    const seen = replayed;
    replayed = null;
    return seen;
  }

  function detach() {
    if (stops) {
      for (const stop of stops) stop();
      stops = null;
    }
    for (const element of [...timers.keys()]) forget(element);
  }

  if (enabled()) attach();

  return {
    check,
    // A fresh look at every post after the switch comes back on, or detach when turned off.
    recheckAll() {
      if (!enabled()) {
        detach();
        return;
      }
      const replayed = !stops ? attach() : null;
      for (const post of posts.current()) {
        if (!replayed?.has(post.element)) track(post);
      }
    },
    stop() {
      detach();
    },
  };
}
