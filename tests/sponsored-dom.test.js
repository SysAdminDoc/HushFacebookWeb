// The page-side ad check against hand-built posts in happy-dom. happy-dom has no layout, so
// every rect is empty and the header test falls back to DOM order (anything before the post's
// text or first picture), and glyphs decode by flex order only.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createDiagnostics } from '../src/core/diagnostics.js';
import { createHider, MARK } from '../src/core/dom/hide.js';
import { createLabelCache } from '../src/core/dom/label-cache.js';
import { createPostTracker } from '../src/core/dom/posts.js';
import { isHidden, normalizeText } from '../src/core/dom/visible-text.js';
import hideSponsoredPosts from '../src/features/feed/hide-sponsored-posts.js';
import { adLabel, afterPaint, feedUnitIsAd, glyphStrings, isAdsAboutLink, isBareCftLink, readAdSignals, watchSponsoredPosts } from '../src/features/feed/sponsored-dom.js';
import { hasAiContentButton } from '../src/features/feed/hide-ai-posts.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(html) {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  win.document.body.innerHTML = `<div role="main"><div class="feed">${html}</div></div>`;
  return win;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const ZWSP = String.fromCharCode(0x200b);
const NBSP = String.fromCharCode(0xa0);
const RLM = String.fromCharCode(0x200f);

// A feed post: author row, byline, then text. byline goes where "2h · Public" usually is.
const post = ({ n = 1, author = '<a href="/brand">Brand</a>', byline = '<a href="/brand/posts/pfbid0P1">2h</a>', text = 'Post text', extra = '' } = {}) => `
  <div aria-posinset="${n}">
    <div class="header">
      <h4><span data-ad-rendering-role="profile_name">${author}</span></h4>
      <div class="byline">${byline}</div>
    </div>
    <div data-ad-rendering-role="story_message">${text}</div>
    ${extra}
  </div>`;
const CTA = '<div data-ad-rendering-role="cta-button"><a href="https://shop.example/">Shop now</a></div>';

const read = (win, options) => readAdSignals(win.document.querySelector('[aria-posinset]'), options);

test('ad labels match exactly, with dots, padding and invisible marks stripped', () => {
  for (const value of ['Sponsored', 'sponsored', ' Ad ', '· Sponsored', 'Sponsored ·', 'Paid partnership', `Spon${ZWSP}sored`, `${RLM}Ad${NBSP}`]) {
    assert.ok(adLabel(value), value);
  }
  for (const value of ['Sponsored by my mom', 'Ads', 'Adam', 'Advertisement', 'Add', '', null, 'Sponsored post']) {
    assert.equal(adLabel(value), null, String(value));
  }
  assert.equal(normalizeText(`a${ZWSP}b${NBSP} c`), 'ab c');
});

test('header label: the exact label in the byline is an ad, corroborated by an ad button', () => {
  const win = page(post({ byline: '<span>Sponsored</span> · <span>Public</span>', extra: CTA }));
  assert.deepEqual(read(win), { signal: 'header label', label: 'Sponsored', corroborated: true });
});

test('header label: "Ad" with no ad button still counts, just not corroborated', () => {
  const win = page(post({ byline: '<span>Ad</span>' }));
  assert.deepEqual(read(win), { signal: 'header label', label: 'Ad', corroborated: false });
});

test('the label in the post text, below it, in the heading or the author name is not an ad', () => {
  const cases = [
    post({ text: 'Sponsored' }),
    post({ text: 'Hi', extra: '<div><span>Sponsored</span></div>' }),
    post({ author: '<a href="/ad">Ad</a>' }),
    post({ author: '<a href="/x"><span>Sponsored</span></a>' }),
    post({ byline: '<div data-ad-rendering-role="title"><span>Ad</span></div>' }),
    // One block wrapping the post text and a later "Sponsored" (a reply, a caption).
    `<div aria-posinset="1"><h4><a href="/x">X</a></h4><div class="wrap"><div data-ad-rendering-role="story_message">Hi</div><span>Sponsored</span></div></div>`,
  ];
  for (const html of cases) assert.equal(read(page(html)), null, html);
});

