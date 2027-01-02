// The settings panel in happy-dom. The panel reads browser globals (document, Node, CSS,
// requestAnimationFrame, navigator, setTimeout, clearTimeout), so each test lends it a happy-dom window's and puts the
// originals back afterwards. Its shadow root is closed, so attachShadow is wrapped to keep it.

import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { createActions } from '../src/core/actions.js';
import { EXTENSION_RELOADED } from '../src/core/bridge.js';
import { activityKeyFor, createActivityStorage } from '../src/core/activity.js';
import { createDiagnostics } from '../src/core/diagnostics.js';
import { createHider } from '../src/core/dom/hide.js';
import { setLanguage, t } from '../src/core/i18n.js';
import { createLog } from '../src/core/log.js';
import { createSettings } from '../src/core/settings.js';
import { applyObjectMutation, createMemoryStorage } from '../src/core/storage.js';
import { features as allFeatures } from '../src/features/index.js';
import { DARK, LIGHT } from '../src/features/appearance/force-dark.js';
import { PAGES, SECTIONS } from '../src/features/sections.js';
import { startFeatures } from '../src/core/start-features.js';
import { mountPanel, REGION_SETTLE_MS } from '../src/ui/panel.js';
import { SEEN_SETTINGS_KEY } from '../src/ui/new-dots.js';
import { QUICK_SETUPS } from '../src/ui/quick-setups.js';
import menuEntry from '../src/features/menu/menu-entry.js';
import rememberWatched, { WATCHED_KEY } from '../src/features/playback/remember-watched.js';
import hideParts from '../src/features/appearance/hide-parts.js';
import { describeRule, partsCss } from '../src/features/appearance/part-rules.js';

const GLOBALS = ['document', 'Node', 'CSS', 'requestAnimationFrame', 'navigator', 'setTimeout', 'clearTimeout'];
const nodeSetTimeout = globalThis.setTimeout;
const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function lendGlobals(win) {
  const saved = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const name of GLOBALS) {
    const value = name === 'requestAnimationFrame' ? (fn) => win.setTimeout(fn, 0) : win[name];
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  cleanups.push(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
}

function setup({ features = [], actions = null, unavailable = new Map(), storage = createMemoryStorage(), update, environment = {}, beforeMount, migrations, tabPaused, notesShown } = {}) {
  const win = testWindow('https://www.facebook.com/');
  cleanups.push(() => win.happyDOM.close());
  lendGlobals(win);
  const copied = [];
  Object.defineProperty(win.navigator, 'clipboard', { value: { writeText: async (text) => copied.push(text) }, configurable: true });
  let shadow = null;
  const attach = win.HTMLElement.prototype.attachShadow;
  win.HTMLElement.prototype.attachShadow = function (init) {
    shadow = attach.call(this, init);
    return shadow;
  };
  win.document.body.innerHTML = '<div role="main"><div class="feed"><div aria-posinset="1"><div>Post</div></div></div></div>';
  const log = createLog({ sink: { info() {}, warn() {}, error() {} } });
  const settings = createSettings({ storage, features, log, migrations, tabPaused });
  beforeMount?.(settings);
  const hider = createHider({ doc: win.document, log, notesShown });
  const diagnostics = createDiagnostics();
  const panel = mountPanel({
    settings, features, log, hider, diagnostics, actions, unavailable,
    environment: { version: '0.0.1', manager: 'Tampermonkey', managerVersion: '5.4.1', mode: 'page', pageAccess: 'page', update, ...environment },
  });
  return { win, shadow, panel, settings, hider, diagnostics, copied, unavailable, log, post: win.document.querySelector('[aria-posinset]') };
}

const tick = () => new Promise((resolve) => nodeSetTimeout(resolve, 5));

function row(shadow, label) {
  const term = [...shadow.querySelectorAll('dt')].find((dt) => dt.textContent === label);
  return term?.nextElementSibling?.textContent;
}
const hiddenRow = (shadow) => row(shadow, 'Posts hidden since the page loaded');

test('Diagnostics shows hidden posts per reason and keeps up while it is open', async () => {
  const { shadow, panel, hider, post } = setup();
  panel.open('diagnostics');
  assert.equal(hiddenRow(shadow), 'None yet');
  hider.hide(post, 'Sponsored');
  await tick();
  assert.equal(hiddenRow(shadow), 'Sponsored 1');
});

test('Overview says what was hidden on the page, keeps up while open, and Show them brings every post back', async () => {
  const { win, shadow, panel, hider, diagnostics } = setup({ notesShown: () => false });
  const feed = win.document.querySelector('.feed');
  feed.innerHTML = [1, 2, 3, 4].map((n) => `<div aria-posinset="${n}"><div>Post ${n}</div></div>`).join('');
  const posts = [...feed.children];
  const card = () => shadow.querySelector('[data-key="overview-hidden"]');
  const lines = () => [...card().querySelectorAll('.title, .desc')].map((line) => line.textContent);
  const showThem = () => card().querySelector('[data-key="overview-hidden:show"]');
  panel.open('overview');
  assert.deepEqual(lines(), ['Nothing hidden on this page yet']);
  assert.equal(showThem(), null, 'nothing to show');
  const group = card().closest('[data-group]');
  assert.equal(group.dataset.group, 'overview-hidden');
  assert.ok(shadow.querySelector('main [data-group]') === group, 'it leads Overview when nothing needs attention');

  hider.hide(posts[0], 'Filter', 'cats');
  hider.hide(posts[1], 'Filter', 'dogs');
  hider.hide(posts[2], 'Sponsored');
  diagnostics.decide({ post: 'UzpfSTEyMw', rule: 'Sponsored', signal: 'th_dat_spo', layer: 'data' });
  diagnostics.decide({ post: 'UzpfSTEyMw', rule: 'Sponsored', signal: 'th_dat_spo', layer: 'data' });
  diagnostics.decide({ post: null, rule: 'Filtered listing', signal: 'no more pages', layer: 'data', drop: false });
  await tick();
  assert.deepEqual(lines(), ['Hidden on this page: 3', 'Your filters: 2, Ads: 1', 'Posts removed before they showed: 1'], 'a post sent twice counts once');

  // Notes off: nothing on the page says where the posts went, and Show them still works.
  const hiddenNow = () => posts.filter((post) => hider.isHidden(post)).length;
  assert.equal(hiddenNow(), 3);
  showThem().focus();
  showThem().click();
  await tick();
  assert.equal(hiddenNow(), 0);
  assert.ok(posts.slice(0, 3).every((post) => hider.isRevealed(post)), 'shown for the rest of the visit');
  assert.equal(hider.hide(posts[0], 'Filter', 'cats'), false, 'and not hidden again');
  assert.ok(shadow.activeElement === card(), 'focus stays on the card once its button goes');
  assert.equal(showThem(), null);
  assert.deepEqual(lines(), ['Hidden on this page: 3', 'Your filters: 2, Ads: 1', 'Posts removed before they showed: 1']);
  assert.ok([...shadow.querySelectorAll('.toast')].some((toast) => toast.textContent.includes('Showing 3 hidden posts again')));

  // A post that loads later is hidden as usual, and Show them comes back for it.
  hider.hide(posts[3], 'Seen');
  await tick();
  assert.deepEqual(lines().slice(0, 2), ['Hidden on this page: 4', 'Your filters: 2, Ads: 1, Already seen: 1']);
  assert.ok(showThem());
});

test("Overview's list of reasons is joined the way the language joins a list (#6)", async (t2) => {
  t2.after(() => setLanguage('en'));
  const { win, shadow, panel, hider } = setup({ notesShown: () => false });
  const feed = win.document.querySelector('.feed');
  feed.innerHTML = [1, 2].map((n) => `<div aria-posinset="${n}"><div>Post ${n}</div></div>`).join('');
  setLanguage('ar');
  hider.hide(feed.children[0], 'Filter', 'cats');
  hider.hide(feed.children[1], 'Sponsored');
  panel.open('overview');
  await tick();
  const reasons = shadow.querySelector('[data-key="overview-hidden"] .desc').textContent;
  assert.ok(reasons.includes(String.fromCharCode(0x060C) + ' '), `an Arabic comma: ${reasons}`);
  assert.ok(!reasons.includes(', '), `no English comma: ${reasons}`);
});

test("Overview's heading over the page tiles means settings pages in every language, never Facebook's Pages (#23)", (t2) => {
  t2.after(() => setLanguage('en'));
  const { shadow, panel, settings } = setup({ features: allFeatures });
  const heading = () => shadow.querySelector('[data-group="pages"] .group-title').textContent;
  panel.open('overview');
  assert.equal(heading(), 'Settings pages');
  for (const [language, words] of [['zh-TW', '設定頁面'], ['ru', 'Страницы настроек'], ['ar', 'صفحات الإعدادات']]) {
    settings.set('ui.language', language);
    panel.open('overview');
    assert.equal(heading(), words, language);
    assert.notEqual(heading(), t('Pages'), `${language}: the Following feed's Pages choice keeps its own words`);
  }
});

test('with only posts taken out of the data, Overview leads with that count', async () => {
  const { shadow, panel, diagnostics } = setup();
  const lines = () => [...shadow.querySelectorAll('[data-key="overview-hidden"] :is(.title, .desc)')].map((line) => line.textContent);
  panel.open('overview');
  diagnostics.decide({ post: 'UzpfSTEyMw', rule: 'Sponsored', signal: 'th_dat_spo', layer: 'data' });
  diagnostics.decide({ post: 'UzpfSTQ1Ng', rule: 'Sponsored reel', signal: 'reel_ad', layer: 'data', listed: false });
  await tick();
  assert.deepEqual(lines(), ['Posts removed before they showed: 2']);
  assert.equal(diagnostics.decisions().length, 1, 'a decision kept off the list still counts');
});

test('Show them with nothing left to show says so and goes away, and names comments as comments', async () => {
  const { win, shadow, panel, hider } = setup({ notesShown: () => false });
  const feed = win.document.querySelector('.feed');
  feed.innerHTML = '<div aria-posinset="1"><div>Post 1</div></div><div aria-posinset="2"><div>Post 2</div></div>'
    + '<div role="article" class="comment"><div><a href="/someone/posts/pfbid0Post1?comment_id=123">1h</a><div>A comment</div></div></div>';
  const [first, second, comment] = feed.children;
  const card = () => shadow.querySelector('[data-key="overview-hidden"]');
  const showThem = () => card().querySelector('[data-key="overview-hidden:show"]');
  const toasts = () => [...shadow.querySelectorAll('.toast')].map((toast) => toast.textContent);
  hider.hide(first, 'Sponsored');
  panel.open('overview');
  assert.ok(showThem());

  // Facebook takes the post off the page with no tracker to tell the hider.
  first.remove();
  showThem().focus();
  showThem().click();
  await tick();
  assert.equal(showThem(), null, 'the button goes once it finds nothing');
  assert.ok(shadow.activeElement === card(), 'focus stays on the card');
  assert.ok(toasts().some((text) => text.includes('Nothing is hidden on the page right now')));
  assert.ok(!toasts().some((text) => text.includes('Showing 0')));

  hider.hide(comment, 'Filter', 'cats');
  await tick();
  showThem().click();
  await tick();
  assert.ok(toasts().some((text) => text.includes('Showing 1 hidden comment again')));

  feed.insertAdjacentHTML('beforeend', '<div role="article" class="comment"><div><a href="/someone/posts/pfbid0Post1?comment_id=456">1h</a><div>Another</div></div></div>');
  hider.hide(second, 'Seen');
  hider.hide(feed.lastElementChild, 'Filter', 'dogs');
  await tick();
  showThem().click();
  await tick();
  assert.ok(toasts().some((text) => text.includes('Showing 2 hidden posts and comments again')));
});

test('the copied report carries the hidden counts', async () => {
  const { shadow, panel, hider, post, copied } = setup();
  hider.hide(post, 'Suggested');
  panel.open('diagnostics');
  [...shadow.querySelectorAll('button')].find((button) => button.textContent === 'Copy report').click();
  await tick();
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^Hidden since the page loaded: Suggested 1$/m);
});

// A screen reader's list of headings: the page's title, then its parts one level under it.
test("every page's own headings sit one level under the page title", () => {
  const { shadow, panel } = setup({ features: allFeatures });
  for (const page of PAGES.map(({ id }) => id).concat(['overview', 'general', 'diagnostics'])) {
    panel.open(page);
    const levels = [...shadow.querySelectorAll('main h1, main h2, main h3, main h4, main h5, main h6')].map((node) => node.tagName.toLowerCase());
    assert.equal(levels[0], 'h3', page);
    assert.deepEqual([...new Set(levels.slice(1))].filter((level) => level !== 'h4'), [], page);
  }
});

test('Diagnostics lists why posts were hidden, newest first, and the report carries them oldest first', async () => {
  const { shadow, panel, diagnostics, copied } = setup();
  panel.open('diagnostics');
  const listed = () => {
    const heading = [...shadow.querySelectorAll('.subheading')].find((node) => node.textContent === 'Why posts were hidden');
    const box = heading.nextElementSibling.nextElementSibling;
    return box.classList.contains('log') ? [...box.children].map((line) => line.textContent) : box.textContent;
  };
  assert.equal(listed(), 'Nothing hidden yet.');
  diagnostics.decide({ post: 'UzpfSTEyMw', rule: 'Sponsored', signal: 'th_dat_spo', layer: 'data' });
  diagnostics.decide({ post: null, rule: 'Filter', detail: 'crypto', layer: 'page' });
  await tick();
  const lines = listed();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\d\d:\d\d:\d\d Hidden on the page, no id yet, Filter: crypto$/);
  assert.match(lines[1], /^\d\d:\d\d:\d\d Removed before it showed, #[0-9a-z]{6}, Sponsored: th_dat_spo$/);
  assert.ok(!shadow.textContent.includes('data means'), 'the legend no longer explains tags the lines no longer show');
  assert.ok(!lines[1].includes('UzpfSTEyMw'), 'the id itself never shows');
  [...shadow.querySelectorAll('button')].find((button) => button.textContent === 'Copy report').click();
  await tick();
  const report = copied[0].split('\n');
  const start = report.indexOf('Why posts were hidden, oldest first:');
  assert.ok(start > 0);
  assert.match(report[start + 1], / data #[0-9a-z]{6} Sponsored: th_dat_spo$/, 'the report keeps the short tag');
  assert.match(report[start + 2], /page no id yet Filter$/, 'the filter phrase stays in the panel');
  assert.ok(!copied[0].includes('crypto'));
  assert.ok(!copied[0].includes('UzpfSTEyMw'));
});

test('General has the choice of when to leave a note where a post was hidden', () => {
  const { win, shadow, panel, settings } = setup();
  panel.open('general');
  const choice = () => shadow.querySelector('select[data-key="ui.hiddenNote"]');
  assert.ok(choice(), 'the choice is there');
  assert.deepEqual([...choice().options].map((option) => option.textContent), ['Never', 'Only for your own filters', 'Always']);
  assert.equal(choice().selectedOptions[0].textContent, 'Never');
  assert.equal(choice().closest('label').textContent.startsWith('Leave a note'), true, 'named by its label');
  for (const [picked, saved] of [['Only for your own filters', 'own'], ['Always', true], ['Never', false]]) {
    choice().value = [...choice().options].find((option) => option.textContent === picked).value;
    choice().dispatchEvent(new win.Event('change'));
    assert.equal(settings.get('ui.hiddenNote'), saved, picked);
    assert.equal(choice().selectedOptions[0].textContent, picked, `${picked} stays picked after the redraw`);
    panel.open('general');
    assert.equal(choice().selectedOptions[0].textContent, picked, `${picked} is what the page shows when it opens again`);
  }
});

test('the language under General redraws the panel in it, mirrors it for right to left and keeps the report English', async () => {
  const { win, shadow, panel, settings, copied } = setup({ features: allFeatures });
  cleanups.push(() => setLanguage('en'));
  panel.open('general');
  const root = shadow.querySelector('.root');
  const choose = (value) => {
    const select = shadow.querySelector('select[data-key="ui.language"]');
    select.value = value;
    select.dispatchEvent(new win.Event('change'));
  };
  const titleOf = () => shadow.querySelector('select[data-key="ui.language"]').closest('.card').querySelector('.title').textContent;
  assert.deepEqual([root.getAttribute('lang'), root.getAttribute('dir')], ['en', 'ltr']);
  assert.equal(titleOf(), 'Language');
  choose('long-test');
  assert.equal(settings.get('ui.language'), 'long-test');
  assert.equal(titleOf(), `${t('Language')} (Language)`, 'the English name stays next to the shown one');
  assert.match(titleOf(), /^\[\S+ /);
  assert.deepEqual([...shadow.querySelector('select[data-key="ui.language"]').options].map((option) => option.textContent), ['English', 'Русский', 'العربية', '繁體中文（台灣）', 'Test: long text', 'Test: right to left'], 'each language keeps its own name');
  assert.equal(shadow.querySelector('[data-key="search"]').placeholder, t('Find a setting'));
  assert.equal(shadow.querySelector('nav').getAttribute('aria-label'), t('Settings pages'));
  panel.toast(() => t('Saved {name}', { name: 'photo.jpg' }));
  assert.match(shadow.querySelector('.toast span').textContent, /^\[\S+ photo\.jpg .+\]$/, 'a notice made as a function is worded when it shows');

  const search = shadow.querySelector('[data-key="search"]');
  search.value = 'locale';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.ok(shadow.querySelector('select[data-key="ui.language"]'), 'its English words still find the row');
  search.value = '';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));

  panel.open('diagnostics');
  const labels = [...shadow.querySelectorAll('dt')].map((dt) => dt.textContent);
  assert.ok(labels.length && labels.every((label) => label.startsWith('[')), 'every Diagnostics label is shown in the language');
  assert.ok([...shadow.querySelectorAll('.log')].every((box) => box.getAttribute('dir') === 'ltr'), 'the log reads left to right');
  [...shadow.querySelectorAll('button')].find((button) => button.textContent === t('Copy report')).click();
  await tick();
  assert.equal(copied.length, 1);
  assert.doesNotMatch(copied[0], /[À-ɏḀ-ỿ]/, 'Copy report stays in English');

  panel.open('general');
  choose('rtl-test');
  assert.deepEqual([root.getAttribute('lang'), root.getAttribute('dir')], ['en', 'rtl']);
  assert.equal(titleOf(), 'Language', 'right to left keeps the English');
  choose('ru');
  assert.deepEqual([root.getAttribute('lang'), root.getAttribute('dir'), titleOf()], ['ru', 'ltr', 'Язык (Language)']);
  choose('ar');
  assert.deepEqual([root.getAttribute('lang'), root.getAttribute('dir'), titleOf()], ['ar', 'rtl', 'اللغة (Language)']);
  choose('zh-TW');
  assert.deepEqual([root.getAttribute('lang'), root.getAttribute('dir'), titleOf()], ['zh-TW', 'ltr', '語言 (Language)']);
  choose('en');
  assert.deepEqual([root.getAttribute('dir'), titleOf()], ['ltr', 'Language']);
});

test('General ends with the Ko-fi row', () => {
  const { shadow, panel } = setup();
  panel.open('general');
  const cards = [...shadow.querySelectorAll('.settings-group > .card')];
  const row = cards.at(-1);
  assert.equal(row.dataset.key, 'kofi');
  assert.equal(row.querySelector('.title').textContent, 'Buy me a coffee');
  assert.ok(!row.querySelector('.desc'), 'the donation row has its title alone');
  assert.equal(row.getAttribute('href'), 'https://ko-fi.com/X8K126YVER');
  assert.equal(row.getAttribute('target'), '_blank');
  assert.equal(row.getAttribute('rel'), 'noopener');
});

test('General puts a privacy-safe filled problem report directly above Ko-fi', () => {
  const { shadow, panel, settings } = setup({ features: allFeatures });
  settings.set('hideTyping', true);
  panel.open('general');
  const cards = [...shadow.querySelectorAll('.settings-group > .card')];
  const report = cards.at(-2);
  assert.equal(report.dataset.key, 'report-problem');
  assert.equal(report.nextElementSibling.dataset.key, 'kofi');
  assert.equal(report.querySelector('.title').textContent, 'Report a problem');
  assert.equal(report.querySelector('.desc').textContent, 'Opens a GitHub report with your versions and settings filled in, for you to add what happened.');
  assert.equal(report.getAttribute('target'), '_blank');
  assert.equal(report.getAttribute('rel'), 'noopener noreferrer');
  const url = new URL(report.getAttribute('href'));
  assert.equal(`${url.origin}${url.pathname}`, 'https://github.com/SysAdminDoc/HushFacebookWeb/issues/new');
  assert.equal(url.searchParams.get('title'), 'HushFacebook Web 0.0.1 problem');
  const body = url.searchParams.get('body');
  assert.match(body, /^Userscript manager: Tampermonkey 5\.4\.1$/m);
  assert.match(body, /^- Show the settings button on Facebook$/m);
  assert.match(body, /^- Hide typing indicator$/m);
  assert.match(body, /What happened:\n\n\nWhat I expected:\n$/);
  assert.ok(body.length <= 6000);
});

