// Direct chrome.storage.local preference edit reconciliation and deferred recovery retries.

import {
  STORAGE_REVISIONS_KEY,
  isRecord as isStorageRecord,
} from '../../src/core/storage-schema.js';
import { pause } from './requests.js';
import {
  DIRECT_STORAGE_RETRY_DELAYS,
  applyStorageMutation,
  commitPendingDirectRecovery,
  commitStorageMutation,
  deferredDirectChanges,
  loadPendingDirectRecoveries,
  pendingDirectRecoveries,
  pendingStorageRemovals,
  pendingStorageWrites,
  persistPendingDirectRecoveries,
  queueStorageTask,
  rememberDirectRecovery,
  sameStorageRevisions,
  sameStorageValue,
  setReplayDeferred,
} from './storage.js';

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

setReplayDeferred(replayDeferredDirectChanges);

export {
  directPreferenceMutation,
  deferDirectChange,
  recoverDirectPreferences,
  reconcileDirectPreference,
};
