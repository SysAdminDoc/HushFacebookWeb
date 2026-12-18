// Share sheet items, as Hushfacebook does on Android: the share targets you never use, gone from
// Facebook's share sheet. Live 2026-10-11 (run 54) the sheet is a role=dialog. Its body has a row
// of Messenger contacts (a role=list with an aria-label, between Previous and Next buttons) and a
// row of targets (a role=list without one): Messenger, WhatsApp, Copy link, Group, Friend's
// profile and X, with Your story on some loads. WhatsApp and X are l.facebook.com links to wa.me
// and twitter.com, which tells them apart in any language. The others go by their English words
// for now, and their sprite icon can't help since its position moves between Facebook builds.
// Copy link always stays. Works in content mode.

import { followActive } from '../../core/env.js';

export const MARK = 'data-hfw-share';
const DELAY = 150;

// default: hidden once the switch is on. Your story shares the post to your story in one click,
// with nothing to confirm (live 2026-10-11), so it goes by default.
export const TARGETS = [
  { option: 'contacts', label: 'the row of Messenger contacts', default: false },
  { option: 'messenger', label: 'Messenger', words: ['Messenger', 'Send in Messenger'], default: false },
  { option: 'whatsapp', label: 'WhatsApp', hosts: ['wa.me', 'whatsapp.com'], words: ['WhatsApp', 'Send in WhatsApp'], default: true },
  { option: 'story', label: 'Your story', words: ['Your story', 'Share to your story'], default: true },
  { option: 'group', label: 'Group', words: ['Group', 'Share to a group'], default: false },
  { option: 'friend', label: "Friend's profile", words: ["Friend's profile", "Share to a friend's profile"], default: false },
  { option: 'x', label: 'X', hosts: ['twitter.com', 'x.com'], words: ['X'], default: true },
];

const hostMatches = (host, wanted) => host === wanted || host.endsWith(`.${wanted}`);
const clean = (text) => (text ?? '').replace(/’/g, "'").replace(/\s+/g, ' ').trim();

// Where a link really goes: the u= target of Facebook's l.php redirect, or the link itself.
export function linkHost(href, base = 'https://www.facebook.com/') {
  try {
    const url = new URL(href, base);
    const inner = /(^|\.)facebook\.com$/.test(url.hostname) && url.pathname === '/l.php' ? url.searchParams.get('u') : null;
    return new URL(inner ?? url.href).hostname;
  } catch {
    return '';
  }
}

// The target a list item in the sheet stands for, or null.
export function targetOf(item) {
  const link = item.querySelector('a[href]');
  const host = link ? linkHost(link.getAttribute('href')) : '';
  if (host) {
    const byHost = TARGETS.find((target) => target.hosts?.some((wanted) => hostMatches(host, wanted)));
    if (byHost) return byHost.option;
  }
  const control = item.querySelector('[role="button"], a, [role="link"]') ?? item;
  const words = [clean(control.getAttribute('aria-label')), clean(item.textContent)];
  return TARGETS.find((target) => target.words?.some((word) => words.includes(word)))?.option ?? null;
}

const HEADING = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
const CONTENT = '[role="list"], [role="textbox"], [contenteditable="true"]';

// The part of the sheet's body that holds element and nothing else the sheet needs: not the
// targets row, and not the box you write in or another list, should Facebook draw those in one
// block with it.
function sectionOf(element, targets) {
  const holdsMore = (block) => [...block.querySelectorAll(CONTENT)].some((other) => !element.contains(other));
  let node = element;
  while (node.parentElement && !node.parentElement.contains(targets) && !holdsMore(node.parentElement)) node = node.parentElement;
  return node;
}
const isHeading = (node) => node.matches(HEADING) || !!node.querySelector(HEADING);

const CONTROL = '[role="button"], [role="link"], a[href]';

// What goes with the contacts row when it's hidden. Live (run 57) the row's "Send in Messenger"
// heading is the box just before it, with no list, text box or control in it, and the box before
// that holds nothing but Facebook's Report Bug button, drawn beside the heading.
function headingOf(section) {
  const heading = section.previousElementSibling;
  if (!heading || !isHeading(heading) || heading.querySelector(CONTENT) || heading.querySelector(CONTROL)) return [];
  const before = heading.previousElementSibling;
  const oneButton = before && !clean(before.textContent) && before.querySelectorAll(CONTROL).length === 1 && !before.querySelector(CONTENT);
  return oneButton ? [heading, before] : [heading];
}

