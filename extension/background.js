// The extension's service worker: saves photos and videos with chrome.downloads, and opens the
// settings panel from the toolbar button. A classic script, so openSettings is a global the
// live check can call the way a click would.
/* global HfwWatched, HfwSeen */

const FACEBOOK = ['www.facebook.com', 'web.facebook.com'];
// Where the script's downloads come from: Facebook's media servers, never facebook.com, whose
// l.facebook.com sends you on to any site. And the endings extensionOf in src/core/download.js
// gives a photo or video's name.
const SAVABLE = /(^|\.)fbcdn\.net$/;
const MEDIA_ENDING = /\.(?:mp4|m4v|webm|jpg|png|gif|webp|heic)$/i;
// The downloads pages are waiting to hear about, by the key each page made up (the pattern is
// src/core/bridge.js BRIDGE_DOWNLOAD_KEY). Session storage keeps them while Chrome stops and
// starts this worker, so the page that asked still hears how its download ended.
const DOWNLOADS_KEY = 'hushfacebookWeb.downloads';
const DOWNLOAD_KEY = /^[A-Za-z0-9-]{8,64}$/;
const DOWNLOADS_KEPT = 64;
const DOWNLOAD_KEPT_FOR = 24 * 60 * 60 * 1000;
const STORAGE_REVISIONS_KEY = 'hushfacebookWeb.storageRevisions';
const STORAGE_REVISION_EPOCH_KEY = '__epoch';
const STORAGE_REVISION_ORDER_KEY = '__order';
const PREFERENCE_KEY = /^settings(?:@[a-z0-9]+)?(?:\.migrated)?$/;
const WATCHED_KEY = /^rememberWatched\.list@(?:[a-f0-9]{32}|signed-out)$/;
const SETTINGS_KEY = /^settings(?:@[a-z0-9]+)?$/;
const LEGACY_ACCOUNT_KEY = /^settings@[a-z0-9]{1,7}$/;
// What an account adds to the v0.0.2 record's receipt once it took that record (claimFor in
// settings.js). It isn't a migration, so it isn't copied into the account's own receipt.
const CLAIM_PREFIX = 'claimed-by-';
const PENDING_RECOVERY_KEY = 'hushfacebookWeb.pendingPreferenceRecovery';
const DIRECT_STORAGE_RETRY_DELAYS = [50, 150];
const FACEBOOK_ORIGINS = new Set(['https://www.facebook.com', 'https://web.facebook.com']);
const MESSAGE_MAX_BYTES = 1536 * 1024;
const VALUE_MAX_BYTES = 1024 * 1024;
const REQUEST_RATE_WINDOW = 10000;
const REQUESTS_PER_WINDOW = 120;
const DOWNLOADS_PER_WINDOW = 8;
// MAX_JOIN_BYTES in src/core/media-fetch.js: the most a fetch-save may transfer.
const FETCH_SAVE_MAX_BYTES = 750e6;
const SAFE_FIELD = /^(?!__proto__$|prototype$|constructor$)[A-Za-z][A-Za-z0-9._-]{0,127}$/;
const MIGRATION_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;
let storageMutationTail = Promise.resolve();
const pendingStorageWrites = [];
const pendingStorageRemovals = new Set();
const pendingDirectRecoveries = new Map();
const deferredDirectChanges = new Map();
let pendingDirectRecoveriesLoad = null;
const senderRates = new Map();

function utf8Bytes(value, max = VALUE_MAX_BYTES) {
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return Infinity;
  }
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

// A page Chrome prerenders (Facebook typed into the address bar) has a top frame whose frameId
// isn't 0 until it's shown, and its content scripts load settings before then.
function trustedSender(sender) {
  if (!sender?.tab || !Number.isInteger(sender.tab.id)) return false;
  if (sender.frameId !== 0 && sender.documentLifecycle !== 'prerender') return false;
  if (!FACEBOOK_ORIGINS.has(sender.origin)) return false;
  const parsed = hostOf(sender.url);
  return parsed?.protocol === 'https:' && sender.origin === parsed.origin && FACEBOOK.includes(parsed.hostname);
}

function takeRate(list, limit, now) {
  while (list.length && now - list[0] >= REQUEST_RATE_WINDOW) list.shift();
  if (list.length >= limit) return false;
  list.push(now);
  return true;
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
  return takeRate(rate.requests, REQUESTS_PER_WINDOW, now)
    && ((type !== 'download' && type !== 'fetch-save') || takeRate(rate.downloads, DOWNLOADS_PER_WINDOW, now));
}

function onlyKeys(value, names) {
  return isStorageRecord(value) && Object.keys(value).every((name) => names.includes(name));
}

// Custom CSS takes 50,000 characters, the longest text setting.
function primitiveSetting(value) {
  return typeof value === 'boolean'
    || (typeof value === 'string' && value.length <= 65536)
    || Number.isFinite(value);
}

function settingsRecord(value) {
  return isStorageRecord(value)
    && Object.keys(value).length <= 256
    && Object.entries(value).every(([name, setting]) => SAFE_FIELD.test(name) && primitiveSetting(setting));
}

function migrationReceipt(value) {
  return Array.isArray(value)
    && value.length <= 128
    && value.every((id) => typeof id === 'string' && MIGRATION_ID.test(id));
}

function conditionsRecord(value) {
  return value === undefined || (
    isStorageRecord(value)
    && Object.keys(value).length <= 256
    && Object.entries(value).every(([name, condition]) => (
      SAFE_FIELD.test(name)
      && isStorageRecord(condition)
      && Object.keys(condition).every((field) => field === 'exists' || field === 'value')
      && typeof condition.exists === 'boolean'
      && (!condition.exists || primitiveSetting(condition.value))
    ))
  );
}

function settingsMutation(mutation) {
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
    && (!isStorageRecord(mutation.migrationOwners) || Object.entries(mutation.migrationOwners).some(([name, id]) => !SAFE_FIELD.test(name) || !MIGRATION_ID.test(id)))
  ) return false;
  return utf8Bytes(mutation) <= VALUE_MAX_BYTES;
}

function receiptMutation(mutation) {
  return onlyKeys(mutation, ['union'])
    && migrationReceipt(mutation.union)
    && utf8Bytes(mutation) <= VALUE_MAX_BYTES;
}

