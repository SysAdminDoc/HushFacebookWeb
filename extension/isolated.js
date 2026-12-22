// The extension's isolated half. It runs beside the page script (src/core/bridge.js) in its own
// world, where chrome.storage and messages to the background work. MAIN shares Facebook's world,
// so every DOM message is untrusted. The random event name prevents accidental collisions but is
// not authentication. The first well-formed hello only chooses a route; document-derived
// capabilities, validation and bounds protect it even when the page chooses that route first.

import { HELLO_ISOLATED, HELLO_MAIN, channelNames } from '../src/core/bridge.js';
import {
  BRIDGE_DOWNLOAD_KEY,
  BRIDGE_MAX_DOWNLOADS_PER_WINDOW,
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING,
  BRIDGE_MAX_REQUESTS_PER_WINDOW,
  BRIDGE_MAX_VALUE_BYTES,
  BRIDGE_MAX_WRITES_PER_WINDOW,
  BRIDGE_RATE_WINDOW,
  FETCH_SAVE_MAX_BYTES,
  POSITIONS_MAX_BYTES,
  SAFE_FIELD,
  SEEN_MAX_BYTES,
  SEEN_SETTINGS_MAX_BYTES,
  STORAGE_REVISION_EPOCH_KEY,
  STORAGE_REVISION_ORDER_KEY,
  STORAGE_REVISIONS_KEY,
  isRecord,
  jsonBytes,
  migrationReceipt,
  onlyKeys,
  receiptMutation,
  settingsMutation,
  settingsRecord,
  storageRevisionEpoch,
  takeRate,
  validStorageRevisions,
} from '../src/core/storage-schema.js';
import { ACTIVITY_KEYS, activityKeyFor } from '../src/core/activity.js';
import { applyWatchedOperation, validWatchedOperation, validWatchedRecord, WATCHED_KEY } from '../src/core/watched.js';
import { applySeenOperation, CLEARED_KEY, seenClearKey, seenStorageKey, validSeenBarrier, validSeenOperation } from '../src/core/seen.js';
import { accountFromCookie, claimFor, legacyStorageKeyFor, storageKeyFor } from '../src/core/account-keys.js';

const SECRET = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REVISION_WAIT = 5000;
const STORAGE_READ_RETRY_DELAYS = [50, 150];
const FACEBOOK = new Set(['www.facebook.com', 'web.facebook.com']);
const GAME_KEY = 'instantGamesAds.enabled';
const READ_ONLY_KEY = 'extensionUpdate';
const UPDATE_VERSION = /^\d+(?:\.\d+)*$/;
const encoder = new TextEncoder();
// This value comes from the isolated extension API, never from a page message.
const activityContext = chrome.extension?.inIncognitoContext === true ? 'private'
  : chrome.extension?.inIncognitoContext === false ? 'normal' : 'unknown';
const memoryOnlyActivity = activityContext !== 'normal';
const temporaryActivity = new Map();
const temporaryRemoved = new Set();
const PRIVATE_HOUSEKEEPING_KEYS = new Set(['tasks', 'storageCheck', 'extensionUpdate.told']);
const MAX_VISIBLE_STORAGE_BYTES = BRIDGE_MAX_MESSAGE_BYTES - 2048;
const FRIENDS_SNAPSHOT_MAX_BYTES = 393_216;
let channel = null;
let physicalRevisions;
let storageRevisions;
let storageEpoch;
let revisionsInitialized = false;
let storageRevisionGeneration = 0;
let storageChangeTail = Promise.resolve();
const retiredStorageEpochs = new Set();
const observedRevisionOrders = new Map();
const revisionWaiters = new Set();

const boundedString = (value, max = 20000) => typeof value === 'string' && value.length <= max;
const finite = (value, min = -Infinity, max = Infinity) => Number.isFinite(value) && value >= min && value <= max;
// The stores keep 5,000 seen posts and 200 positions, but a record over that is still read, so a
// late prune can't hide the whole history and let the next save write over it.
const seenRecord = (value) => (
  isRecord(value)
  && Object.keys(value).length <= 20000
  && Object.entries(value).every(([id, at]) => boundedString(id, 256) && id.length > 0 && finite(at, 1))
);
const taskRecord = (value) => (
  isRecord(value)
  && Object.keys(value).length <= 32
  && Object.entries(value).every(([id, at]) => SAFE_FIELD.test(id) && finite(at, 0))
);
const storageCheckRecord = (value) => (
  isRecord(value)
  && Object.keys(value).every((name) => name === 'token' || name === 'at')
  && boundedString(value.token, 80)
  && value.token.length > 0
  && finite(value.at, 0)
);
const volumeRecord = (value) => (
  isRecord(value)
  && Object.keys(value).every((name) => name === 'volume' || name === 'muted')
  && finite(value.volume, 0, 1)
  && typeof value.muted === 'boolean'
);
const positionRecord = (value) => (
  isRecord(value)
  && Object.keys(value).length <= 1000
  && Object.entries(value).every(([id, spot]) => (
    boundedString(id, 256)
    && id.length > 0
    && isRecord(spot)
    && Object.keys(spot).every((name) => name === 't' || name === 'd' || name === 'at')
    && finite(spot.t, 0)
    && finite(spot.d, 0)
    && finite(spot.at, 0)
  ))
);
// Remember what you watch keeps 50 (src/features/playback/remember-watched.js entryOf).
const watchedList = validWatchedRecord;
// Filter Marketplace listings keeps the 1000 listings opened last, by id
// (src/features/marketplace/filter-marketplace.js MAX_OPENED).
const openedRecord = (value) => (
  isRecord(value)
  && Object.keys(value).length <= 1000
  && Object.entries(value).every(([id, at]) => /^\d{1,32}$/.test(id) && finite(at, 0))
);
// Keep posts you hide hidden keeps 3000 photo, video, text and poster-and-words keys
// (src/features/feed/keep-posts-hidden.js MAX_HIDDEN, keys from src/core/seen-keys.js).
const hiddenRecord = (value) => (
  isRecord(value)
  && Object.keys(value).length <= 3000
  && Object.entries(value).every(([key, at]) => /^(?:m:\d{6,32}|[tw]:[0-9a-z]{2,14})$/.test(key) && finite(at, 0))
);
// Export lists keeps one local Friends snapshot per account (up to 5000 friends, 384 KiB) for local diff.
const friendsSnapshotRecord = (value) => (
  isRecord(value)
  && Object.keys(value).every((key) => key === 'at' || key === 'list')
  && finite(value.at, 0)
  && Array.isArray(value.list)
  && value.list.length <= 5000
  && value.list.every((entry) => (
    isRecord(entry)
    && Object.keys(entry).every((key) => key === 'id' || key === 'name' || key === 'link')
    && typeof entry.id === 'string' && entry.id.length <= 32
    && typeof entry.name === 'string' && entry.name.length <= 120
    && typeof entry.link === 'string' && entry.link.length <= 200
  ))
);
// The background's release check (extension/background.js lists the fields). A record saved
// before checkedAt existed has `at` instead of the times after it.
const UPDATE_FIELDS = ['at', 'current', 'latest', 'url', 'newer', 'checkedAt', 'triedAt', 'state', 'failures', 'nextAt', 'checking'];
const UPDATE_STATES = ['current', 'newer', 'offline', 'rate-limited', 'failed'];
const updateTime = (value) => value === undefined || value === null || (Number.isSafeInteger(value) && value >= 0);
const updateRecord = (value) => (
  isRecord(value)
  && Object.keys(value).every((name) => UPDATE_FIELDS.includes(name))
  && ['at', 'checkedAt', 'triedAt', 'nextAt', 'checking'].every((name) => updateTime(value[name]))
  && (value.state === undefined || value.state === null || UPDATE_STATES.includes(value.state))
  && (value.failures === undefined || (Number.isSafeInteger(value.failures) && value.failures >= 0 && value.failures <= 10000))
  && boundedString(value.current, 32)
  && UPDATE_VERSION.test(value.current)
  && (value.latest === null || (boundedString(value.latest, 32) && UPDATE_VERSION.test(value.latest)))
  && (value.url === null || (boundedString(value.url, 512) && value.url.startsWith('https://github.com/SysAdminDoc/HushFacebookWeb/')))
  && typeof value.newer === 'boolean'
);