// A share target is a short item with one place to click, never a post or a comment, and a list
// is the sheet's row of targets only when it has at least two of them. Live (run 55) the row has
// six, each a word or two.
const MAX_TARGET_TEXT = 40;
const MIN_TARGETS = 2;
// A post dialog's comment lists can run to hundreds of items and the marker runs on every burst of
// changes, so a list far longer than the row of targets is skipped before any text is read.
const MAX_ITEMS = 16;
const isShortItem = (item) => !item.querySelector('[role="article"]') && clean(item.textContent).length <= MAX_TARGET_TEXT;

function targetsIn(list) {
  const items = list.querySelectorAll('[role="listitem"]');
  if (items.length > MAX_ITEMS) return [];
  return [...items].filter((item) => item.closest('[role="list"]') === list && isShortItem(item))
    .map((item) => [item, targetOf(item)]).filter(([, target]) => target);
}

// The row of Messenger contacts: a labeled list of buttons, above the targets and apart from them.
function contactsOf(dialog, targets) {
  return [...dialog.querySelectorAll('[role="list"][aria-label]')].find((list) =>
    !list.contains(targets) && !targets.contains(list) && !list.querySelector('[role="article"]') && list.querySelector('[role="listitem"] [role="button"]')
    && Boolean(list.compareDocumentPosition(targets) & 4)) ?? null;
}

// Marks every target in every open share sheet. Returns how many marks it added.
export function markShareSheets(doc) {
  let marked = 0;
  const wanted = new Map();
  for (const dialog of doc.querySelectorAll('[role="dialog"]')) {
    // Read only for a list that looks like the targets row, since this runs every frame a
    // dialog changes and a post's dialog can hold hundreds of headings.
    let shareHeading = null;
    const headed = () => shareHeading ??= [...dialog.querySelectorAll(HEADING)].some((heading) =>
      heading.closest('[role="dialog"]') === dialog && /^(?:Share|Share post|Share this post|Share to)$/i.test(clean(heading.textContent)));
    for (const list of dialog.querySelectorAll('[role="list"]')) {
      if (list.closest('[role="dialog"]') !== dialog) continue;
      const label = clean(list.getAttribute('aria-label'));
      // Live 2026-11-03 some loads label the row 'List of available "share to" options in the
      // unified share sheet.'
      const namedShareList = /^(?:Share to|Share targets|Share options)$/i.test(label) || /\bunified share sheet\b/i.test(label);
      const found = targetsIn(list);
      if (found.length < MIN_TARGETS) continue;
      // A localized sheet can have no English words. Share-intent endpoints distinguish its
      // WhatsApp/X controls from unrelated social profiles without guessing at translations.
      const shareIntent = found.some(([item, target]) => {
        if (target !== 'whatsapp' && target !== 'x') return false;
        try {
          const outer = new URL(item.querySelector('a[href]').getAttribute('href'), doc.location.href);
          const inner = /(^|\.)facebook\.com$/.test(outer.hostname) && outer.pathname === '/l.php' ? outer.searchParams.get('u') : null;
          const url = new URL(inner ?? outer.href);
          const hosts = TARGETS.find((entry) => entry.option === target).hosts;
          if (!['https:', 'http:'].includes(url.protocol) || !hosts.some((host) => hostMatches(url.hostname, host))) return false;
          return target === 'whatsapp'
            ? /^\/(?:send\/?)?$/.test(url.pathname) && url.searchParams.has('text')
            : /^\/intent\/(?:tweet|post)\/?$/.test(url.pathname) && (url.searchParams.has('url') || url.searchParams.has('text'));
        } catch {
          return false;
        }
      });
      const copyLink = [...list.querySelectorAll(CONTROL)].some((control) => control.closest('[role="list"]') === list
        && [clean(control.textContent), clean(control.getAttribute('aria-label'))].includes('Copy link'));
      if (label && !namedShareList && !shareIntent) continue;
      if (!namedShareList && !copyLink && !shareIntent && !headed()) continue;
      for (const [item, target] of found) wanted.set(item, target);
      const contacts = contactsOf(dialog, list);
      if (!contacts) continue;
      const section = sectionOf(contacts, list);
      for (const part of [section, ...headingOf(section)]) wanted.set(part, 'contacts');
    }
  }
  for (const item of doc.querySelectorAll(`[${MARK}]`)) if (!wanted.has(item)) item.removeAttribute(MARK);
  for (const [item, target] of wanted) {
    if (item.getAttribute(MARK) === target) continue;
    item.setAttribute(MARK, target);
    marked++;
  }
  return marked;
}

export function shareSheetCss(get) {
  const hidden = TARGETS.filter(({ option }) => get(`shareSheet.${option}`)).map(({ option }) => `[role="dialog"] [${MARK}="${option}"]`);
  return hidden.length ? `${hidden.join(',\n')} { display: none !important; }` : '';
}

