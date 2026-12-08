// The page half of the browser extension's bridge. The script runs in Facebook's page, where
// chrome.storage and chrome.downloads don't exist, so it asks the extension's isolated content
// script (extension/isolated.js) over DOM events on the document.
//
// Facebook's code shares that document, so a random event name keeps ordinary page traffic out
// of the way. It is routing, not authentication: MAIN runs in the page's world, and the page can
// observe or forge every DOM event it uses. The isolated half therefore treats every request as
// untrusted and grants only the current document's bounded capabilities. Details are JSON strings,
// since objects don't cross between the two worlds, and the DOM functions used are taken before
// Facebook can wrap them.

export const HELLO_MAIN = 'hushfacebook-web:hello-main';
import { mergeSeenBarriers, validSeenBarrier } from './seen.js';
export const HELLO_ISOLATED = 'hushfacebook-web:hello-isolated';
export const STORAGE_REVISIONS_KEY = 'hushfacebookWeb.storageRevisions';
export const STORAGE_REVISION_EPOCH_KEY = '__epoch';
export const STORAGE_REVISION_ORDER_KEY = '__order';
export const validStorageRevisions = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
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
};
export const storageRevisionEpoch = (value) => (
  validStorageRevisions(value) && typeof value[STORAGE_REVISION_EPOCH_KEY] === 'string'
    ? value[STORAGE_REVISION_EPOCH_KEY]
    : null
);
export const channelNames = (secret) => ({ toIsolated: `hushfacebook-web:${secret}:in`, toMain: `hushfacebook-web:${secret}:out` });

const TIMEOUT = 15000;
// What the log says when a confirmed write fails, by what it was writing: a table read at the log
// line, so the panel's notice can show it in the chosen language.
const WRITE_FAILED = {
  setting: "A setting couldn't be saved in the extension",
  activity: "Saved activity couldn't be changed in the extension",
};
// A request's error code once the extension was reloaded or updated under an open tab.
export const EXTENSION_RELOADED = 'EXTENSION_RELOADED';
// True once a storage (createBridgeStorage's) found the extension gone from this tab.
export const extensionReloaded = (storage) => storage?.status?.().error?.code === EXTENSION_RELOADED;
export const BRIDGE_MAX_PENDING = 64;
export const BRIDGE_MAX_MESSAGE_BYTES = 1536 * 1024;
export const BRIDGE_MAX_VALUE_BYTES = 1024 * 1024;
export const BRIDGE_RATE_WINDOW = 10000;
export const BRIDGE_MAX_REQUESTS_PER_WINDOW = 120;
// Remembered volume writes on every volumechange, so a slider drag runs near 60 a second.
export const BRIDGE_MAX_WRITES_PER_WINDOW = 600;
export const BRIDGE_MAX_DOWNLOADS_PER_WINDOW = 8;
// A page's name for one of its downloads (a UUID). The background keeps the same pattern.
export const BRIDGE_DOWNLOAD_KEY = /^[A-Za-z0-9-]{8,64}$/;
// The browser takes a download once the server starts answering, which a slow one can delay. A
// fetch-save is answered once the extension's own fetch has started.
const DOWNLOAD_ANSWER_WITHIN = 60000;
// Taken when the bundle loads, before the script's own JSON.parse hook or Facebook's code.
const { stringify } = JSON;
const Encoder = TextEncoder;
const serializedBytes = (text) => {
  if (text.length > BRIDGE_MAX_MESSAGE_BYTES) return BRIDGE_MAX_MESSAGE_BYTES + 1;
  return new Encoder().encode(text).byteLength;
};

export function connectBridge({
  doc = globalThis.document,
  win = globalThis,
  secret = win.crypto.randomUUID(),
  maxPending = BRIDGE_MAX_PENDING,
  maxMessageBytes = BRIDGE_MAX_MESSAGE_BYTES,
} = {}) {
  const { toIsolated, toMain } = channelNames(secret);
  const Custom = win.CustomEvent;
  const dispatch = win.EventTarget.prototype.dispatchEvent;
  const listen = win.EventTarget.prototype.addEventListener;
  const parse = win.JSON.parse;
  const pending = new Map();
  const pushes = new Map();
  let nextId = 0;
  let ready = false;

  const say = (type, detail) => dispatch.call(doc, new Custom(type, { detail }));
  const send = (waiting) => {
    if (waiting.sent) return;
    waiting.sent = true;
    try {
      say(toIsolated, waiting.message);
    } catch (error) {
      pending.delete(waiting.id);
      clearTimeout(waiting.timer);
      waiting.reject(error);
    }
  };

  listen.call(doc, toMain, (event) => {
    let message;
    try {
      message = parse(event.detail);
    } catch {
      return;
    }
    if (message?.ready) {
      if (ready) return;
      ready = true;
      for (const waiting of pending.values()) send(waiting);
      return;
    }
    if (message?.id !== undefined) {
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.ok) {
        waiting.resolve(message.result);
        return;
      }
      const error = new Error(message.error || 'the extension could not do it');
      // The extension was reloaded or updated under this tab, which only a page reload fixes.
      if (message.gone === true) error.code = EXTENSION_RELOADED;
      waiting.reject(error);
      return;
    }
    for (const listener of pushes.get(message?.push) ?? []) {
      try {
        listener(message.data, message.meta);
      } catch {
        // One listener failing leaves the others.
      }
    }
  });
  listen.call(doc, HELLO_ISOLATED, () => {
    if (!ready) say(HELLO_MAIN, secret);
  });
  say(HELLO_MAIN, secret);

  return {
    connected: () => ready,
    activityContext: () => 'managed',
    // Resolves with the isolated half's answer, or rejects with its error.
    request(type, payload, { timeout = TIMEOUT } = {}) {
      if (pending.size >= maxPending) return Promise.reject(new Error('too many extension requests are waiting'));
      const id = nextId++;
      let message;
      try {
        message = stringify({ id, type, payload });
      } catch {
        return Promise.reject(new Error('the extension request could not be encoded'));
      }
      if (message.length > maxMessageBytes || serializedBytes(message) > maxMessageBytes) {
        return Promise.reject(new Error('the extension request is too large'));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('the extension did not answer'));
        }, timeout);
        const waiting = { id, resolve, reject, timer, sent: false, message };
        pending.set(id, waiting);
        if (ready) send(waiting);
      });
    },
    // Messages the extension sends on its own: 'storage' (changes from other tabs), 'open-settings'.
    on(push, listener) {
      pushes.set(push, [...(pushes.get(push) ?? []), listener]);
      return () => pushes.set(push, (pushes.get(push) ?? []).filter((entry) => entry !== listener));
    },
  };
}

