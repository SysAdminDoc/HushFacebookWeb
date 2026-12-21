// Serialized storage commits, revision tracking, and settings/account migrations.

import {
  SEEN_MAX_BYTES,
  STORAGE_REVISION_EPOCH_KEY,
  STORAGE_REVISION_ORDER_KEY,
  STORAGE_REVISIONS_KEY,
  isRecord as isStorageRecord,
  jsonBytes,
  validStorageRevisions,
} from '../../src/core/storage-schema.js';
import * as HfwWatched from '../../src/core/watched.js';
import * as HfwSeen from '../../src/core/seen.js';
import { CLAIM_PREFIX, LEGACY_ACCOUNT_KEY, PREFERENCE_KEY } from './requests.js';

export const PENDING_RECOVERY_KEY = 'hushfacebookWeb.pendingPreferenceRecovery';
export const DIRECT_STORAGE_RETRY_DELAYS = [50, 150];

let storageMutationTail = Promise.resolve();
export const pendingStorageWrites = [];
export const pendingStorageRemovals = new Set();
export const pendingDirectRecoveries = new Map();
export const deferredDirectChanges = new Map();
let pendingDirectRecoveriesLoad = null;
let replayDeferredDirectChanges = async () => {};
export function setReplayDeferred(fn) {
  replayDeferredDirectChanges = fn;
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
    if (jsonBytes(state.entries, SEEN_MAX_BYTES) > SEEN_MAX_BYTES) throw new Error('the saved values are too large');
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

export {
  sameStorageRevisions,
  sameStorageValue,
  loadPendingDirectRecoveries,
  persistPendingDirectRecoveries,
  rememberDirectRecovery,
  pendingRecoveryFor,
  finishDirectRecovery,
  storageRevisionsRegressed,
  applyStorageMutation,
  withoutConditionalFields,
  withoutCompletedMigrationFields,
  storageConditionsMatch,
  nextStorageRevision,
  writeStorageCommit,
  queueStorageTask,
  commitStorageMutation,
  commitPendingDirectRecovery,
  mutateStorage,
  migrateStorage,
};