const FACEBOOK_VALUES = new Map([
  ['seenPosts', seenRecord],
  ['seenPostsCleared', validSeenBarrier],
  ['tasks', taskRecord],
  ['storageCheck', storageCheckRecord],
  [READ_ONLY_KEY, updateRecord],
  ['extensionUpdate.told', (value) => boundedString(value, 32) && UPDATE_VERSION.test(value)],
  ['keepSpeed.rate', (value) => finite(value, 0.25, 4)],
  ['keepVolume.state', volumeRecord],
  ['resumeVideos.positions', positionRecord],
  ['rememberWatched.list', watchedList],
  ['filterMarketplace.opened', openedRecord],
  ['keepPostsHidden.list', hiddenRecord],
  ['exportLists.friendsSnapshot', friendsSnapshotRecord],
  // The Notifications filter you pick (src/features/notifications/keep-filter.js).
  ['keepNotificationsFilter.pick', (value) => value === 'all' || value === 'unread'],
  [GAME_KEY, (value) => typeof value === 'boolean'],
  ['hidePostsByWords.cssWarned', (value) => boundedString(value, 64) && /^\d+:[0-9a-f]+$/.test(value)],
  ['hidePostsByWords.skipWarned', (value) => boundedString(value, 64) && /^\d+:[0-9a-f]+$/.test(value)],
  ['hidePostsByWords.sitesWarned', (value) => boundedString(value, 64) && /^\d+:[0-9a-f]+$/.test(value)],
  // The word filter keeps up to 50 lines the fuse may not pause (src/features/feed/filters.js).
  ['hidePostsByWords.fuseKept', (value) => (
    Array.isArray(value)
    && value.length <= 50
    && value.every((print) => boundedString(print, 64) && /^\d+:[0-9a-f]+$/.test(print))
  )],
  // The data rows Keep hiding put back, by their ids in ad-markers.js (src/features/feed/feed-guard.js).
  ['feedGuard.kept', (value) => (
    Array.isArray(value)
    && value.length <= 50
    && value.every((id) => boundedString(id, 64) && /^\w[\w ]*$/.test(id))
  )],
  // Whether the notice that some posts open in Newest has shown (src/features/comments/comment-order.js).
  ['commentOrder.fallbackTold', (value) => typeof value === 'boolean'],
  // The settings the panel has shown, so one an update adds gets a dot (src/ui/new-dots.js).
  ['panel.seenSettings', (value) => (
    Array.isArray(value)
    && value.length <= 4000
    && value.every((key) => typeof key === 'string' && SAFE_FIELD.test(key))
  )],
]);

function storageAccessFor(doc) {
  let url;
  try {
    url = new URL(doc.location.href);
  } catch {
    return { kind: 'none', values: new Map(), writable: new Set(), settingsKey: null, receiptKey: null };
  }
  const hostname = url.hostname.toLowerCase();
  const top = doc.defaultView?.top === doc.defaultView;
  if (url.protocol === 'https:' && (hostname === 'apps.fbsbx.com' || hostname.endsWith('.apps.fbsbx.com'))) {
    return {
      kind: 'game',
      values: new Map([[GAME_KEY, (value) => typeof value === 'boolean']]),
      writable: new Set(),
      settingsKey: null,
      receiptKey: null,
    };
  }
  if (url.protocol !== 'https:' || !FACEBOOK.has(hostname) || !top) {
    return { kind: 'none', values: new Map(), writable: new Set(), settingsKey: null, receiptKey: null };
  }
  const account = accountFromCookie(doc.cookie);
  const settingsKey = storageKeyFor(account);
  const receiptKey = `${settingsKey}.migrated`;
  // The record v0.0.2 kept for this account under its old tag, which the page copies from the
  // first time it sees the account. It's read-only here, apart from the page marking it as
  // taken by this account (claimFor).
  const legacyKey = legacyStorageKeyFor(account);
  const legacyReceiptKey = legacyKey && `${legacyKey}.migrated`;
  const values = new Map([...FACEBOOK_VALUES].filter(([key]) => !memoryOnlyActivity || !ACTIVITY_KEYS.includes(key)));
  values.set('settings', settingsRecord);
  values.set('settings.migrated', migrationReceipt);
  values.set(settingsKey, settingsRecord);
  values.set(receiptKey, migrationReceipt);
  if (legacyKey) {
    values.set(legacyKey, settingsRecord);
    values.set(legacyReceiptKey, migrationReceipt);
  }
  const writable = new Set([...values.keys()].filter((key) => key !== READ_ONLY_KEY && !key.startsWith('settings')));
  writable.add(settingsKey);
  writable.add(receiptKey);
  // This account's activity, in the same shapes. The plain keys stay readable and writable,
  // since they hold the lists from before accounts were kept apart until those are added to
  // an account or deleted. Other accounts' lists stay out of this page.
  for (const key of ACTIVITY_KEYS) {
    const scoped = activityKeyFor(key, account);
    values.set(scoped, FACEBOOK_VALUES.get(key));
    writable.add(scoped);
  }
  return {
    kind: 'facebook',
    account,
    values,
    writable,
    settingsKey,
    receiptKey,
    legacyKey,
    legacyReceiptKey,
    claim: account ? claimFor(account) : null,
  };
}