function validWorkerRequest(message) {
  if (!isStorageRecord(message) || utf8Bytes(message, MESSAGE_MAX_BYTES) > MESSAGE_MAX_BYTES) return false;
  if (message.type === 'storage:recover' || message.type === 'settings:pending' || message.type === 'update:check') return onlyKeys(message, ['type']);
  if (message.type === 'tab:keep') return onlyKeys(message, ['type', 'keep']) && typeof message.keep === 'boolean';
  if (message.type === 'badge:count') return onlyKeys(message, ['type', 'count']) && Number.isSafeInteger(message.count) && message.count >= 0;
  if (message.type === 'storage:mutate') {
    if (!onlyKeys(message, ['type', 'key', 'mutation', 'generation', 'baseRevisions'])) return false;
    if (WATCHED_KEY.test(message.key)) return onlyKeys(message.mutation, ['watched']) && HfwWatched.validWatchedOperation(message.mutation.watched);
    if (HfwSeen.seenStorageKey(message.key)) return onlyKeys(message.mutation, ['seen']) && HfwSeen.validSeenOperation(message.mutation.seen);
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

function validStorageRevisions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const epoch = value[STORAGE_REVISION_EPOCH_KEY];
  const order = value[STORAGE_REVISION_ORDER_KEY];
  if (typeof epoch !== 'string' || !epoch || !Number.isSafeInteger(order) || order < 0) return false;
  return Object.entries(value).every(([name, revision]) => (
    name === STORAGE_REVISION_EPOCH_KEY
      ? typeof revision === 'string' && revision.length > 0
      : name === STORAGE_REVISION_ORDER_KEY
        ? Number.isSafeInteger(revision) && revision >= 0
        : Number.isSafeInteger(revision) && revision >= 0 && revision <= order
  ));
}

function sameStorageRevisions(left, right) {
  if (left === undefined || right === undefined) return left === right;
  try {
    const names = (value) => Object.keys(value).sort().map((name) => [name, value[name]]);
    return JSON.stringify(names(left)) === JSON.stringify(names(right));
  } catch {
    return false;
  }
}

function sameStorageValue(left, right) {
  if (left === undefined || right === undefined) return left === right;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function isStorageRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function loadPendingDirectRecoveries() {
  if (pendingDirectRecoveriesLoad) return pendingDirectRecoveriesLoad;
  pendingDirectRecoveriesLoad = (async () => {
    if (!chrome.storage.session?.get) return;
    const saved = await chrome.storage.session.get(PENDING_RECOVERY_KEY);
    const record = saved?.[PENDING_RECOVERY_KEY];
    if (!record || typeof record !== 'object' || Array.isArray(record)) return;
    for (const [key, entry] of Object.entries(record)) {
      if (
        !PREFERENCE_KEY.test(key)
        || !entry
        || typeof entry !== 'object'
        || Array.isArray(entry)
        || !entry.mutation
        || typeof entry.mutation !== 'object'
        || Array.isArray(entry.mutation)
      ) continue;
      pendingDirectRecoveries.set(key, {
        expected: entry.missing === true ? undefined : structuredClone(entry.expected),
        mutation: structuredClone(entry.mutation),
      });
    }
  })().catch((error) => {
    pendingDirectRecoveriesLoad = null;
    throw error;
  });
  return pendingDirectRecoveriesLoad;
}

async function persistPendingDirectRecoveries() {
  if (!chrome.storage.session?.set) return;
  const record = {};
  for (const [key, entry] of pendingDirectRecoveries) {
    record[key] = {
      missing: entry.expected === undefined,
      expected: entry.expected === undefined ? null : structuredClone(entry.expected),
      mutation: structuredClone(entry.mutation),
    };
  }
  await chrome.storage.session.set({ [PENDING_RECOVERY_KEY]: record });
}

async function rememberDirectRecovery(key, expected, mutation) {
  if (!PREFERENCE_KEY.test(key) || !mutation) return;
  await loadPendingDirectRecoveries();
  await replayDeferredDirectChanges();
  const previous = pendingDirectRecoveries.get(key);
  const retainedMutation = Object.hasOwn(mutation, 'union') && Object.hasOwn(previous?.mutation ?? {}, 'union')
    ? { union: [...new Set([...previous.mutation.union, ...mutation.union])] }
    : structuredClone(mutation);
  pendingDirectRecoveries.set(key, {
    expected: structuredClone(expected),
    mutation: retainedMutation,
  });
  await persistPendingDirectRecoveries();
}

async function pendingRecoveryFor(key, current) {
  await loadPendingDirectRecoveries();
  await replayDeferredDirectChanges();
  const recovery = pendingDirectRecoveries.get(key);
  if (!recovery) return { value: current, recovery: null };
  if (!Object.hasOwn(recovery.mutation, 'union') && !sameStorageValue(current, recovery.expected)) {
    pendingDirectRecoveries.delete(key);
    try {
      await persistPendingDirectRecoveries();
    } catch (error) {
      pendingDirectRecoveries.set(key, recovery);
      throw error;
    }
    return { value: current, recovery: null };
  }
  if (recovery.mutation.removeRecord === true) {
    return { value: undefined, recovery, removed: true };
  }
  const mutation = Object.hasOwn(recovery.mutation, 'union')
    ? structuredClone(recovery.mutation)
    : { ...structuredClone(recovery.mutation), expected: structuredClone(recovery.expected) };
  return { value: applyStorageMutation(current, mutation), recovery, removed: false };
}

async function finishDirectRecovery(key, recovery) {
  if (!recovery || pendingDirectRecoveries.get(key) !== recovery) return;
  pendingDirectRecoveries.delete(key);
  try {
    await persistPendingDirectRecoveries();
  } catch (error) {
    pendingDirectRecoveries.set(key, recovery);
    throw error;
  }
}

function storageRevisionsRegressed(current, base) {
  if (!validStorageRevisions(current) || !validStorageRevisions(base)) return false;
  if (current[STORAGE_REVISION_EPOCH_KEY] !== base[STORAGE_REVISION_EPOCH_KEY]) return false;
  if (current[STORAGE_REVISION_ORDER_KEY] < base[STORAGE_REVISION_ORDER_KEY]) return true;
  return Object.entries(base).some(([name, revision]) => (
    name !== STORAGE_REVISION_EPOCH_KEY
    && name !== STORAGE_REVISION_ORDER_KEY
    && (!Number.isSafeInteger(current[name]) || current[name] < revision)
  ));
}

function applyStorageMutation(current, mutation) {
  if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation)) throw new TypeError('invalid storage mutation');
  if (Object.hasOwn(mutation, 'watched')) {
    if (Object.keys(mutation).length !== 1) throw new TypeError('watched-history operations cannot include other mutations');
    return HfwWatched.applyWatchedOperation(current, mutation.watched);
  }
  for (const conditions of [mutation.conditions, mutation.guard]) {
    if (conditions !== undefined && (!conditions || typeof conditions !== 'object' || Array.isArray(conditions))) {
      throw new TypeError('invalid storage conditions');
    }
    for (const condition of Object.values(conditions ?? {})) {
      if (!condition || typeof condition !== 'object' || Array.isArray(condition) || typeof condition.exists !== 'boolean') {
        throw new TypeError('invalid storage condition');
      }
    }
  }
  if (mutation.guarded !== undefined && (!Array.isArray(mutation.guarded) || mutation.guarded.some((name) => typeof name !== 'string'))) {
    throw new TypeError('invalid guarded storage fields');
  }
  if (
    mutation.migrationOwners !== undefined
    && (
      !mutation.migrationOwners
      || typeof mutation.migrationOwners !== 'object'
      || Array.isArray(mutation.migrationOwners)
      || Object.values(mutation.migrationOwners).some((id) => typeof id !== 'string')
    )
  ) throw new TypeError('invalid migration field owners');
  if (Object.hasOwn(mutation, 'expected') && !sameStorageValue(current, mutation.expected)) {
    return structuredClone(current);
  }
  const replacement = Object.hasOwn(mutation, 'replace');
  if (replacement) return structuredClone(mutation.replace);
  if (Object.hasOwn(mutation, 'union')) {
    if (!Array.isArray(mutation.union) || mutation.union.some((id) => typeof id !== 'string')) {
      throw new TypeError('union mutations require string ids');
    }
    const existing = Array.isArray(current) ? current.filter((id) => typeof id === 'string') : [];
    return [...new Set([...structuredClone(existing), ...structuredClone(mutation.union)])];
  }
  if (
    mutation.initialize !== undefined
    && (!mutation.initialize || typeof mutation.initialize !== 'object' || Array.isArray(mutation.initialize))
  ) throw new TypeError('invalid initial storage fields');
  const source = current === undefined && Object.hasOwn(mutation, 'initialize') ? mutation.initialize : current ?? {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new TypeError('storage records must be objects');
  const next = structuredClone(source);
  if (mutation.set !== undefined && (!mutation.set || typeof mutation.set !== 'object' || Array.isArray(mutation.set))) throw new TypeError('invalid storage fields');
  if (mutation.remove !== undefined && (!Array.isArray(mutation.remove) || mutation.remove.some((name) => typeof name !== 'string'))) throw new TypeError('invalid removed fields');
  const allowed = (name) => {
    const condition = mutation.conditions?.[name];
    if (!condition) return true;
    const exists = Object.hasOwn(source, name);
    return exists === condition.exists && (!exists || sameStorageValue(source[name], condition.value));
  };
  for (const name of mutation.remove ?? []) {
    if (allowed(name)) delete next[name];
  }
  for (const [name, value] of Object.entries(mutation.set ?? {})) {
    if (allowed(name)) next[name] = structuredClone(value);
  }
  return next;
}

function withoutConditionalFields(mutation) {
  const conditional = new Set(Object.keys(mutation?.conditions ?? {}));
  if (!conditional.size) return mutation;
  const set = Object.fromEntries(Object.entries(mutation.set ?? {}).filter(([name]) => !conditional.has(name)));
  const remove = (mutation.remove ?? []).filter((name) => !conditional.has(name));
  return {
    ...(Object.hasOwn(mutation, 'initialize') ? { initialize: structuredClone(mutation.initialize) } : {}),
    set,
    remove,
  };
}

function withoutCompletedMigrationFields(mutation, pending) {
  const owners = mutation?.migrationOwners;
  if (!owners || typeof owners !== 'object' || Array.isArray(owners)) return mutation;
  const completed = Object.entries(owners)
    .filter(([, migration]) => !pending.includes(migration))
    .map(([name]) => name);
  if (!completed.length) return mutation;
  const next = structuredClone(mutation);
  for (const name of completed) {
    if (next.set) delete next.set[name];
    if (next.conditions) delete next.conditions[name];
    if (next.migrationOwners) delete next.migrationOwners[name];
  }
  if (next.remove) next.remove = next.remove.filter((name) => !completed.includes(name));
  if (next.guarded) next.guarded = next.guarded.filter((name) => !completed.includes(name));
  return next;
}

function storageConditionsMatch(current, conditions) {
  const source = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  return Object.entries(conditions ?? {}).every(([name, condition]) => {
    const exists = Object.hasOwn(source, name);
    return exists === condition.exists && (!exists || sameStorageValue(source[name], condition.value));
  });
}

function nextStorageRevision(saved, keys, generation, baseRevisions) {
  const storedRevisions = saved[STORAGE_REVISIONS_KEY];
  const storedValid = validStorageRevisions(storedRevisions);
  const requestedGeneration = typeof generation === 'string' && generation ? generation : null;
  const resetMatchesStorage = requestedGeneration
    && requestedGeneration !== storedRevisions?.[STORAGE_REVISION_EPOCH_KEY]
    && sameStorageRevisions(storedRevisions, baseRevisions);
  const resetPrecededRequest = storageRevisionsRegressed(storedRevisions, baseRevisions);
  const overflowed = storedValid && storedRevisions[STORAGE_REVISION_ORDER_KEY] >= Number.MAX_SAFE_INTEGER;
  const continuing = storedValid && !overflowed && !resetMatchesStorage && !resetPrecededRequest;
  const epoch = continuing
    ? storedRevisions[STORAGE_REVISION_EPOCH_KEY]
    : resetMatchesStorage ? requestedGeneration : crypto.randomUUID();
  const revisions = continuing ? structuredClone(storedRevisions) : {
    [STORAGE_REVISION_EPOCH_KEY]: epoch,
    [STORAGE_REVISION_ORDER_KEY]: 0,
  };
  const order = revisions[STORAGE_REVISION_ORDER_KEY] + 1;
  revisions[STORAGE_REVISION_ORDER_KEY] = order;
  for (const key of keys) revisions[key] = order;
  return { epoch, order, revisions };
}

async function writeStorageCommit(values, revisions) {
  const expected = { values: structuredClone(values), revisions: structuredClone(revisions) };
  pendingStorageWrites.push(expected);
  if (pendingStorageWrites.length > 64) pendingStorageWrites.splice(0, pendingStorageWrites.length - 64);
  try {
    await chrome.storage.local.set({ ...values, [STORAGE_REVISIONS_KEY]: revisions });
  } catch (error) {
    const index = pendingStorageWrites.indexOf(expected);
    if (index >= 0) pendingStorageWrites.splice(index, 1);
    throw error;
  }
}

function queueStorageTask(run) {
  const result = storageMutationTail.then(run, run);
  storageMutationTail = result.then(() => undefined, () => undefined);
  return result;
}

// Every tab sends field mutations here. One worker queue makes the read, merge and write order
// authoritative across tabs. Independent fields survive; for one field, the accepted request
// that reaches this queue last wins.
async function commitStorageMutation({ key, mutation, generation = null, baseRevisions }, { recoverPending = true } = {}) {
  const clearKey = mutation?.seen && HfwSeen.seenStorageKey(key) ? HfwSeen.seenClearKey(key) : null;
  const saved = await chrome.storage.local.get([key, ...(clearKey ? [clearKey] : []), STORAGE_REVISIONS_KEY]);
  if (clearKey) {
    const state = HfwSeen.applySeenOperation(saved[key], saved[clearKey], mutation.seen);
    const { epoch, order, revisions } = nextStorageRevision(saved, [key, clearKey], generation, baseRevisions);
    await writeStorageCommit({ [key]: state.entries, [clearKey]: state.clearedAt }, revisions);
    return { value: state.entries, seenCleared: state.clearedAt, previous: saved[key], revision: order, epoch, revisions, committed: true };
  }
  const recovered = recoverPending
    ? await pendingRecoveryFor(key, saved[key])
    : { value: saved[key], recovery: null, removed: false };
  const malformedPreference = PREFERENCE_KEY.test(key)
    && !key.endsWith('.migrated')
    && recovered.value !== undefined
    && !isStorageRecord(recovered.value);
  const conditionalRecovery = Object.hasOwn(mutation ?? {}, 'expected');
  const current = malformedPreference && !conditionalRecovery ? undefined : recovered.value;
  const previous = structuredClone(current);
  const completedRemoval = mutation?.removeRecord === true && current === undefined;
  if (
    Object.hasOwn(mutation ?? {}, 'expected')
    && !sameStorageValue(current, mutation.expected)
    && !completedRemoval
  ) {
    const revisions = saved[STORAGE_REVISIONS_KEY];
    return {
      value: structuredClone(current),
      previous,
      revision: validStorageRevisions(revisions) ? revisions[key] : null,
      epoch: validStorageRevisions(revisions) ? revisions[STORAGE_REVISION_EPOCH_KEY] : null,
      revisions,
      committed: false,
    };
  }
  if (mutation?.removeRecord === true) {
    if (Object.keys(mutation).some((name) => name !== 'removeRecord' && name !== 'expected')) {
      throw new TypeError('invalid record removal');
    }
    const { epoch, order, revisions } = nextStorageRevision(saved, [key], generation, baseRevisions);
    if (Object.hasOwn(saved, key)) {
      pendingStorageRemovals.add(key);
      try {
        await chrome.storage.local.remove(key);
      } catch (error) {
        pendingStorageRemovals.delete(key);
        throw error;
      }
    }
    await writeStorageCommit({}, revisions);
    await finishDirectRecovery(key, recovered.recovery);
    return { value: undefined, previous, revision: order, epoch, revisions, committed: true };
  }
  const next = applyStorageMutation(current, mutation);
  const { epoch, order, revisions } = nextStorageRevision(saved, [key], generation, baseRevisions);
  // The record and its accepted-order marker change together, so every tab can reject a
  // delayed push or response without guessing from delivery order.
  await writeStorageCommit({ [key]: next }, revisions);
  await finishDirectRecovery(key, recovered.recovery);
  return { value: next, previous, revision: order, epoch, revisions, committed: true };
}

async function commitPendingDirectRecovery(key, { keepOnMismatch = false } = {}) {
  await loadPendingDirectRecoveries();
  await replayDeferredDirectChanges();
  const recovery = pendingDirectRecoveries.get(key);
  if (!recovery) return null;
  const mutation = Object.hasOwn(recovery.mutation, 'union')
    ? structuredClone(recovery.mutation)
    : { ...structuredClone(recovery.mutation), expected: structuredClone(recovery.expected) };
  const result = await commitStorageMutation({ key, mutation }, { recoverPending: false });
  if (result.committed !== false || !keepOnMismatch) await finishDirectRecovery(key, recovery);
  return result;
}

function mutateStorage(request) {
  if (typeof request?.key !== 'string' || !request.key) return Promise.reject(new TypeError('invalid storage key'));
  return queueStorageTask(() => commitStorageMutation(request));
}

function migrateStorage({
  key,
  doneKey,
  mutation,
  receipt,
  sourceKey = null,
  sourceDoneKey = null,
  generation = null,
  baseRevisions,
}) {
  if (typeof key !== 'string' || !key || typeof doneKey !== 'string' || !doneKey) {
    return Promise.reject(new TypeError('invalid migration storage keys'));
  }
  if (!Array.isArray(receipt) || receipt.some((id) => typeof id !== 'string')) {
    return Promise.reject(new TypeError('invalid migration receipt'));
  }
  if (
    (sourceKey !== null && (typeof sourceKey !== 'string' || !sourceKey))
    || (sourceDoneKey !== null && (typeof sourceDoneKey !== 'string' || !sourceDoneKey))
  ) return Promise.reject(new TypeError('invalid migration source keys'));
  // A v0.0.2 record can belong to two accounts that shared its old tag. Its first claim decides
  // whose it is, and that's settled here, where requests are taken one at a time: two tabs
  // opening at once both see it unclaimed. Anyone else copies the shared record instead, and
  // the copy that takes it writes the claim along with it.
  const fromLegacy = sourceKey !== null && LEGACY_ACCOUNT_KEY.test(sourceKey);
  const ownClaim = `${CLAIM_PREFIX}${key.slice(key.indexOf('@') + 1)}`;
  const shared = fromLegacy ? ['settings', 'settings.migrated'] : [];
  const run = async () => {
    let recoveredDependency = false;
    for (const dependency of [...new Set([key, doneKey, sourceKey, sourceDoneKey, ...shared].filter(Boolean))]) {
      const recovered = await commitPendingDirectRecovery(dependency);
      if (recovered?.committed === true) recoveredDependency = true;
    }
    const saved = await chrome.storage.local.get([
      key,
      doneKey,
      ...(sourceKey ? [sourceKey] : []),
      ...(sourceDoneKey ? [sourceDoneKey] : []),
      ...shared,
      STORAGE_REVISIONS_KEY,
    ]);
    const recovered = await pendingRecoveryFor(key, saved[key]);
    const recoveredTarget = recovered.value;
    const targetMissing = saved[key] === undefined
      || recovered.removed === true
      || !isStorageRecord(recoveredTarget);
    const target = targetMissing ? undefined : recoveredTarget;
    const legacyReceipt = fromLegacy && Array.isArray(saved[sourceDoneKey])
      ? saved[sourceDoneKey].filter((id) => typeof id === 'string')
      : [];
    const firstClaim = legacyReceipt.find((id) => id.startsWith(CLAIM_PREFIX));
    const takenByAnother = firstClaim !== undefined && firstClaim !== ownClaim;
    const copyKey = takenByAnother ? 'settings' : sourceKey;
    const copyDoneKey = takenByAnother ? 'settings.migrated' : sourceDoneKey;
    const copiesSource = targetMissing && copyKey && copyKey !== key;
    const claims = Boolean(copiesSource && fromLegacy && firstClaim === undefined);
    const rawSource = copiesSource ? saved[copyKey] : target;
    const source = isStorageRecord(rawSource) ? rawSource : {};
    const previous = structuredClone(source);
    const targetDone = Array.isArray(saved[doneKey]) ? saved[doneKey].filter((id) => typeof id === 'string') : [];
    const sourceDone = copiesSource && Array.isArray(saved[copyDoneKey])
      ? saved[copyDoneKey].filter((id) => typeof id === 'string' && !id.startsWith(CLAIM_PREFIX))
      : [];
    const done = [...new Set([...structuredClone(targetDone), ...structuredClone(sourceDone)])];
    const pending = receipt.filter((id) => !done.includes(id));
    const initializes = targetMissing && Object.hasOwn(mutation ?? {}, 'initialize');
    const filteredMutation = pending.length
      ? withoutCompletedMigrationFields(mutation, pending)
      : withoutConditionalFields(mutation);
    if (pending.length && !storageConditionsMatch(source, filteredMutation?.guard)) {
      const revisions = saved[STORAGE_REVISIONS_KEY];
      return {
        value: source,
        previous,
        receipt: done,
        completedBefore: done,
        revision: validStorageRevisions(revisions) ? revisions[key] : null,
        epoch: validStorageRevisions(revisions) ? revisions[STORAGE_REVISION_EPOCH_KEY] : null,
        revisions,
        committed: false,
        conflict: true,
        copyAll: copiesSource,
      };
    }
    const effectiveMutation = initializes
      ? { ...filteredMutation, initialize: structuredClone(source ?? {}) }
      : filteredMutation;
    const next = applyStorageMutation(target, effectiveMutation);
    const nextDone = [...new Set([...structuredClone(done), ...structuredClone(receipt)])];
    if (!pending.length && sameStorageValue(next, saved[key])) {
      const revisions = saved[STORAGE_REVISIONS_KEY];
      return {
        value: previous,
        previous,
        receipt: done,
        completedBefore: done,
        revision: validStorageRevisions(revisions) ? revisions[key] : null,
        epoch: validStorageRevisions(revisions) ? revisions[STORAGE_REVISION_EPOCH_KEY] : null,
        revisions,
        committed: recoveredDependency,
      };
    }
    const claim = claims ? { [sourceDoneKey]: [...legacyReceipt, ownClaim] } : {};
    const state = nextStorageRevision(saved, [key, doneKey, ...Object.keys(claim)], generation, baseRevisions);
    await writeStorageCommit({ [key]: next, [doneKey]: nextDone, ...claim }, state.revisions);
    await finishDirectRecovery(key, recovered.recovery);
    return {
      value: next,
      previous,
      receipt: nextDone,
      completedBefore: done,
      revision: state.order,
      epoch: state.epoch,
      revisions: state.revisions,
      committed: true,
    };
  };
  return queueStorageTask(run);
}

function directPreferenceMutation(key, change) {
  if (!/^settings(?:@[a-z0-9]+)?(?:\.migrated)?$/.test(key)) return null;
  if (key.endsWith('.migrated')) {
    const malformedNew = change.newValue !== undefined && (
      !Array.isArray(change.newValue)
      || change.newValue.some((id) => typeof id !== 'string')
    );
    if (change.oldValue === undefined && malformedNew) {
      return { removeRecord: true, expected: structuredClone(change.newValue) };
    }
    const before = Array.isArray(change.oldValue) ? change.oldValue.filter((id) => typeof id === 'string') : [];
    const after = Array.isArray(change.newValue) ? change.newValue.filter((id) => typeof id === 'string') : [];
    if (change.newValue === undefined && before.length === 0) return { removeRecord: true };
    return { union: [...new Set([...structuredClone(before), ...structuredClone(after)])] };
  }
  const before = change.oldValue;
  const after = change.newValue;
  const validBefore = isStorageRecord(before);
  const validAfter = isStorageRecord(after);
  const oldRecord = validBefore ? before : {};
  if (after !== undefined && (!after || typeof after !== 'object' || Array.isArray(after))) {
    if (before === undefined) return { removeRecord: true, expected: structuredClone(after) };
    return { replace: structuredClone(oldRecord), expected: structuredClone(after) };
  }
  if (after === undefined && before !== undefined) return { removeRecord: true };
  const newRecord = validAfter ? after : {};
  const set = {};
  const remove = [];
  for (const [name, value] of Object.entries(newRecord)) {
    if (!Object.hasOwn(oldRecord, name) || !sameStorageValue(oldRecord[name], value)) {
      set[name] = structuredClone(value);
    }
  }
  for (const name of Object.keys(oldRecord)) {
    if (!Object.hasOwn(newRecord, name)) remove.push(name);
  }
  if (Object.keys(set).length || remove.length) return { set, remove };
  return !validBefore && validAfter ? { replace: structuredClone(newRecord) } : null;
}

function applyDirectMutation(current, mutation) {
  if (!mutation) return structuredClone(current);
  if (mutation.removeRecord === true) return undefined;
  if (current === undefined && Array.isArray(mutation.union) && mutation.union.length === 0) return undefined;
  const effective = structuredClone(mutation);
  delete effective.expected;
  return applyStorageMutation(current, effective);
}

function deferredRecordMutation(change, mutation) {
  const beforeRecord = isStorageRecord(change.oldValue);
  const afterRecord = isStorageRecord(change.newValue);
  if (change.newValue !== undefined && !afterRecord) {
    return change.oldValue === undefined ? { removeRecord: true } : null;
  }
  if (
    afterRecord
    && change.oldValue !== undefined
    && !beforeRecord
    && Object.keys(change.newValue).length === 0
  ) return null;
  return mutation ? structuredClone(mutation) : null;
}

function mergeDeferredRecordMutations(previous, next) {
  if (!next) return previous ? structuredClone(previous) : null;
  if (next.removeRecord === true || Object.hasOwn(next, 'replace')) return structuredClone(next);
  if (!previous) return structuredClone(next);
  if (previous.removeRecord === true || Object.hasOwn(previous, 'replace')) {
    const base = previous.removeRecord === true ? undefined : previous.replace;
    const desired = applyDirectMutation(base, next);
    return desired === undefined ? { removeRecord: true } : { replace: structuredClone(desired) };
  }
  const set = structuredClone(previous.set ?? {});
  const remove = new Set(previous.remove ?? []);
  for (const [name, value] of Object.entries(next.set ?? {})) {
    set[name] = structuredClone(value);
    remove.delete(name);
  }
  for (const name of next.remove ?? []) {
    delete set[name];
    remove.add(name);
  }
  return Object.keys(set).length || remove.size ? { set, remove: [...remove] } : null;
}

function deferDirectChange(key, change, mutation, current) {
  const previous = deferredDirectChanges.get(key);
  if (key.endsWith('.migrated')) {
    const deferred = previous?.kind === 'receipt' ? previous : {
      kind: 'receipt',
      firstValue: structuredClone(change.oldValue),
      expected: structuredClone(change.newValue),
      ids: [],
      present: Array.isArray(change.newValue)
        && change.newValue.every((id) => typeof id === 'string'),
      authoritative: false,
    };
    deferred.ids = [...new Set([
      ...deferred.ids,
      ...(Array.isArray(mutation?.union) ? mutation.union : []),
    ])];
    if (!deferred.authoritative || current) {
      deferred.expected = structuredClone(change.newValue);
      deferred.present = Array.isArray(change.newValue)
        && change.newValue.every((id) => typeof id === 'string');
    }
    deferred.authoritative ||= current;
    deferredDirectChanges.set(key, deferred);
    return;
  }

  const step = deferredRecordMutation(change, mutation);
  const contiguous = previous?.kind === 'record'
    && sameStorageValue(previous.lastValue, change.oldValue);
  if (previous?.kind === 'record' && !contiguous && !current) return;
  const deferred = previous?.kind === 'record' && contiguous ? previous : {
    kind: 'record',
    firstValue: structuredClone(change.oldValue),
    lastValue: structuredClone(change.oldValue),
    mutation: null,
    authoritative: false,
  };
  deferred.lastValue = structuredClone(change.newValue);
  deferred.mutation = mergeDeferredRecordMutations(deferred.mutation, step);
  deferred.authoritative ||= current;
  deferredDirectChanges.set(key, deferred);
}

async function composeDirectRecovery(key, change, mutation, {
  create = false,
  current = false,
  observed,
  loaded = false,
} = {}) {
  if (!loaded) {
    try {
      await loadPendingDirectRecoveries();
      await replayDeferredDirectChanges();
    } catch (error) {
      if (mutation) deferDirectChange(key, change, mutation, current);
      throw error;
    }
  }
  const previous = pendingDirectRecoveries.get(key);
  if (Array.isArray(previous?.mutation?.union)) {
    const incoming = Array.isArray(mutation?.union) ? mutation.union : [];
    const union = [...new Set([...previous.mutation.union, ...incoming])];
    const recovery = union.length === previous.mutation.union.length
      ? previous
      : { expected: structuredClone(change.newValue), mutation: { union: structuredClone(union) } };
    if (recovery !== previous) pendingDirectRecoveries.set(key, recovery);
    if (recovery !== previous) await persistPendingDirectRecoveries();
    return recovery;
  }
  const validReceiptAfter = key.endsWith('.migrated')
    && Array.isArray(change.newValue)
    && change.newValue.every((id) => typeof id === 'string');
  const continues = previous
    && !Object.hasOwn(previous.mutation, 'union')
    && sameStorageValue(change.oldValue, previous.expected);
  if (
    previous
    && !Object.hasOwn(previous.mutation, 'union')
    && !continues
    && Array.isArray(mutation?.union)
  ) {
    if (mutation.union.length === 0) {
      if (!current || !validReceiptAfter) return previous;
      const recovery = {
        expected: structuredClone(observed),
        mutation: { replace: structuredClone(change.newValue) },
      };
      pendingDirectRecoveries.set(key, recovery);
      await persistPendingDirectRecoveries();
      return recovery;
    }
    const base = applyDirectMutation(previous.expected, previous.mutation);
    const desired = applyDirectMutation(base, mutation);
    const recovery = {
      expected: structuredClone(current ? observed : previous.expected),
      mutation: { union: structuredClone(desired) },
    };
    pendingDirectRecoveries.set(key, recovery);
    await persistPendingDirectRecoveries();
    return recovery;
  }
  if (
    previous
    && !Object.hasOwn(previous.mutation, 'union')
    && !continues
    && (!current || sameStorageValue(observed, previous.expected))
  ) return previous;
  if (!continues && !create) return null;
  const base = continues
    ? applyDirectMutation(change.oldValue, previous.mutation)
    : structuredClone(change.oldValue);
  const malformedRecordSuccessor = continues
    && !key.endsWith('.migrated')
    && change.oldValue !== undefined
    && !isStorageRecord(change.oldValue)
    && change.newValue !== undefined
    && (
      !isStorageRecord(change.newValue)
      || Object.keys(change.newValue).length === 0
    );
  const desired = malformedRecordSuccessor
    ? base
    : continues && validReceiptAfter && mutation?.union?.length === 0
      ? structuredClone(change.newValue)
      : applyDirectMutation(base, mutation);
  const recovery = {
    expected: structuredClone(change.newValue),
    mutation: desired === undefined
      ? { removeRecord: true }
      : { replace: structuredClone(desired) },
  };
  pendingDirectRecoveries.set(key, recovery);
  await persistPendingDirectRecoveries();
  return recovery;
}

async function replayDeferredDirectChanges() {
  if (!deferredDirectChanges.size) return;
  for (const [key, deferred] of [...deferredDirectChanges]) {
    const previous = pendingDirectRecoveries.get(key);
    let recovery;
    if (deferred.kind === 'receipt') {
      const ids = new Set(deferred.ids);
      if (previous) {
        const retained = Object.hasOwn(previous.mutation, 'union')
          ? previous.mutation.union
          : applyDirectMutation(previous.expected, previous.mutation);
        if (Array.isArray(retained)) {
          for (const id of retained) if (typeof id === 'string') ids.add(id);
        }
      }
      recovery = ids.size
        ? { expected: structuredClone(deferred.expected), mutation: { union: [...ids] } }
        : deferred.present
          ? { expected: structuredClone(deferred.expected), mutation: { replace: [] } }
          : previous && !deferred.authoritative && !sameStorageValue(deferred.firstValue, previous.expected)
            ? previous
            : { expected: structuredClone(deferred.expected), mutation: { removeRecord: true } };
    } else {
      let base = isStorageRecord(deferred.firstValue)
        ? structuredClone(deferred.firstValue)
        : deferred.firstValue === undefined ? undefined : {};
      if (previous && !Object.hasOwn(previous.mutation, 'union')) {
        if (sameStorageValue(deferred.firstValue, previous.expected)) {
          base = applyDirectMutation(deferred.firstValue, previous.mutation);
        } else if (!deferred.authoritative) {
          deferredDirectChanges.delete(key);
          continue;
        }
      }
      const desired = applyDirectMutation(base, deferred.mutation);
      recovery = {
        expected: structuredClone(deferred.lastValue),
        mutation: desired === undefined
          ? { removeRecord: true }
          : { replace: structuredClone(desired) },
      };
    }
    pendingDirectRecoveries.set(key, recovery);
    deferredDirectChanges.delete(key);
  }
  await persistPendingDirectRecoveries();
}

const pause = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

async function reportDirectStorageFailure(error) {
  const detail = String(error?.message ?? error ?? '') || 'the browser could not verify a storage change';
  console.error('Could not reconcile a direct storage change', error);
  try {
    const tabs = await chrome.tabs.query?.({}) ?? [];
    await Promise.allSettled(tabs.map((tab) => (
      chrome.tabs.sendMessage(tab.id, { type: 'storage-error', error: detail }, { frameId: 0 })
    )));
  } catch {
    // A later page or preference write will retry against the value still in storage.
  }
}

function recoverDirectPreferences() {
  return queueStorageTask(async () => {
    await loadPendingDirectRecoveries();
    await replayDeferredDirectChanges();
    const results = [];
    for (const key of [...pendingDirectRecoveries.keys()]) {
      results.push(await commitPendingDirectRecovery(key));
    }
    return results;
  });
}

async function verifyDirectPreference(key, expected) {
  let lastError;
  for (let attempt = 0; attempt <= DIRECT_STORAGE_RETRY_DELAYS.length; attempt++) {
    let saved;
    try {
      saved = await chrome.storage.local.get([key]);
    } catch (error) {
      lastError = error;
      if (attempt < DIRECT_STORAGE_RETRY_DELAYS.length) {
        await pause(DIRECT_STORAGE_RETRY_DELAYS[attempt]);
        continue;
      }
      throw lastError;
    }
    if (sameStorageValue(saved[key], expected)) return { current: true, value: saved[key] };
    if (lastError) {
      throw new Error('the storage value changed before the direct preference write could be verified', { cause: lastError });
    }
    return { current: false, value: saved[key] };
  }
  throw lastError;
}

function reconcileDirectPreference(key, change) {
  // Start this read while the event's physical value is still current. The worker task reserves
  // its queue position now, then reapplies the verified delta after any older commit finishes.
  const mutation = directPreferenceMutation(key, change);
  const verified = verifyDirectPreference(key, change.newValue);
  return queueStorageTask(async () => {
    let current = false;
    let observed;
    let verificationError = null;
    try {
      const verification = await verified;
      current = verification.current;
      observed = verification.value;
    } catch (error) {
      verificationError = error;
    }
    const monotonic = Object.hasOwn(mutation ?? {}, 'union');
    let chained;
    try {
      chained = await composeDirectRecovery(key, change, mutation, { current, observed });
    } catch (error) {
      await reportDirectStorageFailure(error);
      return;
    }
    if (!mutation && !chained) {
      if (verificationError) await reportDirectStorageFailure(verificationError);
      return;
    }
    if (monotonic && verificationError) {
      if (!chained) {
        try {
          await rememberDirectRecovery(key, change.newValue, mutation);
        } catch (error) {
          verificationError = error;
        }
      }
      await reportDirectStorageFailure(verificationError);
      return;
    }
    if (!current) {
      if (!chained && !monotonic) {
        try {
          await composeDirectRecovery(key, change, mutation, { create: true, current, observed });
        } catch (error) {
          await reportDirectStorageFailure(error);
          return;
        }
      }
      if (verificationError) await reportDirectStorageFailure(verificationError);
      if (!monotonic) return;
    }
    let lastError = verificationError;
    for (let attempt = 0; attempt <= DIRECT_STORAGE_RETRY_DELAYS.length; attempt++) {
      try {
        if (chained) {
          const result = await commitPendingDirectRecovery(key, { keepOnMismatch: true });
          if (result?.committed === false) return;
        } else {
          await commitStorageMutation({ key, mutation });
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < DIRECT_STORAGE_RETRY_DELAYS.length) await pause(DIRECT_STORAGE_RETRY_DELAYS[attempt]);
      }
    }
    try {
      if (monotonic) await rememberDirectRecovery(key, change.newValue, mutation);
      else await composeDirectRecovery(key, change, mutation, { create: true, current, observed });
    } catch (error) {
      lastError = error;
    }
    await reportDirectStorageFailure(lastError);
  });
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  const visibleChanges = Object.fromEntries(Object.entries(changes).filter(([key, change]) => {
    if (change.newValue !== undefined || !pendingStorageRemovals.delete(key)) return true;
    return false;
  }));
  if (!Object.keys(visibleChanges).length) return;
  const changedRevisions = visibleChanges[STORAGE_REVISIONS_KEY]?.newValue;
  const own = pendingStorageWrites.findIndex((expected) => (
    sameStorageRevisions(expected.revisions, changedRevisions)
    && Object.entries(expected.values).every(([key, value]) => (
      !visibleChanges[key] || sameStorageValue(visibleChanges[key].newValue, value)
    ))
  ));
  if (own >= 0) {
    pendingStorageWrites.splice(own, 1);
    return;
  }
  for (const [key, change] of Object.entries(visibleChanges)) {
    if (!/^settings(?:@[a-z0-9]+)?(?:\.migrated)?$/.test(key)) continue;
    void reconcileDirectPreference(key, change);
  }
});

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
  let inMemory = {};
  return (change) => {
    const run = tail.then(async () => {
      const session = chrome.storage[area];
      let records = inMemory;
      if (session?.get) {
        const { [key]: saved } = await session.get(key);
        records = isStorageRecord(saved) ? saved : {};
      }
      const persist = async () => {
        const now = Date.now();
        const at = (name) => Number(records[name]?.at) || 0;
        const names = Object.keys(records).sort((a, b) => at(a) - at(b));
        names.forEach((name, index) => {
          if (!(now - records[name]?.at < keptFor) || index < names.length - kept) delete records[name];
        });
        if (session?.set) await session.set({ [key]: records });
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
    let record = records[key];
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
    const record = records[key];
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
    let record = records[key];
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

chrome.tabs.onRemoved.addListener((tabId) => {
  changeDownloads(async (records) => {
    for (const key of Object.keys(records)) {
      const record = records[key];
      if (record.tab !== tabId) continue;
      // A fetch-save still fetching has no page left to save for, so it stops.
      if (fetchRecord(record) && record.url === undefined) {
        delete records[key];
        stopJob(record.job);
        continue;
      }
      // A private window's download still going stays, with no page to tell, so it comes off
      // the list when it ends. So does one whose id was never written down (recordFor), and a
      // fetch-save the browser is saving, so the document lets go of its file when it ends.
      if (!record.ended && ((record.secret && !GECKO) || fetchRecord(record))) records[key] = { ...record, tab: null, document: null };
      else delete records[key];
    }
  }).catch(() => {});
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

// A loaded-unpacked extension never updates itself, so once a day the worker asks GitHub for
// the latest release (api.github.com allows any origin, so no host permission). A newer one
// lights the toolbar badge, and General shows the saved record (src/core/extension.js reads
// UPDATE_KEY):
//   current      the extension version the record is for
//   latest, url  the release from the last answer that made sense, kept through failures
//   newer        latest is newer than current
//   checkedAt    when GitHub last gave an answer that made sense, or null
//   triedAt      when the worker last asked, or null
//   state        how that went: current, newer, offline, rate-limited or failed
//   failures     asks in a row that went wrong
//   nextAt       the earliest time it asks again by itself
//   checking     when the ask that's running started, or null
// One alarm wakes the worker at nextAt, so a worker Chrome stopped picks the schedule up from the
// record. A failure tries again after 15 minutes, an hour and four hours, then once a day.
// GitHub's Retry-After or rate limit reset can only move the next ask later. Check now in General
// asks at once, unless the last ask was under two minutes ago or GitHub asked for a pause.
// Nothing is downloaded or installed.
const RELEASES = 'https://api.github.com/repos/SysAdminDoc/HushFacebookWeb/releases/latest';
const RELEASE_PAGES = 'https://github.com/SysAdminDoc/HushFacebookWeb/';
const UPDATE_KEY = 'extensionUpdate';
const UPDATE_ALARM = 'update-check';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const UPDATE_RETRIES = [15 * MINUTE, 60 * MINUTE, 4 * 60 * MINUTE];
const UPDATE_DEADLINE = 15 * 1000;
const UPDATE_COOLDOWN = 2 * MINUTE;
const UPDATE_STATES = new Set(['current', 'newer', 'offline', 'rate-limited', 'failed']);
const RELEASE_TAG = /^\d+(\.\d+){0,7}$/;
let updateRun = null;

function isNewer(candidate, current) {
  const a = String(candidate).split('.').map(Number);
  const b = String(current).split('.').map(Number);
  if (a.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

const savedTime = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

// The saved record, read the same way whatever wrote it. One from before checkedAt existed has
// only `at`, the time of its last ask, which may have failed, so it counts as tried, not checked.
// A record made for another version of the extension is due at once.
function updateRecord(saved, current) {
  const latest = typeof saved?.latest === 'string' && RELEASE_TAG.test(saved.latest) ? saved.latest : null;
  const triedAt = savedTime(saved?.triedAt) ?? savedTime(saved?.at);
  return {
    current,
    latest,
    url: latest && typeof saved.url === 'string' && saved.url.startsWith(RELEASE_PAGES) ? saved.url : null,
    newer: Boolean(latest && isNewer(latest, current)),
    checkedAt: savedTime(saved?.checkedAt),
    triedAt,
    state: UPDATE_STATES.has(saved?.state) ? saved.state : null,
    failures: Number.isSafeInteger(saved?.failures) && saved.failures > 0 ? saved.failures : 0,
    nextAt: saved?.current !== current ? 0 : savedTime(saved?.nextAt) ?? (triedAt === null ? 0 : triedAt + DAY),
    checking: null,
  };
}

// A clock that went back past the last ask makes it due, the way a stale record does.
function updateDue(record, now, manual) {
  if (record.triedAt !== null && record.triedAt > now) return true;
  if (!manual) return now >= record.nextAt;
  if (record.state === 'rate-limited' && now < record.nextAt) return false;
  return record.triedAt === null || now - record.triedAt >= UPDATE_COOLDOWN;
}

// When GitHub said to ask again: Retry-After in seconds or as a date, or the rate limit's reset
// (seconds since 1970) once none are left. Never more than a day out.
function githubWait(headers, now) {
  const read = (name) => String(headers?.get?.(name) ?? '').trim();
  const retry = read('retry-after');
  const reset = read('x-ratelimit-reset');
  let until = null;
  if (/^\d{1,9}$/.test(retry)) until = now + Number(retry) * 1000;
  else if (retry && !Number.isNaN(Date.parse(retry))) until = Date.parse(retry);
  if (read('x-ratelimit-remaining') === '0' && /^\d{1,12}$/.test(reset)) until = Math.max(until ?? 0, Number(reset) * 1000);
  return until === null ? null : Math.min(until, now + DAY);
}

// One ask, ended by the deadline wherever it is, body included.
async function askGitHub(now, deadline) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadline);
  try {
    const response = await fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' }, cache: 'no-store', signal: controller.signal });
    if (response.status === 403 || response.status === 429) return { state: 'rate-limited', until: githubWait(response.headers, now) };
    if (!response.ok) return { state: 'failed' };
    let release;
    try {
      release = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      return { state: 'failed' };
    }
    const tag = typeof release?.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '';
    if (!RELEASE_TAG.test(tag)) return { state: 'failed' };
    const url = typeof release.html_url === 'string' && release.html_url.startsWith(RELEASE_PAGES) ? release.html_url : null;
    return { state: 'answered', latest: tag, url };
  } catch {
    return { state: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

// The record after an ask. A failure keeps the release it knew, so a newer one stays shown and
// nothing claims to be current.
function settleUpdate(record, answer, now) {
  const next = { ...record, triedAt: now, checking: null };
  if (answer.state === 'answered') {
    const newer = isNewer(answer.latest, record.current);
    return { ...next, latest: answer.latest, url: answer.url, newer, checkedAt: now, state: newer ? 'newer' : 'current', failures: 0, nextAt: now + DAY };
  }
  const failures = Math.min(record.failures + 1, 1000);
  return { ...next, state: answer.state, failures, nextAt: Math.max(now + (UPDATE_RETRIES[failures - 1] ?? DAY), answer.until ?? 0) };
}

// A record that can't be saved still sets the badge and the alarm, and a badge or alarm the
// browser refuses doesn't stop the rest.
async function saveUpdate(record) {
  try {
    await chrome.storage.local.set({ [UPDATE_KEY]: record });
  } catch {
    // The alarm below still holds the schedule until the worker stops.
  }
}

async function showUpdateBadge(record) {
  try {
    await chrome.action.setBadgeText({ text: record.newer ? 'NEW' : '' });
    if (record.newer) await chrome.action.setBadgeBackgroundColor({ color: UPDATE_COLOR });
  } catch {
    // The badge is a hint. General shows the same record.
  }
  // A tab's hidden count gives way to NEW, and comes back once it's gone.
  await changeBadges(async (records) => {
    await Promise.all(Object.keys(records).map((tabId) => paintBadge(Number(tabId), records[tabId])));
  }).catch(() => {});
}

async function armUpdateAlarm(when, now) {
  try {
    await chrome.alarms.create(UPDATE_ALARM, { when: Math.max(when, now + MINUTE) });
  } catch {
    // The next worker start makes it again.
  }
}

// asked: whether GitHub was asked, by this call or by one already running that it joined.
async function runUpdateCheck(now, manual, deadline) {
  let saved;
  try {
    ({ [UPDATE_KEY]: saved } = await chrome.storage.local.get(UPDATE_KEY));
  } catch {
    // Without the record there's no telling when GitHub was last asked, so it waits.
    await armUpdateAlarm(now + UPDATE_RETRIES[0], now);
    return { record: null, asked: false };
  }
  let record = updateRecord(saved, chrome.runtime.getManifest().version);
  const asked = updateDue(record, now, manual);
  if (asked) {
    await saveUpdate({ ...record, checking: now });
    record = settleUpdate(record, await askGitHub(now, deadline), now);
    await saveUpdate(record);
  }
  await showUpdateBadge(record);
  await armUpdateAlarm(record.nextAt, now);
  return { record, asked };
}

function updateCheck(now = Date.now(), { manual = false, deadline = UPDATE_DEADLINE } = {}) {
  if (!updateRun) updateRun = runUpdateCheck(now, manual, deadline).finally(() => { updateRun = null; });
  return updateRun;
}

async function checkForUpdate(now, options) {
  return (await updateCheck(now, options)).record;
}

// Check now in General. The page reads the outcome from the record.
async function checkForUpdateNow() {
  const { record, asked } = await updateCheck(Date.now(), { manual: true });
  return { asked, nextAt: record?.nextAt ?? null };
}

// Chrome drops alarms on some restarts and on every update, so a missing one comes back at the
// time the record says.
async function resumeUpdateSchedule(now = Date.now()) {
  try {
    if (await chrome.alarms.get(UPDATE_ALARM)) return;
    const { [UPDATE_KEY]: saved } = await chrome.storage.local.get(UPDATE_KEY);
    await armUpdateAlarm(updateRecord(saved, chrome.runtime.getManifest().version).nextAt, now);
  } catch {
    await armUpdateAlarm(now + UPDATE_RETRIES[0], now);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) checkForUpdate().catch(() => {});
  if (alarm.name === OPEN_ALARM) sweepOpens().catch(() => {});
});
resumeUpdateSchedule();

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
releaseEarlierKeeps().catch(() => {});

// A page being left sends its let-go after the tab has moved on, from a frame that isn't the top
// one any more (Chrome 156: a new frameId, and documentLifecycle 'cached' on its way into the
// back/forward cache or 'pending_deletion' otherwise). Letting go of its tab is all such a page
// may ask.
const LEAVING = new Set(['cached', 'pending_deletion']);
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