test('hidden letters and decoys never read as a label', () => {
  const cases = [
    '<span style="display:none">Sponsored</span>',
    '<span aria-hidden="true">Sponsored</span>',
    '<span style="visibility:hidden">Ad</span>',
    '<span style="opacity:0">Ad</span>',
    '<span style="font-size:0">Ad</span>',
    '<span hidden>Ad</span>',
  ];
  for (const byline of cases) assert.equal(read(page(post({ byline }))), null, byline);
});

test('isHidden looks up to the boundary and no further', () => {
  const win = page('<div id="outer" style="display:none"><div id="post"><span id="leaf">x</span></div></div>');
  const leaf = win.document.getElementById('leaf');
  assert.equal(isHidden(leaf, win.document.getElementById('post')), false);
  assert.equal(isHidden(leaf), true);
});

test("one read of a post asks each element's style a couple of times at most, however deep its header nests", () => {
  // Live headers nest each leaf twenty-odd levels into the post, and reading them leaf by leaf
  // read every shared ancestor's style again for each one: 50 to 56 ms of a run on Home
  // (profiled 2026-12-08). isScrambled reads an element's style once more of its own.
  const depth = 20;
  const words = Array.from({ length: 30 }, (_, i) => `<span>w${i}</span>`).join(' ');
  const byline = '<div>'.repeat(depth) + `<span>${words}</span>` + '</div>'.repeat(depth);
  const win = page(post({ byline }));
  const real = win.getComputedStyle.bind(win);
  const asked = new Map();
  win.getComputedStyle = (element, pseudo) => {
    asked.set(element, (asked.get(element) ?? 0) + 1);
    return real(element, pseudo);
  };
  assert.equal(read(win), null);
  assert.ok(asked.size > depth, `read ${asked.size} elements`);
  assert.ok(Math.max(...asked.values()) <= 2, `most reads of one element: ${Math.max(...asked.values())}`);
  // The same answers as without the memo.
  const hiddenWin = page(post({ byline: '<div style="opacity:0">' + byline + '</div>' }));
  assert.equal(read(hiddenWin), null);
  const label = page(post({ byline: '<div>'.repeat(depth) + '<span>Sponsored</span>' + '</div>'.repeat(depth) }));
  assert.equal(read(label)?.label, 'Sponsored');
});

test('labelledby: a live target that reads as a label', () => {
  const win = page(post({ byline: '<span aria-labelledby="lbl1"></span>' }));
  win.document.body.insertAdjacentHTML('beforeend', '<span id="lbl1">Sponsored</span>');
  assert.equal(read(win).signal, 'labelledby');
});

test('labelledby: a target Facebook already removed is read from the label cache', async () => {
  const win = page(post({ byline: '<span aria-labelledby="gone"></span>' }));
  const cache = createLabelCache({ doc: win.document });
  cache.start();
  win.document.body.insertAdjacentHTML('beforeend', '<div><span id="gone">Sponsored</span></div>');
  await tick();
  win.document.getElementById('gone').remove();
  assert.equal(read(win), null, 'without the cache there is nothing to read');
  assert.equal(read(win, { labelCache: cache }).signal, 'labelledby');
  cache.stop();
});

test('labelledby: a scrambled target is decoded by flex order', () => {
  const win = page(post({ byline: '<span aria-labelledby="scr"></span>' }));
  win.document.body.insertAdjacentHTML('beforeend',
    '<span id="scr" style="display:flex"><span style="order:2">d</span><span style="order:1">A</span></span>');
  assert.equal(read(win).signal, 'labelledby');
});

test('svg: <text> in the header, and a <use> target live or cached', async () => {
  // Visible <text> is header text too, so the first signal already has it.
  assert.equal(read(page(post({ byline: '<svg><text>Sponsored</text></svg>' }))).label, 'Sponsored');

  const live = page(post({ byline: '<svg><use href="#sv1"></use></svg>' }));
  live.document.body.insertAdjacentHTML('beforeend', '<svg><text id="sv1">Ad</text></svg>');
  assert.equal(read(live).signal, 'svg');

  const gone = page(post({ byline: '<svg><use xlink:href="#sv2"></use></svg>' }));
  const cache = createLabelCache({ doc: gone.document });
  cache.start();
  gone.document.body.insertAdjacentHTML('beforeend', '<svg><text id="sv2">Sponsored</text></svg>');
  await tick();
  gone.document.getElementById('sv2').remove();
  assert.equal(read(gone, { labelCache: cache }).signal, 'svg');
  cache.stop();
});