// Storage over the bridge, shaped like createGmStorage's. Reads come from a copy in memory, so
// they stay synchronous. The copy starts empty (every setting at its default) and fills from
// chrome.storage a few milliseconds after the page starts; each saved key then reaches its
// onChange listeners the way a change from another tab does, and whenReady callbacks run. A key
// written before that keeps the newer value.
export function createBridgeStorage(bridge, { log } = {}) {
  const data = new Map();
  const pageLoadData = new Map();
  const written = new Set();
  // How many of this tab's writes of each key are still unanswered, so a reload can tell a write
  // the saved copy already holds from one it may not.
  const unanswered = new Map();
  // Storage failures that may have hidden another tab's change: per key when the failure said
  // which keys it was reading, and for every key when it couldn't. failureAtWrite keeps the
  // count for each key when this tab last wrote it, so a later one shows.
  const keyFailures = new Map();
  let keylessFailures = 0;
  const failuresFor = (key) => keylessFailures + (keyFailures.get(key) ?? 0);
  const failureAtWrite = new Map();
  const hiddenSinceWrite = (key) => failureAtWrite.has(key) && failureAtWrite.get(key) !== failuresFor(key);
  // What storage holds as far as this tab has heard (read answers, pushes, its own saved
  // writes), and failuresFor(key) when it last heard each key. A write that fails goes back to
  // that, not to what the page showed when it was made.
  const inStorage = new Map();
  const heardFailures = new Map();
  const savedVersions = new Map();
  // Every write answered as saved stamps its key with the next count, so a read that began
  // before that answer can't be told apart from one that ran before the write landed.
  const landedAt = new Map();
  let answerCount = 0;
  // What each read still on its way has heard of since it began, key by key.
  const readers = new Set();
  // Reads are numbered as they begin. readKeys keeps the number of the last one whose answer
  // the page took for each key.
  let reads = 0;
  const readKeys = new Map();
  const queuedWrites = new Map();
  const confirmedWrites = new Map();
  const directVersions = new Map();
  const keyEvents = new Map();
  const remoteChanges = new Map();
  const keyVersions = new Map();
  const acceptedRevisions = new Map();
  const appliedRevisions = new Map();
  const retiredStorageEpochs = new Set();
  const latestMutation = new Map();
  const listeners = new Map();
  const statusListeners = new Set();
  const waiting = [];
  let loaded = false;
  let finishing = false;
  let revision = 0;
  let state = 'loading';
  let lastError = null;
  let loadPromise = null;
  let nextMutation = 0;
  let revisionEpoch = 0;
  let storageEpoch = null;
  let loadPending = false;
  // The load in progress, so an older load's late cleanup can't clear a newer one's flag.
  let currentLoad = null;
  let storageFailureRevision = 0;
  let writeRetry = null;
  // Set once the extension was reloaded or updated under this tab. Nothing saves again until the
  // page reloads, so the status stays on that error whatever else happens.
  let reloaded = null;
  const copy = (value) => (value === undefined ? undefined : structuredClone(value));
  const same = (a, b) => stringify(a) === stringify(b);
  const record = (key, value) => {
    if (value === undefined || value === null) inStorage.delete(key);
    else inStorage.set(key, copy(value));
    heardFailures.set(key, failuresFor(key));
    for (const heard of readers) heard.set(key, [...(heard.get(key) ?? []), inStorage.get(key)]);
  };
  // A value for a key that this tab's own writes can't explain (what it last heard there when it
  // sent the write, and its writes still on their way under that one) is another tab's change.
  // A failed write of the key is dropped then, so Retry doesn't send it over that change, and one
  // still on its way isn't kept for Retry if it fails.
  const notice = (key, value) => {
    const operation = confirmedWrites.get(key);
    const found = value === null ? undefined : value;
    if (!operation?.allowed || operation.allowed.some((allowed) => same(allowed, found))) return;
    if (operation.failed) confirmedWrites.delete(key);
    else if (operation.inFlight) operation.overtaken = true;
  };
  const hear = (key, value) => {
    record(key, value);
    notice(key, value);
  };
  const tell = (key, value, source = 'remote') => {
    for (const listener of listeners.get(key) ?? []) {
      try {
        listener(copy(value), { source });
      } catch (error) {
        log?.error('A storage listener failed', error);
      }
    }
  };
  const status = () => (reloaded ? { state: 'error', error: reloaded } : { state, error: lastError });
  const tellStatus = (listener) => {
    try {
      listener(status());
    } catch (error) {
      log?.error('A storage status listener failed', error);
    }
  };
  const setStatus = (next, error = null) => {
    state = next;
    lastError = error;
    for (const listener of statusListeners) tellStatus(listener);
  };
  // The first request that finds the extension gone says so, once, before its own failure is
  // logged, so whoever shows errors can show the reload notice instead.
  const noteReloaded = (error) => {
    if (reloaded || error?.code !== EXTENSION_RELOADED) return;
    reloaded = error;
    log?.error('The extension was reloaded or updated, so this page has to be reloaded to save anything', error);
    setStatus('error', error);
  };
  const request = (type, payload, thrown) => {
    let answer;
    // A bridge that throws right away fails the same way as one that rejects, so callers'
    // bookkeeping (unanswered counts, queued sends) always gets its answer. thrown hears it at once.
    try {
      answer = Promise.resolve(bridge.request(type, payload));
    } catch (error) {
      thrown?.();
      answer = Promise.reject(error);
    }
    return answer.catch((error) => {
      noteReloaded(error);
      // A request still on its way when the extension went away only times out, so once the tab
      // knows, that failure is the reload too and shows as such.
      if (reloaded && error !== null && typeof error === 'object' && error.code === undefined) error.code = EXTENSION_RELOADED;
      throw error;
    });
  };
  const finish = () => {
    loaded = true;
    finishing = true;
    for (const run of waiting.splice(0)) {
      try {
        run();
      } catch (error) {
        log?.error('A storage ready listener failed', error);
      }
    }
    finishing = false;
    for (const { confirmed } of queuedWrites.values()) void sendConfirmed(confirmed);
    queuedWrites.clear();
    written.clear();
    if ([...confirmedWrites.values()].some((operation) => operation.failed)) setStatus('error', lastError);
    else setStatus('ready');
  };
  const load = () => {
    if (state === 'ready') return Promise.resolve(true);
    if (loadPromise && loadPending) return loadPromise;
    const recovering = loaded && state === 'error';
    const startedAt = revision;
    const startedEpoch = revisionEpoch;
    const startedFailureRevision = storageFailureRevision;
    // A write of this tab's answered as saved after the read began may have landed before the
    // read ran or after it, so the read says nothing about that key. Answers come back in the
    // order storage ran them, so one answered before the read began is in what it finds, or
    // something newer is.
    const startedAnswers = answerCount;
    const readNumber = ++reads;
    const ambiguous = (key) => (landedAt.get(key) ?? 0) > startedAnswers;
    // The page keeps this tab's value for a key whose write is still queued or on its way.
    const holds = (key) => queuedWrites.has(key) || unanswered.has(key) || ambiguous(key);
    // Even then, a value the tab hasn't heard there since the read began is another tab's.
    const heardAtStart = new Map(inStorage);
    const heardWhileReading = new Map();
    readers.add(heardWhileReading);
    const unexplained = (key, value) => {
      const found = value === null ? undefined : value;
      return !same(heardAtStart.get(key), found) && !(heardWhileReading.get(key) ?? []).some((heard) => same(heard, found));
    };
    const evidence = (key, value) => {
      if (!ambiguous(key) || unexplained(key, value)) notice(key, value);
    };
    // Cleared as each way out of the load runs, not a turn later when its promise settles, so a
    // Retry right after the page heard it was ready (and then a failure) reads storage again.
    const thisLoad = {};
    currentLoad = thisLoad;
    const done = () => {
      readers.delete(heardWhileReading);
      if (currentLoad === thisLoad) loadPending = false;
    };
    loadPending = true;
    setStatus('loading');
    loadPromise = request('storage:load').then((saved) => {
      if (storageFailureRevision !== startedFailureRevision) {
        // A failure since the read began may have hidden a change from it, so the page doesn't
        // take what it found. That still shows another tab's change under a write of this tab's.
        for (const key of [...confirmedWrites.keys()]) {
          evidence(key, saved && Object.hasOwn(saved, key) ? saved[key] : undefined);
        }
        done();
        return false;
      }
      const stored = { ...(saved ?? {}) };
      const savedRevisions = stored[STORAGE_REVISIONS_KEY];
      const savedRevisionsValid = validStorageRevisions(savedRevisions);
      const savedStorageEpoch = storageRevisionEpoch(savedRevisions);
      const uncontested = revisionEpoch === startedEpoch && revision === startedAt;
      delete stored[STORAGE_REVISIONS_KEY];
      if (uncontested && recovering && savedRevisionsValid && savedStorageEpoch) {
        if (storageEpoch && storageEpoch !== savedStorageEpoch) retiredStorageEpochs.add(storageEpoch);
        retiredStorageEpochs.delete(savedStorageEpoch);
        acceptedRevisions.clear();
        appliedRevisions.clear();
        revisionEpoch++;
        storageEpoch = savedStorageEpoch;
      }
      if (
        uncontested
        && savedRevisionsValid
        && (!storageEpoch || !savedStorageEpoch || storageEpoch === savedStorageEpoch)
      ) {
        if (savedStorageEpoch) storageEpoch = savedStorageEpoch;
        for (const [key, value] of Object.entries(savedRevisions)) {
          if (key === STORAGE_REVISION_EPOCH_KEY || key === STORAGE_REVISION_ORDER_KEY) continue;
          if (Number.isSafeInteger(value) && value >= 0) {
            acceptedRevisions.set(key, Math.max(acceptedRevisions.get(key) ?? 0, value));
          }
        }
      }
      const snapshot = new Map(Object.entries(stored));
      const savedRevisionFor = (key) => (savedRevisionsValid && Number.isSafeInteger(savedRevisions[key]) ? savedRevisions[key] : null);
      const newerRemote = (key) => {
        const change = remoteChanges.get(key);
        if (!change || change.revision <= startedAt || change.epoch !== revisionEpoch) return false;
        if (revisionEpoch !== startedEpoch) return true;
        const savedRevision = savedRevisionFor(key);
        if (Number.isSafeInteger(change.storageRevision)) {
          return savedRevision === null || change.storageRevision > savedRevision;
        }
        if (Number.isSafeInteger(change.barrier) && savedRevision !== null) return change.barrier >= savedRevision;
        return true;
      };
      // A queued write made before a failure that may have hidden another tab's change to its
      // key isn't sent over what this read found. The read's value shows instead.
      for (const [key, queued] of queuedWrites) {
        if (!hiddenSinceWrite(key) || newerRemote(key)) continue;
        queued.confirmed?.reject(new Error('Saved activity changed before it could be updated'));
        if (queued.confirmed) confirmedWrites.delete(key);
        queuedWrites.delete(key);
        written.delete(key);
      }
      pageLoadData.clear();
      for (const [key, value] of snapshot) pageLoadData.set(key, copy(value));
      for (const [key, change] of remoteChanges) {
        if (newerRemote(key)) pageLoadData.set(key, copy(change.value));
      }

      // What storage held when the read ran, even under a write still on its way: that write's
      // answer or a push says what comes after.
      for (const key of new Set([...snapshot.keys(), ...data.keys(), ...inStorage.keys(), ...confirmedWrites.keys()])) {
        if (ambiguous(key) || newerRemote(key)) evidence(key, snapshot.get(key));
        else {
          hear(key, snapshot.get(key));
          readKeys.set(key, readNumber);
        }
      }

      // What this read found is newer than any write answered before it began, so a late answer
      // of one of those doesn't move the key past it (sendConfirmed, failedUnder).
      for (const key of new Set([...snapshot.keys(), ...data.keys(), ...confirmedWrites.keys()])) {
        if (holds(key) || newerRemote(key)) continue;
        keyEvents.set(key, (keyEvents.get(key) ?? 0) + 1);
      }
      for (const key of data.keys()) {
        if (snapshot.has(key) || holds(key) || newerRemote(key)) continue;
        data.delete(key);
        tell(key, undefined, 'load');
      }
      for (const [key, value] of snapshot) {
        if (holds(key) || newerRemote(key) || same(data.get(key), value)) continue;
        data.set(key, copy(value));
        tell(key, value, 'load');
      }
      if (savedRevisionsValid && savedStorageEpoch === storageEpoch) {
        for (const key of snapshot.keys()) {
          if (holds(key) || newerRemote(key)) continue;
          const savedRevision = savedRevisionFor(key);
          if (savedRevision !== null) appliedRevisions.set(key, savedRevision);
        }
      } else if (revisionEpoch !== startedEpoch) {
        for (const key of snapshot.keys()) {
          if (holds(key) || newerRemote(key)) continue;
          const accepted = acceptedRevisions.get(key);
          if (Number.isSafeInteger(accepted)) appliedRevisions.set(key, accepted);
        }
      }
      finish();
      done();
      return true;
    }, (error) => {
      log?.error("The extension's saved settings couldn't be read", error);
      setStatus('error', error);
      done();
      return false;
    }).finally(done);
    return loadPromise;
  };
  bridge.on('storage', (changes, meta) => {
    if (meta && Object.hasOwn(meta, 'error')) {
      storageFailureRevision++;
      const keys = Array.isArray(meta.keys) ? meta.keys.filter((key) => typeof key === 'string').slice(0, 1024) : [];
      if (keys.length) for (const key of new Set(keys)) keyFailures.set(key, (keyFailures.get(key) ?? 0) + 1);
      else keylessFailures++;
      const error = new Error(String(meta.error) || 'the browser could not verify a storage change');
      log?.error("A storage change couldn't be verified", error);
      setStatus('error', error);
      return;
    }
    const incoming = { ...(changes ?? {}) };
    if (meta?.snapshot) {
      for (const key of data.keys()) {
        if (!Object.hasOwn(incoming, key)) incoming[key] = null;
      }
    }
    const pushedEpoch = typeof meta?.epoch === 'string' && meta.epoch ? meta.epoch : null;
    const pushedState = validStorageRevisions(meta?.state)
      && storageRevisionEpoch(meta.state) === pushedEpoch ? meta.state : null;
    const reactivatesPushedEpoch = pushedEpoch && meta?.reactivatedEpoch === pushedEpoch;
    if (pushedEpoch && retiredStorageEpochs.has(pushedEpoch) && !reactivatesPushedEpoch) return;
    if (pushedEpoch && storageEpoch && pushedEpoch !== storageEpoch && !meta?.resetRevisions) return;
    const changesEpoch = Boolean(meta?.resetRevisions && (!storageEpoch || pushedEpoch !== storageEpoch));
    if (changesEpoch || (meta?.resetRevisions && pushedEpoch === storageEpoch)) {
      if (reactivatesPushedEpoch) retiredStorageEpochs.delete(pushedEpoch);
      if (storageEpoch && storageEpoch !== pushedEpoch) retiredStorageEpochs.add(storageEpoch);
      acceptedRevisions.clear();
      appliedRevisions.clear();
      revisionEpoch++;
      storageEpoch = pushedEpoch;
    } else if (pushedEpoch) {
      storageEpoch = pushedEpoch;
    }
    const changedKeys = new Set(Object.keys(incoming));
    if (pushedState) {
      for (const [key, value] of Object.entries(pushedState)) {
        if (key === STORAGE_REVISION_EPOCH_KEY || key === STORAGE_REVISION_ORDER_KEY) continue;
        acceptedRevisions.set(key, Math.max(acceptedRevisions.get(key) ?? 0, value));
      }
      if (meta?.resetRevisions) {
        for (const [key, value] of acceptedRevisions) {
          if (data.has(key) && !changedKeys.has(key)) appliedRevisions.set(key, value);
        }
      }
    }
    for (const [key, value] of Object.entries(incoming)) {
      const next = value === undefined || value === null ? undefined : copy(value);
      const accepted = meta?.revisions?.[key];
      const barrier = meta?.barriers?.[key];
      // A snapshot repeats every stored key after a worker change. One it carries with no
      // revision may not have changed at all, so before the load it doesn't outrank this tab's
      // own write. Another tab's real change to it arrives in a push of its own first, unless a
      // storage failure since the write hid that push, and then the snapshot is all there is.
      if (
        meta?.snapshot && (!loaded || loadPending) && written.has(key) && !hiddenSinceWrite(key)
        && !Number.isSafeInteger(accepted) && !Number.isSafeInteger(barrier)
      ) {
        hear(key, next);
        continue;
      }
      if (Number.isSafeInteger(accepted) && accepted >= 0) {
        const floor = acceptedRevisions.get(key) ?? accepted;
        acceptedRevisions.set(key, Math.max(floor, accepted));
        if (
          accepted !== acceptedRevisions.get(key)
          || (!meta?.snapshot && accepted <= (appliedRevisions.get(key) ?? 0))
        ) continue;
        appliedRevisions.set(key, accepted);
      } else {
        if (Number.isSafeInteger(barrier) && barrier >= 0) {
          const floor = acceptedRevisions.get(key) ?? 0;
          if (barrier < floor) continue;
          acceptedRevisions.set(key, Math.max(floor, barrier));
          appliedRevisions.set(key, Math.max(appliedRevisions.get(key) ?? 0, barrier));
        }
        keyVersions.set(key, (keyVersions.get(key) ?? 0) + 1);
      }
      // This tab's own writes come back too, already in the copy.
      const ownEcho = written.has(key) && same(data.get(key), next);
      keyEvents.set(key, (keyEvents.get(key) ?? 0) + 1);
      // Storage holds this now. A value from another tab replaces a write of this tab's that
      // failed, so Retry doesn't send the old one over it.
      hear(key, next);
      const newerRemote = (!loaded || loadPending) && !ownEcho;
      if (newerRemote) {
        remoteChanges.set(key, {
          revision: ++revision,
          epoch: revisionEpoch,
          storageRevision: Number.isSafeInteger(accepted) ? accepted : null,
          barrier: Number.isSafeInteger(barrier) ? barrier : null,
          value: next,
        });
        const queued = queuedWrites.get(key);
        if (queued?.confirmed) {
          confirmedWrites.delete(key);
          queued.confirmed.reject(new Error('Saved activity changed before it could be updated'));
        }
        queuedWrites.delete(key);
        written.delete(key);
      }
      if (same(data.get(key), next) && !newerRemote) continue;
      if (next === undefined) data.delete(key);
      else data.set(key, next);
      tell(key, next);
    }
  });

  void load();

  const send = (key, type, payload) => {
    unanswered.set(key, (unanswered.get(key) ?? 0) + 1);
    let waiting = true;
    const answered = () => {
      if (!waiting) return;
      waiting = false;
      const left = (unanswered.get(key) ?? 1) - 1;
      if (left > 0) unanswered.set(key, left);
      else unanswered.delete(key);
    };
    // A bridge that throws right away answered already, so a load started in the same moment
    // doesn't count the write as on its way.
    return request(type, payload, answered).finally(answered);
  };
  // A write that failed after a newer write of the same key was sent. Storage holds what was
  // there before the failed one unless the newer one works, so the newer one's rollback goes
  // there, and one already rolled back to the failed write's value moves on to it now.
  const failedUnder = (operation, previous) => {
    const newer = operation.next;
    if (!newer || newer.basedOn !== operation) return;
    newer.previous = copy(previous);
    newer.basedOn = operation.basedOn;
    if (operation.basedOn) operation.basedOn.next = newer;
    const { key } = operation;
    const back = newer.rolledBack;
    // The newer one failed too, kept for Retry or dropped, and nothing has moved the key since.
    if (
      back && !newer.inFlight && directVersions.get(key) === newer.version
      && (keyEvents.get(key) ?? 0) === back.events && same(data.get(key), back.to)
    ) {
      if (previous === undefined) data.delete(key);
      else data.set(key, copy(previous));
      newer.rolledBack = { to: copy(previous), events: back.events };
      tell(key, previous, 'rollback');
    }
  };
  const sendConfirmed = async (operation) => {
    const { key, version } = operation;
    const events = keyEvents.get(key) ?? 0;
    // A retried write goes back to what the page shows now if it fails again.
    if (operation.failed) operation.previous = copy(data.get(key));
    operation.failed = false;
    operation.sent = true;
    operation.inFlight = true;
    operation.overtaken = false;
    operation.rolledBack = null;
    operation.sentAtRead = reads;
    operation.allowed = [
      inStorage.get(key),
      ...(operation.basedOn?.inFlight ? operation.basedOn.allowed ?? [] : []),
      operation.value,
    ];
    try {
      await send(key, operation.type, operation.payload);
      operation.inFlight = false;
      landedAt.set(key, ++answerCount);
      // An older write's answer coming back late doesn't count over a newer one's.
      if (version >= (savedVersions.get(key) ?? 0)) {
        savedVersions.set(key, version);
        record(key, operation.value);
      }
      if (confirmedWrites.get(key) === operation) {
        confirmedWrites.delete(key);
        if (directVersions.get(key) === version && (keyEvents.get(key) ?? 0) === events && !same(data.get(key), operation.value)) {
          if (operation.value === undefined) data.delete(key);
          else data.set(key, copy(operation.value));
          tell(key, operation.value, 'ack');
        }
      }
      operation.resolve();
      return true;
    } catch (error) {
      operation.inFlight = false;
      log?.error(WRITE_FAILED[operation.failure], error);
      // Storage holds what this tab last heard there, unless an older write of its own is still
      // on its way under this one and may yet land.
      const under = Boolean(operation.basedOn?.inFlight);
      const before = operation.previous;
      const previous = !under ? copy(inStorage.get(key))
        : !operation.loaded && before === undefined ? copy(pageLoadData.get(key)) : before;
      const replaced = confirmedWrites.get(key) !== operation;
      if (replaced) failedUnder(operation, previous);
      else {
        // Kept for Retry, unless another tab's change was heard since it was sent, or a storage
        // failure since it was made may have hidden one. Then the page shows what storage holds.
        operation.failed = !operation.overtaken && !hiddenSinceWrite(key);
        if (!operation.failed) confirmedWrites.delete(key);
        if (!same(data.get(key), previous)) {
          if (previous === undefined) data.delete(key);
          else data.set(key, copy(previous));
          tell(key, previous, 'rollback');
        }
        operation.rolledBack = { to: copy(previous), events: keyEvents.get(key) ?? 0 };
        written.delete(key);
        // A read that began after this was sent has already shown the key, with no failure since
        // that could hide a change, so one dropped has nothing left for Retry to do.
        const readSince = (readKeys.get(key) ?? 0) > operation.sentAtRead && heardFailures.get(key) === failuresFor(key);
        if (operation.failed || under || !readSince) setStatus('error', error);
      }
      operation.reject(error);
      // null when a newer write of the key had replaced it, since that one's answer decides.
      return replaced ? null : false;
    }
  };
  const persist = (operation) => {
    if (!loaded || finishing) queuedWrites.set(operation.key, { confirmed: operation });
    else void sendConfirmed(operation);
  };
  const retry = () => {
    // Retrying can't help once the extension is gone from this tab. Only a page reload does.
    if (reloaded) return Promise.resolve(false);
    if (writeRetry) return writeRetry;
    // True only when the page ends ready, so the caller and the status agree.
    const settled = (ok) => ok === true && status().state === 'ready';
    const failed = [...confirmedWrites.values()].filter((operation) => operation.failed);
    if (!failed.length) return load().then(settled);
    writeRetry = (async () => {
      setStatus('loading');
      for (const operation of failed) {
        if (confirmedWrites.get(operation.key) !== operation) continue;
        // A storage failure since it failed may have hidden another tab's change, so the read
        // below decides instead of sending it again.
        if (hiddenSinceWrite(operation.key)) {
          confirmedWrites.delete(operation.key);
          continue;
        }
        // A resend that a newer write replaced on its way failed under that one, which shows its
        // own error if it fails too, and one dropped for another tab's change has nothing left
        // to send, so Retry goes on and reads storage like any other. One kept stops it.
        if (await sendConfirmed(operation) === false && operation.failed) return false;
      }
      // Read the authoritative snapshot after recovery, including other tabs' newer writes.
      setStatus('error', lastError);
      return settled(await load());
    })().finally(() => { writeRetry = null; });
    return writeRetry;
  };
  const supersedeWrite = (key) => {
    const queued = queuedWrites.get(key);
    if (queued?.confirmed) queued.confirmed.reject(new Error('A newer activity change replaced the queued write'));
    confirmedWrites.delete(key);
    const version = (directVersions.get(key) ?? 0) + 1;
    directVersions.set(key, version);
    return version;
  };
  const confirmedWrite = (key, type, payload, value, failure = 'activity') => {
    const base = confirmedWrites.get(key);
    const version = supersedeWrite(key);
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    // Older feature actions may ignore a returned promise. The status still exposes failure.
    void promise.catch(() => {});
    const operation = {
      key, type, payload, value: copy(value), version, previous: copy(data.get(key)), loaded, failed: false, failure,
      basedOn: null, next: null, resolve, reject,
    };
    // Storage holds what the write this one replaces left there. A queued one never got there, so
    // this one goes back past it. One still on its way (or failed under one still on its way)
    // may yet fail, and then this one's rollback moves with it (failedUnder).
    if (base && !base.sent) {
      operation.previous = copy(base.previous);
      operation.basedOn = base.basedOn;
    } else if (base?.inFlight) {
      operation.basedOn = base;
    } else if (base?.failed && base.basedOn?.inFlight) {
      operation.basedOn = base.basedOn;
    }
    if (operation.basedOn) operation.basedOn.next = operation;
    confirmedWrites.set(key, operation);
    written.add(key);
    failureAtWrite.set(key, failuresFor(key));
    if (value === undefined) data.delete(key);
    else data.set(key, copy(value));
    persist(operation);
    return promise;
  };

  const commitMutation = (type, key, payload, { detailed = false } = {}) => {
    const order = ++nextMutation;
    const version = keyVersions.get(key) ?? 0;
    latestMutation.set(key, order);
    return request(type, payload).then((answer) => {
      const envelope = Boolean(
        answer
        && typeof answer === 'object'
        && !Array.isArray(answer)
        && Object.hasOwn(answer, 'value')
        && (
          Object.hasOwn(answer, 'revision')
          || Object.hasOwn(answer, 'committed')
          || Object.hasOwn(answer, 'previous')
        )
      );
      const answerEpoch = typeof answer?.epoch === 'string' && answer.epoch ? answer.epoch : null;
      const versioned = Boolean(
        envelope
        && answerEpoch
        && Number.isSafeInteger(answer?.revision)
        && answer.revision >= 0
      );
      const committed = envelope ? answer.value : answer;
      let superseded;
      if (versioned) {
        if (!storageEpoch) {
          revisionEpoch++;
          acceptedRevisions.clear();
          appliedRevisions.clear();
          storageEpoch = answerEpoch;
        }
        superseded = retiredStorageEpochs.has(answerEpoch) || storageEpoch !== answerEpoch;
        const answerState = validStorageRevisions(answer?.revisions)
          && storageRevisionEpoch(answer.revisions) === answerEpoch ? answer.revisions : null;
        if (!superseded && answerState) {
          for (const [name, accepted] of Object.entries(answerState)) {
            if (name === STORAGE_REVISION_EPOCH_KEY || name === STORAGE_REVISION_ORDER_KEY) continue;
            acceptedRevisions.set(name, Math.max(acceptedRevisions.get(name) ?? 0, accepted));
          }
        }
        if (!superseded) {
          acceptedRevisions.set(key, Math.max(acceptedRevisions.get(key) ?? 0, answer.revision));
          superseded = acceptedRevisions.get(key) !== answer.revision
            || (appliedRevisions.get(key) ?? 0) >= answer.revision;
        }
      } else {
        superseded = latestMutation.get(key) !== order || (keyVersions.get(key) ?? 0) > version;
      }
      if (!superseded) {
        const next = committed === undefined || committed === null ? undefined : copy(committed);
        if (next === undefined) data.delete(key);
        else data.set(key, next);
        record(key, next);
        if (versioned) appliedRevisions.set(key, answer.revision);
        tell(key, next, 'ack');
        if (payload.mutation?.seen && validSeenBarrier(answer?.seenCleared)) {
          const clearKey = key.replace(/^seenPosts@/, 'seenPostsCleared@');
          const clear = mergeSeenBarriers(data.get(clearKey), answer.seenCleared);
          data.set(clearKey, clear);
          tell(clearKey, clear, 'ack');
        }
      }
      const value = superseded ? (data.has(key) ? copy(data.get(key)) : undefined) : copy(committed);
      if (answer?.conflict === true) {
        const error = new Error('saved settings changed while their migration was being prepared');
        error.code = 'STORAGE_MIGRATION_CONFLICT';
        error.current = copy(value);
        error.receipt = copy(answer.receipt);
        error.copyAll = answer.copyAll === true;
        throw error;
      }
      return detailed ? {
        value,
        previous: envelope ? copy(answer.previous) : undefined,
        completedBefore: envelope ? copy(answer.completedBefore) : undefined,
      } : value;
    }, (error) => {
      log?.error("A setting couldn't be saved in the extension", error);
      throw error;
    });
  };

  return {
    kind: 'extension',
    activityContext: () => 'managed',
    seenSupported: true,
    get: (key, fallback) => (data.has(key) ? copy(data.get(key)) : fallback),
    getAtLoad: (key, fallback) => (pageLoadData.has(key) ? copy(pageLoadData.get(key)) : fallback),
    status,
    onStatus(listener) {
      statusListeners.add(listener);
      tellStatus(listener);
      return () => statusListeners.delete(listener);
    },
    retry,
    mutate: (key, mutation) => commitMutation('storage:mutate', key, { key, mutation }),
    mutateDetailed: (key, mutation) => commitMutation('storage:mutate', key, { key, mutation }, { detailed: true }),
    migrate: (key, mutation, doneKey, receipt, options = {}) => (
      commitMutation('storage:migrate', key, { key, mutation, doneKey, receipt, ...options })
    ),
    migrateDetailed: (key, mutation, doneKey, receipt, options = {}) => (
      commitMutation('storage:migrate', key, { key, mutation, doneKey, receipt, ...options }, { detailed: true })
    ),
    set(key, value) {
      const stored = copy(value);
      // Confirmed like the rest, so a refused write rolls back and waits for Retry.
      void confirmedWrite(key, 'storage:set', { key, value: stored ?? null }, stored, 'setting');
    },
    setConfirmed: (key, value) => value === undefined
      ? confirmedWrite(key, 'storage:remove', { key })
      : confirmedWrite(key, 'storage:set', { key, value: copy(value) }, value),
    remove(key) {
      return confirmedWrite(key, 'storage:remove', { key });
    },
    onChange(key, listener) {
      listeners.set(key, [...(listeners.get(key) ?? []), listener]);
    },
    whenReady(run) {
      if (loaded) run();
      else waiting.push(run);
    },
  };
}

