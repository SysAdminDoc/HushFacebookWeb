// Media downloads (chrome.downloads) and offscreen fbcdn.net fetch-save coordination.

import { isRecord as isStorageRecord } from '../../src/core/storage-schema.js';
import { pause, savable, sessionRecords, validFilename } from './requests.js';

const DOWNLOADS_KEY = 'hushfacebookWeb.downloads';
const DOWNLOADS_KEPT = 64;
const DOWNLOAD_KEPT_FOR = 24 * 60 * 60 * 1000;

const changeDownloads = sessionRecords(DOWNLOADS_KEY, { keptFor: DOWNLOAD_KEPT_FOR, kept: DOWNLOADS_KEPT });

async function downloadState(id) {
  const [item] = await chrome.downloads.search({ id });
  const state = item?.state ?? 'interrupted';
  return state === 'interrupted' ? { id, state, error: String(item?.error || 'the download stopped') } : { id, state };
}

// A download this extension started for the url since the record was made, and that no other
// record has: what a worker stopped between asking Chrome and writing down the id leaves.
async function startedFor(record, records) {
  const taken = new Set(Object.values(records).map((other) => other.id));
  const items = await chrome.downloads.search({ url: record.url, startedAfter: new Date(record.at - 1000).toISOString() });
  return items.find((item) => item.byExtensionId === chrome.runtime.id && !taken.has(item.id))?.id;
}

// The key of the record a download belongs to. When none has its id, the same match from the
// download's side: a record with no id yet for its url, made before this extension started it.
// That's one whose page didn't ask again to take it up, closed or moved on.
async function recordFor(id, records) {
  const key = Object.keys(records).find((name) => records[name].id === id);
  if (key || !Object.values(records).some((record) => record.id === undefined)) return key;
  const [item] = await chrome.downloads.search({ id });
  if (item?.byExtensionId !== chrome.runtime.id) return undefined;
  return Object.keys(records).find((name) => records[name].id === undefined
    && records[name].url === item.url && Date.parse(item.startTime) > records[name].at - 1000);
}

const ownedBy = (record, sender) => record.tab === sender.tab.id && record.document === (sender.documentId ?? null);

// A save from a private window. Firefox files a download in the normal session unless it's told
// otherwise. Chrome has no such option: it files the download under the profile this worker runs
// in, which is the normal one (spanning mode, DownloadsDownloadFunction in Chromium's
// downloads_api.cc). So there the download comes off the browser's list once it ends, and the
// file stays where it was saved. Erasing one still going would cancel it.
const GECKO = chrome.runtime.getURL?.('')?.startsWith('moz-extension:') === true;
const unlist = (record, id) => {
  if (record?.secret && !GECKO && Number.isInteger(id)) chrome.downloads.erase({ id }).catch(() => {});
};

// Starts a download and answers once the browser has it: { id, state, error }. A page that sends
// a key hears later how it ended ('download-state'), and the same key again gets the download
// already started for it, not a second one. Only 'complete' means saved.
async function save({ url, name, key }, sender) {
  if (!savable(url)) throw new Error('that address is not a Facebook file');
  if (!validFilename(name)) throw new Error('that file name is not safe');
  const secret = sender?.tab?.incognito === true;
  // The page cannot prove a remote file's size. chrome.downloads owns and reports the transfer.
  const start = () => chrome.downloads.download({
    url, filename: name, saveAs: false, conflictAction: 'uniquify', ...(secret && GECKO ? { incognito: true } : {}),
  });
  if (!key || !sender?.tab) return downloadState(await start());
  return changeDownloads(async (records, persist) => {
    let record = Object.hasOwn(records, key) ? records[key] : undefined;
    if (record && (!ownedBy(record, sender) || record.url !== url)) throw new Error('that download belongs to another page');
    if (record?.ended) {
      delete records[key];
      return { id: record.id, ...record.ended };
    }
    if (record?.id === undefined) {
      const earlier = record ? await startedFor(record, records) : undefined;
      if (!record) {
        record = { tab: sender.tab.id, document: sender.documentId ?? null, url, at: Date.now(), ...(secret ? { secret: true } : {}) };
        records[key] = record;
        await persist();
      }
      try {
        record.id = earlier ?? await start();
      } catch (error) {
        delete records[key];
        await persist();
        throw error;
      }
    }
    // It can end before this records the id, and then onChanged finds no record to tell.
    const answer = await downloadState(record.id);
    if (answer.state !== 'in_progress') {
      delete records[key];
      unlist(record, record.id);
    }
    return answer;
  });
}