// The 2026-10-21 label (a video ad that got through, seen on a real feed): the header's <use>
// points at the first of a row of sibling svgs in a hidden box under body, each pointing at
// the next, the last link a <text>. Six links. Its aria-labelledby targets were already gone.
const chain = (ids, text) => `<div style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true"><div>${
  ids.slice(0, -1).map((id, i) => `<svg id="${id}" style="overflow:visible"><use xlink:href="#${ids[i + 1]}"></use></svg>`).join('')
}<svg style="overflow:visible"><text id="${ids.at(-1)}" y="0">${text}</text></svg><div></div></div></div>`;
const LINKS = ['wl1', 'wl2', 'wl3', 'wl4', 'wl5', 'wl6', 'wl7'];
const CHAINED = '<a href="?x=1#?dba"><span aria-labelledby="lb1 lb2"><svg style="height:17px;overflow:visible"><use xlink:href="#wl1" y="13"></use></svg></span></a>';

test('svg: a <use> chain is followed to the <text> it ends in', async () => {
  const ad = page(post({ byline: CHAINED, extra: CTA }));
  ad.document.body.insertAdjacentHTML('beforeend', chain(LINKS, 'Ad'));
  assert.deepEqual(read(ad), { signal: 'svg', label: 'Ad', corroborated: true });

  const stamp = page(post({ byline: CHAINED }));
  stamp.document.body.insertAdjacentHTML('beforeend', chain(LINKS, '3h'));
  assert.equal(read(stamp), null, 'a chain that ends in a timestamp');

  // The last link already gone: the label cache kept its text.
  const gone = page(post({ byline: CHAINED }));
  const cache = createLabelCache({ doc: gone.document });
  cache.start();
  gone.document.body.insertAdjacentHTML('beforeend', chain(LINKS, 'Sponsored'));
  await tick();
  gone.document.getElementById('wl7').remove();
  assert.equal(read(gone), null, 'without the cache there is nothing to read');
  assert.equal(read(gone, { labelCache: cache }).label, 'Sponsored');
  cache.stop();
});

// The label Facebook drew on ads on 2026-12-12 with the account in each language, and the
// <html lang> it set.
const LABELS = { pl: 'Sponsorowane', es: 'Publicidad', fr: 'Sponsorisé', de: 'Anzeige', pt: 'Patrocinado', it: 'Sponsorizzato' };

for (const [lang, label] of Object.entries(LABELS)) {
  test(`the ${lang} ad label: ${label} is an ad on a page in that language, exactly and nowhere else`, () => {
    assert.equal(adLabel(label, lang), label.toLowerCase());
    assert.equal(adLabel(`${label} ·`, `${lang}-XX`), label.toLowerCase(), 'a region after the language');
    assert.equal(adLabel(label), null, 'not on an English page');
    assert.equal(adLabel(label, 'tr'), null, "nor in a language that isn't its own");
    assert.equal(adLabel(`${label} x`, lang), null);
    assert.ok(adLabel('Sponsored', lang), 'the English labels still count there');
    const win = page(post({ byline: `<span>${label}</span> · <span>Public</span>`, extra: CTA }));
    assert.deepEqual(read(win), { adButton: true }, 'the page says no language, so it reads as English');
    win.document.documentElement.lang = lang;
    assert.deepEqual(read(win), { signal: 'header label', label: 'Sponsored', corroborated: true });
    // As drawn on Home: the header's <use> chain ends in the label.
    const drawn = page(post({ byline: CHAINED, extra: CTA }));
    drawn.document.body.insertAdjacentHTML('beforeend', chain(LINKS, label));
    assert.equal(read(drawn).signal, undefined, 'unread until the page says its language');
    drawn.document.documentElement.lang = lang;
    assert.deepEqual(read(drawn), { signal: 'svg', label: 'Sponsored', corroborated: true });
  });
}