test('settings open on Overview: Quick setups, then a tile per page that counts what is on and opens it', () => {
  const { shadow, panel, settings } = setup({ features: allFeatures });
  panel.open();
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'Overview');
  // What the page hid leads Overview, then Quick setups and the pages.
  assert.deepEqual([...shadow.querySelectorAll('main [data-group]')].map((group) => group.dataset.group), ['overview-hidden', 'quick-setups', 'pages']);
  assert.deepEqual([...shadow.querySelectorAll('main [data-key^="go:"]')].map((tile) => tile.dataset.key), PAGES.map((page) => `go:${page.id}`));
  const onVideo = allFeatures.filter((feature) => SECTIONS.find((section) => section.id === feature.section).page === 'video');
  const count = () => shadow.querySelector('[data-key="go:video"] .tile-count').textContent;
  const before = onVideo.filter((feature) => settings.get(feature.id) === true).length;
  assert.equal(count(), `${before} of ${onVideo.length} on`);
  settings.set(onVideo.find((feature) => settings.get(feature.id) !== true).id, true);
  assert.equal(count(), `${before + 1} of ${onVideo.length} on`, 'the count follows a change');
  assert.equal(shadow.querySelector('[data-key="nav:video"] .nav-count [aria-hidden]').textContent, String(before + 1), 'and so does the sidebar');
  shadow.querySelector('[data-key="go:video"]').click();
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'Video');
  assert.equal(shadow.querySelector('[data-key="nav:video"]').getAttribute('aria-current'), 'page');
});

test('a page with several groups names each one, and an old section id opens its page at that group', () => {
  const { shadow, panel } = setup({ features: allFeatures });
  panel.open('video');
  const groups = SECTIONS.filter((section) => section.page === 'video');
  assert.deepEqual([...shadow.querySelectorAll('main [data-group]')].map((group) => group.dataset.group), groups.map((group) => group.id));
  for (const group of shadow.querySelectorAll('main [data-group]')) {
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(shadow.querySelector(`#${group.getAttribute('aria-labelledby')}`).textContent, groups.find((entry) => entry.id === group.dataset.group).title);
  }
  panel.open('downloads');
  assert.equal(shadow.querySelector('main .group-title'), null, 'a page with one group shows no group heading');
  panel.open('reels');
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'Video');
});

test('pages show no heading, and the open page stays in view in the page list', () => {
  const { win, shadow, panel } = setup({ features: allFeatures });
  const revealed = [];
  win.HTMLElement.prototype.scrollIntoView = function () {
    if (this.dataset.key?.startsWith('nav:')) revealed.push(this.dataset.key);
  };
  panel.open('video');
  const title = shadow.querySelector('#hfw-section-title');
  assert.equal(title.className, 'visually-hidden', 'the name only labels the page for screen readers');
  assert.equal(title.nextElementSibling.dataset.group, SECTIONS.find((section) => section.page === 'video').id, 'the options come first');
  assert.deepEqual(revealed, ['nav:video'], 'opening settings on a page brings its button into view');
  shadow.querySelector('[data-key="nav:downloads"]').click();
  assert.deepEqual(revealed, ['nav:video', 'nav:downloads'], 'and so does picking another page');
});

test('a Quick setup shows its Undo on Overview, and General has it too', async () => {
  const { shadow, panel } = setup({ features: allFeatures });
  panel.open('overview');
  shadow.querySelector('[data-key="quick:privacy"]').click();
  await tick();
  assert.equal(shadow.querySelector('main [data-group]').dataset.group, 'overview-attention', 'the Undo leads the page');
  assert.ok(shadow.querySelector('[data-group="overview-attention"] [data-key="reset:undo"]'));
  panel.open('general');
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'));
});

test('Quick setups report their changed count and Reset to defaults raises Reload when needed', () => {
  const quiet = QUICK_SETUPS.find((setup) => setup.id === 'quiet');
  const privacy = QUICK_SETUPS.find((setup) => setup.id === 'privacy');
  const first = setup({ features: allFeatures });
  first.panel.open('overview');
  const clickSetup = (id) => first.shadow.querySelector(`[data-key="quick:${id}"]`).click();
  const expectedQuiet = quiet.keys.filter((key) => first.settings.get(key) !== true).length;
  clickSetup('quiet');
  assert.equal(first.shadow.querySelector('.toast:last-child span').textContent, `Changed ${expectedQuiet} settings.`);
  assert.ok(quiet.keys.every((key) => first.settings.get(key) === true));
  const expectedPrivacy = privacy.keys.filter((key) => first.settings.get(key) !== true).length;
  clickSetup('privacy');
  assert.equal(first.shadow.querySelector('.toast:last-child span').textContent, `Changed ${expectedPrivacy} settings.`);
  assert.ok(privacy.keys.every((key) => first.settings.get(key) === true));

  const storage = createMemoryStorage({ settings: { blockInstantGamesAds: true } });
  const second = setup({ features: allFeatures, storage });
  second.panel.open('overview');
  second.shadow.querySelector('[data-key="quick:defaults"]').click();
  assert.equal(second.settings.get('blockInstantGamesAds'), false);
  assert.ok(second.shadow.querySelector('[data-key="reload-facebook"]'), 'resetting a reload-gated page-load choice raises Reload');
});

test("a newer Quick setup takes the older notice's Undo away, so it can't undo the wrong change", async () => {
  const { shadow, panel, settings } = setup({ features: allFeatures });
  panel.open('overview');
  const undoButtons = () => [...shadow.querySelectorAll('.toast button')].filter((candidate) => candidate.textContent === 'Undo');
  shadow.querySelector('[data-key="quick:privacy"]').click();
  await tick();
  const afterPrivacy = settings.snapshot();
  const [older] = undoButtons();
  assert.ok(older);
  shadow.querySelector('[data-key="quick:quiet"]').click();
  await tick();
  const afterQuiet = settings.snapshot();
  assert.notDeepEqual(afterQuiet, afterPrivacy);
  assert.ok(!older.isConnected, 'the older notice goes when the newer change replaces its Undo');
  assert.equal(undoButtons().length, 1);
  older.click();
  await tick();
  assert.deepEqual(settings.snapshot(), afterQuiet, 'an Undo kept from the older notice changes nothing');
  assert.match(shadow.querySelector('.toast:last-child span').textContent, /^Undo isn't available any more/);
  undoButtons()[0].click();
  await tick();
  assert.deepEqual(settings.snapshot(), afterPrivacy, 'the newer notice undoes only its own change');
  assert.equal(undoButtons().length, 0);
});

test('undoing from General takes the matching notice away too', async () => {
  const { shadow, panel, settings } = setup({ features: allFeatures });
  panel.open('overview');
  const before = settings.snapshot();
  shadow.querySelector('[data-key="quick:privacy"]').click();
  await tick();
  panel.open('general');
  shadow.querySelector('[data-key="reset:undo"]').click();
  await tick();
  assert.deepEqual(settings.snapshot(), before);
  assert.ok(![...shadow.querySelectorAll('.toast button')].some((candidate) => candidate.textContent === 'Undo'));
});

test('a Quick setup with nothing left to change says so instead of counting zero', () => {
  const { shadow, panel } = setup({ features: allFeatures });
  panel.open('overview');
  const last = () => shadow.querySelector('.toast:last-child');
  const clickSetup = (id) => shadow.querySelector(`[data-key="quick:${id}"]`).click();
  clickSetup('privacy');
  clickSetup('privacy');
  assert.equal(last().querySelector('span').textContent, 'Nothing to change. Those settings were already on.');
  assert.ok(!last().querySelector('button'));
  clickSetup('defaults');
  assert.match(last().querySelector('span').textContent, /^Changed \d+ settings\.$/);
  clickSetup('defaults');
  assert.equal(last().querySelector('span').textContent, 'Nothing to change. Your settings were already at their defaults.');
  assert.ok(!last().querySelector('button'));
});

test('a Quick setup that changes nothing offers no Undo while another choice is still waiting to save', async () => {
  const data = new Map();
  const mutations = [];
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    set: (key, value) => void data.set(key, structuredClone(value)),
    remove: (key) => void data.delete(key),
    mutate(key, mutation) {
      let resolve;
      let reject;
      const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      mutations.push({
        accept() {
          const next = applyObjectMutation(data.get(key), mutation);
          data.set(key, structuredClone(next));
          resolve(structuredClone(next));
        },
        reject,
      });
      return promise;
    },
    onChange() {},
  };
  const { win, shadow, panel, settings } = setup({ storage, migrations: [], features: allFeatures });
  const last = () => shadow.querySelector('.toast:last-child');
  panel.open('overview');
  shadow.querySelector('[data-key="quick:privacy"]').click();
  mutations[0].accept();
  await tick();
  assert.match(last().querySelector('span').textContent, /^Changed \d+ settings\.$/);

  panel.open('general');
  const input = shadow.querySelector('[data-key="ui.hiddenNote"]');
  input.value = 'true';
  input.dispatchEvent(new win.Event('change'));
  mutations[1].reject(new Error('Extension context disconnected'));
  await tick();
  assert.equal(settings.get('ui.hiddenNote'), false);
  assert.ok(shadow.querySelector('[data-key="save-recovery"]'));

  panel.open('overview');
  shadow.querySelector('[data-key="quick:privacy"]').click();
  await tick();
  assert.equal(last().querySelector('span').textContent, 'Nothing to change. Those settings were already on.');
  assert.ok(!last().querySelector('button'));
  assert.equal(mutations.length, 2);
});

test('Reset to defaults goes by one name on Overview and in General, and a screen reader hears it once', () => {
  const { shadow, panel } = setup({ features: allFeatures });
  const button = (key) => shadow.querySelector(`[data-key="${key}"]`);
  panel.open('overview');
  assert.equal(shadow.querySelector('#hfw-setup-defaults').textContent, 'Reset to defaults');
  assert.equal(button('quick:defaults').textContent, 'Reset');
  assert.equal(labelledText(shadow, button('quick:defaults')), 'Reset to defaults');
  assert.equal(labelledText(shadow, button('quick:quiet')), 'Turn on Quiet', 'the other tiles still read with their name');
  panel.open('general');
  assert.equal(button('reset').textContent, 'Reset to defaults');
});

test('Reset to defaults that only clears a typed value says the settings are back to their defaults', () => {
  const features = [{ id: 'demo', section: 'feed', title: 'Demo', default: true, options: [{ key: 'days', type: 'number', label: 'Days', default: 7, min: 1, max: 30 }] }];
  const { win, shadow, panel } = setup({ features });
  panel.open('feed');
  const input = shadow.querySelector('[data-key="demo.days"]');
  input.value = '99';
  input.dispatchEvent(new win.Event('change'));
  panel.open('overview');
  shadow.querySelector('[data-key="quick:defaults"]').click();
  const last = shadow.querySelector('.toast:last-child');
  assert.equal(last.querySelector('span').textContent, 'Settings are back to their defaults.');
  assert.ok(!last.querySelector('button'));
});

test('Reset to defaults clears invalid drafts even when saved settings already use their defaults', () => {
  const features = [{ id: 'demo', section: 'feed', title: 'Demo', default: true, options: [{ key: 'days', type: 'number', label: 'Days', default: 7, min: 1, max: 30 }] }];
  const { win, shadow, panel, settings } = setup({ features });
  panel.open('feed');
  let input = shadow.querySelector('[data-key="demo.days"]');
  input.value = '99';
  input.dispatchEvent(new win.Event('change'));
  input = shadow.querySelector('[data-key="demo.days"]');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(settings.get('demo.days'), 7);

  panel.open('overview');
  shadow.querySelector('[data-key="quick:defaults"]').click();
  panel.open('feed');
  input = shadow.querySelector('[data-key="demo.days"]');
  assert.equal(input.value, '7');
  assert.equal(input.getAttribute('aria-invalid'), null);
});

test('Quick setups wait for extension storage and preserve unrelated saved choices', () => {
  const data = new Map();
  const atLoad = new Map();
  const ready = [];
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    getAtLoad: (key, fallback) => (atLoad.has(key) ? structuredClone(atLoad.get(key)) : fallback),
    set: (key, value) => void data.set(key, structuredClone(value)),
    remove: (key) => void data.delete(key),
    onChange() {},
    whenReady: (run) => ready.push(run),
  };
  const quiet = QUICK_SETUPS.find((setup) => setup.id === 'quiet');
  const { shadow, panel, settings } = setup({ features: allFeatures, storage });
  panel.open('overview');
  shadow.querySelector('[data-key="quick:quiet"]').click();
  assert.equal(shadow.querySelector('[data-key="quick:quiet"]').getAttribute('aria-busy'), 'true');
  assert.equal(settings.get('cleanUpReels'), false, 'the setup has not used unloaded defaults');
  panel.open('general');
  const laterToggle = shadow.querySelector('[data-key="ui.loadWarning"]');
  assert.equal(laterToggle.disabled, true, 'later preference actions wait behind the deferred setup');
  laterToggle.click();
  assert.equal(settings.get('ui.loadWarning'), true);

  data.set('settings', { forceDarkMode: true });
  atLoad.set('settings', { forceDarkMode: true });
  for (const run of ready.splice(0)) run();

  assert.equal(settings.get('forceDarkMode'), true);
  assert.ok(quiet.keys.every((key) => settings.get(key) === true));
  assert.equal(data.get('settings').forceDarkMode, true);
  assert.equal(shadow.querySelector('[data-key="ui.loadWarning"]').disabled, false);
  panel.open('overview');
  assert.equal(shadow.querySelector('[data-key="quick:quiet"]').getAttribute('aria-busy'), null);
  assert.match(shadow.querySelector('.toast:last-child span').textContent, /^Changed \d+ settings\.$/);
  assert.equal(shadow.querySelector('.toast:last-child button').textContent, 'Undo');
});

test('a Quick setup waiting on failed startup storage leaves Retry available', async () => {
  const data = new Map();
  const atLoad = new Map();
  const ready = [];
  const statusListeners = new Set();
  let state = 'loading';
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    getAtLoad: (key, fallback) => (atLoad.has(key) ? structuredClone(atLoad.get(key)) : fallback),
    set: (key, value) => void data.set(key, structuredClone(value)),
    remove: (key) => void data.delete(key),
    onChange() {},
    whenReady: (run) => ready.push(run),
    status: () => ({ state, error: state === 'error' ? new Error('bridge unavailable') : null }),
    onStatus(listener) {
      statusListeners.add(listener);
      listener(this.status());
    },
    async retry() {
      state = 'loading';
      for (const listener of statusListeners) listener(this.status());
      for (const run of ready.splice(0)) run();
      state = 'ready';
      for (const listener of statusListeners) listener(this.status());
      return true;
    },
  };
  const { shadow, panel } = setup({ features: allFeatures, storage, environment: { storage } });
  panel.open('overview');
  shadow.querySelector('[data-key="quick:privacy"]').click();

  state = 'error';
  for (const listener of statusListeners) listener(storage.status());
  const retry = shadow.querySelector('[data-key="storage:retry"]');
  assert.equal(retry.disabled, false);
  retry.click();
  await tick();

  assert.equal(shadow.querySelector('[data-key="storage-recovery"]'), null);
  assert.equal(shadow.querySelector('[data-key="quick:privacy"]').getAttribute('aria-busy'), null);
});

test('a reload-required change shows the top row and remembers its settings page through reload', () => {
  const feature = { id: 'restartMe', section: 'feed', title: 'Restart me', description: 'Needs a reload.', default: false, reload: true, setup() {} };
  const values = new Map();
  const sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  let reloads = 0;
  const first = setup({ features: [feature], environment: { sessionStorage, now: () => 1_000, reload: () => reloads++ } });
  first.panel.open('feed');
  assert.equal(first.shadow.querySelector('[data-key="reload-facebook"]'), null);
  const toggle = first.shadow.querySelector('input[data-key="restartMe"]');
  toggle.checked = true;
  toggle.dispatchEvent(new toggle.ownerDocument.defaultView.Event('change'));
  const row = first.shadow.querySelector('[data-key="reload-facebook"]');
  assert.equal(row.parentElement.children[1], row, 'the reload row opens the page');
  assert.equal(row.querySelector('.title').textContent, 'Reload Facebook to apply this change');
  row.querySelector('button').click();
  assert.equal(reloads, 1);
  const marker = JSON.parse([...values.values()][0]);
  assert.deepEqual(marker, { page: 'feed', timestamp: 1_000 });

  const second = setup({ features: [feature], environment: { sessionStorage, now: () => 1_001, reload() {} } });
  assert.equal(second.shadow.querySelector('dialog').open, true);
  assert.equal(second.shadow.querySelector('#hfw-section-title').textContent, 'Feed');
  assert.equal(values.size, 0, 'the marker is one shot');

  const changedLate = setup({
    features: [feature],
    beforeMount: (settings) => settings.set('restartMe', true),
    environment: { sessionStorage, now: () => 1_001, reload() {} },
  });
  changedLate.panel.open('feed');
  assert.ok(changedLate.shadow.querySelector('[data-key="reload-facebook"]'), 'a change made before panel mount still compares with page load');
  changedLate.settings.set('restartMe', false);
  assert.equal(changedLate.shadow.querySelector('[data-key="reload-facebook"]'), null, 'returning to the page-load value clears the row');
});

test('reload returns to the active Search page and query', () => {
  const feature = { id: 'restartMe', section: 'feed', title: 'Restart me', description: 'Needs a reload.', default: false, reload: true, setup() {} };
  const values = new Map();
  const sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const first = setup({ features: [feature], environment: { sessionStorage, now: () => 2_000, reload() {} } });
  first.panel.open('feed');
  const search = first.shadow.querySelector('[data-key="search"]');
  search.value = 'restart';
  search.dispatchEvent(new search.ownerDocument.defaultView.Event('input'));
  const toggle = first.shadow.querySelector('input[data-key="restartMe"]');
  toggle.checked = true;
  toggle.dispatchEvent(new toggle.ownerDocument.defaultView.Event('change'));
  first.shadow.querySelector('[data-key="reload-facebook"] button').click();
  assert.deepEqual(JSON.parse([...values.values()][0]), {
    page: 'find', section: 'feed', query: 'restart', timestamp: 2_000,
  });

  const second = setup({ features: [feature], environment: { sessionStorage, now: () => 2_001, reload() {} } });
  assert.equal(second.shadow.querySelector('dialog').open, true);
  assert.equal(second.shadow.querySelector('#hfw-section-title').textContent, 'Search');
  assert.equal(second.shadow.querySelector('[data-key="search"]').value, 'restart');
  assert.equal(values.size, 0);
});

test('reload distinguishes a settings page from finding a setting', () => {
  const feature = { id: 'restartMe', section: 'ads', title: 'Restart me', description: 'Needs a reload.', default: false, reload: true, setup() {} };
  const values = new Map();
  const sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const first = setup({ features: [feature], environment: { sessionStorage, now: () => 3_000, reload() {} } });
  first.panel.open('ads');
  first.settings.set('restartMe', true);
  first.shadow.querySelector('[data-key="reload-facebook"] button').click();
  assert.deepEqual(JSON.parse([...values.values()][0]), { page: 'ads', timestamp: 3_000 });

  const second = setup({ features: [feature], environment: { sessionStorage, now: () => 3_001, reload() {} } });
  assert.equal(second.shadow.querySelector('dialog').open, true);
  assert.equal(second.shadow.querySelector('[data-key="nav:ads"]').getAttribute('aria-current'), 'page');
  assert.equal(second.shadow.querySelector('[data-key="search"]').value, '');
  assert.equal(values.size, 0);
});

