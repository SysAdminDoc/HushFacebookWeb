// The settings panel lives in a closed shadow root to keep page CSS out. Its MAIN-world code
// still shares the page's trust boundary. Changes apply at once with a toast, and
// Reset offers Undo instead of asking first.
//
// Words come in English and go through t() where they're drawn (core/i18n.js): feature titles,
// descriptions, labels and choices, action and Diagnostics row labels, and the label of a
// toast's button. A toast's message comes already in the language shown.
//
// This file is the frame: the gear, the dialog with its sidebar, search and pause switch, and
// redrawing them as settings change. What each page shows is in pages.js, what its buttons do to
// settings in panel-actions.js, and the notices in toasts.js.

import { extensionReloaded } from '../core/bridge.js';
import { language, plural, setLanguage, t } from '../core/i18n.js';
import { PAGES, SECTIONS } from '../features/sections.js';
import { h, icon } from './h.js';
import { GEAR_ICON, SLIDERS_ICON } from './icons.js';
import { trackLauncherSpot } from './launcher-place.js';
import { navigationIcon } from './navigation-icons.js';
import { createNewDots } from './new-dots.js';
import { watchPageTheme } from './page-theme.js';
import { createPages } from './pages.js';
import { createPanelActions } from './panel-actions.js';
import { startPartPicker } from './part-picker.js';
import { findFeatures, matchingAction } from './search.js';
import { panelCss } from './styles.js';
import { createToasts } from './toasts.js';

// The tests and the browser fixtures wait it out.
export { REGION_SETTLE_MS } from './toasts.js';

const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]';
const RELOAD_MARKER_KEY = 'hfw:settings-reload';
const RELOAD_MARKER_MAX_AGE_MS = 90_000;
// The pages around the feature pages (features/sections.js has those): Overview first, where
// settings open, then General and Diagnostics under a line at the end.
const OVERVIEW = { id: 'overview', title: 'Overview' };
const GENERAL = { id: 'general', title: 'General', divider: true };
const DIAGNOSTICS = { id: 'diagnostics', title: 'Diagnostics' };
const searchCount = (count) => (count === 0 ? t('No setting matches.') : plural(count, '{count} setting matches.', '{count} settings match.'));
const SEARCH_SETTLE_MS = 600;