// Only the page that started a download can cancel it. A fetch-save still fetching stops there,
// and one the browser has stops both its download and the file the offscreen document holds.
function cancelSave({ key }, sender) {
  return changeDownloads(async (records) => {
    const record = Object.hasOwn(records, key) ? records[key] : undefined;
    if (!record || !ownedBy(record, sender)) return { cancelled: false };
    delete records[key];
    if (fetchRecord(record)) stopJob(record.job);
    const id = record.id ?? (record.url === undefined ? undefined : await startedFor(record, records));
    if (id === undefined) return { cancelled: fetchRecord(record) };
    await chrome.downloads.cancel(id).catch(() => {});
    unlist(record, id);
    return { cancelled: true };
  });
}

// Registered as the worker starts, so a download that ends while Chrome had the worker stopped
// starts it again and still reaches its page.
chrome.downloads.onChanged.addListener((delta) => {
  const state = delta?.state?.current;
  if (state !== 'complete' && state !== 'interrupted') return;
  changeDownloads(async (records) => {
    const key = await recordFor(delta.id, records);
    if (!key) return;
    const record = records[key];
    const { tab, document } = record;
    const error = state === 'interrupted' ? String(delta.error?.current || 'the download stopped') : undefined;
    // One whose id was never written down is a save whose worker stopped mid-answer, so its page
    // may still be asking again. That ask gets this end rather than starting a second file.
    if (record.id === undefined && tab !== null) records[key] = { ...record, id: delta.id, ended: error ? { state, error } : { state } };
    else delete records[key];
    unlist(record, delta.id);
    // The browser has the whole file now, or never will, so the offscreen copy can go.
    if (fetchRecord(record)) stopJob(record.job);
    // A private window closed while it saved: only the list was left to tidy.
    if (tab === null) return;
    const message = { type: 'download-state', key, state };
    if (error) message.error = error;
    // A page that's gone or moved on hears nothing, and the browser keeps the file all the same.
    chrome.tabs.sendMessage(tab, message, document ? { documentId: document } : { frameId: 0 }).catch(() => {});
  }).catch(() => {});
});

// The extension's own fetch (Chrome). A photo, or a video's picture and sound, is fetched in an
// offscreen document rather than in Facebook's page, so Facebook's scripts never see a second
// fetch. The document cleans the JPEG or joins the video and holds it at a blob: address, and
// chrome.downloads saves that like any other download, under the same record, cancel and
// private-window rules. Pages only ever send fbcdn.net addresses. The blob: one comes from the
// offscreen document alone.
//
// The fetch can take minutes, longer than Chrome lets one answer keep a worker running, so the
// page hears straight away that it started ({ state: 'fetching' }) and its end comes as a
// download's does. The record { tab, document, source, name, job, at } takes the blob: address
// as its url once the document has the file, and the download's id after that.
const OFFSCREEN_PAGE = 'offscreen.html';
const OFFSCREEN_TARGET = 'hushfacebook-web:offscreen';
const FBCDN_ORIGINS = ['https://*.fbcdn.net/*'];
const offscreenAddress = () => chrome.runtime.getURL(OFFSCREEN_PAGE);
const fetchRecord = (record) => typeof record?.job === 'string';
const toOffscreen = (message) => chrome.runtime.sendMessage({ target: OFFSCREEN_TARGET, ...message });

// Opening, starting, stopping and closing the document go one at a time, so there's never more
// than one and a close never lands between an open and its start.
let offscreenTail = Promise.resolve();
function offscreenTask(run) {
  const next = offscreenTail.then(run);
  offscreenTail = next.catch(() => {});
  return next;
}

async function offscreenOpen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [offscreenAddress()] });
  return contexts.length > 0;
}

function startJob(job, source, byteLimit) {
  return offscreenTask(async () => {
    if (!(await offscreenOpen())) {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PAGE,
        reasons: ['BLOBS'],
        justification: 'Fetches a saved photo or video and holds it while the browser downloads it.',
      });
    }
    const start = { type: 'start', job, ...source, byteLimit };
    let answer;
    try {
      answer = await toOffscreen(start);
    } catch {
      // A document that has only just opened may not be listening yet.
      await pause(100);
      answer = await toOffscreen(start);
    }
    if (answer?.ok !== true) throw new Error('the extension could not start the save');
  });
}

// Drops a job (stopping its fetch, or letting go of its file) and closes the document once it
// holds none. null only checks for that. Never waited on, so a records change can call it.
function stopJob(job) {
  offscreenTask(async () => {
    if (!(await offscreenOpen())) return;
    const answer = await toOffscreen({ type: 'stop', job }).catch(() => null);
    if (answer?.ok === true && answer.remaining === 0) await chrome.offscreen.closeDocument();
  }).catch(() => {});
}