test('a reload-required change waits for acknowledgement and keeps the startup baseline', () => {
  const feature = { id: 'restartMe', section: 'feed', title: 'Restart me', description: 'Needs a reload.', default: false, reload: true, setup() {} };
  const data = new Map();
  const ready = [];
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    set: (key, value) => void data.set(key, structuredClone(value)),
    remove: (key) => void data.delete(key),
    onChange() {},
    whenReady: (run) => ready.push(run),
  };
  const { panel, settings, shadow } = setup({ features: [feature], storage, environment: { sessionStorage: null } });
  panel.open('feed');
  settings.set('restartMe', true);
  assert.equal(shadow.querySelector('[data-key="reload-facebook"]'), null, 'an unsaved draft is not presented as active');
  assert.match(shadow.querySelector('[data-key="save-state"]').textContent, /Saving/);
  for (const run of ready.splice(0)) run();
  assert.equal(settings.pageLoadValue('restartMe'), false);
  assert.ok(shadow.querySelector('[data-key="reload-facebook"]'), 'storage readiness does not absorb the change');
  settings.set('restartMe', false);
  assert.equal(shadow.querySelector('[data-key="reload-facebook"]'), null);
});

test('an expired reload marker is cleared without opening settings', () => {
  const values = new Map([['hfw:settings-reload', JSON.stringify({ page: 'general', timestamp: 1_000 })]]);
  const sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const { shadow } = setup({ environment: { sessionStorage, now: () => 91_001, reload() {} } });
  assert.equal(shadow.querySelector('dialog').open, false);
  assert.equal(values.size, 0);
});

test('malformed reload markers are consumed without opening settings', () => {
  for (const marker of [
    { page: 'general', timestamp: '1000' },
    { page: 'missing', timestamp: 1_000 },
  ]) {
    const values = new Map([['hfw:settings-reload', JSON.stringify(marker)]]);
    const sessionStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    };
    const { shadow } = setup({ environment: { sessionStorage, now: () => 1_001, reload() {} } });
    assert.equal(shadow.querySelector('dialog').open, false);
    assert.equal(values.size, 0);
  }
});

test('a blocked browser storage getter does not stop settings from mounting', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() { throw new Error('blocked'); },
  });
  cleanups.push(() => {
    if (saved) Object.defineProperty(globalThis, 'sessionStorage', saved);
    else delete globalThis.sessionStorage;
  });
  const { shadow, log } = setup();
  assert.ok(shadow.querySelector('dialog'));
  assert.match(log.entries().at(-1).message, /Couldn't access reload recovery storage/);
});

test('settings do not reopen when the one-shot reload marker cannot be cleared', () => {
  const sessionStorage = {
    getItem: () => JSON.stringify({ page: 'general', timestamp: 1_000 }),
    setItem() {},
    removeItem() { throw new Error('denied'); },
  };
  const { shadow, log } = setup({ environment: { sessionStorage, now: () => 1_001, reload() {} } });
  assert.equal(shadow.querySelector('dialog').open, false, 'clear happens before open');
  assert.match(log.entries().at(-1).message, /Couldn't reopen settings/);
});

test('rows a feature adds show in Diagnostics, follow its changes and go in the report', async () => {
  const { shadow, panel, diagnostics, copied } = setup();
  let hits = 0;
  diagnostics.add('Ads hidden on the page', () => (hits ? `header label ${hits}` : 'None yet'), { shareable: true });
  diagnostics.add('Broken row', () => { throw new Error('nope'); });
  diagnostics.add('Filter hits', () => (hits ? `cats ${hits}` : 'None yet'));
  diagnostics.add('Videos', () => String(hits));
  panel.open('diagnostics');
  assert.equal(row(shadow, 'Ads hidden on the page'), 'None yet');
  assert.equal(row(shadow, 'Broken row'), 'unavailable (nope)');
  hits = 2;
  diagnostics.changed();
  await tick();
  assert.equal(row(shadow, 'Ads hidden on the page'), 'header label 2');
  [...shadow.querySelectorAll('button')].find((button) => button.textContent === 'Copy report').click();
  await tick();
  assert.match(copied[0], /^Ads hidden on the page: header label 2$/m);
  assert.equal(row(shadow, 'Filter hits'), 'cats 2', 'the panel shows the text');
  assert.match(copied[0], /^Filter hits: left out$/m, 'a row that may hold your text goes as left out');
  assert.match(copied[0], /^Videos: 2$/m, 'a count goes as it is');
  assert.match(copied[0], /^Broken row: left out$/m);
});

test('Copy report leaves out setting text, row text, log details and post ids', async () => {
  const feature = { id: 'demo', section: 'feed', title: 'Demo', description: 'A demo switch.', default: true, options: [{ key: 'words', type: 'text', default: '', label: 'Words' }], setup() {} };
  const { shadow, panel, settings, diagnostics, log, copied } = setup({ features: [feature] });
  settings.set('demo.words', 'PRIVATE-WORDS');
  diagnostics.add('Words matched', () => 'PRIVATE-ROW');
  diagnostics.status('demo', () => 'PRIVATE-STATUS');
  diagnostics.decide({ post: 'PRIVATE-POST', rule: 'Filter', detail: 'PRIVATE-PHRASE', layer: 'page' });
  log.warn('A line was skipped', 'PRIVATE-DETAIL');
  panel.open('diagnostics');
  [...shadow.querySelectorAll('button')].find((button) => button.textContent === 'Copy report').click();
  await tick();
  assert.equal(copied.length, 1);
  assert.ok(!copied[0].includes('PRIVATE'), copied[0]);
  assert.match(copied[0], /^Text settings filled in, text left out: demo\.words$/m);
  assert.match(copied[0], /warn A line was skipped \[string\]$/m);
});

test("a feature's own buttons show on its card while it's on, follow its state and run when clicked", async () => {
  const feature = { id: 'demo', section: 'feed', title: 'Demo', description: 'A demo switch.', default: true, setup() {} };
  const actions = createActions();
  let showing = false;
  actions.for('demo').add(() => (showing ? '' : 'Show nothing'), () => {});
  actions.for('demo').add(() => (showing ? 'Hide them again' : 'Show them'), () => { showing = !showing; });
  actions.for('other').add('Not mine', () => {});
  const { shadow, panel, settings } = setup({ features: [feature], actions });
  panel.open('feed');
  const button = (text) => [...shadow.querySelectorAll('button')].find((b) => b.textContent === text);
  assert.ok(button('Show them'));
  assert.equal(button('Not mine'), undefined, "another feature's button isn't on this card");
  button('Show them').focus();
  button('Show them').click();
  await tick();
  assert.equal(showing, true);
  assert.ok(button('Hide them again'), 'the label follows the state');
  assert.equal(shadow.querySelectorAll('[data-key^="action:demo:"]').length, 1, 'an empty label leaves its button off the card');
  assert.equal(button('Hide them again').dataset.key, 'action:demo:1', 'and the next button keeps its place');
  assert.equal(shadow.activeElement, button('Hide them again'), 'focus follows the replacement action');
  settings.set('demo', false);
  await tick();
  assert.equal(button('Hide them again'), undefined, 'no buttons while the switch is off');
});

test('Remember what you watch lists its links on its card, clears them in one click and keeps them out of Copy report', async () => {
  const storage = createMemoryStorage();
  const actions = createActions();
  const now = Date.now();
  storage.set(WATCHED_KEY, [
    { kind: 'reel', id: '1088226293914076', at: now - 5 * 60e3, owner: 'Example Page', length: 42 },
    { kind: 'story', id: 'UzpfSVNDOjE5MjM0NTY3', bucket: '108123456789', at: now - 2 * 3600e3 },
  ]);
  const { win, shadow, panel, settings, diagnostics, copied } = setup({ features: [rememberWatched], actions, storage, beforeMount: (s) => s.set('rememberWatched', true) });
  const toasts = [];
  rememberWatched.setup({
    doc: win.document, router: null, storage, enabled: () => settings.enabled('rememberWatched'), toast: (text) => toasts.push(text), diagnostics, actions: actions.for('rememberWatched'),
  });
  const list = () => shadow.querySelector('[data-links-for="rememberWatched"]');
  const button = (text) => [...shadow.querySelectorAll('button')].find((b) => b.textContent === text);
  panel.open('playback');
  assert.deepEqual([...list().querySelectorAll('li')].map((li) => [li.querySelector('a').textContent, li.querySelector('a').getAttribute('href'), li.querySelector('.detail').textContent]), [
    ['Example Page', '/reel/1088226293914076/', 'Reel · 0:42 · 5 minutes ago'],
    ['Story', '/stories/108123456789/UzpfSVNDOjE5MjM0NTY3/', '2 hours ago'],
  ]);

  panel.open('diagnostics');
  button('Copy report').click();
  await tick();
  assert.match(copied[0], /^Watched list: 2$/m);
  assert.doesNotMatch(copied[0], /1088226293914076|Example Page|108123456789|UzpfSVNDOjE5MjM0NTY3/, 'no link, id or name');

  panel.open('playback');
  button('Clear the list').click();
  await tick();
  assert.deepEqual(storage.get(WATCHED_KEY).entries, [], 'a clear keeps its barrier instead of deleting the record');
  assert.ok(storage.get(WATCHED_KEY).clearedAt >= now);
  assert.deepEqual(toasts, ['Cleared the watched list']);
  assert.equal(list().textContent, 'Nothing watched yet.');
  assert.ok(!button('Clear the list'), 'nothing left to clear');

  settings.set('rememberWatched', false);
  await tick();
  assert.ok(!list(), 'no list while the switch is off');
});

test('watched-history Retry appears while Playback stays open and acknowledgement updates its links', async () => {
  const storage = createMemoryStorage();
  const mutate = storage.mutate;
  let failed = true;
  storage.mutate = (...args) => failed && args[0] === WATCHED_KEY ? Promise.reject(new Error('storage unavailable')) : mutate(...args);
  const actions = createActions();
  const { win, shadow, panel, settings, diagnostics, log } = setup({ features: [rememberWatched], actions, storage, beforeMount: (s) => s.set('rememberWatched', true) });
  win.history.replaceState(null, '', '/reel/123456789/');
  rememberWatched.setup({ doc: win.document, storage, enabled: () => settings.enabled('rememberWatched'), diagnostics, actions: actions.for('rememberWatched'), log });
  panel.open('playback');
  const search = shadow.querySelector('input[type="search"]');
  search.focus();
  const video = win.document.createElement('video');
  Object.defineProperties(video, { paused: { value: false }, currentTime: { value: 0, writable: true }, duration: { value: 60 } });
  win.document.body.append(video);
  for (let i = 0; i < 15; i++) {
    video.currentTime = i / 4;
    video.dispatchEvent(new win.Event('timeupdate'));
  }
  await tick();
  const button = () => [...shadow.querySelectorAll('button')].find((item) => item.textContent === 'Retry saving the watched list');
  assert.ok(button(), 'the action arrives without reopening the panel');
  assert.ok(shadow.activeElement === search, 'status and action updates preserve the focused input');
  failed = false;
  button().click();
  await tick();
  assert.ok(!button(), 'the recovery action clears after acknowledgement');
  assert.equal(shadow.querySelectorAll('[data-links-for="rememberWatched"] a').length, 1);
});

test('a picker you cancel puts you back on its button, with the search you started from', async () => {
  const actions = createActions();
  const { win, shadow, panel, settings, log, unavailable } = setup({ features: [hideParts], actions });
  const doc = win.document;
  startFeatures({
    features: [hideParts], net: null, settings, log, unavailable, changed: () => panel.refresh(),
    context: (feature) => ({ doc, win, actions: actions.for(feature.id), toast: panel.toast, pickPart: (options) => panel.pickPart(options) }),
  });
  const pick = () => [...shadow.querySelectorAll('main button')].find((item) => item.textContent === 'Pick a part to hide');
  for (const query of ['', 'hide parts']) {
    panel.open('appearance', query);
    pick().focus();
    pick().click();
    await tick();
    assert.ok(shadow.querySelector('.picker'), query);
    doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await tick();
    assert.equal(shadow.querySelector('.picker'), null);
    assert.equal(shadow.querySelector('[data-key="search"]').value, query);
    assert.ok(pick() && shadow.activeElement === pick(), `focus is back on Pick a part to hide (${query || 'no search'})`);
  }
});

test('Hide parts of the page: the panel steps aside for the picker, a save hides the part with Undo, and the list has Show again', async () => {
  const actions = createActions();
  const { win, shadow, panel, settings, log, unavailable } = setup({ features: [hideParts], actions });
  const doc = win.document;
  doc.head.insertAdjacentHTML('beforeend', '<style>a, span { display: inline; }</style>');
  doc.body.insertAdjacentHTML('afterbegin', `<div role="complementary"><div id="right">
    <div id="requests"><h3 id="requests-title">Friend requests</h3><a href="/friends/requests/">See all</a></div>
    <div id="birthdays"><h3 id="birthdays-title">Birthdays</h3></div></div></div>`);
  startFeatures({
    features: [hideParts], net: null, settings, log, unavailable, changed: () => panel.refresh(),
    context: (feature) => ({ doc, win, actions: actions.for(feature.id), toast: panel.toast, pickPart: (options) => panel.pickPart(options) }),
  });
  const dialog = shadow.querySelector('dialog');
  const pick = () => [...shadow.querySelectorAll('main button')].find((item) => item.textContent === 'Pick a part to hide');
  const pickerButton = (key) => shadow.querySelector(`[data-key="picker:${key}"]`);
  const click = (node) => node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
  const parts = () => settings.get('hideParts.parts');
  const lastToast = () => shadow.querySelector('.toast:last-child');
  const undo = () => [...lastToast().querySelectorAll('button')].find((item) => item.textContent === 'Undo');
  const showAgain = () => [...shadow.querySelectorAll('[data-links-for="hideParts"] button')];

  panel.open('appearance');
  assert.equal(shadow.querySelector('[data-key="hideParts.parts"]'), null, 'the saved parts are no text box');
  assert.equal(shadow.querySelector('[data-links-for="hideParts"]').textContent, 'No parts hidden yet.');

  // Escape puts the panel back where it was.
  pick().click();
  await tick();
  assert.equal(dialog.open, false);
  assert.ok(shadow.querySelector('.picker'));
  assert.ok(shadow.activeElement === shadow.querySelector('.picker'), "the picker's bar keeps focus once the panel has closed");
  doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await tick();
  assert.equal(dialog.open, true);
  assert.equal(shadow.querySelector('.picker'), null);
  assert.ok(pick(), 'back on Appearance');
  assert.equal(parts(), '');

  // Opening the panel some other way, like the settings button, ends the picking.
  pick().click();
  await tick();
  panel.open('appearance');
  await tick();
  assert.equal(dialog.open, true);
  assert.equal(shadow.querySelector('.picker'), null);
  assert.equal(doc.querySelector('style[data-hushfacebook-web="part-preview"]'), null);
  assert.equal(click(doc.getElementById('requests-title')), true, 'and the page hears clicks again');

  // The heading is picked, Bigger takes its box, and Save keeps it hidden with Undo.
  pick().click();
  await tick();
  assert.equal(click(doc.getElementById('requests-title')), false, 'Facebook never hears the click');
  pickerButton('bigger').click();
  pickerButton('save').click();
  await tick();
  assert.equal(dialog.open, false, 'the page stays in view');
  assert.equal(parts(), 'complementary link /friends/requests/ up 1');
  assert.equal(hideParts.css(settings.get), partsCss('complementary link /friends/requests/ up 1'));
  assert.match(lastToast().textContent, /Part hidden/);
  undo().click();
  await tick();
  assert.equal(parts(), '');

  for (const id of ['requests-title', 'birthdays-title']) {
    panel.open('appearance');
    pick().click();
    await tick();
    click(doc.getElementById(id));
    pickerButton('save').click();
    await tick();
  }
  const saved = ['complementary at 1 1 1', 'complementary at 1 2 1'];
  assert.equal(parts(), saved.join('\n'));

  // Each part is listed in words, with a Show again named for it.
  panel.open('appearance');
  assert.deepEqual([...shadow.querySelectorAll('[data-links-for="hideParts"] .link-label')].map((item) => item.textContent), saved.map(describeRule));
  assert.deepEqual(showAgain().map((button) => labelledText(shadow, button)), saved.map((line) => `Show again ${describeRule(line)}`));
  showAgain()[0].focus();
  showAgain()[0].click();
  await tick();
  assert.equal(parts(), saved[1]);
  assert.equal(showAgain().length, 1);
  assert.ok(shadow.activeElement === showAgain()[0], 'focus goes to the part now in its place');
  assert.match(lastToast().textContent, /That part shows again/);
  undo().click();
  await tick();
  assert.equal(parts(), saved.join('\n'), 'Undo hides it again');

  // With the last part gone, focus steps back to the one before it, then to the switch.
  showAgain()[1].focus();
  showAgain()[1].click();
  await tick();
  assert.equal(parts(), saved[0]);
  assert.ok(shadow.activeElement === showAgain()[0], 'the part before it');
  showAgain()[0].click();
  await tick();
  assert.equal(parts(), '');
  assert.ok(shadow.activeElement === shadow.querySelector('main [data-key="hideParts"]'), "the feature's switch");
  assert.equal(shadow.querySelector('[data-links-for="hideParts"]').textContent, 'No parts hidden yet.');
});

test("a feature's status line shows on its card while it's on and changes without taking focus", async () => {
  const feature = { id: 'demo', section: 'feed', title: 'Demo', description: 'A demo switch.', default: true, options: [{ key: 'words', type: 'text', default: '', label: 'Words' }], setup() {} };
  const { shadow, panel, settings, diagnostics } = setup({ features: [feature] });
  let text = 'Counted 1 post';
  diagnostics.status('demo', () => text);
  panel.open('feed');
  const line = () => shadow.querySelector('[data-status-for="demo"]');
  assert.equal(line().textContent, 'Counted 1 post');
  assert.equal(line().hidden, false);
  const field = shadow.querySelector('[data-key="demo.words"]');
  field.focus();
  text = 'Counted 2 posts';
  diagnostics.changed();
  await tick();
  assert.equal(line().textContent, 'Counted 2 posts');
  assert.equal(shadow.activeElement, field, 'the list being typed in keeps its focus');
  text = null;
  diagnostics.changed();
  await tick();
  assert.equal(line().hidden, true, 'no line while the feature has nothing to say');
  text = 'Back';
  settings.set('demo', false);
  await tick();
  assert.equal(line(), null, 'no line while the switch is off');
});

test('the gear button hides when Settings in your account menu stands in for it, or when General says so', () => {
  const { shadow, settings } = setup({ features: [menuEntry] });
  const launcher = shadow.querySelector('.launcher');
  assert.equal(launcher.hidden, false, 'shown by default, the menu row is on with its hide option off');
  settings.set('menuEntry.hideButton', true);
  assert.equal(launcher.hidden, true);
  settings.set('menuEntry', false);
  assert.equal(launcher.hidden, false, 'back while the menu row is off');
  settings.set('menuEntry', true);
  settings.set('paused', true);
  assert.equal(launcher.hidden, false, 'back while the script is paused, since the menu row is gone then');
  settings.set('paused', false);
  settings.set('menuEntry.hideButton', false);
  settings.set('ui.launcher', false);
  assert.equal(launcher.hidden, true);
});

test('the gear button comes back when the menu row stops working', () => {
  const { shadow, settings, panel, unavailable } = setup({ features: [menuEntry] });
  const launcher = shadow.querySelector('.launcher');
  settings.set('menuEntry.hideButton', true);
  assert.equal(launcher.hidden, true);
  unavailable.set('menuEntry', 'failed');
  panel.refresh();
  assert.equal(launcher.hidden, false);
});

const describedText = (shadow, control) => (control.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
  .map((id) => [...shadow.querySelectorAll('[id]')].find((node) => node.id === id)?.textContent ?? `missing #${id}`);
// The name aria-labelledby gives a control, the way a screen reader puts it together.
const labelledText = (shadow, control) => (control.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean)
  .map((id) => [...shadow.querySelectorAll('[id]')].find((node) => node.id === id)?.textContent ?? `missing #${id}`).join(' ');

// What a row's help shows before More is clicked: its words without the hidden rest or the button.
const shownHelp = (desc) => [...desc.childNodes]
  .filter((node) => node.nodeType === 3 || (!node.hidden && !node.classList.contains('more')))
  .map((node) => node.textContent).join('').trim();

test('every settings row shows one sentence of 120 characters or less, and its control still reads all of it', () => {
  const { shadow, panel } = setup({ features: allFeatures, update: () => checkStatus() });
  const english = new Intl.Segmenter('en', { granularity: 'sentence' });
  let rows = 0;
  for (const page of [...PAGES.map((entry) => entry.id), 'general']) {
    panel.open(page);
    // A row's own control, not the switches among its options.
    const controls = [...shadow.querySelectorAll('main .card [role="switch"], main .card select[data-key="ui.language"]')]
      .filter((control) => control.dataset.key === 'ui.language' || !control.closest('.options'));
    for (const control of controls) {
      const card = control.closest('.card');
      const desc = card.querySelector('.desc');
      const shown = shownHelp(desc);
      const key = control.dataset.key;
      assert.ok(shown.length <= 120, `${key}: ${shown.length} characters before More`);
      assert.equal([...english.segment(shown)].length, 1, `${key} shows one sentence: ${shown}`);
      const whole = describedText(shadow, control)[0];
      const button = desc.querySelector('.more');
      if (button) {
        const rest = shadow.getElementById(button.getAttribute('aria-controls'));
        assert.equal(rest.hidden, true, `${key} keeps the rest behind More`);
        assert.equal(`${shown} ${rest.textContent.trim()}`, whole, `${key} reads every word of its help`);
      } else {
        assert.equal(shown, whole, `${key} reads its help`);
      }
      rows++;
    }
  }
  const backup = shadow.querySelector('[data-key="backup-restore"]');
  assert.ok(shownHelp(backup.querySelector('.desc')).length <= 120, 'Back up and restore too');
  assert.ok(rows > allFeatures.length, `every feature and General row was checked (${rows})`);
});

test('More shows the rest of a row in place and says so, Less puts it back, and a redraw keeps it', () => {
  const features = [
    { id: 'long', section: 'feed', title: 'Long', description: 'Hides the long posts. Zebra posts count as long too.', default: false },
    { id: 'short', section: 'feed', title: 'Short', description: 'Hides the short posts.', default: false },
  ];
  const { shadow, panel } = setup({ features });
  panel.open('feed');
  const control = (key) => shadow.querySelector(`main [data-key="${key}"]`);
  const more = () => shadow.querySelector('main [data-key="more:long"]');
  const rest = () => shadow.getElementById(more().getAttribute('aria-controls'));
  assert.equal(shownHelp(control('long').closest('.card').querySelector('.desc')), 'Hides the long posts.');
  assert.equal(more().getAttribute('aria-expanded'), 'false');
  assert.equal(more().textContent, 'More');
  assert.equal(labelledText(shadow, more()), 'More Long', "a list of buttons tells each row's apart");
  assert.equal(more().getAttribute('aria-label'), null, 'nothing overrides that name');
  assert.equal(more().getAttribute('type'), 'button', 'never a form submit');
  assert.equal(rest().hidden, true);
  assert.deepEqual(describedText(shadow, control('long')), ['Hides the long posts. Zebra posts count as long too.']);
  assert.equal(shadow.querySelector('main [data-key="more:short"]'), null, 'one sentence has nothing more to show');
  assert.deepEqual(describedText(shadow, control('short')), ['Hides the short posts.']);

  more().click();
  assert.equal(more().getAttribute('aria-expanded'), 'true');
  assert.equal(more().textContent, 'Less');
  assert.equal(labelledText(shadow, more()), 'Less Long');
  assert.equal(rest().hidden, false);
  assert.equal(rest().textContent.trim(), 'Zebra posts count as long too.');
  assert.deepEqual(describedText(shadow, control('long')), ['Hides the long posts. Zebra posts count as long too.'], 'the switch reads the same either way');
  panel.refresh();
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'still open after a redraw');
  assert.equal(rest().hidden, false);
  more().click();
  assert.equal(more().getAttribute('aria-expanded'), 'false');
  assert.equal(more().textContent, 'More');
  assert.equal(rest().hidden, true);
  panel.refresh();
  assert.equal(rest().hidden, true, 'and closed stays closed');
});

test('a search for words behind More finds the row with that part open, and its page keeps it open', () => {
  const features = [
    { id: 'long', section: 'feed', title: 'Long', description: 'Hides the long posts. Zebra posts count as long too.', default: false },
  ];
  const { win, shadow, panel } = setup({ features });
  panel.open('overview');
  const search = shadow.querySelector('[data-key="search"]');
  const find = (words) => {
    search.value = words;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  const more = () => shadow.querySelector('main [data-key="more:long"]');
  find('zebra');
  assert.equal(shadow.querySelectorAll('.result').length, 1, 'found by a word only the hidden part has');
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'and shown open');
  assert.equal(shadow.getElementById(more().getAttribute('aria-controls')).hidden, false);
  assert.equal(labelledText(shadow, more()), 'Less Long');
  more().click();
  panel.refresh();
  assert.equal(more().getAttribute('aria-expanded'), 'false', 'Less holds through a redraw while that search is up');
  assert.equal(shadow.getElementById(more().getAttribute('aria-controls')).hidden, true);
  find('Zebra ');
  assert.equal(more().getAttribute('aria-expanded'), 'false', 'a space or a capital is the same search');
  panel.close();
  shadow.querySelector('.launcher').click();
  assert.equal(search.value, 'Zebra ', 'the search is still up');
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'yet the panel opened again opens the row');
  more().click();
  panel.open('feed', 'zebra');
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'and so does an opening that brings the same words');
  more().click();
  find('');
  find('zebra');
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'the same words in a new search open it again');
  more().click();
  find('long posts');
  assert.equal(more().getAttribute('aria-expanded'), 'false', 'words the row already shows leave it closed');
  find('long zebra');
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'another search opens it again');
  shadow.querySelector('[data-key="show:long"]').click();
  assert.equal(shadow.querySelector('.result'), null, 'on its page now');
  assert.equal(more().getAttribute('aria-expanded'), 'true', 'still open there');
  assert.equal(shadow.getElementById(more().getAttribute('aria-controls')).hidden, false);
});