test('svg: a <use> chain that loops or never ends is given up on', () => {
  const loop = page(post({ byline: CHAINED }));
  loop.document.body.insertAdjacentHTML('beforeend', '<svg id="wl1"><use href="#wl2"></use></svg><svg id="wl2"><use href="#wl1"></use></svg>');
  assert.equal(read(loop), null);
  const endless = page(post({ byline: CHAINED }));
  endless.document.body.insertAdjacentHTML('beforeend', chain(Array.from({ length: 40 }, (_, i) => `wl${i + 1}`), 'Ad'));
  assert.equal(read(endless), null);
});

test('glyph order: shuffled letters are put back in flex order, skipping hidden and absolute decoys', () => {
  const byline = `<span style="display:flex">
    <span style="order:4">r</span><span style="order:3;position:absolute">x</span>
    <span style="order:2">d</span><span style="order:0;display:none">S</span>
    <span style="order:1">A</span><span style="order:5" aria-hidden="true">q</span></span>`;
  assert.deepEqual(read(page(post({ byline: byline.replace('<span style="order:4">r</span>', '') }))), { signal: 'glyph order', label: 'Ad', corroborated: false });
  assert.equal(read(page(post({ byline }))), null, '"Adr" is not a label');
});

test('glyph order: the 2026-10-11 search ad label, two letters with a joiner each among 58 placed decoys', () => {
  // Shape seen live on search ads: one flex row of 60 one-letter spans, each letter followed by
  // U+034F. 58 are position:absolute decoys; "A" (order 12) and "d" (order 20) are drawn.
  const CGJ = String.fromCodePoint(0x34f);
  const pool = 'oespr oStndt77c51818i4l2haf9u0a3g1c87f'.replace(/ /g, '');
  const decoys = [...pool, ...'mfafuhgc3'].slice(0, 58)
    .map((letter, i) => `<span style="position:absolute;order:${(i * 7) % 61 + 21}">${letter}${CGJ}</span>`);
  decoys.splice(9, 0, `<span style="position:relative;order:20">d${CGJ}</span>`);
  decoys.splice(31, 0, `<span style="position:relative;order:12">A${CGJ}</span>`);
  const byline = `<span style="display:flex;position:relative">${decoys.join('')}</span><span aria-hidden="true"> · </span>`;
  assert.equal(adLabel(`A${CGJ}d${CGJ}`), 'ad');
  assert.deepEqual(read(page(post({ byline, extra: CTA }))), { signal: 'glyph order', label: 'Ad', corroborated: true });
  // The same row with the two drawn letters spelling something else has no label: the ad
  // button alone is only reported.
  const other = byline.replace(`>A${CGJ}<`, `>O${CGJ}<`);
  assert.deepEqual(read(page(post({ byline: other, extra: CTA }))), { adButton: true });
});

test('a Page named "Ad" is not an ad, in a flex header row or as the target of a label', () => {
  // Chrome reports order 0 for every flex child, so the row's short words were joined.
  const row = `<div aria-posinset="1"><div class="header" style="display:flex">
    <h4 style="order:0"><span data-ad-rendering-role="profile_name"><a href="/ad"><span style="order:0">Ad</span></a></span></h4>
    <span style="order:0">·</span><span style="order:0">Follow</span></div>
    <div data-ad-rendering-role="story_message">Hi</div></div>`;
  assert.equal(read(page(row)), null, 'flex row');
  const pointing = (byline) => `<div aria-posinset="1"><div class="header"><h4 id="t1"><a href="/ad">Ad</a></h4>
    <div class="byline">${byline}</div></div><div data-ad-rendering-role="story_message">Hi</div></div>`;
  assert.equal(read(page(pointing('<div aria-labelledby="t1"></div>'))), null, 'labelledby');
  assert.equal(read(page(pointing('<svg><use href="#t1"></use></svg>'))), null, 'svg use');
});

test('glyph order: flex order only counts when it reorders something', () => {
  const glyph = (text, order) => ({ text, order, left: Number.NaN, top: Number.NaN });
  assert.deepEqual(glyphStrings([glyph('A', 0), glyph('d', 0)]), []);
  assert.deepEqual(glyphStrings([glyph('d', 2), glyph('A', 1)]), ['Ad']);
});

