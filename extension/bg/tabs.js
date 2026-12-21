// Toolbar button opening flow, per-tab badges, and Memory Saver keep-tab management.

import { isRecord as isStorageRecord } from '../../src/core/storage-schema.js';
import { FACEBOOK, LEAVING, hostOf, sessionRecords } from './requests.js';
import { cleanupTabDownloads } from './downloads.js';

export const UPDATE_KEY = 'extensionUpdate';

const tellTab = (tabId) => chrome.tabs.sendMessage(tabId, { type: 'open-settings' }, { frameId: 0 });

// A panel the toolbar button asked for in a tab that's still loading, by tab id: { at, opener },
// opener being the tab clicked on when the button opened a new one. The page asks for it as its
// script starts ('settings:pending'), which starts the worker again if Chrome stopped it while the
// tab loaded, and the record is in storage.session, so the panel still opens, once. Nothing
// listens to other tabs. A tab that hasn't asked within OPEN_WAIT gets a "!" on the button and a
// tooltip saying the settings didn't open.
const OPENS_KEY = 'hushfacebookWeb.pendingOpens';
const OPEN_WAIT = 60 * 1000;
const OPEN_ALARM = 'open-settings-wait';
const OPEN_FAILED = "HushFacebook Web settings didn't open in this tab. Reload Facebook, then click again.";
const changeOpens = sessionRecords(OPENS_KEY, { keptFor: OPEN_WAIT * 2, kept: 8 });
const waiting = (record, now) => now - record.at >= 0 && now - record.at < OPEN_WAIT;

// The alarm goes off when the oldest record runs out of time.
function armOpenAlarm(records) {
  const ends = Object.values(records).map((record) => record.at + OPEN_WAIT);
  return ends.length ? chrome.alarms.create(OPEN_ALARM, { when: Math.min(...ends) + 1000 }) : undefined;
}

// What the toolbar button says on one Facebook tab, the first that applies: "!" when the settings
// didn't open there, NEW for a newer release (the text every tab shares, so the tab sets none of
// its own), then how many posts were hidden on its page, 999+ past 999. Saved in storage.session
// by tab id as { failed, count, document, at }, document being the page (documentId, none in
// Firefox) that sent the count, so a page left late can't take the count of the page after it
// off the button. Chrome forgets a tab's badge when the tab closes, and so does this.
const BADGES_KEY = 'hushfacebookWeb.tabBadges';
const UPDATE_COLOR = '#9D70EB';
const FAILED_COLOR = '#DA0018';
const COUNT_COLOR = '#5F6368';
const changeBadges = sessionRecords(BADGES_KEY, { keptFor: Infinity, kept: 128 });
const countText = (count) => (count > 999 ? '999+' : count > 0 ? String(count) : null);

async function newerShown() {
  try {
    return await chrome.action.getBadgeText({}) === 'NEW';
  } catch {
    return false;
  }
}

// A tab with no text of its own shows NEW when there is one, in NEW's color. The tooltip goes
// with the badge: Chrome drops both when the tab loads a page, and a "!" that comes back with
// the next page's count has to say why again.
async function paintBadge(tabId, record) {
  const failed = record?.failed === true;
  const text = failed ? '!' : record?.count > 0 && !(await newerShown()) ? countText(record.count) : null;
  const color = failed ? FAILED_COLOR : text ? COUNT_COLOR : UPDATE_COLOR;
  const title = failed ? OPEN_FAILED : chrome.runtime.getManifest().action?.default_title ?? 'HushFacebook Web settings';
  await Promise.allSettled([
    (async () => chrome.action.setBadgeText({ tabId, text }))(),
    (async () => chrome.action.setBadgeBackgroundColor({ tabId, color }))(),
    (async () => chrome.action.setTitle({ tabId, title }))(),
  ]);
}

// A badge whose record can't be read or saved is still painted, without the count. One with
// nothing to show is painted but not kept, so clicks and pages with nothing hidden don't fill
// the list and push out tabs that have something. Dropping it loses nothing: a page being left
// only ever sends 0, which can't take anything off a tab that shows nothing.
function changeBadge(tabId, change) {
  return changeBadges(async (records) => {
    const record = change(records[tabId]);
    if (record === null) return false;
    const next = { ...record, at: Date.now() };
    if (next.failed === true || next.count > 0) records[tabId] = next;
    else delete records[tabId];
    await paintBadge(tabId, next);
    return true;
  });
}