// chrome.downloads names why a download stopped (SERVER_CONTENT_LENGTH_MISMATCH, FILE_NO_SPACE).
// The name stays in the message for Diagnostics, and USER_CANCELED still reads as a cancel.
function stoppedBecause(reason) {
  const code = String(reason || '');
  if (!/^[A-Z_]+$/.test(code)) return code || 'the download stopped';
  if (code === 'FILE_NO_SPACE') return `the disk is full (${code})`;
  if (code.startsWith('NETWORK_')) return `the connection dropped (${code})`;
  if (code.startsWith('SERVER_')) return `Facebook's server stopped sending it (${code})`;
  if (code.startsWith('FILE_')) return `the browser couldn't write the file (${code})`;
  return `the browser stopped it (${code})`;
}

// GM_download's shape, through chrome.downloads in the extension's background, abort() handle
// included. The background answers once the browser has taken the download, and says later
// how it ended (the 'download' push), so a long video counts as saved only when the browser
// has all of it. The key ties both to this one download, and lets the background find it again
// when the same request is sent twice (the isolated half asks again if the worker went away).
// A download the browser took and then stopped is final: Chrome has already retried the
// transfer itself, and the page's own fetch can't read Facebook's files. A failure because the
// extension was reloaded keeps EXTENSION_RELOADED as its code, so it shows under the reload
// notice. reloaded() says whether the tab already knows, which makes a timeout the reload too.
export const bridgeDownload = (bridge, { makeKey = () => globalThis.crypto.randomUUID(), reloaded = () => false } = {}) => ({ url, name, onload, onerror, ontimeout }) => (
  bridgeSave(bridge, 'download', { url, name }, { makeKey, reloaded, onload, onerror, ontimeout })
);