test('the long text layout stretches each part of a row in its own brackets, so the sentence shown reads as whole', () => {
  const features = [
    { id: 'long', section: 'feed', title: 'Long', description: 'Hides the long posts. Zebra posts count as long too.', default: false },
  ];
  const { shadow, panel, settings } = setup({ features });
  cleanups.push(() => setLanguage('en'));
  settings.set('ui.language', 'long-test');
  panel.open('feed');
  const more = shadow.querySelector('main [data-key="more:long"]');
  const shown = shownHelp(more.closest('.desc'));
  const rest = shadow.getElementById(more.getAttribute('aria-controls')).textContent.trim();
  for (const [part, words] of [[shown, 'Hides the long posts.'], [rest, 'Zebra posts count as long too.']]) {
    assert.match(part, /^\[.*\]$/, `closed by its own bracket: ${part}`);
    assert.ok(part.length >= words.length * 1.4, `stretched by itself: ${part}`);
  }
  assert.equal(shown.includes('Žéḃŕá'), false, 'the rest stays behind More');
  const name = labelledText(shadow, more);
  assert.ok(name.startsWith(more.textContent), `the name starts with the word on the button: ${name}`);
  assert.ok(name.includes(t('Long')), 'and names the row');
  panel.open('general');
  const language = shadow.querySelector('main [data-key="more:ui.language"]');
  assert.ok(labelledText(shadow, language).endsWith(`${t('Language')} (Language)`), 'the Language row is named the way its title shows');
});