export function mountPanel({ settings, features, log, hider, diagnostics, actions, unavailable, environment }) {
  // Inline and important, so no page rule (Custom CSS included, say div:empty) can hide the
  // panel and with it the only way to undo that rule.
  const host = h('div', { dataset: { hushfacebookWeb: 'ui' }, style: 'all: initial !important' });
  const shadow = host.attachShadow({ mode: 'closed' });
  const root = h('div', { class: 'root' });
  shadow.append(h('style', { text: panelCss }), root);
  // Light or dark with Facebook, switching while open too. Toasts and the gear live in root, so they follow.
  watchPageTheme(document, (theme) => {
    if (theme === 'light') root.dataset.theme = 'light';
    else delete root.dataset.theme;
  });

  // Groups with something in them, and the pages that have such a group. A feature's section is
  // its group; Overview and General rows name their page instead.
  const groups = SECTIONS.filter((group) => features.some((feature) => feature.section === group.id));
  const groupPage = new Map(groups.map((group) => [group.id, group.page]));
  const featurePages = PAGES.filter((page) => groups.some((group) => group.page === page.id));
  const pages = [OVERVIEW, ...featurePages, GENERAL, DIAGNOSTICS];
  // Search reads a row's group and page names from these.
  const places = [...groups, { id: OVERVIEW.id, title: OVERVIEW.title }, { id: GENERAL.id, title: GENERAL.title }];
  // A page id, or a group's page, as long as that page is shown.
  const pageOf = (id) => {
    const page = pages.some((entry) => entry.id === id) ? id : SECTIONS.find((group) => group.id === id)?.page;
    return pages.some((entry) => entry.id === page) ? page : null;
  };
  const pageFeatures = (pageId) => features.filter((feature) => groupPage.get(feature.section) === pageId);
  const pageIsNew = (pageId) => groups.some((group) => group.page === pageId && newDots.sectionIsNew(group.id));
  let current = OVERVIEW.id;
  let query = '';
  let renderedDirection = null;
  let opener = null;
  const newDots = createNewDots({ storage: environment.storage, features, log });
  // Words only a screen reader gets, set after a visible name. A control's name is its pieces end to
  // end, so they start with a no-break space (a plain one is trimmed away): NVDA read a sidebar entry
  // as "Ads and promotions4 on".
  const spoken = (text) => h('span', { class: 'visually-hidden', text: `${String.fromCharCode(160)}${text}` });
  // id: a switch beside the dot lists it in its aria-describedby, since the switch's name is its
  // aria-label and the dot's hidden "New" would go unread on Tab.
  const newDot = (id) => h('span', { class: 'new-dot', id }, spoken(t('New')));
  const drafts = new Map();
  const openHelp = new Set(); // Rows whose More was clicked open, kept across redraws.
  // Rows a search opened and Less closed again. A redraw keeps them closed until the search
  // words change or the panel opens again, so a new search (the same words typed again
  // included) opens them again.
  const closedHelp = new Set();
  // The running part picker (pickPart), or null.
  let picker = null;
  const fieldErrors = new Map();
  // Errors not drawn yet. Only those are alerts: a screen reader reads an alert each time one is
  // put on the page, and every redraw puts the field's error back.
  const freshErrors = new Set();
  const pending = new Set();
  const actionNotices = new Map();
  let preferenceSave = settings.saveStatus?.() ?? { state: 'idle', error: null, pending: [] };
  const bulkChangePending = () => pending.has('reset') || pending.has('import') || [...pending].some((key) => key.startsWith('quick:'));
  const settingValue = (key) => settings.display?.(key) ?? settings.get(key);
  const featureRows = () => diagnostics?.rows() ?? [];
  const decisions = () => diagnostics?.decisions?.() ?? [];
  const hasMenuEntry = features.some((feature) => feature.id === 'menuEntry');
  const reloadFeatureIds = new Set(features.filter((feature) => feature.reload).map((feature) => feature.id));
  const reloadKeys = [...settings.schema].filter(([, spec]) => reloadFeatureIds.has(spec.featureId)).map(([key]) => key);
  let reloadStorage = null;
  try {
    reloadStorage = environment.sessionStorage ?? globalThis.sessionStorage;
  } catch (error) {
    log.warn("Couldn't access reload recovery storage", error);
  }
  const now = environment.now ?? Date.now;
  const reloadPage = environment.reload ?? (() => globalThis.location.reload());
  const reloadValueAtLoad = (key) => settings.pageLoadValue?.(key) ?? settings.get(key);
  let reloadBaseline = new Map(reloadKeys.map((key) => [key, reloadValueAtLoad(key)]));
  let reloadPending = reloadKeys.some((key) => settings.get(key) !== reloadBaseline.get(key));

  // The gear in Facebook's top bar (launcher-place.js says where).
  const launcher = h('button', { class: 'launcher', type: 'button', onclick: () => open() }, icon(GEAR_ICON));
  const nav = h('nav');
  const main = h('main', { 'aria-labelledby': 'hfw-section-title' });
  // One element for the life of the panel, so typing keeps its place across redraws.
  const search = h('input', {
    class: 'search', type: 'search', autocomplete: 'off', spellcheck: 'false', dataset: { key: 'search' },
    oninput: (event) => { setQuery(event.target.value); main.scrollTop = 0; render(); },
  });
  // Chrome shows the box's own clear mark only while it has focus, so the panel draws one whenever
  // something is typed. It puts focus back in the box for the next search.
  const searchClear = h('button', {
    class: 'search-clear', type: 'button', hidden: true, dataset: { key: 'search-clear' },
    onclick: () => { clearSearch(); main.scrollTop = 0; render(); search.focus({ preventScroll: true }); },
  }, navigationIcon('close'));
  const searchField = h('div', { class: 'search-field' }, navigationIcon('search'), search, searchClear);
  const pauseState = h('span', { class: 'power-state', id: 'hfw-power-state' });
  // The save line changes twice on every switch flip ("Saving changes..." and back), so it's no
  // live region: a screen reader would read both after the switch says its own state. A failed
  // save is spoken through saveAlert, which holds words only while saving fails.
  const saveState = h('span', { class: 'save-state', dataset: { key: 'save-state', state: preferenceSave.state } });
  const saveAlert = h('span', { class: 'visually-hidden', role: 'status', dataset: { key: 'save-alert' } });
  // One live region for the life of the panel. The visible count is redrawn on every key, so
  // only this one speaks, and only once the count has held still for a moment.
  const searchStatus = h('p', { class: 'visually-hidden', role: 'status', dataset: { key: 'search-status' } });
  let searchStatusTimer = null;
  // Checked means running, so the switch agrees with the "On" beside it. Its name is the script
  // alone, since a screen reader says on or off after it, and the word beside it says why.
  const power = h('input', {
    class: 'switch', type: 'checkbox', role: 'switch', 'aria-label': 'HushFacebook Web', 'aria-describedby': 'hfw-power-state', dataset: { key: 'power' },
    // A pause for this tab ends with a reload, since the page started without the script's hooks.
    onchange: (event) => {
      if (settings.tabPaused && event.target.checked) {
        try {
          environment.resumeTab?.();
        } finally {
          refreshChrome();
        }
      } else {
        apply('paused', !event.target.checked);
      }
    },
  });
  // The switch and the word beside it share one pill, so On or Paused reads as the switch's state.
  const powerControl = h('label', { class: 'power' }, h('span', { class: 'power-dot', 'aria-hidden': 'true' }), pauseState, power);
  const closeButton = h('button', { class: 'icon-button', type: 'button', dataset: { key: 'close' }, onclick: () => close() }, navigationIcon('close'));
  const subtitle = h('span', { class: 'brand-subtitle' });
  const dialog = h(
    'dialog',
    { class: 'dialog', 'aria-labelledby': 'hfw-title' },
    h('header', null,
      h('div', { class: 'brand' },
        h('span', { class: 'brand-icon' }, icon(SLIDERS_ICON)),
        h('div', { class: 'brand-copy' },
          h('h2', { id: 'hfw-title', text: 'HushFacebook Web' }),
          subtitle)),
      searchField,
      h('div', { class: 'header-actions' }, powerControl, closeButton)),
    h('div', { class: 'body' }, nav, main),
    h('footer', null,
      saveState,
      saveAlert,
      h('span', { class: 'footer-version', text: `HushFacebook Web v${environment.version}` })),
    searchStatus,
  );
  // Toasts and the error notice (toasts.js). Their stacks join the dialog while it's open.
  const notices = createToasts({ environment, dialog, launcher, open, reloadFacebook, reloadPage });
  const { toasts, corner, settle, moveStacks, toast, announceReload, announceError } = notices;
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
  });
  dialog.addEventListener('close', () => {
    newDots.finish();
    announceSearch('');
    moveStacks(root);
    // The part picker's bar keeps the focus it took.
    if (picker) opener = null;
    else if (opener?.isConnected && !opener.hidden && opener !== document.body && opener !== document.documentElement) opener.focus({ preventScroll: true });
    else if (!launcher.hidden) launcher.focus({ preventScroll: true });
    opener = null;
  });
  // While a notice is up in the open panel, a control Tab scrolls to stops above the notices
  // (styles.js pads main's scrolling by --notice-room). It's kept at how far up the page they
  // reach now, so two notices, or one that wraps on a phone, count in full.
  const Resize = document.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
  const measureNotices = () => {
    const tops = [toasts.box, corner.box].filter((box) => box.parentNode === dialog && box.querySelector('.toast')).map((box) => box.getBoundingClientRect().top);
    if (!tops.length) return;
    const room = main.getBoundingClientRect().bottom - Math.min(...tops) + 16;
    dialog.style.setProperty('--notice-room', `${Math.max(0, Math.ceil(room))}px`);
  };
  if (Resize) {
    const watch = new Resize(measureNotices);
    for (const el of [toasts.box, corner.box, main]) watch.observe(el);
  }
  // The sideways page row of a narrow panel fades at an edge with more pages past it, so a phone
  // shows there's more to scroll to. Right to left counts scrollLeft down from 0.
  const markNavEdges = () => {
    const max = nav.scrollWidth - nav.clientWidth;
    const rtl = root.getAttribute('dir') === 'rtl';
    const scrolled = rtl ? -nav.scrollLeft : nav.scrollLeft;
    const before = max > 1 && scrolled > 1;
    const after = max > 1 && scrolled < max - 1;
    nav.toggleAttribute('data-more-left', rtl ? after : before);
    nav.toggleAttribute('data-more-right', rtl ? before : after);
  };
  nav.addEventListener('scroll', markNavEdges, { passive: true });
  if (Resize) new Resize(markNavEdges).observe(nav);
  // What the page builders (pages.js) and the actions behind their buttons (panel-actions.js) use
  // of the panel. The getters are state the panel replaces as it goes, so it's read when needed.
  const panel = {
    settings, features, log, hider, diagnostics, actions, unavailable, environment, root, shadow, dialog,
    groups, pages, featurePages, pageFeatures, pageIsNew, newDots, newDot, drafts, openHelp, closedHelp,
    fieldErrors, freshErrors, pending, actionNotices, settingValue, bulkChangePending, featureRows, decisions,
    render, refreshChrome, toast, announceError, showPage, showSetting, reloadFacebook,
    get query() { return query; },
    get current() { return current; },
    get preferenceSave() { return preferenceSave; },
    get lastErrorNotice() { return notices.lastErrorNotice; },
  };
  const panelActions = createPanelActions(panel);
  const { fileInput, apply, copyReport, supersedeUndo } = panelActions;
  const {
    pageView, resultsView, reloadCard, overviewView, generalView, diagnosticsView, overviewRows, generalRows,
    nearestLinkAction, refreshHiddenCard, refreshStatuses,
  } = createPages(panel, panelActions);
  dialog.append(fileInput);
  root.append(launcher, dialog, toasts.box, corner.box);
  document.body.append(host);
  settle();
  const launcherSpot = trackLauncherSpot({ button: launcher, host, doc: document, router: environment.router });

  // The language chosen under General, for the panel and every toast after it. The parts drawn
  // once get their words again here; render() redraws the rest.
  function syncLanguage() {
    setLanguage(settingValue('ui.language'));
    const shown = language();
    root.setAttribute('lang', shown.lang);
    root.setAttribute('dir', shown.dir);
    launcher.setAttribute('aria-label', t('Open HushFacebook Web settings'));
    launcher.title = t('HushFacebook Web settings');
    nav.setAttribute('aria-label', t('Settings pages'));
    search.placeholder = t('Find a setting');
    search.setAttribute('aria-label', t('Find a setting'));
    searchClear.setAttribute('aria-label', t('Clear search'));
    searchClear.title = t('Clear search');
    closeButton.setAttribute('aria-label', t('Close settings'));
    closeButton.title = t('Close settings');
    subtitle.textContent = t('Settings');
  }
  syncLanguage();

  // ---- views ----

  function showPage(pageId) {
    clearSearch();
    current = pageId;
    main.scrollTop = 0;
    render();
    revealCurrentPage();
  }

  // Pages have no heading on screen, so the sideways page row of a narrow panel keeps the
  // current page in view. The upright sidebar already shows it, so nothing moves there.
  function revealCurrentPage() {
    nav.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    markNavEdges();
  }

  function clearSearch() {
    setQuery('');
    search.value = '';
  }

  // Spaces and capitals don't make a new search.
  function setQuery(value) {
    const words = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();
    if (words(value) !== words(query)) closedHelp.clear();
    query = value;
    searchClear.hidden = value === '';
  }

  // A search result's link: opens its page with that row's control focused, or the row's button
  // the words typed name (Reset, Restore). Help the result showed open stays open there.
  function showSetting(setting, result) {
    for (const button of result?.querySelectorAll('.more[aria-expanded="true"]') ?? []) openHelp.add(button.dataset.key.slice('more:'.length));
    const focusKey = matchingAction(setting, query) ?? setting.focusKey ?? setting.id;
    clearSearch();
    current = pageOf(setting.section) ?? current;
    main.scrollTop = 0;
    render();
    revealCurrentPage();
    const control = main.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    control?.scrollIntoView?.({ block: 'center' });
    control?.focus({ preventScroll: true });
  }

  // The page's name labels the main region for screen readers. On screen the sidebar already
  // says where you are, so the options start right under the top bar.
  function pageTitle(title) {
    return h('h3', { class: 'visually-hidden', id: 'hfw-section-title', text: title });
  }

  function navButton(page, searching) {
    const list = pageFeatures(page.id);
    const on = list.filter((feature) => settingValue(feature.id) === true).length;
    return h('button', {
      type: 'button', dataset: { key: `nav:${page.id}` },
      'aria-current': !searching && page.id === current ? 'page' : null,
      onclick: () => showPage(page.id),
    },
    navigationIcon(page.id),
    h('span', { class: 'nav-title', text: t(page.title) }),
    pageIsNew(page.id) ? newDot() : null,
    on ? h('span', { class: 'nav-count' }, h('span', { 'aria-hidden': 'true', text: String(on) }), spoken(t('{count} on', { count: on }))) : null);
  }

  function render() {
    const direction = root.getAttribute('dir');
    const directionChanged = renderedDirection !== null && renderedDirection !== direction;
    renderedDirection = direction;
    const focused = shadow.activeElement;
    const focusedKey = focused?.dataset?.key;
    const neighbors = focusedKey ? neighborKeys(focused) : [];
    const selection = typeof focused?.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
    const scrollTop = main.scrollTop;
    const navScroll = [nav.scrollLeft, nav.scrollTop];
    const searching = query.trim() !== '';
    power.disabled = bulkChangePending();
    nav.replaceChildren(h('div', { class: 'nav-label', text: t('Settings') }), ...pages.flatMap((page) => [
      page.divider ? h('hr') : null,
      navButton(page, searching),
    ]).filter(Boolean));
    if (searching) {
      const found = findFeatures([...features, ...overviewRows(), ...generalRows()], places, query);
      main.replaceChildren(
        pageTitle(t('Search')),
        ...(reloadPending ? [reloadCard()] : []),
        // No results have their own message, so the count shows only over a list.
        ...(found.length ? [h('p', { class: 'search-count', text: searchCount(found.length) })] : []),
        ...resultsView(found));
      announceSearch(searchCount(found.length));
    } else {
      announceSearch('');
      for (const group of groups) if (group.page === current) newDots.visit(group.id);
      const page = pages.find((entry) => entry.id === current);
      const views = { overview: overviewView, general: generalView, diagnostics: diagnosticsView };
      main.replaceChildren(
        pageTitle(t(page.title)),
        ...(reloadPending ? [reloadCard()] : []),
        ...(views[current] ?? (() => pageView(current)))());
    }
    freshErrors.clear();
    main.scrollTop = scrollTop;
    nav.scrollLeft = navScroll[0];
    nav.scrollTop = navScroll[1];
    markNavEdges();
    // Horizontal scroll offsets change sign in RTL. Keep the selected section in view
    // when a language change mirrors the panel, while preserving normal redraw scroll.
    if (directionChanged) nav.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (focusedKey) {
      const replacement = root.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`) ?? nearestLinkAction(focusedKey);
      replacement?.focus({ preventScroll: true });
      if (selection && replacement?.setSelectionRange) replacement.setSelectionRange(...selection);
      // Gone with its card (a Retry that worked, Dismiss): the nearest control still there, or
      // the page's own button in the sidebar, so focus doesn't fall out to Facebook's page.
      if (!shadow.activeElement) {
        for (const key of neighbors) {
          root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
          if (shadow.activeElement) break;
        }
        if (!shadow.activeElement) nav.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
      }
    }
  }

  // The keyed controls around one, nearest first: a few after it, then a few before it.
  function neighborKeys(focused) {
    const keyed = [...root.querySelectorAll('[data-key]')].filter((node) => node.matches(FOCUSABLE));
    const at = keyed.indexOf(focused);
    if (at < 0) return [];
    return [...keyed.slice(at + 1, at + 6), ...keyed.slice(Math.max(0, at - 5), at).reverse()].map((node) => node.dataset.key);
  }

  // Speaks the count once typing has settled, and not again while it stays the same. Leaving
  // the search clears it without a word.
  function announceSearch(text) {
    clearTimeout(searchStatusTimer);
    if (!text) {
      searchStatus.textContent = '';
      return;
    }
    searchStatusTimer = setTimeout(() => {
      if (dialog.open && searchStatus.textContent !== text) searchStatus.textContent = text;
    }, SEARCH_SETTLE_MS);
  }

  function refreshChrome() {
    const paused = settingValue('paused') === true;
    power.checked = !paused;
    pauseState.textContent = t(settings.tabPaused ? 'Paused in this tab' : paused ? 'Paused' : 'On');
    powerControl.title = pauseState.textContent;
    powerControl.dataset.state = settings.tabPaused || paused ? 'paused' : 'on';
    // Settings in your account menu can stand in for the button, unless it couldn't start or
    // stopped working.
    const inMenu = hasMenuEntry && settings.enabled('menuEntry') && settings.get('menuEntry.hideButton') === true && !unavailable.has('menuEntry');
    launcher.hidden = settings.get('ui.launcher') !== true || inMenu;
    launcherSpot.update();
  }

  // Each line is only written when what it says changes: writing the same words into the live
  // region can read them out again, and every change from any tab comes through here.
  function refreshSaveState() {
    const reloaded = extensionReloaded(environment.storage);
    const state = reloaded ? 'error' : preferenceSave.state;
    const text = t(reloaded
      ? 'Extension updated. Reload the page to save.'
      : state === 'saving'
        ? 'Saving changes...'
        : state === 'error'
          ? "Changes couldn't be saved. Open General to retry."
          : 'Changes apply as you go.');
    if (saveState.dataset.state !== state) saveState.dataset.state = state;
    if (saveState.textContent !== text) saveState.textContent = text;
    const spoken = state === 'error' ? text : '';
    if (saveAlert.textContent !== spoken) saveAlert.textContent = spoken;
  }

  // ---- actions ----

  function reloadFacebook() {
    const timestamp = now();
    const searchQuery = query.trim();
    const marker = searchQuery
      ? { page: 'find', section: current, query, timestamp }
      : { page: current, timestamp };
    try {
      reloadStorage?.setItem(RELOAD_MARKER_KEY, JSON.stringify(marker));
    } catch (error) {
      log.warn("Couldn't remember which settings page to reopen", error);
    }
    reloadPage();
  }

  function reopenAfterReload() {
    if (!reloadStorage) return;
    let marker;
    try {
      const saved = reloadStorage.getItem(RELOAD_MARKER_KEY);
      if (saved === null) return;
      // One shot even when the value is old or malformed, and clear before opening so a
      // failing page can't get stuck reopening the panel on every reload.
      reloadStorage.removeItem(RELOAD_MARKER_KEY);
      marker = JSON.parse(saved);
    } catch (error) {
      log.warn("Couldn't reopen settings after the reload", error);
      return;
    }
    if (typeof marker?.timestamp !== 'number' || !Number.isFinite(marker.timestamp)) return;
    const age = now() - marker.timestamp;
    if (age < 0 || age >= RELOAD_MARKER_MAX_AGE_MS) return;
    if (marker.page === 'find') {
      if (pageOf(marker.section) && typeof marker.query === 'string' && marker.query.trim()) open(marker.section, marker.query);
      return;
    }
    if (pageOf(marker.page)) open(marker.page);
  }

  // ---- open, close, live updates ----

  // sectionId: a page, or a group, which opens its page scrolled to it.
  function open(sectionId, searchQuery) {
    stopPicking();
    // Every opening is a fresh look, so a Less from before shows its row open again.
    closedHelp.clear();
    const pageId = sectionId ? pageOf(sectionId) : null;
    if (pageId) {
      if (pageId !== current || query) main.scrollTop = 0;
      current = pageId;
      if (typeof searchQuery === 'string' && searchQuery.trim()) {
        setQuery(searchQuery);
        search.value = searchQuery;
      } else {
        clearSearch();
      }
    }
    if (!dialog.open) {
      opener = shadow.activeElement ?? document.activeElement;
      newDots.start();
    }
    render();
    moveStacks(dialog);
    if (!dialog.open) dialog.showModal();
    revealCurrentPage();
    if (pageId && pageId !== sectionId && !query) main.querySelector(`[data-group="${CSS.escape(sectionId)}"]`)?.scrollIntoView?.({ block: 'start' });
    closeButton.focus({ preventScroll: true });
  }

  function close() {
    dialog.close();
  }

  // Hide parts of the page (ctx.pickPart): the panel steps aside while the picker runs and comes
  // back when it's cancelled. A save leaves the page in view, with the feature's own notice.
  // section: the page or group to come back to.
  function pickPart({ section = 'layout', rules, onSave }) {
    stopPicking();
    // Where a cancel goes back to: the button that started it, in the search it was found in.
    const from = { key: shadow.activeElement?.dataset?.key, query };
    // Closed first, since nothing outside a modal dialog can take focus while it's open.
    close();
    const handle = startPartPicker({
      root, host, doc: document, win: document.defaultView, rules, onSave,
      onEnd: ({ saved }) => {
        if (picker !== handle) return;
        picker = null;
        if (!saved) {
          open(section, from.query);
          if (from.key) root.querySelector(`[data-key="${CSS.escape(from.key)}"]`)?.focus();
        } else if (!launcher.hidden) launcher.focus({ preventScroll: true });
      },
    });
    picker = handle;
  }

  function stopPicking() {
    const running = picker;
    picker = null;
    running?.stop();
  }

  settings.subscribe(() => {
    supersedeUndo();
    syncLanguage();
    refreshSaveState();
    refreshChrome();
    reloadPending = reloadKeys.some((key) => settings.get(key) !== reloadBaseline.get(key));
    if (dialog.open) render();
  });
  settings.whenLoaded(() => {
    syncLanguage();
    refreshSaveState();
    refreshChrome();
    reloadBaseline = new Map(reloadKeys.map((key) => [key, reloadValueAtLoad(key)]));
    reloadPending = reloadKeys.some((key) => settings.get(key) !== reloadBaseline.get(key));
    if (dialog.open) render();
  });
  settings.onSaveStatus?.((status) => {
    preferenceSave = status;
    supersedeUndo();
    refreshSaveState();
    refreshChrome();
    if (dialog.open) render();
  });

  let renderQueued = false;
  const refreshDiagnostics = () => {
    refreshStatuses();
    if (!dialog.open || current !== 'diagnostics' || renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (dialog.open && current === 'diagnostics') render();
    });
  };
  log.subscribe((entry, detail) => {
    if (entry.level === 'error') announceError(entry, false, null, detail ?? null);
    refreshDiagnostics();
  });
  hider?.subscribe(refreshDiagnostics);
  diagnostics?.subscribe(refreshDiagnostics);
  hider?.subscribe(refreshHiddenCard);
  diagnostics?.subscribe(refreshHiddenCard);
  environment.storage?.onStatus?.(() => {
    if (extensionReloaded(environment.storage)) {
      announceReload();
      refreshSaveState();
    }
    if (dialog.open) render();
  });
  const earlier = log.entries().findLast((entry) => entry.level === 'error');
  if (earlier) announceError(earlier);

  refreshSaveState();
  refreshChrome();
  // For changes from outside the settings: a feature that stopped, the extension's update notice.
  const refresh = () => {
    refreshChrome();
    if (dialog.open) render();
  };
  reopenAfterReload();
  // For notices from the page. reload: true is the one reload notice (the message isn't used),
  // put back even after a dismiss, since what the person just did needed it.
  const notice = (message, options) => (options?.reload ? announceReload(true) : toast(message, options));
  return { open, close, toast: notice, refresh, copyReport, pickPart };
}