// The button for one tab: a "!" and why, or back to how it is everywhere else.
async function showOpenFailed(tabId, failed) {
  await changeBadge(tabId, (record) => ({ ...record, failed })).catch(() => paintBadge(tabId, { failed }));
}

// A page's hidden count. A page Chrome is prerendering isn't the tab's page yet, and one being
// left only takes its own count off, never the count of the page that came after it. It may send
// nothing but 0 here too, whatever frame it asks from: the page after it keeps no record while
// it shows nothing, so no record is no proof the tab moved on.
function showCount(sender, count) {
  if (sender.documentLifecycle === 'prerender') return false;
  const page = sender.documentId ?? null;
  const leaving = LEAVING.has(sender.documentLifecycle);
  if (leaving && count !== 0) return false;
  return changeBadge(sender.tab.id, (record) => (
    leaving && record && record.document !== page ? null : { ...record, document: page, count }
  ));
}

function rememberOpen(tabId, opener) {
  return changeOpens(async (records) => {
    records[tabId] = opener === undefined ? { at: Date.now() } : { at: Date.now(), opener };
    await armOpenAlarm(records);
  });
}

// The page's ask: true once for a tab the button is waiting on.
async function pendingOpen(tabId) {
  const found = await changeOpens(async (records) => {
    const record = records[tabId];
    delete records[tabId];
    return record && (waiting(record, Date.now()) ? 'open' : 'late');
  });
  if (found === 'late') await showOpenFailed(tabId, true);
  return found === 'open';
}

// A new tab's page can start and ask before its record is saved. When its script is already
// there, it hears now. In the queue, so its own ask can't open the panel a second time.
function openIfStarted(tabId) {
  return changeOpens(async (records) => {
    if (!records[tabId]) return false;
    try {
      await tellTab(tabId);
    } catch {
      return false;
    }
    delete records[tabId];
    return true;
  });
}

async function sweepOpens(now = Date.now()) {
  const late = await changeOpens(async (records) => {
    const gone = Object.keys(records).filter((name) => !waiting(records[name], now));
    for (const name of gone) delete records[name];
    await armOpenAlarm(records);
    return gone.map(Number);
  });
  await Promise.all(late.map((tabId) => showOpenFailed(tabId, true)));
}

// The toolbar button. On Facebook it opens the panel. A Facebook tab opened before the
// extension was there has no script yet, so it reloads first. Anywhere else, Facebook opens in
// a new tab with the panel up. activeTab lets the click see the tab's address. A click while
// the tab it asked for is still loading goes to that one: no second reload or new tab, and the
// panel opens there now if its script is up but never heard (a worker stopped in between).
async function openSettings(tab) {
  const now = Date.now();
  const pending = await changeOpens(async (records) => Object.keys(records)
    .find((name) => waiting(records[name], now) && (Number(name) === tab.id || records[name].opener === tab.id)));
  if (pending !== undefined) {
    const id = Number(pending);
    if (id !== tab.id) await chrome.tabs.update(id, { active: true }).catch(() => {});
    return await openIfStarted(id) ? 'opened' : 'waiting';
  }
  await showOpenFailed(tab.id, false);
  if (!FACEBOOK.includes(hostOf(tab.url)?.hostname)) {
    const opened = await chrome.tabs.create({ url: 'https://www.facebook.com/', index: tab.index + 1 });
    await rememberOpen(opened.id, tab.id);
    await openIfStarted(opened.id);
    return 'new tab';
  }
  try {
    await tellTab(tab.id);
    return 'opened';
  } catch {
    await rememberOpen(tab.id);
    await chrome.tabs.reload(tab.id);
    return 'reloaded';
  }
}

