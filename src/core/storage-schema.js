// Shared bridge protocol limits, storage revision validation, and settings mutation schemas.
// Used by src/core/bridge.js (MAIN), extension/isolated.js (ISOLATED), and extension/background.js
// (service worker prelude) so all three trust boundaries enforce identical rules.

export const STORAGE_REVISIONS_KEY = 'hushfacebookWeb.storageRevisions';
export const STORAGE_REVISION_EPOCH_KEY = '__epoch';
export const STORAGE_REVISION_ORDER_KEY = '__order';

export const BRIDGE_MAX_PENDING = 64;
export const BRIDGE_MAX_MESSAGE_BYTES = 1536 * 1024;
export const BRIDGE_MAX_VALUE_BYTES = 1024 * 1024;
export const SEEN_MAX_BYTES = 512 * 1024;
export const POSITIONS_MAX_BYTES = 128 * 1024;
export const SEEN_SETTINGS_MAX_BYTES = 64 * 1024;
export const BRIDGE_RATE_WINDOW = 10000;
export const BRIDGE_MAX_REQUESTS_PER_WINDOW = 120;
// Remembered volume writes on every volumechange, so a slider drag runs near 60 a second.
export const BRIDGE_MAX_WRITES_PER_WINDOW = 600;
export const BRIDGE_MAX_DOWNLOADS_PER_WINDOW = 8;
// A page's name for one of its downloads (a UUID).
export const BRIDGE_DOWNLOAD_KEY = /^[A-Za-z0-9-]{8,64}$/;
// MAX_JOIN_BYTES in src/core/media-fetch.js: the most a fetch-save may transfer.
export const FETCH_SAVE_MAX_BYTES = 750e6;

export const SAFE_FIELD = /^(?!__proto__$|prototype$|constructor$)[A-Za-z][A-Za-z0-9._-]{0,127}$/;
export const MIGRATION_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;
// Custom CSS takes 50,000 characters, the longest text setting.
export const SETTING_TEXT_MAX = 65536;

export const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const onlyKeys = (value, names) => (
  isRecord(value) && Object.keys(value).every((name) => names.includes(name))
);

export function utf8TextBytes(text, max = BRIDGE_MAX_VALUE_BYTES) {
  if (typeof text !== 'string' || text.length > max) return Infinity;
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > max) return bytes;
  }
  return bytes;
}

export function jsonBytes(value, max = BRIDGE_MAX_VALUE_BYTES) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    return Infinity;
  }
  return utf8TextBytes(text, max);
}

export function utf8Bytes(value, max = BRIDGE_MAX_VALUE_BYTES) {
  if (typeof value === 'string') return utf8TextBytes(value, max);
  return jsonBytes(value, max);
}

export function validStorageRevisions(value) {
  if (!isRecord(value)) return false;
  const epoch = value[STORAGE_REVISION_EPOCH_KEY];
  const order = value[STORAGE_REVISION_ORDER_KEY];
  if (typeof epoch !== 'string' || !epoch || !Number.isSafeInteger(order) || order < 0) return false;
  return Object.entries(value).every(([key, revision]) => (
    key === STORAGE_REVISION_EPOCH_KEY
      ? typeof revision === 'string' && revision.length > 0
      : key === STORAGE_REVISION_ORDER_KEY
        ? Number.isSafeInteger(revision) && revision >= 0
        : Number.isSafeInteger(revision) && revision >= 0 && revision <= order
  ));
}

export const storageRevisionEpoch = (value) => (
  validStorageRevisions(value) && typeof value[STORAGE_REVISION_EPOCH_KEY] === 'string'
    ? value[STORAGE_REVISION_EPOCH_KEY]
    : null
);

export const primitiveSetting = (value) => (
  typeof value === 'boolean'
  || (typeof value === 'string' && value.length <= SETTING_TEXT_MAX)
  || Number.isFinite(value)
);

export const settingsRecord = (value) => (
  isRecord(value)
  && Object.keys(value).length <= 256
  && Object.entries(value).every(([name, setting]) => SAFE_FIELD.test(name) && primitiveSetting(setting))
);

export const migrationReceipt = (value) => (
  Array.isArray(value)
  && value.length <= 128
  && value.every((id) => typeof id === 'string' && MIGRATION_ID.test(id))
);

export const conditionsRecord = (value) => (
  value === undefined
  || (
    isRecord(value)
    && Object.keys(value).length <= 256
    && Object.entries(value).every(([name, condition]) => (
      SAFE_FIELD.test(name)
      && isRecord(condition)
      && Object.keys(condition).every((field) => field === 'exists' || field === 'value')
      && typeof condition.exists === 'boolean'
      && (!condition.exists || primitiveSetting(condition.value))
    ))
  )
);

export function settingsMutation(mutation) {
  if (!onlyKeys(mutation, ['replace', 'initialize', 'set', 'remove', 'conditions', 'guard', 'guarded', 'migrationOwners', 'expected', 'removeRecord'])) return false;
  if (mutation.removeRecord === true) {
    return Object.keys(mutation).every((name) => name === 'removeRecord' || name === 'expected')
      && (mutation.expected === undefined || settingsRecord(mutation.expected));
  }
  if (Object.hasOwn(mutation, 'replace') && !settingsRecord(mutation.replace)) return false;
  if (Object.hasOwn(mutation, 'initialize') && !settingsRecord(mutation.initialize)) return false;
  if (Object.hasOwn(mutation, 'expected') && !settingsRecord(mutation.expected)) return false;
  if (mutation.set !== undefined && !settingsRecord(mutation.set)) return false;
  if (mutation.remove !== undefined && (!Array.isArray(mutation.remove) || mutation.remove.length > 256 || mutation.remove.some((name) => !SAFE_FIELD.test(name)))) return false;
  if (!conditionsRecord(mutation.conditions) || !conditionsRecord(mutation.guard)) return false;
  if (mutation.guarded !== undefined && (!Array.isArray(mutation.guarded) || mutation.guarded.length > 256 || mutation.guarded.some((name) => !SAFE_FIELD.test(name)))) return false;
  if (
    mutation.migrationOwners !== undefined
    && (!isRecord(mutation.migrationOwners) || Object.entries(mutation.migrationOwners).some(([name, id]) => !SAFE_FIELD.test(name) || !MIGRATION_ID.test(id)))
  ) return false;
  return jsonBytes(mutation) <= BRIDGE_MAX_VALUE_BYTES;
}

export const receiptMutation = (mutation) => (
  onlyKeys(mutation, ['union'])
  && migrationReceipt(mutation.union)
  && jsonBytes(mutation) <= BRIDGE_MAX_VALUE_BYTES
);

export function takeRate(times, limit, now = Date.now(), windowMs = BRIDGE_RATE_WINDOW) {
  while (times.length && now - times[0] >= windowMs) times.shift();
  if (times.length >= limit) return false;
  times.push(now);
  return true;
}