const storageAccess = storageAccessFor(document);
const matchesCapturedAccount = () => {
  if (storageAccess.kind !== 'facebook') return true;
  try { return accountFromCookie(document.cookie) === storageAccess.account; } catch { return false; }
};
const temporaryActivityKeys = new Set(memoryOnlyActivity && storageAccess.kind === 'facebook'
  ? ACTIVITY_KEYS.map((key) => activityKeyFor(key, accountFromCookie(document.cookie))).filter((key) => storageAccess.values.has(key))
  : []);
const temporaryWriteKeys = new Set(memoryOnlyActivity && storageAccess.kind === 'facebook'
  ? [...temporaryActivityKeys, ...[...PRIVATE_HOUSEKEEPING_KEYS].filter((key) => storageAccess.writable.has(key))]
  : []);
const persistentKeys = memoryOnlyActivity
  ? [...storageAccess.values.keys()].filter((key) => !temporaryActivityKeys.has(key)).concat(STORAGE_REVISIONS_KEY)
  : null;
const maxValueBytes = (key) => {
  if (key === 'panel.seenSettings') return SEEN_SETTINGS_MAX_BYTES;
  if (key === 'resumeVideos.positions' || key.startsWith('resumeVideos.positions@')) return POSITIONS_MAX_BYTES;
  if (key === 'seenPosts' || key.startsWith('seenPosts@')) return SEEN_MAX_BYTES;
  if (key === 'exportLists.friendsSnapshot' || key.startsWith('exportLists.friendsSnapshot@')) return FRIENDS_SNAPSHOT_MAX_BYTES;
  return BRIDGE_MAX_VALUE_BYTES;
};
const allowedValue = (key, value) => (
  storageAccess.values.get(key)?.(value) === true
  && jsonBytes(value, maxValueBytes(key)) <= maxValueBytes(key)
);
const storagePriority = (key) => {
  if (
    key === STORAGE_REVISIONS_KEY
    || key === storageAccess.settingsKey
    || key === storageAccess.receiptKey
    || key === GAME_KEY
    || key === READ_ONLY_KEY
    || PRIVATE_HOUSEKEEPING_KEYS.has(key)
  ) return 0;
  if (
    key === 'settings'
    || key === 'settings.migrated'
    || key === storageAccess.legacyKey
    || key === storageAccess.legacyReceiptKey
  ) return 1;
  if (
    key === 'panel.seenSettings'
    || key.startsWith('hidePostsByWords.')
    || key === 'keepNotificationsFilter.pick'
    || key === CLEARED_KEY
    || key.startsWith(`${CLEARED_KEY}@`)
    || key === 'keepSpeed.rate'
    || key.startsWith('keepSpeed.rate@')
    || key === 'keepVolume.state'
    || key.startsWith('keepVolume.state@')
  ) return 2;
  return key.includes('@') ? 3 : 4;
};
const visibleRevisions = (value) => {
  if (!validStorageRevisions(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => (
    key === STORAGE_REVISION_EPOCH_KEY
    || key === STORAGE_REVISION_ORDER_KEY
    || (storageAccess.values.has(key) && !temporaryActivityKeys.has(key))
  )));
};
const visibleStorage = (saved) => {
  const entries = new Map();
  for (const [key, value] of Object.entries(saved ?? {})) {
    if (key === STORAGE_REVISIONS_KEY) {
      entries.set(key, visibleRevisions(value));
      continue;
    }
    if (!temporaryActivityKeys.has(key) && !temporaryRemoved.has(key) && allowedValue(key, value)) {
      entries.set(key, clone(value));
    }
  }
  for (const [key, value] of temporaryActivity) entries.set(key, clone(value));
  const candidates = [...entries].map(([key, value]) => ({
    key,
    value,
    priority: storagePriority(key),
    bytes: jsonBytes(key, MAX_VISIBLE_STORAGE_BYTES) + jsonBytes(value, MAX_VISIBLE_STORAGE_BYTES) + 2,
  })).sort((a, b) => a.priority - b.priority || a.bytes - b.bytes);
  const result = {};
  let used = 2;
  for (const entry of candidates) {
    if (entry.priority === 0) {
      used += entry.bytes;
      if (used > MAX_VISIBLE_STORAGE_BYTES) throw new Error('the saved values are too large');
      result[entry.key] = entry.value;
      continue;
    }
    if (used + entry.bytes > MAX_VISIBLE_STORAGE_BYTES) continue;
    used += entry.bytes;
    result[entry.key] = entry.value;
  }
  if (jsonBytes(result, BRIDGE_MAX_MESSAGE_BYTES) > BRIDGE_MAX_MESSAGE_BYTES) throw new Error('the saved values are too large');
  return result;
};