function fetchSave({ url, parts, name, key, byteLimit }, sender) {
  const urls = parts ?? [url];
  if (!urls.every(savable)) return Promise.reject(new Error('that address is not a Facebook file'));
  if (!validFilename(name)) return Promise.reject(new Error('that file name is not safe'));
  // Firefox has no offscreen documents, and the page's own fetch is the save there.
  if (!chrome.offscreen?.createDocument || !chrome.runtime.getContexts) return Promise.reject(new Error("this browser can't fetch it outside the page"));
  const source = JSON.stringify(urls);
  const secret = sender.tab.incognito === true;
  return changeDownloads(async (records, persist) => {
    let record = Object.hasOwn(records, key) ? records[key] : undefined;
    if (record && (!fetchRecord(record) || !ownedBy(record, sender) || record.source !== source)) throw new Error('that download belongs to another page');
    if (record?.ended) {
      delete records[key];
      stopJob(record.job);
      return { id: record.id, ...record.ended };
    }
    if (record?.id !== undefined) {
      const answer = await downloadState(record.id);
      if (answer.state !== 'in_progress') {
        delete records[key];
        unlist(record, record.id);
        stopJob(record.job);
      }
      return answer;
    }
    // The same page asking again for a save that's already fetching.
    if (record) return { state: 'fetching' };
    if (!(await chrome.permissions.contains({ origins: FBCDN_ORIGINS }))) throw new Error("the extension can't fetch Facebook's files");
    const job = crypto.randomUUID();
    record = { tab: sender.tab.id, document: sender.documentId ?? null, source, name, job, at: Date.now(), ...(secret ? { secret: true } : {}) };
    records[key] = record;
    await persist();
    try {
      await startJob(job, parts ? { parts } : { url }, byteLimit);
    } catch (error) {
      delete records[key];
      await persist();
      stopJob(job);
      throw error;
    }
    return { state: 'fetching' };
  });
}

// Only the extension's own offscreen document reports here: a message with no tab, from this
// extension, at that page's address. Pages can't send one (theirs have a tab), so the blob:
// address a download uses comes from nowhere else.
const fromOffscreen = (sender) => sender?.id === chrome.runtime.id && sender.url === offscreenAddress();

function tellFetchEnded(record, key, message) {
  if (record.tab === null) return;
  chrome.tabs.sendMessage(record.tab, { type: 'download-state', key, ...message }, record.document ? { documentId: record.document } : { frameId: 0 }).catch(() => {});
}

function offscreenReport(message) {
  if (message?.type === 'offscreen:idle') {
    stopJob(null);
    return Promise.resolve();
  }
  if (!isStorageRecord(message) || typeof message.job !== 'string' || message.job.length > 64) return null;
  const keyOf = (records) => Object.keys(records).find((name) => records[name].job === message.job);
  if (message.type === 'offscreen:failed') {
    return changeDownloads(async (records) => {
      stopJob(message.job);
      const key = keyOf(records);
      if (!key) return;
      const record = records[key];
      delete records[key];
      const error = String(message.error || 'the download stopped').slice(0, 200);
      tellFetchEnded(record, key, { state: 'failed', error, ...(message.final === true ? { final: true } : {}) });
    });
  }
  if (message.type !== 'offscreen:done') return null;
  const { href } = message;
  if (typeof href !== 'string' || href.length > 512 || !href.startsWith(`blob:${chrome.runtime.getURL('')}`)) {
    return Promise.reject(new Error("that file is not the extension's"));
  }
  return changeDownloads(async (records, persist) => {
    const key = keyOf(records);
    const record = key ? records[key] : null;
    // Cancelled, or its page closed, while it was fetched.
    if (!record) {
      stopJob(message.job);
      return;
    }
    if (record.url !== undefined) return;
    record.url = href;
    await persist();
    try {
      record.id = await chrome.downloads.download({ url: href, filename: record.name, saveAs: false, conflictAction: 'uniquify' });
    } catch (error) {
      delete records[key];
      stopJob(record.job);
      tellFetchEnded(record, key, { state: 'failed', error: String(error?.message ?? error).slice(0, 200) });
      return;
    }
    // It can end before this records the id, and then onChanged finds no record to tell.
    const answer = await downloadState(record.id);
    if (answer.state === 'in_progress') return;
    delete records[key];
    unlist(record, record.id);
    stopJob(record.job);
    tellFetchEnded(record, key, { state: answer.state, ...(answer.error ? { error: answer.error } : {}) });
  });
}

export function cleanupTabDownloads(tabId) {
  return changeDownloads(async (records) => {
    for (const key of Object.keys(records)) {
      const record = records[key];
      if (record.tab !== tabId) continue;
      if (fetchRecord(record) && record.url === undefined) {
        delete records[key];
        stopJob(record.job);
        continue;
      }
      if (!record.ended && ((record.secret && !GECKO) || fetchRecord(record))) records[key] = { ...record, tab: null, document: null };
      else delete records[key];
    }
  });
}

export { save, cancelSave, fetchSave, fromOffscreen, offscreenReport };