// The page's next frame, before it paints. A tab in the background draws no frames, and the
// settle pass covers it there.
const frameOf = (doc, setTimer, clearTimer) => (fn) => {
  const view = doc.defaultView;
  if (typeof view?.requestAnimationFrame === 'function') {
    const id = view.requestAnimationFrame(fn);
    return () => view.cancelAnimationFrame?.(id);
  }
  const id = setTimer(fn, 0);
  return () => clearTimer(id);
};

export function createShareSheetMarker({ doc, enabled, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = clearTimeout, nextFrame = frameOf(doc, setTimer, clearTimer) }) {
  let timer = null;
  let framed = false;
  let cancelFrame = null;
  let generation = 0;
  let marked = 0;
  let discovery = null;
  let stopped = false;
  const dialogs = new Map();
  const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  const sync = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    run();
  };
  const run = () => {
    if (stopped) return;
    const on = enabled();
    for (const [dialog, observer] of dialogs) {
      if (on && dialog.isConnected && dialog.matches('[role="dialog"]')) continue;
      observer.disconnect();
      dialogs.delete(dialog);
    }
    if (!on) {
      for (const item of doc.querySelectorAll(`[${MARK}]`)) item.removeAttribute(MARK);
      return;
    }
    for (const dialog of doc.querySelectorAll('[role="dialog"]')) {
      if (dialogs.has(dialog)) continue;
      const observer = new Observer(soon);
      observer.observe(dialog, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'aria-label', 'role', 'hidden', 'aria-hidden'] });
      dialogs.set(dialog, observer);
    }
    marked += markShareSheets(doc);
  };
  const schedule = () => {
    if (!stopped) timer ??= setTimer(sync, DELAY);
  };
  // A change in a dialog is marked in the frame it shows up in, before that frame paints, so the
  // menu never draws the targets it's about to lose (#9: the whole menu showed for a moment),
  // then once more when the burst settles.
  const soon = () => {
    if (stopped) return;
    if (!framed) {
      framed = true;
      const gen = generation;
      const cancel = nextFrame(() => {
        if (stopped || gen !== generation) return;
        framed = false;
        cancelFrame = null;
        run();
      });
      cancelFrame = typeof cancel === 'function' ? cancel : null;
    }
    schedule();
  };
  const isDialog = (node) => node.nodeType === 1 && (node.matches('[role="dialog"]') || node.querySelector('[role="dialog"]'));
  const onPageHide = (event) => { if (!event.persisted) stop(); };
  const stop = () => {
    generation++;
    stopped = true;
    framed = false;
    cancelFrame?.();
    cancelFrame = null;
    if (timer !== null) clearTimer(timer);
    timer = null;
    discovery?.disconnect();
    discovery = null;
    doc.defaultView?.removeEventListener('pagehide', onPageHide);
    for (const observer of dialogs.values()) observer.disconnect();
    dialogs.clear();
    if (!enabled()) {
      for (const item of doc.querySelectorAll(`[${MARK}]`)) item.removeAttribute(MARK);
    }
  };
  return {
    start() {
      if (discovery || !doc.body) return;
      stopped = false;
      discovery = new Observer((records) => {
        if (!enabled()) return;
        // Only discovery runs across the body. Text and target attributes are watched inside
        // dialogs, so ordinary feed changes do not repeatedly rescan open share sheets.
        if (records.some((record) => record.type === 'attributes'
          ? dialogs.has(record.target) || isDialog(record.target)
          : [...record.addedNodes, ...record.removedNodes].some(isDialog))) soon();
      });
      discovery.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] });
      doc.defaultView?.addEventListener('pagehide', onPageHide);
      sync();
    },
    sync,
    schedule,
    stop,
    marked: () => marked,
  };
}

export default {
  id: 'shareSheet',
  section: 'menu',
  android: 'Share sheet items',
  title: 'Trim the share menu',
  description: "Takes the share targets you pick out of Facebook's share menu. Copy link always stays. WhatsApp and X are found in any language, the rest by their English names for now.",
  default: false,
  options: TARGETS.map(({ option, label, default: on }) => ({ key: option, type: 'toggle', label: `Hide ${label}`, default: on })),
  css: shareSheetCss,

  setup({ doc, settings, diagnostics, enabled }) {
    const marker = createShareSheetMarker({ doc, enabled });
    followActive({
      doc,
      active: enabled,
      start: () => marker.start(),
      stop: () => marker.stop(),
      update: () => marker.schedule(),
      settings,
    });
    diagnostics?.add('Share menu targets found', () => String(marker.marked()));
  },
};
