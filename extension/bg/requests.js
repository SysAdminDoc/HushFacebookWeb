// Request trust checks, rate limiting, filename/URL validation, and session-backed record queues.

import {
  BRIDGE_DOWNLOAD_KEY as DOWNLOAD_KEY,
  BRIDGE_MAX_DOWNLOADS_PER_WINDOW as DOWNLOADS_PER_WINDOW,
  BRIDGE_MAX_MESSAGE_BYTES as MESSAGE_MAX_BYTES,
  BRIDGE_MAX_REQUESTS_PER_WINDOW as REQUESTS_PER_WINDOW,
  BRIDGE_RATE_WINDOW as REQUEST_RATE_WINDOW,
  FETCH_SAVE_MAX_BYTES,
  SEEN_MAX_BYTES,
  isRecord as isStorageRecord,
  jsonBytes,
  migrationReceipt,
  onlyKeys,
  receiptMutation,
  settingsMutation,
  takeRate,
  utf8Bytes,
} from '../../src/core/storage-schema.js';
import * as HfwWatched from '../../src/core/watched.js';
import * as HfwSeen from '../../src/core/seen.js';

export const FACEBOOK = ['www.facebook.com', 'web.facebook.com'];
export const FACEBOOK_ORIGINS = new Set(['https://www.facebook.com', 'https://web.facebook.com']);
export const SAVABLE = /(^|\.)fbcdn\.net$/;
export const MEDIA_ENDING = /\.(?:mp4|m4v|m4a|webm|jpg|png|gif|webp|heic)$/i;
export const PREFERENCE_KEY = /^settings(?:@[a-z0-9]+)?(?:\.migrated)?$/;
export const WATCHED_KEY = /^rememberWatched\.list@(?:[a-f0-9]{32}|signed-out)$/;
export const SETTINGS_KEY = /^settings(?:@[a-z0-9]+)?$/;
export const LEGACY_ACCOUNT_KEY = /^settings@[a-z0-9]{1,7}$/;
export const CLAIM_PREFIX = 'claimed-by-';
export const LEAVING = new Set(['cached', 'pending_deletion']);
export const pause = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

const senderRates = new Map();