test('glyph order: a scrambled timestamp stays organic', () => {
  const byline = '<span style="display:flex"><span style="order:2">h</span><span style="order:1">2</span><span style="order:3;position:absolute">A</span><span style="order:4;position:absolute">d</span></span>';
  assert.equal(read(page(post({ byline }))), null);
});

test('ads link: facebook.com/ads/about in the header, straight or through l.php', () => {
  assert.equal(read(page(post({ byline: '<a href="https://www.facebook.com/ads/about/?entry_product=ad_preferences">i</a>' }))).signal, 'ads link');
  assert.equal(read(page(post({ text: '<a href="/ads/about/">why am I seeing this</a>' }))), null, 'only in the header');
  assert.ok(isAdsAboutLink('/ads/about'));
  assert.ok(isAdsAboutLink(`https://l.facebook.com/l.php?u=${encodeURIComponent('https://www.facebook.com/ads/about/?x=1')}&amp;h=AT0`));
  assert.ok(!isAdsAboutLink('https://www.facebook.com/ads/aboutus'));
  assert.ok(!isAdsAboutLink('https://facebook.com.evil.example/ads/about'));
  assert.ok(!isAdsAboutLink('https://www.facebook.com/ads/manager'));
  assert.ok(!isAdsAboutLink('::nope'));
});

test("ads link: the bare ?__cft__ query the label's link is drawn as before it's hovered", () => {
  const token = 'AZX-'.repeat(80);
  assert.equal(read(page(post({ byline: `<a href="?__cft__[0]=${token}&amp;__xts__"><span aria-hidden="true">·</span></a>` }))).signal, 'ads link');
  assert.equal(read(page(post({ byline: `<a href="/brand/posts/pfbid0P1?__cft__[0]=${token}&amp;__tn__=%2CO%2CP-R">2h</a>` }))), null, "the time's link keeps its path");
  assert.equal(read(page(post({ author: `<a href="/brand?__cft__[0]=${token}&amp;__tn__=-UC%2CP-R">Brand</a>` }))), null, "the author's link too");
  assert.ok(isBareCftLink(`?__cft__%5B0%5D=${token}`));
  assert.ok(!isBareCftLink(`?__cft__[0]=${token}&__tn__=-R`), 'a click-surface tag means an ordinary link');
  assert.ok(!isBareCftLink('?__cft__[0]=AZX-short'), 'a short token is an ordinary link');
});

test('feed data: a post with no label whose React story carries ad data is an ad; ordinary and content-mode posts are not', () => {
  // React's fiber chain above the post, with the story 14 fibers up (Feed Sanity, 2026-12-25).
  const chain = (feedUnit) => {
    let fiber = { memoizedProps: { feedUnit } };
    for (let i = 0; i < 14; i++) fiber = { memoizedProps: {}, return: fiber };
    return fiber;
  };
  const drawn = (feedUnit) => {
    const win = page(post());
    const element = win.document.querySelector('[aria-posinset]');
    if (feedUnit !== undefined) element['__reactFiber$q1'] = chain(feedUnit);
    return element;
  };
  assert.equal(readAdSignals(drawn({ __typename: 'Story', sponsored_data: { ad_id: '6', client_token: 'x' } }))?.signal, 'feed data');
  assert.equal(feedUnitIsAd(drawn({ __typename: 'Story', pso_tad_rens: { __typename: 'SposnoredDaat', ad_id: '7' } })), true, 'a renamed field');
  assert.equal(readAdSignals(drawn({ __typename: 'Story', sponsored_data: null })), null, 'an ordinary post');
  assert.equal(readAdSignals(drawn({ __typename: 'Story', sponsored_data: {} })), null, 'ad data without an ad id');
  assert.equal(readAdSignals(drawn(undefined)), null, "content mode can't see the page's fibers");
});