const validStorageRequest = (type, payload) => {
  if (!isRecord(payload) || !matchesCapturedAccount()) return false;
  if (type === 'storage:load') return Object.keys(payload).length === 0 && storageAccess.kind !== 'none';
  // The settings record, its receipt, and account-scoped watched/seen records change only through storage:mutate / storage:migrate.
  const directWrite = (key) => (
    storageAccess.writable.has(key) && key !== storageAccess.settingsKey && key !== storageAccess.receiptKey
    && !key.startsWith(`${WATCHED_KEY}@`)
    && !seenStorageKey(key)
    && !key.startsWith(`${CLEARED_KEY}@`)
  );
  if (type === 'storage:set') {
    return onlyKeys(payload, ['key', 'value'])
      && directWrite(payload.key)
      && (payload.value === null || allowedValue(payload.key, payload.value));
  }
  if (type === 'storage:remove') {
    return onlyKeys(payload, ['key']) && directWrite(payload.key);
  }
  if (type === 'storage:mutate') {
    if (!onlyKeys(payload, ['key', 'mutation'])) return false;
    // The one change the page may make to the old record: saying this account took it.
    if (storageAccess.legacyReceiptKey && payload.key === storageAccess.legacyReceiptKey) {
      return onlyKeys(payload.mutation, ['union'])
        && Array.isArray(payload.mutation.union)
        && payload.mutation.union.length === 1
        && payload.mutation.union[0] === storageAccess.claim;
    }
    if (!storageAccess.writable.has(payload.key)) return false;
    if (payload.key === activityKeyFor(WATCHED_KEY, accountFromCookie(document.cookie))) {
      return onlyKeys(payload.mutation, ['watched']) && validWatchedOperation(payload.mutation.watched);
    }
    if (payload.key === activityKeyFor('seenPosts', accountFromCookie(document.cookie))) {
      return onlyKeys(payload.mutation, ['seen'])
        && validSeenOperation(payload.mutation.seen)
        && jsonBytes(payload.mutation, SEEN_MAX_BYTES) <= SEEN_MAX_BYTES;
    }
    if (payload.key === storageAccess.settingsKey) return settingsMutation(payload.mutation);
    if (payload.key === storageAccess.receiptKey) return receiptMutation(payload.mutation);
    return false;
  }
  if (type === 'storage:migrate') {
    if (!onlyKeys(payload, ['key', 'doneKey', 'mutation', 'receipt', 'sourceKey', 'sourceDoneKey'])) return false;
    const accountScoped = storageAccess.settingsKey !== 'settings';
    return payload.key === storageAccess.settingsKey
      && payload.doneKey === storageAccess.receiptKey
      && settingsMutation(payload.mutation)
      && migrationReceipt(payload.receipt)
      && (
        accountScoped
          ? (payload.sourceKey === 'settings' && payload.sourceDoneKey === 'settings.migrated')
            || (payload.sourceKey === storageAccess.legacyKey && payload.sourceDoneKey === storageAccess.legacyReceiptKey)
          : payload.sourceKey === undefined && payload.sourceDoneKey === undefined
      );
  }
  return false;
};
const validDownloadKey = (key) => typeof key === 'string' && BRIDGE_DOWNLOAD_KEY.test(key);
const downloadAddress = (url) => boundedString(url, 8192) && url.length > 0;
const downloadName = (name) => boundedString(name, 512) && name.length > 0;
const fetchSaveRequest = (payload) => (
  onlyKeys(payload, ['url', 'parts', 'name', 'key', 'byteLimit'])
  && (Object.hasOwn(payload, 'parts')
    ? !Object.hasOwn(payload, 'url')
      && Array.isArray(payload.parts)
      && payload.parts.length >= 1
      && payload.parts.length <= 2
      && payload.parts.every(downloadAddress)
    : downloadAddress(payload.url))
  && downloadName(payload.name)
  && validDownloadKey(payload.key)
  && Number.isSafeInteger(payload.byteLimit)
  && payload.byteLimit >= 1
  && payload.byteLimit <= FETCH_SAVE_MAX_BYTES
);
const validDownloadRequest = (type, payload) => (
  storageAccess.kind === 'facebook'
  && (type === 'download:cancel'
    ? onlyKeys(payload, ['key']) && validDownloadKey(payload.key)
    : type === 'fetch-save'
      ? fetchSaveRequest(payload)
      : onlyKeys(payload, ['url', 'name', 'key'])
        && downloadAddress(payload.url)
        && downloadName(payload.name)
        && validDownloadKey(payload.key))
);
const DOWNLOAD_TYPES = new Set(['download', 'download:cancel', 'fetch-save']);
const GECKO = chrome.runtime.getURL?.('')?.startsWith('moz-extension:') === true;
const activeRequests = new Set();
// Separate buckets, so a volume-slider drag can't use up the quota a settings save needs.
const requestTimes = [];
const writeTimes = [];
const downloadTimes = [];
const takeQuota = (times, limit, now = Date.now()) => takeRate(times, limit, now, BRIDGE_RATE_WINDOW);
const requestAllowedNow = (type) => {
  if (type === 'download' || type === 'fetch-save') return takeQuota(downloadTimes, BRIDGE_MAX_DOWNLOADS_PER_WINDOW);
  if (type === 'storage:set' || type === 'storage:remove') return takeQuota(writeTimes, BRIDGE_MAX_WRITES_PER_WINDOW);
  return takeQuota(requestTimes, BRIDGE_MAX_REQUESTS_PER_WINDOW);
};

