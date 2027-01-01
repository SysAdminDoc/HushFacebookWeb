// What the extension lets a Facebook page keep beside its settings: every storage key and the
// shape its value must have. extension/isolated.js builds its allowlist from FACEBOOK_VALUES,
// and tests/storage-values.test.js checks that every key the page script passes to storage has
// a row here, so a new stored value can't work in the userscript and be refused in the
// extension (#22's "that storage request is not allowed", 2026-12-21).
// Keep this module free of chrome.* and the DOM: tests and the isolated bundle both load it.

import { isRecord, SAFE_FIELD } from './storage-schema.js';
import { validSeenBarrier } from './seen.js';
import { validWatchedRecord } from './watched.js';

export const GAME_KEY = 'instantGamesAds.enabled';
export const READ_ONLY_KEY = 'extensionUpdate';
const UPDATE_VERSION = /^\d+(?:\.\d+)*$/;

export const boundedString = (value, max = 20000) => typeof value === 'string' && value.length <= max;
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

export const FACEBOOK_VALUES = new Map([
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