function hostOf(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function savable(url) {
  const parsed = hostOf(url);
  return parsed?.protocol === 'https:'
    && !parsed.username
    && !parsed.password
    && !parsed.port
    && SAVABLE.test(parsed.hostname);
}

// What Chrome's downloads refuse in a name (IsFilenameLegal in Chromium's
// base/i18n/file_util_icu.cc): control and format characters and noncharacters anywhere, and
// whitespace, dots and tildes at the ends. On Windows it refuses a tilde in a name that could be
// a short 8.3 name, and fileName (src/core/download.js) never makes one, so none passes here.
const hasRefused = (name) => [...name].some((char) => {
  const code = char.codePointAt(0);
  return /[\p{Cc}\p{Cf}]/u.test(char) || (code >= 0xfdd0 && code <= 0xfdef) || (code & 0xfffe) === 0xfffe;
});

function validFilename(name) {
  if (typeof name !== 'string' || !name || name !== name.normalize('NFC') || utf8Bytes(name, 512) > 512) return false;
  if (/^[\s.~]/u.test(name) || /[\s.]$/u.test(name) || !MEDIA_ENDING.test(name)) return false;
  if (hasRefused(name) || /[\\/:*?"<>|~]/.test(name)) return false;
  return !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

// The records, read and written one change at a time: change(records, persist) edits them in
// place, and persist() writes them early when a step mustn't be lost if the worker stops.
// Records a worker Chrome stopped and started again must still find, kept in storage.session (in
// memory where there's none) and changed one at a time. Each save drops records older than
// keptFor and all but the newest `kept`, newest by `at`, since names that are numbers (tab ids)
// list in number order. area 'local' keeps them past an update too.
function sessionRecords(key, { keptFor, kept, area = 'session' }) {
  let tail = Promise.resolve();
  let inMemory = Object.create(null);
  return (change) => {
    const run = tail.then(async () => {
      const session = chrome.storage[area];
      let records = inMemory;
      if (session?.get) {
        const { [key]: saved } = await session.get(key);
        records = Object.assign(Object.create(null), isStorageRecord(saved) ? saved : {});
      }
      const persist = async () => {
        const now = Date.now();
        const at = (name) => Number(records[name]?.at) || 0;
        const names = Object.keys(records).sort((a, b) => at(a) - at(b));
        names.forEach((name, index) => {
          if (!(now - records[name]?.at < keptFor) || index < names.length - kept) delete records[name];
        });
        if (session?.set) await session.set({ [key]: { ...records } });
        else inMemory = records;
      };
      const result = await change(records, persist);
      await persist();
      return result;
    });
    tail = run.catch(() => {});
    return run;
  };
}


// A page Chrome prerenders (Facebook typed into the address bar) has a top frame whose frameId
// isn't 0 until it's shown, and its content scripts load settings before then.
function trustedSender(sender) {
  if (!sender?.tab || !Number.isInteger(sender.tab.id)) return false;
  if (sender.frameId !== 0 && sender.documentLifecycle !== 'prerender') return false;
  if (!FACEBOOK_ORIGINS.has(sender.origin)) return false;
  const parsed = hostOf(sender.url);
  return parsed?.protocol === 'https:' && sender.origin === parsed.origin && FACEBOOK.includes(parsed.hostname);
}

function senderAllowedNow(sender, type, now = Date.now()) {
  const key = `${sender.tab.id}:${sender.documentId ?? sender.url}`;
  let rate = senderRates.get(key);
  if (!rate || now - rate.touched >= REQUEST_RATE_WINDOW) {
    rate = { requests: [], downloads: [], touched: now };
    senderRates.set(key, rate);
  }
  rate.touched = now;
  for (const [name, entry] of senderRates) {
    if (now - entry.touched >= REQUEST_RATE_WINDOW) senderRates.delete(name);
  }
  if (senderRates.size > 128) senderRates.delete(senderRates.keys().next().value);
  return takeRate(rate.requests, REQUESTS_PER_WINDOW, now, REQUEST_RATE_WINDOW)
    && ((type !== 'download' && type !== 'fetch-save') || takeRate(rate.downloads, DOWNLOADS_PER_WINDOW, now, REQUEST_RATE_WINDOW));
}

function validWorkerRequest(message) {
  if (!isStorageRecord(message) || utf8Bytes(message, MESSAGE_MAX_BYTES) > MESSAGE_MAX_BYTES) return false;
  if (message.type === 'storage:recover' || message.type === 'settings:pending' || message.type === 'update:check') return onlyKeys(message, ['type']);
  if (message.type === 'tab:keep') return onlyKeys(message, ['type', 'keep']) && typeof message.keep === 'boolean';
  if (message.type === 'badge:count') return onlyKeys(message, ['type', 'count']) && Number.isSafeInteger(message.count) && message.count >= 0;
  if (message.type === 'storage:mutate') {
    if (!onlyKeys(message, ['type', 'key', 'mutation', 'generation', 'baseRevisions'])) return false;
    if (WATCHED_KEY.test(message.key)) return onlyKeys(message.mutation, ['watched']) && HfwWatched.validWatchedOperation(message.mutation.watched);
    if (HfwSeen.seenStorageKey(message.key)) {
      return onlyKeys(message.mutation, ['seen'])
        && HfwSeen.validSeenOperation(message.mutation.seen)
        && jsonBytes(message.mutation, SEEN_MAX_BYTES) <= SEEN_MAX_BYTES;
    }
    if (!PREFERENCE_KEY.test(message.key)) return false;
    return message.key.endsWith('.migrated') ? receiptMutation(message.mutation) : settingsMutation(message.mutation);
  }
  if (message.type === 'storage:migrate') {
    if (!onlyKeys(message, ['type', 'key', 'doneKey', 'mutation', 'receipt', 'sourceKey', 'sourceDoneKey', 'generation', 'baseRevisions'])) return false;
    if (!SETTINGS_KEY.test(message.key) || message.doneKey !== `${message.key}.migrated`) return false;
    if (!settingsMutation(message.mutation) || !migrationReceipt(message.receipt)) return false;
    if (message.key === 'settings') return message.sourceKey == null && message.sourceDoneKey == null;
    // An account copies from the shared record, or from the one v0.0.2 kept under its old,
    // shorter tag.
    return (message.sourceKey === 'settings' || LEGACY_ACCOUNT_KEY.test(message.sourceKey))
      && message.sourceDoneKey === `${message.sourceKey}.migrated`;
  }
  if (message.type === 'download') {
    return onlyKeys(message, ['type', 'url', 'name', 'key'])
      && typeof message.url === 'string'
      && message.url.length > 0
      && message.url.length <= 8192
      && validFilename(message.name)
      && typeof message.key === 'string'
      && DOWNLOAD_KEY.test(message.key);
  }
  if (message.type === 'download:cancel') {
    return onlyKeys(message, ['type', 'key']) && typeof message.key === 'string' && DOWNLOAD_KEY.test(message.key);
  }
  // A JPEG's address, or a video's picture and sound to join. The addresses are checked as a
  // download's are when the save starts (fetchSave).
  if (message.type === 'fetch-save') {
    const address = (url) => typeof url === 'string' && url.length > 0 && url.length <= 8192;
    const parts = Object.hasOwn(message, 'parts');
    return onlyKeys(message, ['type', 'url', 'parts', 'name', 'key', 'byteLimit'])
      && (parts
        ? !Object.hasOwn(message, 'url') && Array.isArray(message.parts) && message.parts.length >= 1 && message.parts.length <= 2 && message.parts.every(address)
        : address(message.url))
      && validFilename(message.name)
      && (parts ? /\.mp4$/i : /\.jpg$/i).test(message.name)
      && typeof message.key === 'string'
      && DOWNLOAD_KEY.test(message.key)
      && Number.isSafeInteger(message.byteLimit)
      && message.byteLimit >= 1
      && message.byteLimit <= FETCH_SAVE_MAX_BYTES;
  }
  return false;
}

export { hostOf, savable, validFilename, sessionRecords, trustedSender, senderAllowedNow, validWorkerRequest };