const clone = (value) => (value === undefined ? undefined : structuredClone(value));
const pause = (delay) => new Promise((resolve) => setTimeout(resolve, delay));
const readCurrentStorage = async () => {
  let lastError;
  for (let attempt = 0; attempt <= STORAGE_READ_RETRY_DELAYS.length; attempt++) {
    try {
      return await chrome.storage.local.get(persistentKeys);
    } catch (error) {
      lastError = error;
      if (attempt < STORAGE_READ_RETRY_DELAYS.length) {
        await pause(STORAGE_READ_RETRY_DELAYS[attempt]);
      }
    }
  }
  throw lastError;
};
const orderedEntries = (value) => {
  if (value === undefined) return [['<undefined>', null]];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [['<value>', value]];
  return Object.keys(value).sort().map((name) => [name, value[name]]);
};
const sameRevisions = (left, right) => JSON.stringify(orderedEntries(left)) === JSON.stringify(orderedEntries(right));
const resetGeneration = (oldValue, newValue) => {
  const text = JSON.stringify([orderedEntries(oldValue), orderedEntries(newValue)]);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `reset-${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
};
const logicalRevisions = (record, epoch) => {
  if (validStorageRevisions(record) && storageRevisionEpoch(record) === epoch) return clone(record);
  return { [STORAGE_REVISION_EPOCH_KEY]: epoch, [STORAGE_REVISION_ORDER_KEY]: 0 };
};
const revisionsRegress = (next, current) => {
  if (!validStorageRevisions(next) || !validStorageRevisions(current)) return false;
  if (next[STORAGE_REVISION_ORDER_KEY] < current[STORAGE_REVISION_ORDER_KEY]) return true;
  for (const [name, revision] of Object.entries(current)) {
    if (name === STORAGE_REVISION_EPOCH_KEY || name === STORAGE_REVISION_ORDER_KEY) continue;
    if (!Number.isSafeInteger(next[name]) || next[name] < revision) return true;
  }
  return next[STORAGE_REVISION_ORDER_KEY] === current[STORAGE_REVISION_ORDER_KEY]
    && !sameRevisions(next, current);
};

function noteObservedRevision(record, { reset = false } = {}) {
  if (!validStorageRevisions(record)) return;
  const epoch = storageRevisionEpoch(record);
  const order = record[STORAGE_REVISION_ORDER_KEY];
  observedRevisionOrders.set(epoch, reset ? order : Math.max(observedRevisionOrders.get(epoch) ?? 0, order));
  for (const waiter of [...revisionWaiters]) {
    if (waiter.epoch !== epoch || order < waiter.order) continue;
    revisionWaiters.delete(waiter);
    clearTimeout(waiter.timer);
    waiter.resolve();
  }
}

function clearRevisionEpoch(epoch) {
  if (!epoch) return;
  observedRevisionOrders.delete(epoch);
  for (const waiter of [...revisionWaiters]) {
    if (waiter.epoch !== epoch) continue;
    revisionWaiters.delete(waiter);
    clearTimeout(waiter.timer);
    waiter.reject(new Error('the browser changed storage generations before confirming the change'));
  }
}

function retireRevisionEpoch(epoch) {
  if (!epoch) return;
  retiredStorageEpochs.add(epoch);
  clearRevisionEpoch(epoch);
}

function replaceRevisionEpoch(epoch) {
  const previous = storageEpoch;
  const reactivated = retiredStorageEpochs.has(epoch) && previous !== epoch;
  if (previous === epoch) clearRevisionEpoch(previous);
  else if (previous) retireRevisionEpoch(previous);
  retiredStorageEpochs.delete(epoch);
  return reactivated;
}

function waitForRevision({ epoch, revisions, revision }) {
  const order = validStorageRevisions(revisions) ? revisions[STORAGE_REVISION_ORDER_KEY] : revision;
  if (typeof epoch !== 'string' || !epoch || !Number.isSafeInteger(order)) {
    return Promise.reject(new Error('the browser returned an invalid storage acknowledgement'));
  }
  if ((observedRevisionOrders.get(epoch) ?? 0) >= order) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const waiter = { epoch, order, resolve, reject, timer: null };
    waiter.timer = setTimeout(() => {
      revisionWaiters.delete(waiter);
      reject(new Error('the browser did not confirm the storage change'));
    }, REVISION_WAIT);
    revisionWaiters.add(waiter);
  });
}

function initializeRevisions(record) {
  physicalRevisions = clone(record);
  storageEpoch = validStorageRevisions(record)
    ? storageRevisionEpoch(record)
    : resetGeneration(undefined, record);
  storageRevisions = logicalRevisions(record, storageEpoch);
  revisionsInitialized = true;
  noteObservedRevision(storageRevisions, { reset: true });
}

function acceptRevisionEvent(record, oldValue, currentRecord) {
  const valid = validStorageRevisions(record);
  const physicalValid = validStorageRevisions(physicalRevisions);
  const physicalEpoch = storageRevisionEpoch(physicalRevisions);
  const nextEpoch = storageRevisionEpoch(record);
  const changesLogicalEpoch = nextEpoch !== storageEpoch;
  const followsPhysicalRecord = revisionsInitialized && sameRevisions(oldValue, physicalRevisions);
  let reactivated = false;
  const matchesCurrentRecord = sameRevisions(currentRecord, record);
  if (!valid) {
    if (!followsPhysicalRecord && !matchesCurrentRecord) return { accepted: false };
    const epoch = resetGeneration(oldValue, record);
    reactivated = replaceRevisionEpoch(epoch);
    physicalRevisions = clone(record);
    storageEpoch = epoch;
    storageRevisions = logicalRevisions(record, epoch);
    revisionsInitialized = true;
    storageRevisionGeneration++;
    noteObservedRevision(storageRevisions, { reset: true });
    return { accepted: true, reset: true, stale: false, reactivated };
  }
  if (nextEpoch !== storageEpoch && !followsPhysicalRecord && !matchesCurrentRecord) {
    return { accepted: false };
  }
  if (nextEpoch === storageEpoch) {
    if (!followsPhysicalRecord && !matchesCurrentRecord) return { accepted: false };
    if (
      matchesCurrentRecord
      && sameRevisions(record, physicalRevisions)
      && !sameRevisions(oldValue, physicalRevisions)
    ) {
      const epoch = resetGeneration(oldValue, record);
      reactivated = replaceRevisionEpoch(epoch);
      physicalRevisions = clone(record);
      storageEpoch = epoch;
      storageRevisions = logicalRevisions(record, epoch);
      storageRevisionGeneration++;
      noteObservedRevision(storageRevisions, { reset: true });
      return { accepted: true, reset: true, stale: false, reactivated };
    }
    if (physicalValid && physicalEpoch === nextEpoch && revisionsRegress(record, physicalRevisions)) {
      if (!sameRevisions(oldValue, physicalRevisions) && !matchesCurrentRecord) {
        return { accepted: true, reset: false, stale: true };
      }
      const epoch = resetGeneration(oldValue, record);
      reactivated = replaceRevisionEpoch(epoch);
      physicalRevisions = clone(record);
      storageEpoch = epoch;
      storageRevisions = logicalRevisions(record, epoch);
      storageRevisionGeneration++;
      noteObservedRevision(storageRevisions, { reset: true });
      return { accepted: true, reset: true, stale: false, reactivated };
    }
  } else if (physicalValid && nextEpoch === physicalEpoch) {
    const epoch = resetGeneration(oldValue, record);
    reactivated = replaceRevisionEpoch(epoch);
    physicalRevisions = clone(record);
    storageEpoch = epoch;
    storageRevisions = logicalRevisions(record, epoch);
    revisionsInitialized = true;
    storageRevisionGeneration++;
    noteObservedRevision(storageRevisions, { reset: true });
    return { accepted: true, reset: true, stale: false, reactivated };
  } else {
    reactivated = retiredStorageEpochs.has(nextEpoch) && storageEpoch !== nextEpoch;
    retiredStorageEpochs.delete(nextEpoch);
    if (storageEpoch) retireRevisionEpoch(storageEpoch);
    storageEpoch = nextEpoch;
    storageRevisionGeneration++;
  }
  physicalRevisions = clone(record);
  storageRevisions = logicalRevisions(record, storageEpoch);
  revisionsInitialized = true;
  noteObservedRevision(storageRevisions, { reset: changesLogicalEpoch || reactivated });
  return { accepted: true, reset: changesLogicalEpoch, stale: false, reactivated };
}

const toMain = (message) => {
  const detail = JSON.stringify(message);
  if (detail.length > BRIDGE_MAX_MESSAGE_BYTES || encoder.encode(detail).byteLength > BRIDGE_MAX_MESSAGE_BYTES) {
    throw new Error('the extension answer is too large');
  }
  document.dispatchEvent(new CustomEvent(channel.toMain, { detail }));
};

// Reloading or updating the extension leaves this script running in tabs that were already open,
// cut off from the extension: chrome.runtime.id goes away and every chrome call fails. Chrome
// doesn't put the new copy in those tabs, so only a reload of the page saves anything again.
const extensionGone = () => {
  try {
    return !globalThis.chrome?.runtime?.id;
  } catch {
    return true;
  }
};

// Downloads the browser took and hasn't finished. Their end comes from the worker, so after a
// reload it never would, and the page would wait out its whole deadline. While any is under way
// this checks every few seconds, and tells the page each one is gone once the extension is. One
// with no end by the time the page has given up on it stops being watched.
const RELOAD_CHECK = 5000;
const WATCH_AT_MOST = 15 * 60 * 1000;
const downloadsUnderway = new Map(); // key -> when the browser took it
// Ends that came in before the worker's answer about starting them.
const endedEarly = new Set();
let reloadCheck = 0;
const stopReloadCheck = () => {
  clearInterval(reloadCheck);
  reloadCheck = 0;
};
function checkForReload() {
  const now = Date.now();
  for (const [key, since] of downloadsUnderway) if (now - since > WATCH_AT_MOST) downloadsUnderway.delete(key);
  if (!downloadsUnderway.size) {
    stopReloadCheck();
    return;
  }
  if (!extensionGone()) return;
  stopReloadCheck();
  const keys = [...downloadsUnderway.keys()];
  downloadsUnderway.clear();
  for (const key of keys) toMain({ push: 'download', data: { key, state: 'gone' } });
}
function downloadStarted(key, answer) {
  if (endedEarly.delete(key) || answer?.state === 'complete' || answer?.state === 'interrupted') return;
  downloadsUnderway.set(key, Date.now());
  reloadCheck ||= setInterval(checkForReload, RELOAD_CHECK);
}
function downloadEnded(key) {
  if (downloadsUnderway.delete(key)) {
    if (!downloadsUnderway.size) stopReloadCheck();
    return;
  }
  endedEarly.add(key);
  if (endedEarly.size > 50) endedEarly.delete(endedEarly.values().next().value);
}

async function workerStorageRequest(type, payload) {
  const answer = await chrome.runtime.sendMessage({
    type,
    ...payload,
    generation: storageEpoch,
    baseRevisions: clone(physicalRevisions),
  });
  if (!answer?.ok) throw new Error(answer?.error || 'the browser could not save the settings');
  if (answer.result?.committed !== false) await waitForRevision(answer.result ?? {});
  const result = clone(answer.result);
  if (isRecord(result) && Object.hasOwn(result, 'revisions')) result.revisions = visibleRevisions(result.revisions);
  return result;
}

const handlers = {
  'storage:load': async () => {
    const generation = storageRevisionGeneration;
    const recovering = revisionsInitialized;
    // Game frames hold no settings record to recover, and the worker only answers Facebook's top frame.
    if (storageAccess.kind === 'facebook') {
      const recovery = await chrome.runtime.sendMessage({ type: 'storage:recover' });
      if (!recovery?.ok) throw new Error(recovery?.error || 'the browser could not recover the saved settings');
    }
    const saved = await chrome.storage.local.get(persistentKeys);
    const revisions = saved?.[STORAGE_REVISIONS_KEY];
    if (storageRevisionGeneration === generation) {
      if (recovering) {
        acceptRevisionEvent(revisions, physicalRevisions, revisions);
        return visibleStorage({ ...saved, [STORAGE_REVISIONS_KEY]: clone(storageRevisions) });
      }
      initializeRevisions(revisions);
    }
    return visibleStorage(saved);
  },
  'storage:set': ({ key, value }) => {
    if (temporaryWriteKeys.has(key)) {
      if (value === null) {
        temporaryActivity.delete(key);
        if (!temporaryActivityKeys.has(key)) temporaryRemoved.add(key);
      } else {
        temporaryRemoved.delete(key);
        temporaryActivity.set(key, clone(value));
      }
      return undefined;
    }
    return value === null ? chrome.storage.local.remove(key) : chrome.storage.local.set({ [key]: value });
  },
  'storage:remove': ({ key }) => {
    if (temporaryWriteKeys.has(key)) {
      temporaryActivity.delete(key);
      if (!temporaryActivityKeys.has(key)) temporaryRemoved.add(key);
      return undefined;
    }
    return chrome.storage.local.remove(key);
  },
  'storage:mutate': ({ key, mutation }) => {
    if (temporaryActivityKeys.has(key)) {
      const state = mutation.seen && applySeenOperation(temporaryActivity.get(key), temporaryActivity.get(seenClearKey(key)), mutation.seen);
      const value = state ? state.entries : applyWatchedOperation(temporaryActivity.get(key), mutation.watched);
      if (!allowedValue(key, value)) throw new Error('the saved values are too large');
      if (state) temporaryActivity.set(seenClearKey(key), state.clearedAt);
      temporaryActivity.set(key, value);
      return state ? { value: clone(value), seenCleared: clone(state.clearedAt), committed: true } : clone(value);
    }
    return workerStorageRequest('storage:mutate', { key, mutation });
  },
  'storage:migrate': ({ key, doneKey, mutation, receipt, sourceKey, sourceDoneKey }) => (
    workerStorageRequest('storage:migrate', {
      key,
      doneKey,
      mutation,
      receipt,
      sourceKey,
      sourceDoneKey,
    })
  ),
  download: async ({ url, name, key }) => {
    const answer = await askWorker({ type: 'download', url, name, key });
    downloadStarted(key, answer);
    return answer;
  },
  // The extension's own fetch. The worker answers once it has started, and the end comes like a
  // download's, as does a reload while it runs. Firefox has no offscreen documents, so the
  // page's own fetch is the save there.
  'fetch-save': async ({ url, parts, name, key, byteLimit }) => {
    if (GECKO) throw new Error("this browser can't fetch it outside the page");
    const answer = await askWorker({ type: 'fetch-save', ...(parts ? { parts: [...parts] } : { url }), name, key, byteLimit });
    downloadStarted(key, answer);
    return answer;
  },
  // A cancelled download never gets an end from the worker, so it stops being watched here. The
  // page cancels one it gave up waiting on too.
  'download:cancel': ({ key }) => {
    downloadEnded(key);
    return askWorker({ type: 'download:cancel', key });
  },
  'update:check': () => askWorker({ type: 'update:check' }),
  'tab:keep': ({ keep }) => askWorker({ type: 'tab:keep', keep }, { again: false }),
  'badge:count': ({ count }) => askWorker({ type: 'badge:count', count }, { again: false }),
};

// Chrome stops an idle worker, and one stopped in the middle of an answer leaves the message
// with none, so it's asked once more. A download's key makes the second ask find the download the
// first one started instead of starting another, and a second update check waits out the first
// one's cooldown. A tab hold and a toolbar count are asked once: a let-go or a 0 sent as the page
// goes into the back/forward cache loses its answer, and sent again on the way back it would land
// after the page's new ask.
async function askWorker(message, { again = true } = {}) {
  let answer;
  try {
    answer = await chrome.runtime.sendMessage(message);
  } catch (error) {
    if (!again) throw error;
    answer = await chrome.runtime.sendMessage(message);
  }
  if (!answer?.ok) throw new Error(answer?.error || 'the browser could not save it');
  return answer.result;
}

async function onRequest(event) {
  if (typeof event.detail !== 'string') return;
  if (
    event.detail.length > BRIDGE_MAX_MESSAGE_BYTES
    || encoder.encode(event.detail).byteLength > BRIDGE_MAX_MESSAGE_BYTES
  ) return;
  let message;
  try {
    message = JSON.parse(event.detail);
  } catch {
    return;
  }
  const { id, type, payload } = message ?? {};
  const handler = Object.hasOwn(handlers, type) ? handlers[type] : null;
  if (!Number.isSafeInteger(id) || id < 0) return;
  const fail = (error) => toMain({ id, ok: false, error });
  if (activeRequests.has(id)) {
    fail('that extension request is already running');
    return;
  }
  if (activeRequests.size >= BRIDGE_MAX_PENDING) {
    fail('too many extension requests are running');
    return;
  }
  if (!requestAllowedNow(type)) {
    fail('too many extension requests were sent');
    return;
  }
  try {
    if (!handler) throw new Error(`unknown request ${type}`);
    const body = payload ?? {};
    if (type.startsWith('storage:') && !validStorageRequest(type, body)) throw new Error('that storage request is not allowed');
    if (DOWNLOAD_TYPES.has(type) && !validDownloadRequest(type, body)) throw new Error('that download request is not allowed');
    if (type === 'update:check' && !(storageAccess.kind === 'facebook' && onlyKeys(body, []))) throw new Error('that update request is not allowed');
    if (type === 'tab:keep' && !(storageAccess.kind === 'facebook' && onlyKeys(body, ['keep']) && typeof body.keep === 'boolean')) throw new Error('that tab request is not allowed');
    if (type === 'badge:count' && !(storageAccess.kind === 'facebook' && onlyKeys(body, ['count']) && Number.isSafeInteger(body.count) && body.count >= 0)) throw new Error('that toolbar request is not allowed');
    activeRequests.add(id);
    const result = await handler(body);
    if (type.startsWith('storage:') && !matchesCapturedAccount()) throw new Error('that storage request is not allowed');
    toMain({ id, ok: true, result: result ?? null });
  } catch (error) {
    toMain({ id, ok: false, error: String(error?.message ?? error), ...(extensionGone() ? { gone: true } : {}) });
  } finally {
    activeRequests.delete(id);
  }
}

document.addEventListener(HELLO_MAIN, (event) => {
  if (channel || typeof event.detail !== 'string' || !SECRET.test(event.detail)) return;
  channel = channelNames(event.detail);
  document.addEventListener(channel.toIsolated, onRequest);

  // Changes from other tabs and the extension's own pages. This tab's writes come back too,
  // and the page script skips those.
  const forwardStorageChange = async (changes) => {
    if (!matchesCapturedAccount()) return;
    // A change to none of this page's keys (the worker's own records) needs no read and has
    // nothing to say.
    if (Object.keys(changes).every((key) => key !== STORAGE_REVISIONS_KEY && !storageAccess.values.has(key))) return;
    // Normal windows' activity events carry no private-tab data and need no storage read.
    if (memoryOnlyActivity && Object.keys(changes).every((key) => key !== STORAGE_REVISIONS_KEY && !persistentKeys.includes(key))) return;
    let currentSnapshot;
    try {
      currentSnapshot = await readCurrentStorage();
      if (!matchesCapturedAccount()) return;
    } catch (error) {
      const detail = String(error?.message ?? error ?? '') || 'the browser could not verify a storage change';
      // Which of this page's keys the change was for, so the page only doubts those.
      const keys = Object.keys(changes).filter((key) => storageAccess.values.has(key));
      toMain({
        push: 'storage',
        data: {},
        meta: { error: detail, keys },
      });
      return;
    }
    const data = {};
    const revisionChange = changes[STORAGE_REVISIONS_KEY];
    let revisions = revisionChange?.newValue;
    let revisionOldValue = revisionChange?.oldValue;
    const currentRevisions = currentSnapshot?.[STORAGE_REVISIONS_KEY];
    let fullSnapshot = Boolean(
      Object.hasOwn(changes, STORAGE_REVISIONS_KEY)
      && currentSnapshot
      && sameRevisions(currentRevisions, revisions),
    );
    if (
      Object.hasOwn(changes, STORAGE_REVISIONS_KEY)
      && currentSnapshot
      && !sameRevisions(currentRevisions, revisions)
    ) {
      if (sameRevisions(currentRevisions, physicalRevisions)) return;
      revisions = currentRevisions;
      revisionOldValue = physicalRevisions;
      fullSnapshot = true;
    }
    let resetRevisions = false;
    let reactivatedEpoch = null;
    if (Object.hasOwn(changes, STORAGE_REVISIONS_KEY)) {
      const acceptedEvent = acceptRevisionEvent(revisions, revisionOldValue, currentRevisions);
      if (!acceptedEvent.accepted) return;
      storageRevisionGeneration++;
      resetRevisions = acceptedEvent.reset;
      if (acceptedEvent.reactivated) reactivatedEpoch = storageEpoch;
    }
    const accepted = {};
    const barriers = {};
    const forwarded = fullSnapshot
      ? Object.fromEntries(Object.entries(currentSnapshot)
        .filter(([key]) => key === STORAGE_REVISIONS_KEY || (storageAccess.values.has(key) && !temporaryActivityKeys.has(key)))
        .map(([key, newValue]) => [key, { newValue }]))
      : changes;
    if (fullSnapshot) {
      for (const [key, newValue] of temporaryActivity) forwarded[key] = { newValue };
      for (const key of temporaryRemoved) forwarded[key] = { newValue: undefined };
    }
    if (fullSnapshot && validStorageRevisions(revisions)) {
      for (const key of Object.keys(revisions)) {
        if (
          key !== STORAGE_REVISION_EPOCH_KEY
          && key !== STORAGE_REVISION_ORDER_KEY
          && storageAccess.values.has(key)
          && !temporaryActivityKeys.has(key)
          && !Object.hasOwn(currentSnapshot, key)
        ) forwarded[key] = { newValue: undefined };
      }
    }
    for (const [key, { newValue: eventValue }] of Object.entries(forwarded)) {
      if (key === STORAGE_REVISIONS_KEY) continue;
      if (!storageAccess.values.has(key)) continue;
      if (temporaryActivityKeys.has(key) && !fullSnapshot) continue;
      if (!fullSnapshot && temporaryWriteKeys.has(key) && (temporaryActivity.has(key) || temporaryRemoved.has(key))) continue;
      let newValue = eventValue;
      if (!fullSnapshot && currentSnapshot) {
        const currentValue = currentSnapshot[key];
        if (Object.hasOwn(changes, STORAGE_REVISIONS_KEY)) {
          if (!sameRevisions(currentValue, eventValue)) continue;
        } else {
          newValue = currentValue;
        }
      }
      if (newValue !== undefined && !allowedValue(key, newValue)) newValue = undefined;
      data[key] = newValue ?? null;
      if (!temporaryActivityKeys.has(key)) {
        if (
          validStorageRevisions(revisions)
          && storageRevisionEpoch(revisions) === storageEpoch
          && Number.isSafeInteger(revisions[key])
        ) accepted[key] = revisions[key];
        else if (Number.isSafeInteger(storageRevisions?.[key])) barriers[key] = storageRevisions[key];
      }
    }
    if (Object.keys(data).length || resetRevisions) {
      const meta = {
        revisions: accepted,
        barriers,
        state: visibleRevisions(storageRevisions),
        resetRevisions,
        reactivatedEpoch,
        snapshot: fullSnapshot,
        epoch: storageEpoch,
      };
      if (fullSnapshot && jsonBytes({ push: 'storage', data, meta }, BRIDGE_MAX_MESSAGE_BYTES) > BRIDGE_MAX_MESSAGE_BYTES) {
        const droppable = Object.keys(data)
          .filter((key) => storagePriority(key) > 0)
          .sort((a, b) => storagePriority(b) - storagePriority(a) || jsonBytes(data[b], BRIDGE_MAX_MESSAGE_BYTES) - jsonBytes(data[a], BRIDGE_MAX_MESSAGE_BYTES));
        for (const key of droppable) {
          delete data[key];
          delete accepted[key];
          delete barriers[key];
          // Dropping any key makes the push non-exhaustive; keeping snapshot=true would cause
          // bridge.js to delete omitted keys from its cache.
          meta.snapshot = false;
          if (jsonBytes({ push: 'storage', data, meta }, BRIDGE_MAX_MESSAGE_BYTES) <= BRIDGE_MAX_MESSAGE_BYTES) break;
        }
      }
      try {
        toMain({ push: 'storage', data, meta });
      } catch (error) {
        toMain({
          push: 'storage',
          data: {},
          meta: { error: String(error?.message ?? error), keys: Object.keys(data) },
        });
      }
    }
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    storageChangeTail = storageChangeTail.then(
      () => forwardStorageChange(changes),
      () => forwardStorageChange(changes),
    );
  });
  // The toolbar button, and how a download ended: complete, interrupted (the browser took the
  // file and stopped), or failed (the extension's own fetch didn't get the file to the browser).
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'open-settings') toMain({ push: 'open-settings' });
    if (
      message?.type === 'download-state'
      && validDownloadKey(message.key)
      && (message.state === 'complete' || message.state === 'interrupted' || message.state === 'failed')
    ) {
      const error = message.state !== 'complete' ? String(message.error ?? '').slice(0, 200) : undefined;
      const final = message.state === 'failed' && message.final === true;
      downloadEnded(message.key);
      toMain({ push: 'download', data: { key: message.key, state: message.state, ...(error ? { error } : {}), ...(final ? { final } : {}) } });
    }
    if (message?.type === 'storage-error') {
      toMain({
        push: 'storage',
        data: {},
        meta: { error: String(message.error) || 'the browser could not verify a storage change' },
      });
    }
  });
  // Ready comes last, so every queued request sees the storage and toolbar listeners in place.
  // MAIN shares Facebook's realm, so private-window metadata stays in this world.
  toMain({ ready: true, activityContext: 'managed' });
  // Whether the toolbar button is waiting on this tab: it opened it, or reloaded it because it
  // had no script yet. Asking also starts the worker again if Chrome stopped it meanwhile.
  // A worker on its way out can drop the first ask, as with downloads, so it asks once more.
  if (storageAccess.kind === 'facebook') {
    const ask = () => chrome.runtime.sendMessage({ type: 'settings:pending' });
    ask().catch(ask).then((answer) => {
      if (answer?.ok && answer.result === true) toMain({ push: 'open-settings' });
    }).catch(() => {});
  }
});

// For when the page script started first and its hello went unheard.
document.dispatchEvent(new CustomEvent(HELLO_ISOLATED));