test('each switch reads its help, why it is unavailable and the reload note, in sections and search', async () => {
  const features = [
    { id: 'quiet', section: 'feed', title: 'Quiet', description: 'Quiet help.', default: false },
    { id: 'needy', section: 'feed', title: 'Needy', description: 'Needy help.', default: false, reload: true },
    { id: 'popper', section: 'feed', title: 'Popper', description: 'Popper help.', default: false },
    { id: 'broken', section: 'feed', title: 'Broken', description: 'Broken help.', default: true },
  ];
  const unavailable = new Map([['needy', 'page'], ['popper', 'api'], ['broken', 'failed']]);
  const { win, shadow, panel, copied } = setup({ features, unavailable });
  panel.open('feed');
  const control = (key) => shadow.querySelector(`main [data-key="${key}"]`);
  assert.deepEqual(describedText(shadow, control('quiet')), ['Quiet help.']);
  const [needyHelp, needyNote, needyReload] = describedText(shadow, control('needy'));
  assert.equal(needyHelp, 'Needy help.');
  assert.match(needyNote, /has to run in Facebook's page, and your userscript manager runs the script outside it/);
  assert.equal(needyReload, 'Applies after Facebook reloads.');
  assert.match(describedText(shadow, control('popper'))[1], /^Your browser or userscript manager doesn't offer what this one needs\.$/);
  assert.match(describedText(shadow, control('broken'))[1], /couldn't start on this page, or stopped working.*You can still turn it off\.$/);
  for (const key of ['needy', 'popper']) {
    assert.equal(control(key).getAttribute('aria-disabled'), 'true', `${key} can't turn on`);
    assert.equal(control(key).disabled, false, `${key} stays focusable, so its note is read`);
  }
  assert.equal(control('broken').getAttribute('aria-disabled'), null, 'an unavailable switch that is on can turn off');
  assert.equal(shadow.querySelectorAll('[id]').length, new Set([...shadow.querySelectorAll('[id]')].map((node) => node.id)).size, 'ids are unique');

  const search = shadow.querySelector('[data-key="search"]');
  search.value = 'needy';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.deepEqual(describedText(shadow, shadow.querySelector('.result [data-key="needy"]')).slice(0, 2), [needyHelp, needyNote], 'a search result reads the same notes');
  search.value = 'settings button';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.match(describedText(shadow, shadow.querySelector('.result [data-key="ui.launcher"]'))[0], /^The gear in Facebook's top bar, next to Messenger and Notifications/);

  panel.open('general');
  assert.match(describedText(shadow, control('ui.hiddenNote'))[0], /^A short line that says why a post was hidden/);
  panel.open('diagnostics');
  assert.equal(row(shadow, "Features that didn't start"), 'Needy (needs page access), Popper (missing from this browser or manager), Broken (see the log)');
  shadow.querySelector('[data-key="copy-report"]').click();
  await tick();
  assert.ok(copied[0].split('\n').includes('Unavailable: needy (page), popper (api), broken (failed)'), copied[0]);
});

test('a switch that cannot turn on ignores clicks and keys but keeps focus', () => {
  const needy = { id: 'needy', section: 'feed', title: 'Needy', description: 'Needy help.', default: false };
  const { win, shadow, panel, settings } = setup({ features: [needy], unavailable: new Map([['needy', 'page']]) });
  panel.open('feed');
  const control = shadow.querySelector('main [data-key="needy"]');
  control.focus();
  control.click();
  control.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(control.checked, false);
  assert.equal(settings.get('needy'), false);
  assert.equal(shadow.activeElement?.dataset.key, 'needy');
});

test('switching off a feature that failed partway stops the part that started, without Reset or Pause', () => {
  // The first hook works and the second throws, the way a Facebook change breaks one of two.
  const flaky = {
    id: 'flaky', section: 'feed', title: 'Flaky', description: 'Two hooks.', default: true,
    setup({ doc, enabled, settings }) {
      const survivor = () => doc.body.classList.toggle('flaky-on', enabled());
      survivor();
      settings.subscribe(survivor);
      throw new Error('the second hook found nothing');
    },
  };
  let late = null;
  const later = { id: 'later', section: 'feed', title: 'Later', description: 'Stops later.', default: true, setup({ markUnavailable }) { late = markUnavailable; } };
  const needy = { id: 'needy', section: 'feed', title: 'Needy', description: 'Needs the page.', default: false, needsPage: true, setup() { throw new Error('must not run'); } };
  const features = [flaky, later, needy];
  const { win, shadow, panel, settings, unavailable, log } = setup({ features });
  startFeatures({ features, net: null, settings, log, unavailable, context: () => ({ doc: win.document }), changed: () => panel.refresh() });
  assert.deepEqual([...unavailable], [['flaky', 'failed'], ['needy', 'page']]);
  assert.ok(log.entries().some((entry) => entry.message === "Flaky couldn't start"));
  const body = win.document.body.classList;
  assert.equal(body.contains('flaky-on'), true, 'the first hook survived the failed setup');

  panel.open('feed');
  const flakySwitch = () => shadow.querySelector('main [data-key="flaky"]');
  assert.equal(flakySwitch().checked, true);
  flakySwitch().click();
  assert.equal(settings.get('flaky'), false);
  assert.equal(body.contains('flaky-on'), false, 'switching it off stopped the surviving hook');
  assert.notEqual(settings.get('paused'), true, 'without pausing everything');
  assert.equal(settings.get('later'), true, 'and without resetting anything else');
  assert.equal(flakySwitch().getAttribute('aria-disabled'), 'true', "off now, it can't come back on");
  flakySwitch().click();
  assert.equal(settings.get('flaky'), false);
  assert.equal(body.contains('flaky-on'), false);

  late();
  assert.equal(unavailable.get('later'), 'failed');
  assert.match(describedText(shadow, shadow.querySelector('main [data-key="later"]'))[1], /stopped working.*You can still turn it off/, 'a feature that stops later redraws the open panel');
});

test('the search count is spoken once it settles, from one live region, without moving focus', async () => {
  const features = [
    { id: 'quiet', section: 'feed', title: 'Wobble the feed', description: 'Shakes it.', default: false },
    { id: 'speedy', section: 'playback', title: 'Keep your video speed', description: 'The speed you pick stays.', default: false },
  ];
  const { win, shadow, panel, settings } = setup({ features });
  panel.open('feed');
  mock.timers.enable({ apis: ['setTimeout'] });
  cleanups.push(() => mock.timers.reset());
  const status = shadow.querySelector('[data-key="search-status"]');
  assert.ok(status.closest('dialog'), 'it sits inside the modal, where a screen reader can reach it');
  const writes = [];
  new win.MutationObserver((records) => writes.push(...records)).observe(status, { childList: true, characterData: true, subtree: true });
  const search = shadow.querySelector('[data-key="search"]');
  search.focus();
  const type = (text) => {
    search.value = text;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  type('w');
  mock.timers.tick(300);
  type('wo');
  mock.timers.tick(300);
  type('wob');
  mock.timers.tick(599);
  assert.equal(status.textContent, '', 'nothing while typing goes on');
  assert.match(shadow.querySelector('.search-count').textContent, /^1 setting matches\.$/, 'the visible count keeps up');
  assert.deepEqual([...shadow.querySelectorAll('[role="status"]')].map((node) => node.dataset.key), ['save-alert', 'search-status'], 'nothing inside the redrawn page is a live region');
  mock.timers.tick(1);
  assert.equal(status.textContent, '1 setting matches.');
  settings.set('quiet', true);
  type('wobble');
  mock.timers.tick(5000);
  await tick();
  assert.equal(writes.length, 1, 'a redraw or a longer word with the same count says nothing new');
  type('zebra');
  mock.timers.tick(600);
  assert.equal(status.textContent, 'No setting matches.');
  assert.equal(shadow.activeElement, search, 'focus stays in the search box');
  panel.close();
  await tick();
  assert.equal(status.textContent, '', 'closing settings takes the words away');
  panel.open();
  mock.timers.tick(600);
  assert.equal(status.textContent, 'No setting matches.', 'and opening them again on the same search says it again');
  type('');
  assert.equal(status.textContent, '', 'leaving the search clears it at once');
  mock.timers.tick(5000);
  assert.equal(status.textContent, '');
});

test("no page rule can hide the panel, and a long text box stops at its setting's limit", () => {
  const box = { id: 'demo', section: 'feed', title: 'Demo', description: 'A demo box.', default: true, options: [{ key: 'css', type: 'text', label: 'CSS', default: '', maxLength: 50000, code: true }], setup() {} };
  const { win, shadow, panel } = setup({ features: [box] });
  const host = win.document.querySelector('[data-hushfacebook-web="ui"]');
  assert.equal(host.getAttribute('style'), 'all: initial !important');
  panel.open('feed');
  assert.equal(shadow.querySelector('textarea[data-key="demo.css"]').maxLength, 50000);
});

test('closing settings returns focus to the control that opened them', async () => {
  const { win, shadow, panel } = setup();
  const opener = win.document.createElement('button');
  opener.textContent = 'Account settings';
  win.document.body.append(opener);
  opener.focus();
  panel.open('general');
  assert.equal(shadow.querySelector('dialog').open, true);
  assert.equal(shadow.activeElement.getAttribute('aria-label'), 'Close settings');
  panel.close();
  await tick();
  assert.equal(shadow.querySelector('dialog').open, false);
  assert.equal(win.document.activeElement, opener);
});

test('reset and Undo preserve settings and a reachable focus target', async () => {
  const { shadow, panel, settings } = setup();
  settings.set('ui.hiddenNote', true);
  panel.open('general');
  const reset = () => shadow.querySelector('[data-key="reset"]');
  reset().focus();
  reset().click();
  assert.equal(settings.get('ui.hiddenNote'), false);
  assert.equal(shadow.activeElement, reset());
  const undo = [...shadow.querySelectorAll('.toast button')].find((button) => button.textContent === 'Undo');
  assert.equal(undo.closest('dialog').open, true, 'the toast action stays in the modal');
  undo.focus();
  undo.click();
  await tick();
  assert.equal(settings.get('ui.hiddenNote'), true);
  assert.equal(shadow.activeElement, reset());
});

test('Reset stays busy until extension settings load and Undo receives the saved snapshot', async () => {
  const data = new Map([['settings', { 'ui.hiddenNote': true }]]);
  const ready = [];
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    getAtLoad: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    whenReady: (run) => ready.push(run),
    onChange() {},
    mutate(key, mutation) {
      const value = applyObjectMutation(data.get(key), mutation);
      data.set(key, structuredClone(value));
      return Promise.resolve(structuredClone(value));
    },
    set: (key, value) => data.set(key, structuredClone(value)),
  };
  const { shadow, panel, settings } = setup({ storage });
  panel.open('general');
  shadow.querySelector('[data-key="reset"]').click();
  assert.equal(shadow.querySelector('[data-key="reset"]').textContent, 'Resetting...');
  assert.deepEqual(data.get('settings'), { 'ui.hiddenNote': true });

  for (const run of [...ready]) run();
  await tick();
  assert.deepEqual(data.get('settings'), {});
  const undo = [...shadow.querySelectorAll('.toast button')].find((button) => button.textContent === 'Undo');
  assert.ok(undo);
  undo.click();
  await tick();
  assert.equal(settings.get('ui.hiddenNote'), true);
  assert.deepEqual(data.get('settings'), { 'ui.hiddenNote': true });
});

test('an unavailable section request keeps the existing settings page usable', () => {
  const { shadow, panel } = setup();
  panel.open('missing');
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'Overview');
  assert.equal(shadow.querySelector('dialog').open, true);
});

test('a synchronous manager save failure rolls the switch back and reports it', async () => {
  const storage = createMemoryStorage();
  const { win, shadow, panel, settings } = setup({ storage });
  const save = storage.set;
  storage.set = () => { throw new Error('Disk full'); };
  panel.open('general');
  const input = shadow.querySelector('[data-key="ui.loadWarning"]');
  input.checked = false;
  input.dispatchEvent(new win.Event('change'));
  assert.equal(settings.get('ui.loadWarning'), true);
  assert.equal(shadow.querySelector('[data-key="ui.loadWarning"]').checked, true);
  assert.equal(shadow.querySelector('[data-key="save-recovery"]'), null);
  assert.equal(shadow.querySelector('[data-key="save-state"]').textContent, 'Changes apply as you go.');
  assert.match(shadow.querySelector('.toast.error').textContent, /save|storage/i);
  storage.set = save;
});

test('a synchronous Undo failure is reported without changing the reset settings', async () => {
  const storage = createMemoryStorage();
  const { shadow, panel, settings } = setup({ storage });
  settings.set('ui.hiddenNote', true);
  panel.open('general');
  shadow.querySelector('[data-key="reset"]').click();
  storage.set = () => { throw new Error('Disk full'); };
  [...shadow.querySelectorAll('.toast button')].find((button) => button.textContent === 'Undo').click();
  await tick();
  assert.equal(settings.get('ui.hiddenNote'), false);
  assert.match(shadow.querySelector('.toast.error').textContent, /undo|save|storage/i);
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'), 'General keeps the Undo for another try');
});

// An extension-like store: saves land a moment later, the next few can be made to fail, and a
// change from another tab arrives through onChange.
function laterStorage(initial) {
  const data = new Map([['settings', structuredClone(initial)]]);
  const heard = new Map();
  const control = { failures: 0 };
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    getAtLoad: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    whenReady: (run) => run(),
    onChange: (key, listener) => heard.set(key, listener),
    mutate(key, mutation) {
      if (control.failures > 0) {
        control.failures--;
        return Promise.reject(new Error('Storage is full'));
      }
      const value = applyObjectMutation(data.get(key), mutation);
      data.set(key, structuredClone(value));
      return Promise.resolve(structuredClone(value));
    },
    set: (key, value) => data.set(key, structuredClone(value)),
  };
  control.remote = (value) => {
    data.set('settings', structuredClone(value));
    heard.get('settings')?.(structuredClone(value), { source: 'remote' });
  };
  return { storage, data, control };
}

const button = (shadow, text) => [...shadow.querySelectorAll('button')].find((candidate) => candidate.textContent === text);

async function restoreFile({ win, shadow }, text) {
  const input = shadow.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { configurable: true, value: [{ size: text.length, text: async () => text }] });
  input.dispatchEvent(new win.Event('change'));
  await tick();
}

test('every Quick setup keeps a persistent Undo with its earlier choices and focus', async () => {
  for (const id of ['quiet', 'privacy', 'defaults']) {
    const { shadow, panel, settings } = setup({ features: allFeatures });
    settings.setMany({ hideSponsoredPosts: false, noWatchHistory: false, 'ui.hiddenNote': true, accentColor: true, 'accentColor.custom': '#123456' });
    const before = settings.snapshot();
    panel.open('overview');
    shadow.querySelector(`[data-key="quick:${id}"]`).focus();
    shadow.querySelector(`[data-key="quick:${id}"]`).click();
    await tick();
    assert.notDeepEqual(settings.snapshot(), before, id);
    const undo = shadow.querySelector('[data-key="reset:undo"]');
    assert.ok(undo, `${id} offers Undo on Overview, where it was applied`);
    for (const toast of shadow.querySelectorAll('.toast')) toast.remove();
    assert.ok(undo.isConnected, 'the card survives its notice');
    undo.focus();
    undo.click();
    await tick();
    assert.deepEqual(settings.snapshot(), before, `${id} restores all earlier choices`);
    assert.ok(!shadow.querySelector('[data-key="reset-undo"]'));
    assert.equal(shadow.activeElement?.dataset.key, `quick:${id}`);
  }
});

test('a Quick setup keeps keyboard focus on its own button while it applies and after', async () => {
  for (const id of ['quiet', 'defaults']) {
    const { shadow, panel, settings } = setup({ features: allFeatures });
    settings.setMany({ hideSponsoredPosts: false, accentColor: true });
    panel.open('overview');
    shadow.querySelector(`[data-key="quick:${id}"]`).focus();
    shadow.querySelector(`[data-key="quick:${id}"]`).click();
    assert.equal(shadow.activeElement?.dataset.key, `quick:${id}`, `${id} while it applies`);
    await tick();
    assert.equal(shadow.activeElement?.dataset.key, `quick:${id}`, `${id} once it's done`);
  }
});

test('Reset to defaults offers the same Undo from Overview as from General', async () => {
  for (const page of ['overview', 'general']) {
    const { shadow, panel, settings } = setup({ features: allFeatures });
    settings.setMany({ hideSponsoredPosts: false });
    panel.open(page);
    shadow.querySelector(page === 'overview' ? '[data-key="quick:defaults"]' : '[data-key="reset"]').click();
    await tick();
    const card = shadow.querySelector('[data-key="reset:undo"]').closest('.card');
    assert.equal(card.querySelector('.title').textContent, 'Settings were reset', page);
    assert.equal(shadow.querySelector('[data-key="reset:undo"]').textContent, 'Undo reset', page);
  }
});

test('a full restore keeps Undo after omitted choices return to defaults and rejects bad imports unchanged', async () => {
  const context = setup();
  const { shadow, panel, settings } = context;
  settings.setMany({ 'ui.hiddenNote': true, 'ui.launcher': false });
  const before = settings.snapshot();
  panel.open('general');
  const backup = JSON.stringify({ app: 'HushFacebook Web', schema: 1, settings: { 'ui.hiddenNote': false } });
  await restoreFile(context, backup);
  assert.deepEqual(settings.snapshot(), {}, 'a complete backup resets omitted choices');
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'), 'the earlier complete record is recoverable');
  await restoreFile(context, JSON.stringify({ app: 'HushFacebook Web', schema: 1, settings: { 'ui.launcher': 'wrong' } }));
  assert.deepEqual(settings.snapshot(), {});
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'), 'a rejected backup keeps the earlier Undo');
  shadow.querySelector('[data-key="reset:undo"]').click();
  await tick();
  assert.deepEqual(settings.snapshot(), before);
  assert.equal(shadow.activeElement?.dataset.key, 'restore');
});

test('a full restore waits for saved preferences before taking its Undo snapshot', async () => {
  const data = new Map([['settings', { 'ui.hiddenNote': true, 'ui.launcher': false }]]);
  const ready = [];
  let loaded = false;
  const storage = {
    kind: 'extension',
    get: (key, fallback) => data.has(key) ? structuredClone(data.get(key)) : fallback,
    getAtLoad: (key, fallback) => data.has(key) ? structuredClone(data.get(key)) : fallback,
    whenReady: (run) => loaded ? run() : ready.push(run),
    onChange() {},
    mutate(key, mutation) {
      const next = applyObjectMutation(data.get(key), mutation);
      data.set(key, structuredClone(next));
      return Promise.resolve(structuredClone(next));
    },
    set: (key, value) => data.set(key, structuredClone(value)),
  };
  const context = setup({ storage });
  context.panel.open('general');
  await restoreFile(context, JSON.stringify({ app: 'HushFacebook Web', schema: 1, settings: {} }));
  assert.deepEqual(data.get('settings'), { 'ui.hiddenNote': true, 'ui.launcher': false });
  assert.equal(context.shadow.querySelector('[data-key="restore"]').getAttribute('aria-busy'), 'true');
  assert.equal(context.shadow.querySelector('[data-key="ui.hiddenNote"]').disabled, true);
  loaded = true;
  for (const run of ready.splice(0)) run();
  await tick();
  assert.deepEqual(data.get('settings'), {});
  context.shadow.querySelector('[data-key="reset:undo"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), { 'ui.hiddenNote': true, 'ui.launcher': false });
});

test('a failed bulk Undo survives failed Retry and ends only when Retry saves the earlier choices', async () => {
  const { storage, data, control } = laterStorage({ noWatchHistory: false, 'ui.hiddenNote': true });
  const context = setup({ storage, features: allFeatures });
  const { shadow, panel, settings } = context;
  panel.open('overview');
  const before = settings.snapshot();
  shadow.querySelector('[data-key="quick:privacy"]').click();
  await tick();
  const after = settings.snapshot();
  assert.notDeepEqual(after, before);
  control.failures = 1;
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'));
  shadow.querySelector('[data-key="reset:undo"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), after);
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'));
  control.failures = 1;
  shadow.querySelector('[data-key="settings:retry"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), after);
  assert.ok(shadow.querySelector('[data-key="reset:undo"]'));
  shadow.querySelector('[data-key="settings:retry"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), before);
  assert.ok(!shadow.querySelector('[data-key="reset-undo"]'));
});

test('unrelated local or remote choices and an account switch invalidate a Quick setup Undo', async () => {
  for (const change of ['local', 'remote', 'account']) {
    const { storage, control } = laterStorage({ noWatchHistory: false });
    let sameAccount = true;
    const { shadow, panel, settings } = setup({ storage, features: allFeatures, environment: { accountMatches: () => sameAccount } });
    panel.open('overview');
    shadow.querySelector('[data-key="quick:privacy"]').click();
    await tick();
    assert.ok(shadow.querySelector('[data-key="reset:undo"]'), change);
    if (change === 'local') await settings.set('ui.hiddenNote', true);
    else if (change === 'remote') control.remote({ ...settings.snapshot(), 'ui.hiddenNote': true });
    else { sameAccount = false; panel.refresh(); }
    await tick();
    assert.ok(!shadow.querySelector('[data-key="reset-undo"]'), change);
  }
});

test('a second failed restore gets its own error notice inside the generic log throttle', async () => {
  const context = setup();
  context.panel.open('general');
  await restoreFile(context, '{broken');
  assert.ok(context.shadow.querySelector('.toast.error'));
  context.shadow.querySelector('.toast.error').remove();
  await restoreFile(context, '{still broken');
  assert.ok(context.shadow.querySelector('.toast.error'), 'the explicit retry always explains its failure');
  assert.equal(context.log.entries().filter((entry) => entry.level === 'error').length, 2);
});

test('a failed feature action gets its own error notice after another error', async () => {
  const actions = createActions();
  actions.for('demo').add('Run check', async () => { throw new Error('Offline'); });
  const { shadow, panel, log } = setup({ actions, features: [{ id: 'demo', section: 'feed', title: 'Demo', default: true }] });
  panel.open('feed');
  log.error('An earlier error');
  shadow.querySelector('.toast.error').remove();
  shadow.querySelector('[data-key="action:demo:0"]').click();
  await tick();
  assert.match(shadow.querySelector('.toast.error')?.textContent ?? '', /Run check failed/);
});

test("a failed button beside a card's link gets an error notice that names it, and the log keeps the English", async () => {
  const actions = createActions();
  actions.for('demo').links(() => [{ label: 'A hidden part', action: { label: 'Show again', run: async () => { throw new Error('Gone'); } } }], 'Nothing hidden');
  const { shadow, panel, log } = setup({ actions, features: [{ id: 'demo', section: 'feed', title: 'Demo', default: true }] });
  panel.open('feed');
  shadow.querySelector('[data-key="link:demo:0"]').click();
  await tick();
  assert.equal(shadow.querySelector('.toast.error span')?.textContent, 'Show again failed. Try again. Details are in Diagnostics.');
  assert.equal(log.entries().filter((entry) => entry.level === 'error').at(-1)?.message, 'A settings action failed. Try again');
});

test('an error notice ends each sentence with one period', () => {
  for (const [message, shown] of [['An earlier error', 'An earlier error. Details are in Diagnostics.'], ['Your settings may not be saving.', 'Your settings may not be saving. Details are in Diagnostics.']]) {
    const { shadow, log } = setup();
    log.error(message);
    assert.equal(shadow.querySelector('.toast.error span')?.textContent, shown);
  }
});

test('an error notice reads in the chosen language, and one built as it was logged says something went wrong', async (t) => {
  t.after(() => setLanguage('en'));
  for (const [message, shown] of [
    ["Couldn't save the parts you hid", 'Не удалось сохранить скрытые вами части. Подробности в Диагностике.'],
    ['Network rule "hideAds" failed, so Facebook got its original data', 'Что-то пошло не так. Подробности в Диагностике.'],
  ]) {
    const { shadow, log, settings } = setup();
    await settings.set('ui.language', 'ru');
    log.error(message);
    assert.equal(shadow.querySelector('.toast.error span')?.textContent, shown);
  }
});

test("an error logged as a phrase with vars reads in the chosen language and names the rule or feature, while the log keeps the English", async (t) => {
  t.after(() => setLanguage('en'));
  for (const [phrase, vars, english, shown] of [
    ['Network rule "{rule}" failed, so Facebook got its original data', { rule: 'hideAds' }, 'Network rule "hideAds" failed, so Facebook got its original data', 'Сетевое правило «hideAds» дало сбой, поэтому Facebook получил исходные данные. Подробности в Диагностике.'],
    ["{feature} couldn't start", { feature: 'Hide sponsored posts' }, "Hide sponsored posts couldn't start", 'Не удалось запустить функцию «Скрывать рекламные публикации». Подробности в Диагностике.'],
    // A phrase the catalog lacks says something went wrong, even when its vars translate.
    ['{feature} broke in a way no catalog has', { feature: 'Hide sponsored posts' }, 'Hide sponsored posts broke in a way no catalog has', 'Что-то пошло не так. Подробности в Диагностике.'],
  ]) {
    const { shadow, log, settings } = setup();
    await settings.set('ui.language', 'ru');
    const entry = log.error(phrase, new Error('boom'), vars);
    assert.equal(entry.message, english);
    assert.deepEqual([entry.phrase, entry.vars], [phrase, vars]);
    assert.equal(shadow.querySelector('.toast.error span')?.textContent, shown);
  }
});

test("a backup this version can't use is refused in the chosen language, while the log keeps the English", async (t) => {
  t.after(() => setLanguage('en'));
  const context = setup();
  await context.settings.set('ui.language', 'ru');
  context.panel.open('general');
  await restoreFile(context, JSON.stringify({ app: 'HushFacebook Web', schema: 1, version: '0.0.1', settings: { paused: 'yes' } }));
  assert.match(context.shadow.querySelector('.toast.error span')?.textContent ?? '', /^В этой резервной копии есть значение, которое эта версия не может использовать: Приостановить HushFacebook Web, поэтому ничего не изменилось\. /);
  const logged = context.log.entries().filter((entry) => entry.level === 'error').at(-1);
  assert.equal(logged?.message, 'A settings action failed. Try again');
  assert.match(logged?.detail ?? '', /^TypeError: That backup has a value this version can't use for Pause HushFacebook Web, so nothing changed\n/);
});

test('backup includes rejected validated choices and leaves invalid field text behind', async () => {
  const { storage, control } = laterStorage({});
  const features = [{ id: 'demo', section: 'feed', title: 'Demo', default: true, options: [{ key: 'days', type: 'number', label: 'Days', default: 7, min: 1, max: 30 }] }];
  const { win, shadow, panel, settings } = setup({ storage, features });
  control.failures = 1;
  await assert.rejects(Promise.resolve(settings.set('ui.hiddenNote', true)), /Storage is full/);
  panel.open('feed');
  const field = shadow.querySelector('[data-key="demo.days"]');
  field.value = '99';
  field.dispatchEvent(new win.Event('change'));
  panel.open('general');
  const files = [];
  const created = mock.method(URL, 'createObjectURL', (blob) => { files.push(blob); return 'blob:fixture'; });
  cleanups.push(() => created.mock.restore());
  shadow.querySelector('[data-key="backup"]').click();
  const backup = JSON.parse(await files[0].text());
  assert.equal(backup.settings['ui.hiddenNote'], true);
  assert.equal(backup.settings['demo.days'], undefined);
  assert.match(shadow.querySelector('.toast:last-child span').textContent, /waiting to save/);
});

test('a failed settings-backup handoff revokes its object URL and shows the action failure', (t) => {
  const { shadow, panel } = setup();
  panel.open('general');
  const revoked = [];
  t.mock.method(URL, 'createObjectURL', () => 'blob:failed-backup');
  t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url));
  const doc = globalThis.document;
  const create = doc.createElement.bind(doc);
  t.mock.method(doc, 'createElement', (tag, ...rest) => {
    const element = create(tag, ...rest);
    if (tag === 'a') element.click = () => { throw new Error('handoff failed'); };
    return element;
  });
  shadow.querySelector('[data-key="backup"]').click();
  assert.deepEqual(revoked, ['blob:failed-backup']);
  assert.match(shadow.querySelector('.toast.error').textContent, /Couldn't back up settings/);
});

test('General explains tab-local activity without offering shared activity in private or unknown contexts', () => {
  for (const context of ['private', 'unknown', 'loading', 'managed']) {
    const { shadow, panel } = setup({ environment: { activity: { context: () => context, check: () => true, legacy: () => null } } });
    panel.open('general');
    const note = shadow.querySelector('[data-key="activity-context"]');
    assert.ok(note, context);
    assert.ok(!shadow.querySelector('[data-key="legacy-activity"]'));
    assert.match(note.textContent, context === 'private' ? /private tab.*Saved settings still apply.*may forget changes you make here once the private window closes/ : context === 'unknown' ? /doesn't say whether this is a private window.*Saved settings still apply/ : context === 'managed' ? /In a private window.*can't tell what kind of window/ : /Checking where this tab keeps activity/);
    // Only a private window can lose changes made here, so only that note sits with the rows that need attention.
    assert.equal(note.closest('[data-group]')?.dataset.group, context === 'private' ? 'general-attention' : 'general-about', context);
  }
});

test('legacy activity success waits for acknowledgement and a failed Undo stays available', async () => {
  let finishAdd;
  let finishDelete;
  let undoFailures = 1;
  const activity = {
    perAccount: true, context: () => 'normal', check: () => true, legacy: () => ({ seen: 1, spots: 0 }),
    addLegacy: () => new Promise((resolve) => { finishAdd = resolve; }),
    clearLegacy: () => new Promise((resolve) => { finishDelete = resolve; }),
  };
  const { shadow, panel } = setup({ environment: { activity } });
  panel.open('general');
  shadow.querySelector('[data-key="legacy:add"]').click();
  assert.ok(!shadow.querySelector('.toast'), 'no premature success');
  finishAdd();
  await tick();
  assert.match(shadow.querySelector('.toast span').textContent, /Added to the account/);
  shadow.querySelector('.toast').remove();
  shadow.querySelector('[data-key="legacy:delete"]').click();
  assert.ok(!shadow.querySelector('.toast'));
  finishDelete(async () => { if (undoFailures-- > 0) throw new Error('Still offline'); });
  await tick();
  const notice = shadow.querySelector('.toast');
  notice.querySelector('button').click();
  await tick();
  assert.ok(notice.isConnected, 'failed Undo retains its button');
  assert.match(shadow.querySelector('.toast.error').textContent, /Try Undo again/);
  notice.querySelector('button').click();
  await tick();
  assert.equal(notice.isConnected, false, 'accepted Undo ends the notice');
  assert.ok(!shadow.querySelector('.toast.error'), 'successful recovery removes its earlier failure notice');
});

test('a conflicting legacy import explains explicit retry and clears its own error after recovery', async () => {
  let failures = 1;
  const activity = {
    perAccount: true, context: () => 'normal', check: () => true, legacy: () => ({ seen: 0, spots: 0, speed: true }),
    async addLegacy() {
      if (failures-- > 0) throw Object.assign(new Error('Conflicting saved values'), { code: 'ACTIVITY_REGISTER_CONFLICT' });
      return 1;
    },
  };
  const { shadow, panel } = setup({ environment: { activity } });
  panel.open('general');
  shadow.querySelector('[data-key="legacy:add"]').click();
  await tick();
  assert.match(shadow.querySelector('.toast.error').textContent, /Two tabs saved different activity.*Try the action again to use this copy/);
  shadow.querySelector('[data-key="legacy:add"]').click();
  await tick();
  assert.match(shadow.querySelector('.toast:last-child span').textContent, /Added to the account/);
  assert.ok(!shadow.querySelector('.toast.error'), 'only this action\'s old failure is dismissed');
});

test('Undo outlives the notice in General and still works from the keyboard much later', async () => {
  const { shadow, panel, settings } = setup();
  settings.set('ui.hiddenNote', true);
  panel.open('general');
  mock.timers.enable({ apis: ['setTimeout'] });
  cleanups.push(() => mock.timers.reset());
  shadow.querySelector('[data-key="reset"]').click();
  assert.match(shadow.querySelector('.toast').textContent, /Undo stays in General until you change a setting or leave this page/);
  mock.timers.tick(60000);
  assert.equal(shadow.querySelector('.toast'), null, 'an untouched notice still times out');
  const card = shadow.querySelector('[data-key="reset-undo"]');
  assert.match(card.textContent, /until you dismiss it or change a setting, and it's gone once you leave or reload this page/);
  assert.equal(card.closest('dialog').open, true);
  const undo = shadow.querySelector('[data-key="reset:undo"]');
  undo.focus();
  undo.click();
  await tick();
  assert.equal(settings.get('ui.hiddenNote'), true);
  assert.equal(shadow.querySelector('[data-key="reset-undo"]'), null, 'a finished Undo leaves General');
  assert.equal(shadow.activeElement, shadow.querySelector('[data-key="reset"]'));
  assert.ok([...shadow.querySelectorAll('.toast span')].some((span) => span.textContent === 'Your settings from before the reset are back.'));
});

test('a notice under the pointer or holding focus stays until both leave', async () => {
  const { win, shadow, panel, settings } = setup();
  settings.set('ui.hiddenNote', true);
  panel.open('general');
  mock.timers.enable({ apis: ['setTimeout'] });
  cleanups.push(() => mock.timers.reset());
  shadow.querySelector('[data-key="reset"]').click();
  const notice = shadow.querySelector('.toast');
  notice.dispatchEvent(new win.Event('pointerenter'));
  mock.timers.tick(60000);
  assert.ok(notice.isConnected, 'hovered');
  notice.querySelector('button').focus();
  notice.dispatchEvent(new win.Event('pointerleave'));
  mock.timers.tick(60000);
  assert.ok(notice.isConnected, 'focused');
  shadow.querySelector('[data-key="reset"]').focus();
  mock.timers.tick(6999);
  assert.ok(notice.isConnected, 'gets its full time again');
  mock.timers.tick(1);
  assert.equal(notice.isConnected, false);
  assert.equal(settings.get('ui.hiddenNote'), false);
});

test('a notice for something still running stays until it is dismissed, and its action ends it too', () => {
  const { shadow, panel } = setup();
  mock.timers.enable({ apis: ['setTimeout'] });
  cleanups.push(() => mock.timers.reset());
  const ran = [];
  const running = panel.toast('Saving Pat photo.jpg', { action: { label: 'Cancel', run: () => ran.push('cancel') }, duration: Infinity });
  const notice = shadow.querySelector('.toast:last-child');
  mock.timers.tick(3600000);
  assert.ok(notice.isConnected, 'no timeout for an open-ended notice');
  running.dismiss();
  assert.equal(notice.isConnected, false);
  running.dismiss();

  panel.toast('Saving Pat video.mp4', { action: { label: 'Cancel', run: () => ran.push('cancel') }, duration: Infinity });
  const second = shadow.querySelector('.toast:last-child');
  second.querySelector('button').click();
  assert.equal(second.isConnected, false);
  assert.deepEqual(ran, ['cancel']);

  const timed = panel.toast('Saved Pat photo.jpg');
  const third = shadow.querySelector('.toast:last-child');
  mock.timers.tick(4000);
  assert.equal(third.isConnected, false, 'an ordinary notice still times out');
  timed.dismiss();
});

test('notices go into live regions that were there first, and an error is never a region inside one', async () => {
  const { shadow, panel } = setup();
  const settled = () => new Promise((resolve) => setTimeout(resolve, REGION_SETTLE_MS + 50));
  const regions = (stack) => [...shadow.querySelectorAll(`${stack} > .toast-live`)].map((region) => region.getAttribute('aria-live'));
  const where = (text) => {
    const notice = [...shadow.querySelectorAll('.toast')].find((el) => el.textContent === text);
    return `${notice.closest('.toasts').classList.contains('corner') ? 'corner' : 'middle'} ${notice.parentElement.getAttribute('aria-live') ?? 'waiting'}`;
  };
  // Before any notice, so the first one is heard.
  assert.deepEqual(regions('.toasts:not(.corner)'), ['polite', 'assertive']);
  assert.deepEqual(regions('.toasts.corner'), ['polite', 'assertive']);
  assert.ok(!shadow.querySelector('.toasts').hasAttribute('aria-live'), 'the stack itself is no region');
  assert.ok(![...shadow.querySelectorAll('.toast-wait')].some((box) => box.hasAttribute('aria-live') || box.hasAttribute('role')), 'the waiting box is silent');

  // Right after the panel goes in, a notice shows at once and goes into its region a moment later.
  panel.toast("Couldn't start Hide Reels", { tone: 'error', duration: Infinity });
  panel.toast('Kept for this tab', { small: true, duration: Infinity });
  assert.equal(where("Couldn't start Hide Reels"), 'middle waiting', 'shown before its region is heard');
  assert.equal(where('Kept for this tab'), 'corner waiting');
  await settled();
  assert.equal(where("Couldn't start Hide Reels"), 'middle assertive');
  assert.equal(where('Kept for this tab'), 'corner polite');

  // Once settled, a notice goes straight in.
  panel.toast('Saved Pat photo.jpg', { duration: Infinity });
  panel.toast("Couldn't save your change. Try again", { tone: 'error', duration: Infinity });
  panel.toast('Post hidden', { small: true, duration: Infinity });
  panel.toast("Couldn't hide that post", { small: true, tone: 'error', duration: Infinity });
  assert.equal(where('Saved Pat photo.jpg'), 'middle polite');
  assert.equal(where("Couldn't save your change. Try again"), 'middle assertive');
  assert.equal(where('Post hidden'), 'corner polite');
  assert.equal(where("Couldn't hide that post"), 'corner assertive');
  for (const notice of shadow.querySelectorAll('.toast')) {
    assert.ok(!notice.hasAttribute('role'), notice.textContent);
    assert.ok(!notice.parentElement.parentElement.closest('[aria-live], [role="alert"], [role="status"], [role="log"]'), `${notice.textContent} is in one region only`);
  }

  // Opening settings carries both stacks, regions and all, into the dialog, where they settle again.
  panel.open('general');
  assert.deepEqual(regions('dialog .toasts:not(.corner)'), ['polite', 'assertive']);
  assert.equal(where("Couldn't save your change. Try again"), 'middle assertive');
  panel.toast('Settings saved', { duration: Infinity });
  assert.equal(where('Settings saved'), 'middle waiting');
  await settled();
  assert.equal(where('Settings saved'), 'middle polite');
  // Opened again while open, nothing moves, so a notice is heard straight away.
  panel.open('general');
  panel.toast('Copied', { duration: Infinity });
  assert.equal(where('Copied'), 'middle polite');
  panel.close();
  assert.ok(!shadow.querySelector('dialog .toast-live'));
  assert.deepEqual(regions('.toasts.corner'), ['polite', 'assertive']);
  // A notice dismissed while it waits isn't put back.
  const gone = panel.toast('Undone', { duration: Infinity });
  gone.dismiss();
  await settled();
  assert.ok(![...shadow.querySelectorAll('.toast')].some((el) => el.textContent === 'Undone'));
});

test('a small notice sits in the bottom-left corner and goes at its own time', () => {
  const { shadow, panel } = setup();
  mock.timers.enable({ apis: ['setTimeout'] });
  cleanups.push(() => mock.timers.reset());
  const ran = [];
  panel.toast('Post hidden', { small: true, duration: 2500, action: { label: 'Undo', run: () => ran.push('undo') } });
  const notice = shadow.querySelector('.toasts.corner .toast.small');
  assert.equal(notice.textContent, 'Post hiddenUndo');
  assert.equal(shadow.querySelector('.toasts:not(.corner) .toast'), null, 'not in the middle of the page');
  mock.timers.tick(2499);
  assert.ok(notice.isConnected);
  mock.timers.tick(1);
  assert.equal(notice.isConnected, false, 'gone in a couple of seconds, Undo or not');

  panel.toast('Post hidden', { small: true, duration: 2500, action: { label: 'Undo', run: () => ran.push('undo') } });
  shadow.querySelector('.toast.small button').click();
  assert.deepEqual(ran, ['undo']);
  assert.equal(shadow.querySelector('.toast.small'), null);

  // Open settings, the corner moves into the dialog so it shows above it, and back on close.
  panel.open('general');
  panel.toast('Post hidden', { small: true, duration: 2500 });
  assert.equal(Boolean(shadow.querySelector('dialog .toasts.corner .toast.small')), true);
  panel.close();
  assert.equal(Boolean(shadow.querySelector('dialog .toasts.corner')), false);
  assert.equal(Boolean(shadow.querySelector('.toasts.corner .toast.small')), true);
});

test('a failed Undo keeps the earlier choices until a retry saves them', async () => {
  const { storage, data, control } = laterStorage({ 'ui.hiddenNote': true, 'ui.launcher': false });
  const { shadow, panel, settings } = setup({ storage });
  panel.open('general');
  shadow.querySelector('[data-key="reset"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), {});
  control.failures = 1;
  shadow.querySelector('[data-key="reset:undo"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), {});
  assert.equal(settings.get('ui.hiddenNote'), false);
  assert.match(shadow.querySelector('.toast.error').textContent, /save|undo/i);
  assert.ok(shadow.querySelector('[data-key="reset-undo"]'), 'the Undo is still offered');
  // The waiting choices are the Undo's own, so another failed save through Retry keeps it.
  control.failures = 1;
  shadow.querySelector('[data-key="settings:retry"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), {});
  assert.ok(shadow.querySelector('[data-key="reset-undo"]'), 'still offered after a failed Retry');
  shadow.querySelector('[data-key="reset:undo"]').click();
  await tick();
  assert.deepEqual(data.get('settings'), { 'ui.hiddenNote': true, 'ui.launcher': false });
  assert.equal(settings.get('ui.hiddenNote'), true);
  assert.equal(shadow.querySelector('[data-key="reset-undo"]'), null);
});

test('a change here or in another tab ends the Undo, and the notice says so', async () => {
  for (const change of ['local', 'remote']) {
    const { storage, data, control } = laterStorage({ 'ui.hiddenNote': true });
    const { shadow, panel, settings } = setup({ storage });
    panel.open('general');
    shadow.querySelector('[data-key="reset"]').click();
    await tick();
    assert.ok(shadow.querySelector('[data-key="reset-undo"]'), change);
    if (change === 'local') settings.set('ui.launcher', false);
    else control.remote({ 'ui.launcher': false });
    await tick();
    assert.equal(shadow.querySelector('[data-key="reset-undo"]'), null, change);
    button(shadow, 'Undo').click();
    await tick();
    assert.deepEqual(data.get('settings'), { 'ui.launcher': false }, `${change} change is kept`);
    assert.equal(settings.get('ui.hiddenNote'), false, change);
    assert.ok([...shadow.querySelectorAll('.toast span')].some((span) => /isn't available any more/.test(span.textContent)), change);
  }
});

test('the Undo belongs to the account that reset, and Dismiss ends it', async () => {
  let account = 'A';
  const { shadow, panel, settings } = setup({ environment: { accountMatches: () => account === 'A' } });
  settings.set('ui.hiddenNote', true);
  panel.open('general');
  shadow.querySelector('[data-key="reset"]').click();
  assert.ok(shadow.querySelector('[data-key="reset-undo"]'));
  account = 'B';
  panel.open('general');
  assert.equal(shadow.querySelector('[data-key="reset-undo"]'), null);
  account = 'A';
  button(shadow, 'Undo').click();
  await tick();
  assert.equal(settings.get('ui.hiddenNote'), false, 'seeing another account ends it for good');

  settings.set('ui.hiddenNote', true);
  shadow.querySelector('[data-key="reset"]').click();
  await tick();
  shadow.querySelector('[data-key="reset:dismiss"]').click();
  assert.equal(shadow.querySelector('[data-key="reset-undo"]'), null);
  assert.equal(shadow.activeElement, shadow.querySelector('[data-key="reset"]'));
  assert.equal(settings.get('ui.hiddenNote'), false);
});

// The control that had focus can go with its card, and the one it hands focus to can be on
// another page. Focus then stays in the panel instead of falling to Facebook's page.
test('focus stays in the panel when its control goes away with its card', async () => {
  {
    const { shadow, panel, settings } = setup({ features: allFeatures });
    settings.set('ui.hiddenNote', true);
    panel.open('general');
    shadow.querySelector('[data-key="reset"]').click();
    await tick();
    panel.open('overview');
    shadow.querySelector('[data-key="reset:dismiss"]').focus();
    shadow.querySelector('[data-key="reset:dismiss"]').click();
    assert.equal(shadow.querySelector('[data-key="reset:dismiss"]'), null);
    assert.ok(shadow.activeElement, 'Dismiss on Overview, where General\'s Reset isn\'t');
  }
  {
    const { shadow, panel, settings } = setup({ features: allFeatures });
    settings.set('hideSponsoredPosts', false);
    panel.open('overview');
    shadow.querySelector('[data-key="quick:quiet"]').click();
    await tick();
    panel.open('general');
    shadow.querySelector('[data-key="reset:undo"]').focus();
    shadow.querySelector('[data-key="reset:undo"]').click();
    await tick();
    assert.equal(shadow.querySelector('[data-key="reset:undo"]'), null);
    assert.ok(shadow.activeElement, 'Undo in General for a Quick setup from Overview');
  }
});

test('resetting settings already at their defaults offers nothing to undo', async () => {
  const { shadow, panel } = setup();
  panel.open('general');
  shadow.querySelector('[data-key="reset"]').click();
  await tick();
  assert.equal(shadow.querySelector('.toast').textContent, 'Settings are back to their defaults.');
  assert.equal(shadow.querySelector('[data-key="reset-undo"]'), null);
});

test('an extension save shows pending state, keeps a rejected draft and commits it on retry', async () => {
  const data = new Map();
  const mutations = [];
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    set: (key, value) => void data.set(key, structuredClone(value)),
    remove: (key) => void data.delete(key),
    mutate(key, mutation) {
      let resolve;
      let reject;
      const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      mutations.push({
        mutation: structuredClone(mutation),
        accept() {
          const next = applyObjectMutation(data.get(key), mutation);
          data.set(key, structuredClone(next));
          resolve(structuredClone(next));
        },
        reject,
      });
      return promise;
    },
    onChange() {},
  };
  const { win, shadow, panel, settings } = setup({ storage, migrations: [] });
  panel.open('general');
  const input = shadow.querySelector('[data-key="ui.hiddenNote"]');
  input.value = 'true';
  input.dispatchEvent(new win.Event('change'));

  assert.equal(settings.get('ui.hiddenNote'), false);
  assert.equal(shadow.querySelector('[data-key="ui.hiddenNote"]').value, 'true');
  assert.equal(shadow.querySelector('[data-key="save-state"]').textContent, 'Saving changes...');
  mutations[0].reject(new Error('Extension context disconnected'));
  await tick();

  assert.equal(settings.get('ui.hiddenNote'), false);
  assert.equal(shadow.querySelector('[data-key="ui.hiddenNote"]').value, 'true');
  assert.ok(shadow.querySelector('[data-key="save-recovery"]'));
  shadow.querySelector('[data-key="settings:retry"]').click();
  assert.equal(shadow.querySelector('[data-key="save-state"]').textContent, 'Saving changes...');
  mutations[1].accept();
  await tick();

  assert.equal(settings.get('ui.hiddenNote'), true);
  assert.equal(shadow.querySelector('[data-key="save-recovery"]'), null);
  assert.equal(shadow.querySelector('[data-key="save-state"]').textContent, 'Changes apply as you go.');
});

// A screen reader reads a live region out each time its words change. The save line changes
// twice on every switch flip ("Saving changes..." and back), on top of the switch saying its own
// state, so only a failed save is spoken.
test('only a failed save is read out: saving and saved stay quiet, and the failure is spoken once', async () => {
  const mutations = [];
  const data = new Map();
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    set: (key, value) => void data.set(key, structuredClone(value)),
    remove: (key) => void data.delete(key),
    mutate(key, mutation) {
      return new Promise((resolve, reject) => mutations.push({
        accept() { const next = applyObjectMutation(data.get(key), mutation); data.set(key, structuredClone(next)); resolve(structuredClone(next)); },
        reject,
      }));
    },
    onChange() {},
  };
  const { win, shadow, panel } = setup({ storage, migrations: [] });
  panel.open('general');
  const line = shadow.querySelector('[data-key="save-state"]');
  const spoken = () => [...shadow.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((region) => region.textContent).filter(Boolean);
  assert.ok(!line.closest('[role="status"], [role="alert"], [aria-live]'), 'the save line itself is no live region');
  const input = shadow.querySelector('[data-key="ui.hiddenNote"]');
  input.value = 'true';
  input.dispatchEvent(new win.Event('change'));
  assert.equal(line.textContent, 'Saving changes...');
  assert.deepEqual(spoken(), [], 'nothing read out while it saves');
  mutations[0].reject(new Error('Extension context disconnected'));
  await tick();
  assert.deepEqual(spoken(), ["Changes couldn't be saved. Open General to retry."]);
  shadow.querySelector('[data-key="settings:retry"]').click();
  mutations[1].accept();
  await tick();
  assert.equal(line.textContent, 'Changes apply as you go.');
  assert.deepEqual(spoken(), [], 'and nothing once it saved');
});

// The save line and the live region beside it are only written when their words change, since
// rewriting a live region can read it out again. Every change from this tab or another one
// redraws the panel.
test("the save line is left alone when a change doesn't change what it says", async () => {
  const { win, shadow, panel, settings } = setup();
  panel.open('general');
  const line = shadow.querySelector('[data-key="save-state"]');
  const before = line.textContent;
  const writes = [];
  new win.MutationObserver((records) => writes.push(...records)).observe(line, { childList: true, characterData: true, subtree: true, attributes: true });
  await settings.set('ui.hiddenNote', true);
  await settings.set('ui.hiddenNote', false);
  await tick();
  assert.equal(line.textContent, before);
  assert.equal(writes.length, 0);
});

test("a switch left on without network protection says it isn't running, not that it's off", () => {
  const features = [{ id: 'netty', section: 'feed', title: 'Netty', description: 'Netty help.', default: true }];
  const { shadow, panel } = setup({ features, unavailable: new Map([['netty', 'network']]) });
  panel.open('feed');
  const switchFor = shadow.querySelector('main [data-key="netty"]');
  assert.equal(switchFor.checked, true);
  const note = describedText(shadow, switchFor)[1];
  assert.match(note, /^Network protection couldn't start, so this one isn't running\..*You can still turn it off\.$/);
  assert.doesNotMatch(note, /is off/);
});

test('invalid numeric edits stay in the field with an associated error and can be corrected', () => {
  const features = [{ id: 'demo', section: 'feed', title: 'Demo', default: true, options: [{ key: 'days', type: 'number', label: 'Days', default: 7, min: 1, max: 30 }] }];
  const { win, shadow, panel, settings } = setup({ features });
  panel.open('feed');
  let input = shadow.querySelector('[data-key="demo.days"]');
  input.value = '50';
  input.dispatchEvent(new win.Event('change'));
  input = shadow.querySelector('[data-key="demo.days"]');
  assert.equal(input.value, '50');
  assert.equal(settings.get('demo.days'), 7);
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.match(shadow.getElementById(input.getAttribute('aria-describedby')).textContent, /1.*30/);
  input.value = '12';
  input.dispatchEvent(new win.Event('change'));
  assert.equal(settings.get('demo.days'), 12);
  assert.equal(shadow.querySelector('[data-key="demo.days"]').getAttribute('aria-invalid'), null);
});

// An alert is read out each time one is put on the page, and the panel redraws on every change.
test('a field\'s error is read out when it appears, not again when something else changes', async () => {
  const features = [
    { id: 'demo', section: 'feed', title: 'Demo', default: true, options: [{ key: 'days', type: 'number', label: 'Days', default: 7, min: 1, max: 30 }] },
    { id: 'other', section: 'feed', title: 'Other', default: false },
  ];
  const { win, shadow, panel, settings } = setup({ features });
  panel.open('feed');
  const input = shadow.querySelector('[data-key="demo.days"]');
  input.value = '50';
  input.dispatchEvent(new win.Event('change'));
  const error = () => shadow.getElementById(shadow.querySelector('[data-key="demo.days"]').getAttribute('aria-describedby'));
  assert.equal(error().getAttribute('role'), 'alert');
  await settings.set('other', true);
  await tick();
  assert.match(error().textContent, /1.*30/, 'the field still names its error');
  assert.equal(error().getAttribute('role'), null);
});

test('async feature actions show busy state, prevent duplicates and recover from rejection', async () => {
  const actions = createActions();
  let reject;
  let calls = 0;
  actions.for('demo').add('Run check', () => { calls++; return new Promise((_resolve, fail) => { reject = fail; }); });
  const { shadow, panel } = setup({ features: [{ id: 'demo', section: 'feed', title: 'Demo', default: true }], actions });
  panel.open('feed');
  const button = () => shadow.querySelector('[data-key="action:demo:0"]');
  button().focus();
  button().click();
  assert.equal(button().getAttribute('aria-busy'), 'true');
  button().click();
  assert.equal(calls, 1);
  reject(new Error('Network unavailable'));
  await tick();
  assert.equal(button().getAttribute('aria-busy'), null);
  assert.equal(shadow.activeElement, button());
  assert.match(shadow.querySelector('.toast.error').textContent, /Run check/);
});

test('oversized restore files are rejected before their contents are read', async () => {
  const { win, shadow, panel, settings } = setup();
  panel.open('general');
  let reads = 0;
  const file = { size: 1024 * 1024 + 1, text: async () => { reads++; return '{}'; } };
  const input = shadow.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new win.Event('change'));
  await tick();
  assert.equal(reads, 0);
  assert.deepEqual(settings.snapshot(), {});
  assert.match(shadow.querySelector('.toast.error').textContent, /1 MB/);
});

test('a preference refresh preserves an unfinished draft, caret and scroll position', () => {
  const features = [{ id: 'demo', section: 'feed', title: 'Demo', default: true, options: [{ key: 'words', type: 'text', label: 'Words', default: '' }] }];
  const { win, shadow, panel, settings } = setup({ features });
  panel.open('feed');
  const input = shadow.querySelector('textarea');
  input.value = 'unfinished words';
  input.dispatchEvent(new win.Event('input'));
  input.focus();
  input.setSelectionRange(4, 8);
  shadow.querySelector('main').scrollTop = 90;
  settings.set('ui.hiddenNote', true);
  const replacement = shadow.querySelector('textarea');
  assert.equal(replacement.value, 'unfinished words');
  assert.equal(shadow.activeElement, replacement);
  assert.deepEqual([replacement.selectionStart, replacement.selectionEnd], [4, 8]);
  assert.equal(shadow.querySelector('main').scrollTop, 90);
  assert.equal(settings.get('demo.words'), '');
});

test('search finds settings by their words, changes toggles in place, and clears back to the pages', () => {
  const features = [
    { id: 'quiet', section: 'feed', android: 'Quiet', title: 'Hide sponsored posts', description: 'Ads leave the feed.', default: false },
    { id: 'speedy', section: 'playback', android: 'Speedy', title: 'Keep your video speed', description: 'The speed you pick stays.', default: false,
      options: [{ key: 'step', type: 'select', label: 'Speed step', default: 1, choices: [{ value: 1, label: 'Quarter steps' }] }] },
  ];
  const { shadow, panel, win, settings } = setup({ features });
  panel.open('feed');
  const search = shadow.querySelector('[data-key="search"]');
  const type = (text) => {
    search.value = text;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  type('quarter');
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'Search');
  assert.deepEqual([...shadow.querySelectorAll('.result .title')].map((node) => node.textContent), ['Keep your video speed'], 'choice names count');
  assert.ok(shadow.querySelector('.result [data-key="speedy.step"]'), 'the matching option works from the results while its parent is off');
  assert.equal(shadow.querySelector('nav [aria-current="page"]'), null, 'no page is current while searching');
  const resultToggle = shadow.querySelector('.result [data-key="speedy"]');
  resultToggle.checked = true;
  resultToggle.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(settings.get('speedy'), true, 'the result switch changes the saved setting');
  type('zebra');
  assert.match(shadow.querySelector('main .empty').textContent, /No setting matches "zebra"/);
  type('SPEED keep');
  shadow.querySelector('[data-key="show:speedy"]').click();
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'Video');
  assert.equal(shadow.activeElement?.dataset.key, 'speedy', "the feature's switch has focus");
  assert.equal(search.value, '');
  type('sponsored');
  shadow.querySelector('[data-key="nav:general"]').click();
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'General', 'a page button clears the search');
  assert.equal(search.value, '');
});

test('an empty list field shows its example lines, one per line', () => {
  const features = [{ id: 'words', section: 'feed', title: 'Hide posts by words', description: 'Words.', default: true,
    options: [{ key: 'list', type: 'text', label: 'One word per line', placeholder: ['giveaway', 'crypto'], default: '' }] }];
  const { shadow, panel } = setup({ features });
  panel.open('feed');
  assert.equal(shadow.querySelector('textarea[data-key="words.list"]').getAttribute('placeholder'), 'giveaway\ncrypto');
});

test('the sideways page row marks the edges with more pages past them, mirrored right to left', () => {
  const { shadow, panel, win } = setup();
  panel.open('feed');
  const nav = shadow.querySelector('nav');
  Object.defineProperty(nav, 'scrollWidth', { configurable: true, get: () => 900 });
  Object.defineProperty(nav, 'clientWidth', { configurable: true, get: () => 390 });
  const edges = () => [nav.hasAttribute('data-more-left'), nav.hasAttribute('data-more-right')];
  nav.scrollLeft = 0;
  nav.dispatchEvent(new win.Event('scroll'));
  assert.deepEqual(edges(), [false, true], 'at the start, more to the right');
  nav.scrollLeft = 200;
  nav.dispatchEvent(new win.Event('scroll'));
  assert.deepEqual(edges(), [true, true]);
  nav.scrollLeft = 510;
  nav.dispatchEvent(new win.Event('scroll'));
  assert.deepEqual(edges(), [true, false], 'at the end, more to the left only');
  shadow.querySelector('.root').setAttribute('dir', 'rtl');
  nav.scrollLeft = 0;
  nav.dispatchEvent(new win.Event('scroll'));
  assert.deepEqual(edges(), [true, false], 'right to left starts at the right, with more to the left');
});

test("an off row's options in search results say they wait for its switch", () => {
  const features = [{ id: 'speedy', section: 'playback', title: 'Keep your video speed', description: 'The speed you pick stays.', default: false,
    options: [{ key: 'step', type: 'select', label: 'Speed step', default: 1, choices: [{ value: 1, label: 'Quarter steps' }] }] }];
  const { shadow, panel, win, settings } = setup({ features });
  panel.open('playback');
  const search = shadow.querySelector('[data-key="search"]');
  search.value = 'quarter';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(shadow.querySelector('.result .options-note')?.textContent, 'These take effect once the switch is on.');
  settings.set('speedy', true);
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(shadow.querySelector('.result .options-note'), null, 'gone once it is on');
});

test('the clear button shows while something is typed and empties the search back to the page', () => {
  const { shadow, panel, win } = setup();
  panel.open('general');
  const search = shadow.querySelector('[data-key="search"]');
  const clear = shadow.querySelector('[data-key="search-clear"]');
  assert.equal(clear.hidden, true, 'nothing typed, nothing to clear');
  assert.equal(clear.getAttribute('aria-label'), 'Clear search');
  search.value = 'language';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(clear.hidden, false);
  clear.click();
  assert.equal(search.value, '');
  assert.equal(clear.hidden, true);
  assert.equal(shadow.querySelector('#hfw-section-title').textContent, 'General', 'back on the page it started from');
  assert.equal(shadow.activeElement, search, 'focus goes back to the box');
});

test('search covers every kind of General row', () => {
  const { shadow, panel, win, settings } = setup();
  panel.open('general');
  const search = shadow.querySelector('[data-key="search"]');
  const find = (query) => {
    search.value = query;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  find('settings button');
  const toggle = shadow.querySelector('.result [data-key="ui.launcher"]');
  toggle.checked = false;
  toggle.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(settings.get('ui.launcher'), false);
  for (const [query, key] of [
    ['privacy defaults', 'quick-setups'],
    ['back up restore', 'backup-restore'],
    ['report problem', 'report-problem'],
    ['bug', 'report-problem'],
    ['coffee kofi', 'kofi'],
    ['donate', 'kofi'],
  ]) {
    find(query);
    assert.ok(shadow.querySelector(`.result [data-key="${key}"]`), query);
  }
});

test("General's switches and backup actions come up by their own words, and the link focuses the control named", () => {
  const { shadow, panel, win } = setup();
  panel.open('feed');
  const search = shadow.querySelector('[data-key="search"]');
  // Typed into the box, so focus is there and not on the last control a link landed on.
  const find = (query) => {
    search.focus();
    search.value = query;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  for (const [query, row, focused] of [
    ['Leave a note', 'ui.hiddenNote', 'ui.hiddenNote'],
    ['Backup', 'backup-restore', 'backup'],
    ['export', 'backup-restore', 'backup'],
    ['Restore', 'backup-restore', 'restore'],
    ['restore from a file', 'backup-restore', 'restore'],
    ['Reset', 'backup-restore', 'reset'],
    ['Reset', 'quick-setups', 'quick:defaults'],
    ['reset to defaults', 'backup-restore', 'reset'],
    ['reset to defaults', 'quick-setups', 'quick:defaults'],
    // Its name through 0.0.47, which used to land on Quiet's Turn on.
    ['back to defaults', 'quick-setups', 'quick:defaults'],
    ['back to defaults', 'backup-restore', 'reset'],
    ['back up restore', 'backup-restore', 'backup'],
  ]) {
    find(query);
    const link = shadow.querySelector(`[data-key="show:${row}"]`);
    assert.ok(link, `${query} finds ${row}`);
    link.click();
    assert.equal(shadow.querySelector('#hfw-section-title').textContent, row === 'quick-setups' ? 'Overview' : 'General', query);
    assert.equal(shadow.activeElement?.dataset.key, focused, `${query} lands on ${focused}`);
    assert.equal(search.value, '', query);
  }
  find('injection mode');
  assert.match(shadow.querySelector('main .empty').textContent, /No setting matches/, "Diagnostics' own text stays out of search");
});

// What src/core/extension.js updateStatus gives General.
const CHECKED = Date.UTC(2026, 9, 17, 15, 4);
const checkStatus = (fields = {}) => ({ state: 'current', update: null, checking: false, checkedAt: CHECKED, triedAt: CHECKED, nextAt: CHECKED + 86400000, ...fields });
const generalKeys = (shadow) => [...shadow.querySelectorAll('main .settings-group > *')].map((card) => card.dataset.key ?? card.querySelector('[data-key]')?.dataset.key);

test("the extension's update notice heads General while a newer release is out, and links to it", () => {
  const url = 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/tag/v0.0.9';
  let status = checkStatus({ state: 'newer', update: { version: '0.0.9', url } });
  const { shadow, panel, win } = setup({ update: () => status, environment: { checkForUpdate: async () => ({ asked: true }) } });
  panel.open('general');
  const card = shadow.querySelector('[data-key="update"]');
  assert.ok(card, 'the card shows');
  assert.equal(generalKeys(shadow)[0], 'update', 'first in General');
  assert.equal(card.querySelector('.title').textContent, 'HushFacebook Web 0.0.9 is out');
  assert.match(card.querySelector('.desc').textContent, /^You have 0\.0\.1\. /);
  assert.match(card.querySelector('[data-key="update:status"]').textContent, /^Checked .*2026/);
  const link = card.querySelector('a.button');
  assert.equal(link.getAttribute('href'), url);
  assert.equal(link.getAttribute('target'), '_blank');
  assert.ok(card.querySelector('button[data-key="update:check"]'), 'Check now sits next to it');
  const search = shadow.querySelector('[data-key="search"]');
  search.value = 'new extension release';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.ok(shadow.querySelector('.result [data-key="update"]'), 'the visible update row is searchable');
  search.value = '';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  status = checkStatus();
  panel.refresh();
  const plain = shadow.querySelector('[data-key="update"]');
  assert.equal(plain.querySelector('.title').textContent, 'Updates', 'once nothing is newer it says how the check went');
  assert.equal(plain.querySelector('a'), null);
  assert.notEqual(generalKeys(shadow)[0], 'update', 'and moves down General');
});

test('General says how a failed check went, never that you have the newest release, and only a check that worked says so', () => {
  let status = checkStatus({ state: 'offline', checkedAt: null });
  const { shadow, panel } = setup({ update: () => status });
  panel.open('general');
  const line = () => shadow.querySelector('[data-key="update:status"]').textContent;
  const shows = (fields, pattern) => {
    status = checkStatus(fields);
    panel.refresh();
    assert.match(line(), pattern, JSON.stringify(fields));
    if (fields.state !== 'current') assert.doesNotMatch(line(), /newest/, JSON.stringify(fields));
  };
  shows({ state: 'offline', checkedAt: null }, /^The check on .+ couldn't reach GitHub\. No check has worked yet\. It tries again on its own\.$/);
  shows({ state: 'offline', triedAt: null }, /^The last check couldn't reach GitHub\. The last one that worked was .+\. It tries again on its own\.$/);
  shows({ state: 'failed' }, /^GitHub's answer to the check on .+ didn't make sense\. The last one that worked was .+\. It tries again on its own\.$/);
  shows({ state: 'rate-limited' }, /^GitHub asked for a pause, so the next check waits until .+\. The last one that worked was .+\.$/);
  shows({ state: 'rate-limited', nextAt: null, checkedAt: null }, /^GitHub asked for a pause before the next check\. No check has worked yet\.$/);
  shows({ state: 'waiting', checkedAt: null, triedAt: null }, /^No check has finished for this version yet\. It checks GitHub once a day\.$/);
  shows({ state: 'offline', checking: true }, /^Checking GitHub now\.$/);
  shows({ state: 'current' }, /^You have the newest release\. Checked .+\.$/);
  assert.equal(shadow.querySelector('[data-key="update:check"]'), null, 'no Check now without the extension to ask');
});

test("the toolbar count's switch is in General in the extension only, and search finds it", () => {
  const plain = setup();
  plain.panel.open('general');
  assert.equal(plain.shadow.querySelector('[data-key="ui.toolbarCount"]'), null, 'the userscript has no toolbar button of its own');

  const { shadow, panel, win, settings } = setup({ update: () => checkStatus() });
  panel.open('general');
  const toggle = shadow.querySelector('[data-key="ui.toolbarCount"]');
  assert.equal(toggle.checked, true, 'on until it is turned off');
  assert.match(describedText(shadow, toggle)[0], /^How many posts were hidden in this tab, on the extension's button in the browser toolbar\./);
  const search = shadow.querySelector('[data-key="search"]');
  search.value = 'badge';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  const found = shadow.querySelector('.result [data-key="ui.toolbarCount"]');
  assert.ok(found, 'search finds it');
  found.checked = false;
  found.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(settings.get('ui.toolbarCount'), false);
});

test('Check now asks the extension and says why when it was too soon or GitHub asked for a pause', async () => {
  const answers = [];
  let answer = { asked: true, nextAt: null };
  let status = checkStatus();
  const { shadow, panel, win } = setup({
    update: () => status,
    environment: { checkForUpdate: () => new Promise((resolve) => answers.push(() => resolve(answer))) },
  });
  panel.open('general');
  const button = () => shadow.querySelector('[data-key="update:check"]');
  const search = shadow.querySelector('[data-key="search"]');
  search.value = 'check now';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.ok(shadow.querySelector('.result [data-key="update:check"]'), 'search finds it');
  search.value = '';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));

  button().click();
  assert.equal(button().textContent, 'Checking...');
  assert.equal(button().getAttribute('aria-busy'), 'true');
  button().click();
  assert.equal(answers.length, 1, 'a second click while it runs asks nothing');
  answers.shift()();
  await tick();
  assert.equal(button().textContent, 'Check now');
  assert.equal(shadow.querySelector('.toast'), null, 'a check that ran speaks through the card');

  answer = { asked: false, nextAt: null };
  button().click();
  answers.shift()();
  await tick();
  assert.equal(shadow.querySelector('.toast:last-child span').textContent, 'It checked a moment ago. Try again in a couple of minutes.');

  status = checkStatus({ state: 'rate-limited', nextAt: Date.now() + 3600000 });
  panel.refresh();
  button().click();
  answers.shift()();
  await tick();
  assert.match(shadow.querySelector('.toast:last-child span').textContent, /^GitHub asked for a pause\. The next check is after .+\.$/);
});

test('without an update source General has no notice', () => {
  const { shadow, panel } = setup();
  panel.open('general');
  assert.ok(!shadow.querySelector('[data-key="update"]'));
  assert.ok(!shadow.querySelector('main, .main')?.textContent.includes('null'), 'no stray text');
});

test('General offers to add or delete the activity from before accounts were kept apart, and never does either alone', async () => {
  const now = Date.now();
  const storage = createMemoryStorage({
    seenPosts: { 't:1': now - 1000, 't:2': now - 2000 },
    'resumeVideos.positions': { 2234567890: { t: 60, d: 900, at: now } },
    'keepSpeed.rate': 1.5,
  });
  let account = '615000000000051';
  const activity = createActivityStorage({ storage, account, currentAccount: () => account, log: { warn() {}, error() {} } });
  const { shadow, panel } = setup({ environment: { activity } });
  panel.open('general');
  const card = () => shadow.querySelector('[data-key="legacy-activity"]');
  assert.equal(card().querySelector('.desc').textContent, "This browser still has 2 seen posts, 1 video spot and a kept video speed from before each Facebook account kept its own. They aren't tied to any account. Add them to the account you're signed in to, or delete them.");
  for (const key of ['seenPosts', 'resumeVideos.positions', 'keepSpeed.rate']) {
    assert.equal(storage.get(activityKeyFor(key, account)), undefined, 'showing it adds nothing');
  }

  card().querySelector('[data-key="legacy:add"]').click();
  await tick();
  assert.deepEqual(Object.keys(storage.get(activityKeyFor('seenPosts', account))).sort(), ['t:1', 't:2']);
  assert.equal(storage.get(activityKeyFor('keepSpeed.rate', account)), 1.5);
  assert.ok(storage.get('seenPosts'), 'the shared copy stays');
  assert.ok([...shadow.querySelectorAll('.toast span')].some((span) => span.textContent === "Added to the account you're signed in to. The shared copy stays until you delete it."));
  assert.ok(card(), 'still offered, since the shared copy is there');

  card().querySelector('[data-key="legacy:delete"]').click();
  await tick();
  assert.equal(storage.get('seenPosts'), undefined);
  assert.equal(storage.get('keepSpeed.rate'), undefined);
  assert.equal(card(), null, 'nothing left to offer');
  assert.equal(storage.get(activityKeyFor('keepSpeed.rate', account)), 1.5, "the account's own copy stays");
  [...shadow.querySelectorAll('.toast button')].find((button) => button.textContent === 'Undo').click();
  await tick();
  assert.deepEqual(Object.keys(storage.get('seenPosts')).sort(), ['t:1', 't:2']);
  assert.equal(storage.get('keepSpeed.rate'), 1.5);
  assert.ok(card(), 'back after Undo');

  // Once the page is someone else's (another tab signed in, nothing here noticed yet), the card
  // goes rather than adding to either account.
  account = '615000000000052';
  assert.equal(activity.switched(), false);
  panel.refresh();
  assert.equal(card(), null);
});

test('signed out, the activity card keeps it for signed-out browsing', () => {
  const storage = createMemoryStorage({ 'keepVolume.state': { volume: 0.5, muted: false } });
  const activity = createActivityStorage({ storage, account: null, log: { warn() {}, error() {} } });
  const { shadow, panel } = setup({ environment: { activity } });
  panel.open('general');
  const card = shadow.querySelector('[data-key="legacy-activity"]');
  assert.match(card.querySelector('.desc').textContent, /still has a kept volume from before .* Add them to signed-out browsing, or delete them\.$/);
  assert.equal(card.querySelector('[data-key="legacy:add"]').textContent, 'Use while signed out');
});

test('General keeps a failed extension storage load visible and offers retry', async () => {
  let state = 'error';
  const listeners = new Set();
  const storage = {
    status: () => ({ state, error: state === 'error' ? new Error('bridge unavailable') : null }),
    onStatus(listener) {
      listeners.add(listener);
      listener(this.status());
    },
    async retry() {
      state = 'loading';
      for (const listener of listeners) listener(this.status());
      state = 'ready';
      for (const listener of listeners) listener(this.status());
      return true;
    },
  };
  const { shadow, panel } = setup({ environment: { storage } });
  panel.open('general');
  const card = shadow.querySelector('[data-key="storage-recovery"]');
  assert.match(card.textContent, /saved settings aren't available/i);
  assert.match(card.textContent, /privacy choices aren't confirmed/i);
  card.querySelector('button').click();
  await tick();
  assert.equal(shadow.querySelector('[data-key="storage-recovery"]'), null);
  assert.match(shadow.querySelector('.toast').textContent, /saved settings loaded/i);
});

test('an extension reloaded under the tab gets one Reload notice, a Reload card and a header line saying so', async () => {
  let current = { state: 'ready', error: null };
  const listeners = new Set();
  const storage = {
    status: () => current,
    onStatus(listener) {
      listeners.add(listener);
      listener(this.status());
    },
    async retry() { return false; },
  };
  let reloads = 0;
  const { shadow, panel, log } = setup({ environment: { storage, reload: () => reloads++ } });
  const gone = Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED });
  // In the order the bridge storage does it: its own log line, the status, then each failed save.
  current = { state: 'error', error: gone };
  log.error('The extension was reloaded or updated, so this page has to be reloaded to save anything', gone);
  for (const listener of listeners) listener(storage.status());
  log.error("A setting couldn't be saved in the extension", gone);
  log.error("A setting couldn't be saved in the extension", gone);
  await tick();
  const notices = [...shadow.querySelectorAll('.toast')];
  assert.equal(notices.length, 1, 'one notice stands for every failed save');
  assert.match(notices[0].textContent, /HushFacebook Web was updated\. Reload this page to keep saving your changes\./);
  assert.deepEqual([...notices[0].querySelectorAll('button')].map((button) => button.textContent), ['Reload', 'Dismiss']);
  notices[0].querySelector('button').click();
  assert.equal(reloads, 1);

  panel.open('general');
  const card = shadow.querySelector('[data-key="storage-recovery"]');
  assert.match(card.textContent, /HushFacebook Web was updated/);
  assert.equal(card.querySelector('[data-key="storage:retry"]'), null, 'no Retry, which could only fail again');
  assert.equal(shadow.querySelector('[data-key="save-state"]').textContent, 'Extension updated. Reload the page to save.');
  card.querySelector('[data-key="storage:reload"]').click();
  assert.equal(reloads, 2);
});

test('after a reload, later save failures stay under its notice past the error gap, and other failures keep their own', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  cleanups.push(() => mock.timers.reset());
  let current = { state: 'ready', error: null };
  const listeners = new Set();
  const storage = {
    status: () => current,
    onStatus(listener) {
      listeners.add(listener);
      listener(this.status());
    },
    async retry() { return false; },
  };
  const { shadow, log } = setup({ environment: { storage, reload() {} } });
  const gone = Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED });
  current = { state: 'error', error: gone };
  log.error('The extension was reloaded or updated, so this page has to be reloaded to save anything', gone);
  for (const listener of listeners) listener(storage.status());
  // Well past the gap that keeps ordinary error notices apart, so only the reload check holds this back.
  mock.timers.tick(60_000);
  log.error("A setting couldn't be saved in the extension", gone);
  await tick();
  assert.equal(shadow.querySelectorAll('.toast').length, 1, 'a later save failure adds nothing');
  const refused = Object.assign(new Error('Write permission denied.'), { name: 'NotAllowedError' });
  log.error("Couldn't copy the report", refused);
  await tick();
  const notices = [...shadow.querySelectorAll('.toast')];
  assert.equal(notices.length, 2, 'a failure the reload did not cause still gets its own notice');
  assert.match(notices[0].textContent, /HushFacebook Web was updated/);
  assert.match(notices[1].textContent, /Couldn't copy the report\. Details are in Diagnostics\./);
});

test('a failure the reload caused shows the reload notice even before the storage has found out', async () => {
  const storage = { status: () => ({ state: 'ready', error: null }), onStatus(listener) { listener(this.status()); }, async retry() { return true; } };
  const { shadow, log } = setup({ environment: { storage, reload() {} } });
  log.error("Couldn't save the video", Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED }));
  await tick();
  const notices = [...shadow.querySelectorAll('.toast')].map((notice) => notice.textContent);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /HushFacebook Web was updated/);
});

test('a dismissed reload notice comes back for a save from the page, and not for a failure nobody asked for', async () => {
  const gone = Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED });
  const storage = { status: () => ({ state: 'error', error: gone }), onStatus(listener) { listener(this.status()); }, async retry() { return false; } };
  const { shadow, panel, log } = setup({ environment: { storage, reload() {} } });
  await tick();
  const notices = () => [...shadow.querySelectorAll('.toast')];
  assert.equal(notices().length, 1);
  button(shadow, 'Dismiss').click();
  assert.equal(notices().length, 0);
  log.error("A setting couldn't be saved in the extension", gone);
  await tick();
  assert.equal(notices().length, 0, 'it stays dismissed for a save the page made on its own');
  // In the order the download does it: the notice, then its error in the log.
  panel.toast(null, { reload: true, tone: 'error' });
  log.error("Couldn't save a photo or video", gone);
  await tick();
  assert.equal(notices().length, 1);
  assert.match(notices()[0].textContent, /HushFacebook Web was updated/);
  panel.toast(null, { reload: true, tone: 'error' });
  assert.equal(notices().length, 1, 'another save puts up the same one notice, not a second');
});

test('after a reload, a failure whose code throws when read still gets its own notice', async () => {
  const gone = Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED });
  const storage = { status: () => ({ state: 'error', error: gone }), onStatus(listener) { listener(this.status()); }, async retry() { return false; } };
  const { shadow, log } = setup({ environment: { storage, reload() {} } });
  const hostile = Object.defineProperty(new Error('page error'), 'code', { get() { throw new Error('no code here'); } });
  assert.doesNotThrow(() => log.error('A page script failed', hostile));
  await tick();
  const notices = [...shadow.querySelectorAll('.toast')].map((notice) => notice.textContent);
  assert.equal(notices.length, 2);
  assert.match(notices[0], /HushFacebook Web was updated/);
  assert.match(notices[1], /A page script failed\. Details are in Diagnostics\./);
});

test('A notice can carry several buttons, and one marked keep leaves it up', async () => {
  const { shadow, panel } = setup();
  const ran = [];
  panel.toast('Stuck', { actions: [{ label: 'Pause for this tab', run: () => ran.push('pause') }, { label: 'Copy report', run: () => ran.push('copy'), keep: true }] });
  const notice = shadow.querySelector('.toast:last-child');
  assert.deepEqual([...notice.querySelectorAll('button')].map((entry) => entry.textContent), ['Pause for this tab', 'Copy report']);
  button(shadow, 'Copy report').click();
  assert.ok(notice.isConnected, 'a kept button leaves the notice up');
  button(shadow, 'Pause for this tab').click();
  assert.equal(notice.isConnected, false);
  assert.deepEqual(ran, ['copy', 'pause']);
});

test('copyReport is there for notices outside the panel', async () => {
  const { panel, copied } = setup();
  await panel.copyReport();
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^HushFacebook Web 0.0.1/);
});