test("Hide AI-detected posts: the AI content button in a post's header, and nowhere else", () => {
  const button = '<div role="button" tabindex="0"><span>AI content</span></div>';
  const first = (win) => win.document.querySelector('[aria-posinset]');
  assert.equal(hasAiContentButton(first(page(post({ byline: `<a href="/brand/posts/pfbid0P1">2h</a> · ${button}` })))), true);
  assert.equal(hasAiContentButton(first(page(post()))), false, 'a post without it');
  assert.equal(hasAiContentButton(first(page(post({ extra: `<div>${button}</div>` })))), false, 'below the post text');
  assert.equal(hasAiContentButton(first(page(post({ byline: '<div role="button">AI content policy</div>' })))), false, 'the words whole only');
  const comment = `<div role="article" aria-label="Comment by Pat"><div class="byline">${button}</div></div>`;
  assert.equal(hasAiContentButton(first(page(post({ byline: comment })))), false, "a comment's own button isn't the post's");
});

test('an ad button alone is only reported, and never from a group post or a reshare', () => {
  assert.deepEqual(read(page(post({ extra: CTA }))), { adButton: true });
  const fromGroup = post({ author: '<a href="/groups/1234567/">Group</a> <a href="/brand">Brand</a>', extra: CTA });
  assert.equal(read(page(fromGroup)), null);
  assert.deepEqual(read(page(post({ author: '<a href="/groups/feed/">Your feed</a>', extra: CTA }))), { adButton: true }, 'group feed pages are not a group');
  const reshare = post({ extra: `<div role="article"><h4><a href="/orig">Orig</a></h4><span>Sponsored</span>${CTA}</div>` });
  assert.equal(read(page(reshare)), null, "the shared post's label and button belong to it");
});

test('the watcher hides an ad once its label fills in, and reports an unread ad button only after the last retry', () => {
  const win = page(post({ n: 1, extra: CTA }) + post({ n: 2, byline: '<span class="late"></span>' }));
  const [first, second] = win.document.querySelectorAll('[aria-posinset]');
  const listeners = {};
  const posts = {
    on(type, fn) { (listeners[type] ??= []).push(fn); return () => {}; },
    current: () => [{ element: first }, { element: second }],
  };
  const hidden = [];
  const hider = { hide: (element, reason) => { hidden.push([element, reason]); return true; }, showAll() {} };
  const queue = [];
  const schedule = (fn) => { queue.push(fn); return queue.length; };
  const paints = [];
  const cancelled = new Set();
  const ads = [];
  const buttons = [];
  let on = true;
  watchSponsoredPosts({
    posts, hider, enabled: () => on, schedule, cancel: (id) => cancelled.add(id), paint: (element, fn) => paints.push(fn),
    onAd: (result) => ads.push(result.signal), onAdButton: (element) => buttons.push(element),
  });
  for (const element of [first, second]) listeners['post/add'][0]({ element });
  assert.equal(hidden.length, 0);
  assert.equal(buttons.length, 0, 'not on the first look');
  assert.equal(paints.length, 0, 'the first look reads the post right away');
  const retry = (n) => {
    queue[n]();
    paints.shift()();
  };

  second.querySelector('.late').textContent = 'Sponsored';
  queue[3]();
  assert.equal(hidden.length, 0, 'a retry reads the post only after the next paint');
  paints.shift()();
  assert.deepEqual(hidden, [[second, 'Sponsored']]);
  assert.deepEqual(ads, ['header label']);
  assert.ok(cancelled.has(5) && cancelled.has(6), "the hidden post's other retries are cancelled");

  retry(0);
  retry(1);
  assert.equal(buttons.length, 0);
  retry(2);
  assert.deepEqual(buttons, [first], 'reported after the last retry');

  on = false;
  first.querySelector('.byline').innerHTML = '<span>Ad</span>';
  listeners['post/update'][0]({ element: first });
  assert.equal(hidden.length, 1, 'nothing happens while the switch is off');
});

