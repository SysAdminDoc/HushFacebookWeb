// The extension's service worker: wires messaging, storage, downloads, tabs, and update checks.
// Bundled by esbuild into a classic script and exposes SW globals for live checks and tests.

import { LEAVING, senderAllowedNow, trustedSender, validWorkerRequest } from './bg/requests.js';
import { deferredDirectChanges, migrateStorage, mutateStorage, rememberDirectRecovery } from './bg/storage.js';
import { deferDirectChange, directPreferenceMutation, recoverDirectPreferences } from './bg/recovery.js';
import { cancelSave, fetchSave, fromOffscreen, offscreenReport, save } from './bg/downloads.js';
import { OPEN_ALARM, installTabListeners, keepTab, openSettings, pendingOpen, releaseEarlierKeeps, showCount, sweepOpens } from './bg/tabs.js';
import { UPDATE_ALARM, checkForUpdate, checkForUpdateNow, resumeUpdateSchedule } from './bg/updates.js';

installTabListeners();

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) checkForUpdate().catch(() => {});
  if (alarm.name === OPEN_ALARM) sweepOpens().catch(() => {});
});
resumeUpdateSchedule();
releaseEarlierKeeps().catch(() => {});

// A page being left sends its let-go after the tab has moved on, from a frame that isn't the top
// one any more (Chrome 156: a new frameId, and documentLifecycle 'cached' on its way into the
// back/forward cache or 'pending_deletion' otherwise). Letting go of its tab is all such a page
// may ask.
const leavingTopFrame = (sender, message) => (
  (message?.type === 'tab:keep' && message.keep === false) || (message?.type === 'badge:count' && message.count === 0)
) && LEAVING.has(sender.documentLifecycle) && trustedSender({ ...sender, frameId: 0 });

// Only Facebook's top frame talks to the worker, with a known request shape, at a bounded rate.
// The isolated script checks the same things first; this holds even if a page gets past it.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!sender?.tab) {
    const task = fromOffscreen(sender) ? offscreenReport(message) : null;
    if (!task) return false;
    task.then(() => respond({ ok: true }), (error) => respond({ ok: false, error: String(error?.message ?? error) }));
    return true;
  }
  if (!trustedSender(sender) && !leavingTopFrame(sender, message)) {
    respond({ ok: false, error: 'that page cannot ask the extension for this' });
    return false;
  }
  if (!validWorkerRequest(message)) {
    respond({ ok: false, error: 'that extension request is not allowed' });
    return false;
  }
  if (!senderAllowedNow(sender, message.type)) {
    respond({ ok: false, error: 'too many extension requests were sent' });
    return false;
  }
  const task = message?.type === 'download'
    ? save(message, sender)
    : message?.type === 'download:cancel'
      ? cancelSave(message, sender)
    : message?.type === 'fetch-save'
      ? fetchSave(message, sender)
    : message?.type === 'storage:mutate'
      ? mutateStorage(message)
      : message?.type === 'storage:migrate'
        ? migrateStorage(message)
        : message?.type === 'storage:recover'
          ? recoverDirectPreferences()
          : message?.type === 'settings:pending'
            ? pendingOpen(sender.tab.id)
            : message?.type === 'update:check'
              ? checkForUpdateNow()
            : message?.type === 'tab:keep'
              ? keepTab(sender, message.keep)
            : message?.type === 'badge:count'
              ? Promise.resolve(showCount(sender, message.count))
      : null;
  if (!task) return false;
  task.then(
    (result) => respond({ ok: true, result: result ?? null }),
    (error) => respond({ ok: false, error: String(error?.message ?? error) }),
  );
  return true;
});

chrome.action.onClicked.addListener((tab) => {
  openSettings(tab);
});

Object.assign(globalThis, {
  checkForUpdate,
  deferDirectChange,
  deferredDirectChanges,
  directPreferenceMutation,
  migrateStorage,
  mutateStorage,
  openSettings,
  recoverDirectPreferences,
  rememberDirectRecovery,
  save,
  sweepOpens,
  validWorkerRequest,
});