// Keep your place keeps its tab from Memory Saver while it's on (tabs.update's autoDiscardable,
// which needs no permission) and lets it go when it's off or the page is left. A closed tab takes
// the setting with it. False where the browser has no such setting or the tab is gone, and for a
// page that's still being prerendered, which isn't the tab's page yet. True only once the tab
// Chrome hands back says so.
// Each kept tab is recorded with the page (documentId, none in Firefox) that kept it, so a page
// let go late can't undo the hold of the page that came after it. The records are saved in
// storage.local, since the tab stays kept when the extension is updated, reloaded or turned off
// and on (live, Chrome 156, for a reload), and the old pages can't let go after that.
const KEPT_TABS_KEY = 'hushfacebookWeb.keptTabs';
const KEPT_SESSION_KEY = 'hushfacebookWeb.keptTabsSession';
const changeKeptTabs = sessionRecords(KEPT_TABS_KEY, { keptFor: Infinity, kept: 64, area: 'local' });
const WORKER_STARTED = Date.now();
async function keepTab(sender, keep) {
  if (sender.documentLifecycle === 'prerender') return false;
  const tabId = sender.tab.id;
  const page = sender.documentId ?? null;
  const apply = async () => {
    try {
      const tab = await chrome.tabs.update(tabId, { autoDiscardable: !keep });
      return tab?.autoDiscardable === !keep;
    } catch {
      return false; // No such setting in this browser, or the tab is gone.
    }
  };
  // skipped: a let-go that met a newer page's hold, which changes nothing. answer: what the
  // browser said, once it was asked.
  let skipped = false;
  let answer;
  return changeKeptTabs(async (records, persist) => {
    if (!keep && records[tabId] && records[tabId].document !== page) {
      skipped = true;
      return true;
    }
    if (keep) {
      records[tabId] = { document: page, at: Date.now() };
      await persist();
    } else {
      delete records[tabId];
    }
    answer = await apply();
    if (keep && !answer) delete records[tabId];
    return answer;
  }).catch((error) => {
    // Past either of those only the last save failed, so the answer stands: a newer page's hold
    // isn't undone and a hold the browser made isn't reported as lost. Before them, a let-go
    // whose records can't be read or saved still lets go. A page leaving won't ask again, and a
    // tab Memory Saver may discard is the browser's own default.
    if (skipped) return true;
    if (answer !== undefined) return answer;
    if (keep) throw error;
    return apply();
  });
}

// storage.session is emptied whenever the extension is updated, reloaded or turned off and on,
// and when the browser starts again, so a worker that finds no mark there is the first since,
// and lets go of every tab kept before it started. Ids from before a browser start may be other
// tabs by now, which the browser has discardable already. The mark goes first, so a worker
// stopped partway leaves the rest for the next such start rather than letting go of tabs kept
// since.
async function releaseEarlierKeeps() {
  const session = chrome.storage.session;
  if (!session?.get) return;
  const { [KEPT_SESSION_KEY]: marked } = await session.get(KEPT_SESSION_KEY);
  if (marked) return;
  await session.set({ [KEPT_SESSION_KEY]: true });
  const { [KEPT_TABS_KEY]: saved } = await chrome.storage.local.get(KEPT_TABS_KEY);
  if (!isStorageRecord(saved) || !Object.keys(saved).length) return;
  await changeKeptTabs(async (records) => {
    const earlier = Object.keys(records).filter((id) => !(records[id]?.at >= WORKER_STARTED));
    await Promise.all(earlier.map((id) => chrome.tabs.update(Number(id), { autoDiscardable: true }).catch(() => {})));
    for (const id of earlier) delete records[id];
  });
}

export function installTabListeners() {
  chrome.tabs.onRemoved.addListener((tabId) => {
    cleanupTabDownloads(tabId).catch(() => {});
    changeOpens(async (records) => {
      delete records[tabId];
    }).catch(() => {});
    changeKeptTabs(async (records) => {
      delete records[tabId];
    }).catch(() => {});
    changeBadges(async (records) => {
      delete records[tabId];
    }).catch(() => {});
  });
}

export {
  OPEN_ALARM,
  UPDATE_COLOR,
  changeBadges,
  paintBadge,
  showCount,
  pendingOpen,
  sweepOpens,
  openSettings,
  keepTab,
  releaseEarlierKeeps,
};