// The Chrome extension's own fetch, in the same shape: the worker's offscreen document fetches
// url (a JPEG) or parts (a video's picture and sound), takes Facebook's ID out or joins them,
// and chrome.downloads saves the file, so Facebook's page never sees the fetch. The worker
// answers once the fetch has started; a fetch that takes minutes ends through the 'download'
// push, so only the save's own deadline (download.js) limits it. A fetch that failed ('failed')
// is final only when the page's fetch would fail the same way, and one the extension's reload
// cut off isn't, since the page's own fetch can still save it.
export const bridgeFetchSave = (bridge, { makeKey = () => globalThis.crypto.randomUUID(), reloaded = () => false } = {}) => ({ url, parts, name, byteLimit, onload, onerror, ontimeout }) => (
  bridgeSave(bridge, 'fetch-save', { ...(parts ? { parts } : { url }), name, byteLimit }, { makeKey, reloaded, onload, onerror, ontimeout, outside: true })
);

function bridgeSave(bridge, type, details, { makeKey, reloaded, onload, onerror, ontimeout, outside = false }) {
  const key = makeKey();
  let over = false;
  const cancel = () => bridge.request('download:cancel', { key }).catch(() => {});
  const end = (report) => {
    if (over) return;
    over = true;
    stopListening();
    report?.();
  };
  // The answer to the request can be empty, which says nothing about how it ended.
  const ended = (answer) => {
    const { state, error } = answer ?? {};
    if (state === 'complete') end(onload);
    else if (state === 'interrupted') end(() => onerror?.({ error: stoppedBecause(error), final: true }));
    else if (state === 'failed') end(() => onerror?.({ error: String(error || 'the download stopped'), final: answer.final === true }));
    // The extension went away after the browser took the file, so its end will never come. The
    // browser may well have finished it, so nothing tries again, unless the file was still the
    // extension's own fetch, which the reload ended.
    else if (state === 'gone') end(() => onerror?.({ error: 'the extension was updated while it saved', code: EXTENSION_RELOADED, final: !outside }));
  };
  const stopListening = bridge.on('download', (data) => {
    if (data?.key === key) ended(data);
  });
  bridge.request(type, { ...details, key }, { timeout: DOWNLOAD_ANSWER_WITHIN }).then(ended, (error) => {
    if (over) return;
    // The browser may have started it all the same, and nothing should go on behind a failure.
    cancel();
    const gone = error?.code === EXTENSION_RELOADED || reloaded();
    end(() => (gone ? onerror?.({ error: error.message, code: EXTENSION_RELOADED })
      : /did not answer/.test(error.message) ? ontimeout?.() : onerror?.({ error: error.message })));
  });
  return {
    abort() {
      if (over) return;
      end(null);
      cancel();
    },
  };
}