test('In a tab paused after a stuck feed, the power switch turns it back on with a reload', async () => {
  const resumed = [];
  const { shadow, panel, settings, win } = setup({ tabPaused: true, environment: { resumeTab: () => resumed.push(true) } });
  panel.open();
  const power = shadow.querySelector('[data-key="power"]');
  assert.equal(power.checked, false);
  assert.equal(shadow.querySelector('.power-state').textContent, 'Paused in this tab');
  power.checked = true;
  power.dispatchEvent(new win.Event('change'));
  assert.deepEqual(resumed, [true]);
  assert.equal(Object.hasOwn(settings.snapshot(), 'paused'), false, 'nothing about the tab is saved');
});

test('the power switch is named for what it runs, and the word beside it is read with it', () => {
  const { shadow, panel } = setup({ tabPaused: true });
  panel.open();
  const power = shadow.querySelector('[data-key="power"]');
  // Not "HushFacebook Web on", which a screen reader followed with "off" while paused.
  assert.equal(power.getAttribute('aria-label'), 'HushFacebook Web');
  const state = shadow.getElementById(power.getAttribute('aria-describedby') ?? '');
  assert.equal(state?.textContent, 'Paused in this tab', 'why it is off is read too');
});

// Settings an update added (src/ui/new-dots.js). One storage holds both settings and the seen
// list, as boot.js gives the panel.
const DOT_FEED = { id: 'dotFeed', section: 'feed', title: 'Dot feed', description: 'A feed switch.', default: false, options: [{ key: 'words', type: 'text', default: '', label: 'Words' }], setup() {} };
const DOT_ON = { id: 'dotOn', section: 'feed', title: 'Dot on', description: 'A switch that starts on.', default: true, options: [{ key: 'quiet', type: 'toggle', default: false, label: 'Quietly' }, { key: 'size', type: 'number', default: 2, min: 1, max: 9, label: 'Size' }], setup() {} };
const DOT_ADS = { id: 'dotAds', section: 'ads', title: 'Dot ads', description: 'An ads switch.', default: false, setup() {} };
const dotsIn = (root) => [...root.querySelectorAll('.new-dot')].map((dot) => {
  const holder = dot.closest('[data-key], .title, label');
  return holder.dataset?.key ?? holder.textContent.replace(/\s*New$/, '');
});
// What a screen reader makes of a control named by what's in it: every piece end to end, less the
// pieces hidden from it.
const nameOf = (el) => [...el.childNodes].map((node) => (node.nodeType === 3 ? node.textContent : node.getAttribute('aria-hidden') === 'true' ? '' : nameOf(node))).join('');