test('a retry reads its post in the first task after a frame, straight away in a hidden tab, and not at all once the post went', () => {
  const steps = [];
  const view = { document: { hidden: false }, requestAnimationFrame: (fn) => steps.push(['frame', fn]), setTimeout: (fn, ms) => steps.push([`task ${ms}`, fn]) };
  let ran = 0;
  afterPaint(view, () => ran++);
  assert.deepEqual(steps.map(([step]) => step), ['frame']);
  steps.shift()[1]();
  assert.deepEqual(steps.map(([step]) => step), ['task 0']);
  assert.equal(ran, 0, 'not in the frame callback, which runs before the page lays out');
  steps.shift()[1]();
  assert.equal(ran, 1);
  view.document.hidden = true;
  afterPaint(view, () => ran++);
  assert.equal(ran, 2, "a hidden tab doesn't paint");
  afterPaint(undefined, () => ran++);
  assert.equal(ran, 3);

  const win = page(post({ n: 1, byline: '<span class="late"></span>' }));
  const element = win.document.querySelector('[aria-posinset]');
  const listeners = {};
  const queue = [];
  const paints = [];
  let hidden = 0;
  watchSponsoredPosts({
    posts: { on(type, fn) { (listeners[type] ??= []).push(fn); return () => {}; }, current: () => [] },
    hider: { hide: () => ++hidden },
    enabled: () => true, schedule: (fn) => queue.push(fn), cancel() {}, paint: (_, fn) => paints.push(fn),
  });
  listeners['post/add'][0]({ element });
  element.querySelector('.late').textContent = 'Sponsored';
  queue[0]();
  listeners['post/remove'][0]({ element });
  paints.shift()();
  assert.equal(hidden, 0, 'the read waiting on the paint is dropped with the post');
});

test('Hide sponsored posts hides a drawn ad in content mode, counts it, and lets it back when switched off', async () => {
  const win = page(post({ n: 1, byline: '<span>Sponsored</span>', extra: CTA }) + post({ n: 2, author: '<a href="/friend">Friend</a>', byline: '<a href="/friend/posts/pfbid0F">3h</a>' }));
  const doc = win.document;
  const warnings = [];
  const log = { info() {}, warn: (message) => warnings.push(message), error() {} };
  const posts = createPostTracker({ doc, log });
  const hider = createHider({ doc, posts, log });
  const diagnostics = createDiagnostics();
  const subscribers = [];
  let on = true;
  hideSponsoredPosts.setup({
    doc, net: null, posts, hider, log, diagnostics,
    settings: { subscribe: (fn) => subscribers.push(fn) },
    enabled: () => on,
  });
  const [ad, organic] = doc.querySelectorAll('[aria-posinset]');
  assert.ok(ad.querySelector(`[${MARK}]`), 'the ad is marked');
  assert.equal(organic.querySelector(`[${MARK}]`), null, 'the organic post is not');
  const rows = Object.fromEntries(diagnostics.rows().map(({ label, value }) => [label, value]));
  assert.equal(rows['Ads hidden on the page'], 'header label 1');
  assert.match(rows['Ads taken out of the data'], /^Off/);
  assert.deepEqual(warnings, [], 'no "got past the data rules" warning in content mode');

  on = false;
  for (const fn of subscribers) fn({ keys: ['hideSponsoredPosts'] });
  assert.equal(ad.querySelector(`[${MARK}]`), null, 'switched off, the ad is back');
  on = true;
  for (const fn of subscribers) fn({ keys: ['hideSponsoredPosts'] });
  assert.ok(ad.querySelector(`[${MARK}]`), 'and hidden again when switched back on');
  posts.stop();
  await tick();
});

test('in page mode, an ad the data rules missed is hidden and logged once', () => {
  const win = page(post({ n: 1, byline: '<span>Sponsored</span>' }) + post({ n: 2, byline: '<span>Ad</span>' }));
  const doc = win.document;
  const warnings = [];
  const log = { info() {}, warn: (message) => warnings.push(message), error() {} };
  const posts = createPostTracker({ doc, log });
  const hider = createHider({ doc, posts, log });
  const rules = [];
  hideSponsoredPosts.setup({
    doc, net: { transformResponses: (rule) => rules.push(rule) }, posts, hider, log,
    diagnostics: createDiagnostics(), settings: { subscribe() {} }, enabled: () => true,
  });
  assert.deepEqual(rules.map((rule) => rule.id), ['feedGuard', 'hideSponsoredPosts'], 'the data rule is still added, after the feed guard that counts for it');
  assert.equal(doc.querySelectorAll(`[${MARK}]`).length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /got past the data rules.*header label/);
  posts.stop();
});