// NVDA 2026.3.1 on Chromium read the sidebar as "Ads and promotions4 on" and a new page as
// "FeedNew4 on": the hidden words sat right against the name.
test('the words a screen reader hears after a name are words of their own', () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotOn.size'] });
  const { shadow, panel } = setup({ features: [DOT_ON], storage, environment: { storage } });
  panel.open('feed');
  assert.match(nameOf(shadow.querySelector('[data-key="nav:feed"]')), /^Feed\sNew\s1 on$/);
  assert.match(nameOf(shadow.querySelector('.card .title')), /^Dot on\sNew$/);
  panel.open('overview');
  assert.match(nameOf([...shadow.querySelectorAll('.tile-title')].find((title) => title.textContent.startsWith('Feed'))), /^Feed\sNew$/);
});

test('the first time settings open nothing has a dot, and every setting counts as seen from then on', async () => {
  const storage = createMemoryStorage();
  const { shadow, panel } = setup({ features: [DOT_FEED, DOT_ADS], storage, environment: { storage } });
  panel.open('feed');
  assert.deepEqual(dotsIn(shadow), []);
  assert.deepEqual(storage.get(SEEN_SETTINGS_KEY), ['dotFeed', 'dotFeed.words', 'dotAds']);
  panel.close();
  await tick();
  panel.open('ads');
  assert.deepEqual(dotsIn(shadow), []);
});

test('a setting an update added keeps its dot, and its section its own, until settings close after that section was shown', async () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotFeed', 'gone'] });
  const { shadow, panel } = setup({ features: [DOT_FEED, DOT_ADS], storage, environment: { storage } });
  panel.open('feed');
  // dotFeed is off, so its new option hides with it and the card carries the dot.
  assert.deepEqual(dotsIn(shadow), ['nav:ads', 'nav:feed', 'Dot feed']);
  assert.equal(shadow.querySelector('.title .new-dot').textContent.trim(), 'New', 'a screen reader hears it');
  panel.close();
  await tick();
  assert.deepEqual(storage.get(SEEN_SETTINGS_KEY), ['dotFeed', 'gone', 'dotFeed.words'], 'only what was shown, and a removed setting stays');
  panel.open('feed');
  assert.deepEqual(dotsIn(shadow), ['nav:ads'], 'Ads was never shown');
  shadow.querySelector('[data-key="nav:ads"]').click();
  assert.deepEqual(dotsIn(shadow), ['nav:ads', 'Dot ads'], 'dots stay while settings are open');
  panel.close();
  await tick();
  panel.open('ads');
  assert.deepEqual(dotsIn(shadow), []);
});

test("a new option on a switch that's on has its own dot, and the card has one too", () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotOn', 'dotOn.size'] });
  const { shadow, panel } = setup({ features: [DOT_ON], storage, environment: { storage } });
  panel.open('feed');
  assert.deepEqual(dotsIn(shadow), ['nav:feed', 'Dot on', 'Quietly']);
  assert.equal(shadow.querySelectorAll('label:has([data-key="dotOn.size"]) .new-dot').length, 0, 'Size was there before');
});

// A switch's name is its aria-label, so the dot's hidden "New" beside it went unread on Tab
// (Chromium's accessibility tree, panel-reader in tests/browser).
test('a switch with a new-dot says New to a screen reader before what it does, until it has been seen', async () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotOn.size'] });
  const { shadow, panel } = setup({ features: [DOT_ON], storage, environment: { storage } });
  const heard = (key) => (shadow.querySelector(`.switch[data-key="${key}"]`).getAttribute('aria-describedby') ?? '')
    .split(' ').filter(Boolean).map((id) => shadow.getElementById(id)?.textContent.trim());
  panel.open('feed');
  assert.deepEqual(heard('dotOn'), ['New', 'A switch that starts on.']);
  assert.deepEqual(heard('dotOn.quiet'), ['New']);
  panel.close();
  await tick();
  panel.open('feed');
  assert.deepEqual(heard('dotOn'), ['A switch that starts on.']);
  assert.deepEqual(heard('dotOn.quiet'), []);
});

test('opening settings again while they are open keeps what was already shown', async () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotFeed'] });
  const { shadow, panel } = setup({ features: [DOT_FEED, DOT_ADS], storage, environment: { storage } });
  panel.open('feed');
  panel.open('ads');
  assert.deepEqual(dotsIn(shadow), ['nav:ads', 'nav:feed', 'Dot ads']);
  panel.close();
  await tick();
  assert.deepEqual(storage.get(SEEN_SETTINGS_KEY), ['dotFeed', 'dotFeed.words', 'dotAds']);
});

test('search results show no dots and searching counts as nothing shown', async () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotFeed.words'] });
  const { shadow, panel } = setup({ features: [DOT_FEED], storage, environment: { storage } });
  panel.open('feed', 'Dot');
  assert.equal(shadow.querySelectorAll('main .new-dot').length, 0);
  assert.deepEqual(dotsIn(shadow), ['nav:feed'], 'the section still says it has something new');
  panel.close();
  await tick();
  assert.deepEqual(storage.get(SEEN_SETTINGS_KEY), ['dotFeed.words']);
});

test("storage that hasn't loaded, or can't be read, shows no dots and saves nothing, and the list stays out of backups", async () => {
  const storage = createMemoryStorage({ [SEEN_SETTINGS_KEY]: ['dotFeed'] });
  let state = 'loading';
  storage.status = () => ({ state, error: null });
  const { shadow, panel, settings } = setup({ features: [DOT_FEED, DOT_ADS], storage, environment: { storage } });
  panel.open('feed');
  assert.deepEqual(dotsIn(shadow), []);
  panel.close();
  await tick();
  assert.deepEqual(storage.get(SEEN_SETTINGS_KEY), ['dotFeed']);
  state = 'ready';
  panel.open('feed');
  assert.deepEqual(dotsIn(shadow), ['nav:ads', 'nav:feed', 'Dot feed'], 'once loaded, the next open has them');
  assert.equal(Object.hasOwn(JSON.parse(settings.exportJson()), SEEN_SETTINGS_KEY), false);
  assert.doesNotMatch(settings.exportJson(), /seenSettings|dotFeed\.words/);
  panel.close();
  await tick();

  const broken = createMemoryStorage();
  broken.get = (key, fallback) => {
    if (key === SEEN_SETTINGS_KEY) throw new Error('gone');
    return fallback;
  };
  const second = setup({ features: [DOT_FEED], storage: broken, environment: { storage: broken } });
  second.panel.open('feed');
  assert.deepEqual(dotsIn(second.shadow), []);
  assert.equal(second.shadow.querySelector('[data-key="dotFeed"]').checked, false, 'settings still draw');
});

test("the panel, its toasts and the gear take Facebook's light or dark mode, and switch with it while open", async () => {
  const { win, shadow, panel } = setup();
  const html = win.document.documentElement;
  const root = shadow.querySelector('.root');
  assert.equal(root.dataset.theme, undefined, 'dark before Facebook says');
  html.classList.add(LIGHT);
  await tick();
  assert.equal(root.dataset.theme, 'light');
  panel.open('feed');
  panel.toast('Saved.');
  assert.ok(root.querySelector('.dialog') && root.querySelector('.toast'), 'the dialog and toast are drawn inside it');
  html.classList.replace(LIGHT, DARK);
  await tick();
  assert.equal(root.dataset.theme, undefined);
  html.classList.replace(DARK, LIGHT);
  await tick();
  assert.equal(root.dataset.theme, 'light');
});

test('failed resumeTab reverts power switch, toast dismissal preserves focus, and search jump targets focusable nodes', async (t) => {
  // 1) Failed resumeTab reverts power.checked to false.
  let resumeCalls = 0;
  const paused = setup({
    tabPaused: true,
    environment: { resumeTab: () => { resumeCalls++; } },
  });
  paused.panel.open('general');
  const power = paused.shadow.querySelector('[data-key="power"]');
  assert.equal(power.checked, false);
  power.checked = true;
  power.dispatchEvent(new paused.win.Event('change'));
  assert.equal(resumeCalls, 1);
  assert.equal(power.checked, false, 'power switch reverts when resumeTab does not reload');

  // 2) Activating a toast action button while dialog is open restores focus inside the dialog instead of null.
  paused.panel.toast('Reload needed.', { actions: [{ label: 'Dismiss', run: () => {} }] });
  const toastBtn = paused.shadow.querySelector('.toast button');
  toastBtn.focus();
  toastBtn.click();
  assert.ok(paused.shadow.activeElement && paused.shadow.querySelector('dialog').contains(paused.shadow.activeElement), 'focus stays inside open dialog');

  // 3) Invalid backup under long-test does not double-translate error.shown (single bracket pair).
  t.after(() => setLanguage('en'));
  const long = setup();
  long.settings.set('ui.language', 'long-test');
  long.panel.open('general');
  const fileInput = long.shadow.querySelector('input[type="file"]');
  const badBackup = JSON.stringify({ app: 'HushFacebook Web', schema: 1, version: '0.0.68', settings: { paused: 'yes' } });
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [{ size: badBackup.length, text: async () => badBackup }] });
  fileInput.dispatchEvent(new long.win.Event('change'));
  await tick();
  await tick();
  const errorToast = long.shadow.querySelector('.toast.error');
  assert.ok(errorToast, 'error toast shown');
  assert.doesNotMatch(errorToast.textContent, /\[\[\[/, 'error.shown is not double-translated before Diagnostics wrapper');
  assert.equal(errorToast.querySelector('span').textContent.match(/Ḋéţáîĺš/)?.length, 1);
  setLanguage('en');

  // 4) showSetting targets focusable controls for update, activity-context, and loading storage-recovery,
  // and .links .detail carries dir="auto".
  const loadingStorage = {
    kind: 'extension',
    get: (_k, f) => f,
    set() {},
    remove() {},
    whenReady() {},
    onChange() {},
    onStatus() { return () => {}; },
    status: () => ({ state: 'loading', error: null }),
  };
  const focusPanel = setup({
    features: [{ id: 'alpha', section: 'feed', title: 'Alpha', description: 'Alpha feature.', default: true }],
    storage: loadingStorage,
    environment: {
      storage: loadingStorage,
      update: () => ({ update: { version: '9.9.9', url: 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/tag/v9.9.9' }, state: 'newer', checkedAt: Date.now() }),
      activity: { check: () => true, context: () => 'private', legacy: () => null },
    },
    actions: {
      list: () => [],
      status: () => null,
      links: (id) => (id === 'alpha' ? { items: [{ label: 'Rule', detail: 'navigation link /marketplace/ up 2' }], empty: 'None' } : null),
    },
  });
  focusPanel.panel.open('feed');
  assert.equal(focusPanel.shadow.querySelector('.links .detail')?.getAttribute('dir'), 'auto');
  const search = focusPanel.shadow.querySelector('.search');
  for (const [term, expectedKey] of [
    ['9.9.9', 'update:open'],
    ['Activity in this tab', 'activity-context'],
    ['Loading saved settings', 'storage-recovery'],
  ]) {
    search.value = term;
    search.dispatchEvent(new focusPanel.win.Event('input'));
    const jump = focusPanel.shadow.querySelector('.result-section');
    assert.ok(jump, `search finds ${term}`);
    jump.click();
    assert.equal(focusPanel.shadow.activeElement?.dataset?.key, expectedKey, `focus lands on ${expectedKey}`);
  }
});

test('accentColor.custom and systemFont.font show inline .field-error for invalid input', async () => {
  const { default: accentColor } = await import('../src/features/appearance/accent.js');
  const { default: systemFont } = await import('../src/features/appearance/system-font.js');
  const { win, shadow, panel, settings } = setup({ features: [accentColor, systemFont] });
  settings.set('accentColor', true);
  settings.set('systemFont', true);
  panel.open('appearance');

  const colorInput = shadow.querySelector('[data-key="accentColor.custom"]');
  colorInput.value = '#fff';
  colorInput.dispatchEvent(new win.Event('change'));
  await tick();
  assert.match(shadow.querySelector('.field-error')?.textContent ?? '', /6-digit hex/);
  assert.equal(settings.get('accentColor.custom'), '');

  const colorInput2 = shadow.querySelector('[data-key="accentColor.custom"]');
  colorInput2.value = '#7B3FE4';
  colorInput2.dispatchEvent(new win.Event('change'));
  await tick();
  assert.equal(shadow.querySelector('.field-error'), null);
  assert.equal(settings.get('accentColor.custom'), '#7B3FE4');

  const fontInput = shadow.querySelector('[data-key="systemFont.font"]');
  fontInput.value = 'Arial; }';
  fontInput.dispatchEvent(new win.Event('change'));
  await tick();
  assert.match(shadow.querySelector('.field-error')?.textContent ?? '', /letters, numbers, spaces or \. _ & \+ -/);
  assert.equal(settings.get('systemFont.font'), '');

  // Switching language re-renders the active .field-error in the new language.
  settings.set('ui.language', 'ru');
  await tick();
  assert.match(shadow.querySelector('.field-error')?.textContent ?? '', /Введите название шрифта/);
  setLanguage('en');
});
