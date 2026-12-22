// The extension's two halves: the page script's bridge (src/core/bridge.js) and the isolated
// content script (extension/isolated.js), run against each other over a happy-dom document
// with a stand-in for chrome.storage and the background.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { build } from 'esbuild';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import {
  BRIDGE_MAX_DOWNLOADS_PER_WINDOW,
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_PENDING,
  BRIDGE_MAX_REQUESTS_PER_WINDOW,
  EXTENSION_RELOADED,
  extensionReloaded,
  HELLO_ISOLATED,
  HELLO_MAIN,
  STORAGE_REVISION_EPOCH_KEY,
  STORAGE_REVISION_ORDER_KEY,
  STORAGE_REVISIONS_KEY,
  bridgeDownload,
  bridgeFetchSave,
  channelNames,
  connectBridge,
  createBridgeStorage,
} from '../src/core/bridge.js';
import { activityKeyFor, createActivityStorage } from '../src/core/activity.js';
import { createWatchList, entriesOf, WATCHED_KEY } from '../src/features/playback/remember-watched.js';
import { MAX_OPENED, OPENED_KEY } from '../src/features/marketplace/filter-marketplace.js';
import { HIDDEN_KEY, MAX_HIDDEN } from '../src/features/feed/keep-posts-hidden.js';
import { PICK_KEY } from '../src/features/notifications/keep-filter.js';
import { textKey } from '../src/core/seen-keys.js';
import { buildSchema, claimFor, createSettings, legacyStorageKeyFor, MIGRATIONS, storageKeyFor } from '../src/core/settings.js';
import { createSeenStore, SEEN_KEY } from '../src/core/seen-store.js';
import { applySeenOperation, seenClearKey } from '../src/core/seen.js';
import { applyObjectMutation, createGmStorage } from '../src/core/storage.js';
import { features } from '../src/features/index.js';

// A record that has run every change there is.
const ALL_MIGRATIONS = MIGRATIONS.map((migration) => migration.id);

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
// The isolated half retries a failed read after 50 ms and 150 ms before it gives up, and a busy
// test run fires those timers late, so this waits for the state rather than a fixed time.
const untilState = async (storage, state, timeout = 5000) => {
  const end = Date.now() + timeout;
  while (storage.status().state !== state && Date.now() < end) await settle();
};
const revisions =(epoch, order, keys = {}) => ({
  [STORAGE_REVISION_EPOCH_KEY]: epoch,
  [STORAGE_REVISION_ORDER_KEY]: order,
  ...keys,
});
const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// chrome.storage.local, chrome.runtime and the background's answers to downloads.
function fakeChrome(saved = {}, {
  download = () => ({ ok: true }),
  read,
  mutate = applyObjectMutation,
  migrate,
  pendingOpen = false,
  incognito = false,
} = {}) {
  const data = structuredClone(saved);
  const changed = [];
  const fromBackground = [];
  const sent = [];
  // The page's ask whether the toolbar button is waiting on it, kept apart from the storage and
  // download traffic the other tests count.
  const asked = [];
  const reads = [];
  let initialRead = read;
  let mutationTail = Promise.resolve();
  const tell = (changes) => queueMicrotask(() => changed.forEach((listener) => listener(changes, 'local')));
  return {
    data,
    sent,
    asked,
    reads,
    extension: { inIncognitoContext: incognito },
    emitStorageChange: tell,
    openSettings: () => fromBackground.forEach((listener) => listener({ type: 'open-settings' })),
    tellPage: (message) => fromBackground.forEach((listener) => listener(message)),
    storage: {
      local: {
        get: async (keys = null) => {
          reads.push(keys);
          const selected = keys === null ? data : Object.fromEntries((typeof keys === 'string' ? [keys] : keys).filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]));
          if (!initialRead) return structuredClone(selected);
          const run = initialRead;
          initialRead = null;
          return run(selected);
        },
        async set(items) {
          const changes = {};
          for (const [key, value] of Object.entries(items)) {
            changes[key] = { oldValue: data[key], newValue: structuredClone(value) };
            data[key] = structuredClone(value);
          }
          tell(changes);
        },
        async remove(key) {
          const changes = { [key]: { oldValue: data[key] } };
          delete data[key];
          tell(changes);
        },
      },
      onChanged: { addListener: (listener) => changed.push(listener) },
    },
    runtime: {
      // A live extension has an id. Chrome takes it away from a script the extension was reloaded under.
      id: 'hushfacebook-web-test',
      async sendMessage(message) {
        if (message.type === 'settings:pending') {
          asked.push(message);
          return { ok: true, result: pendingOpen };
        }
        sent.push(message);
        if (message.type === 'storage:mutate' || message.type === 'storage:migrate') {
          const run = async () => {
            try {
            const oldValue = data[message.key];
            const oldReceipt = message.type === 'storage:migrate' ? data[message.doneKey] : undefined;
            const copiesSource = message.type === 'storage:migrate'
              && oldValue === undefined
              && message.sourceKey
              && message.sourceKey !== message.key;
            const migrationRecord = copiesSource ? data[message.sourceKey] : oldValue;
            const migrationReceipt = [...new Set([
              ...(Array.isArray(oldReceipt) ? oldReceipt : []),
              ...(copiesSource && Array.isArray(data[message.sourceDoneKey]) ? data[message.sourceDoneKey] : []),
            ])];
            let result;
            let nextReceipt;
            if (message.type === 'storage:migrate') {
              const done = migrationReceipt;
              const pending = message.receipt.filter((id) => !done.includes(id));
              const initializes = oldValue === undefined && Object.hasOwn(message.mutation, 'initialize');
              const guardMatches = Object.entries(message.mutation.guard ?? {}).every(([name, condition]) => {
                const source = migrationRecord && typeof migrationRecord === 'object' ? migrationRecord : {};
                const exists = Object.hasOwn(source, name);
                return exists === condition.exists
                  && (!exists || JSON.stringify(source[name]) === JSON.stringify(condition.value));
              });
              if (pending.length && !guardMatches) {
                const currentRevisions = structuredClone(data[STORAGE_REVISIONS_KEY]);
                return {
                  ok: true,
                  result: {
                    value: structuredClone(migrationRecord),
                    previous: structuredClone(migrationRecord),
                    receipt: structuredClone(done),
                    completedBefore: structuredClone(done),
                    revision: Number.isSafeInteger(currentRevisions?.[message.key]) ? currentRevisions[message.key] : null,
                    epoch: typeof currentRevisions?.[STORAGE_REVISION_EPOCH_KEY] === 'string'
                      ? currentRevisions[STORAGE_REVISION_EPOCH_KEY]
                      : null,
                    revisions: currentRevisions,
                    committed: false,
                    conflict: true,
                    copyAll: Boolean(copiesSource),
                  },
                };
              }
              let effective = message.mutation;
              if (!pending.length && message.mutation.conditions) {
                const conditional = new Set(Object.keys(message.mutation.conditions));
                effective = {
                  ...(Object.hasOwn(message.mutation, 'initialize') ? { initialize: message.mutation.initialize } : {}),
                  set: Object.fromEntries(Object.entries(message.mutation.set ?? {}).filter(([name]) => !conditional.has(name))),
                  remove: (message.mutation.remove ?? []).filter((name) => !conditional.has(name)),
                };
              }
              if (initializes) effective = { ...effective, initialize: structuredClone(migrationRecord ?? {}) };
              const migrated = migrate
                ? await migrate({ record: migrationRecord, receipt: done, message, mutation: effective })
                : { value: await mutate(oldValue, effective, message.key), receipt: [...new Set([...done, ...message.receipt])] };
              result = migrated.value;
              nextReceipt = migrated.receipt;
            } else {
              result = await mutate(oldValue, message.mutation, message.key);
            }
            const seenState = message.mutation?.seen && applySeenOperation(oldValue, data[seenClearKey(message.key)], message.mutation.seen);
            if (seenState) result = seenState.entries;
            const oldRevisions = structuredClone(data[STORAGE_REVISIONS_KEY]);
            const valid = oldRevisions
              && typeof oldRevisions[STORAGE_REVISION_EPOCH_KEY] === 'string'
              && Number.isSafeInteger(oldRevisions[STORAGE_REVISION_ORDER_KEY])
              && oldRevisions[STORAGE_REVISION_ORDER_KEY] >= 0
              && Object.entries(oldRevisions).every(([name, value]) => (
                name === STORAGE_REVISION_EPOCH_KEY
                || (Number.isSafeInteger(value) && value >= 0 && value <= oldRevisions[STORAGE_REVISION_ORDER_KEY])
              ));
            const sameBase = JSON.stringify(oldRevisions) === JSON.stringify(message.baseRevisions);
            const resetMatches = typeof message.generation === 'string'
              && message.generation
              && message.generation !== oldRevisions?.[STORAGE_REVISION_EPOCH_KEY]
              && sameBase;
            const resetPrecededRequest = valid
              && message.baseRevisions?.[STORAGE_REVISION_EPOCH_KEY] === oldRevisions[STORAGE_REVISION_EPOCH_KEY]
              && (
                oldRevisions[STORAGE_REVISION_ORDER_KEY] < message.baseRevisions[STORAGE_REVISION_ORDER_KEY]
                || Object.entries(message.baseRevisions).some(([name, revision]) => (
                  name !== STORAGE_REVISION_EPOCH_KEY
                  && name !== STORAGE_REVISION_ORDER_KEY
                  && (!Number.isSafeInteger(oldRevisions[name]) || oldRevisions[name] < revision)
                ))
              );
            const continuing = valid
              && oldRevisions[STORAGE_REVISION_ORDER_KEY] < Number.MAX_SAFE_INTEGER
              && !resetMatches
              && !resetPrecededRequest;
            const epoch = continuing
              ? oldRevisions[STORAGE_REVISION_EPOCH_KEY]
              : resetMatches ? message.generation : randomUUID();
            const revisions = continuing ? structuredClone(oldRevisions) : {
              [STORAGE_REVISION_EPOCH_KEY]: epoch,
              [STORAGE_REVISION_ORDER_KEY]: 0,
            };
            const revision = revisions[STORAGE_REVISION_ORDER_KEY] + 1;
            revisions[STORAGE_REVISION_ORDER_KEY] = revision;
            revisions[message.key] = revision;
            if (seenState) revisions[seenClearKey(message.key)] = revision;
            if (message.type === 'storage:migrate') revisions[message.doneKey] = revision;
            data[message.key] = structuredClone(result);
            if (seenState) data[seenClearKey(message.key)] = seenState.clearedAt;
            if (message.type === 'storage:migrate') data[message.doneKey] = structuredClone(nextReceipt);
            data[STORAGE_REVISIONS_KEY] = structuredClone(revisions);
            const changes = {
              [message.key]: { oldValue, newValue: structuredClone(result) },
              [STORAGE_REVISIONS_KEY]: { oldValue: oldRevisions, newValue: structuredClone(revisions) },
            };
            if (message.type === 'storage:migrate') {
              changes[message.doneKey] = { oldValue: oldReceipt, newValue: structuredClone(nextReceipt) };
            }
            tell(changes);
            return {
              ok: true,
              result: {
                value: result,
                ...(seenState ? { seenCleared: seenState.clearedAt } : {}),
                previous: message.type === 'storage:migrate' ? migrationRecord : oldValue,
                completedBefore: message.type === 'storage:migrate' ? structuredClone(migrationReceipt) : undefined,
                revision,
                epoch,
                revisions: structuredClone(revisions),
                committed: true,
              },
            };
            } catch (error) {
              return { ok: false, error: String(error?.message ?? error) };
            }
          };
          const answer = mutationTail.then(run, run);
          mutationTail = answer.then(() => undefined, () => undefined);
          return answer;
        }
        return download(message);
      },
      onMessage: { addListener: (listener) => fromBackground.push(listener) },
    },
  };
}

let loads = 0;
// Runs extension/isolated.js as Chrome would, against this window and chrome stand-in.
async function startIsolated(win, chrome) {
  const saved = { document: globalThis.document, CustomEvent: globalThis.CustomEvent, chrome: globalThis.chrome };
  Object.assign(globalThis, { document: win.document, CustomEvent: win.CustomEvent, chrome });
  cleanups.push(() => Object.assign(globalThis, saved));
  await import(`../extension/isolated.js?run=${loads++}`);
}

// The isolated half picks the settings record from Facebook's c_user cookie, so an account the
// page script names has to be the one signed in.
function page(account, url = 'https://www.facebook.com/') {
  const win = testWindow(url);
  if (account) win.document.cookie = `c_user=${account}; path=/`;
  cleanups.push(() => win.happyDOM.close());
  return win;
}

test('seen history survives independent bridge caches, delayed startup, clear and private-tab writes', async () => {
  const { outputFiles } = await build({ entryPoints: ['extension/isolated.js'], bundle: true, write: false, format: 'iife' });
  for (const incognito of [false, true]) {
    const key = activityKeyFor(SEEN_KEY, null);
    const chrome = fakeChrome({ [key]: { normal: 50 } }, { incognito });
    const views = [];
    for (let index = 0; index < 2; index++) {
      const win = page();
      // Real tabs have separate globals. Importing both into Node's global document would
      // route the first tab's replies to the second, unlike an isolated browser world.
      vm.runInNewContext(outputFiles[0].text, { document: win.document, CustomEvent: win.CustomEvent, chrome, crypto, TextEncoder, URL, structuredClone, setTimeout, clearTimeout });
      const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
      await new Promise((resolve) => storage.whenReady(resolve));
      const activity = createActivityStorage({ storage });
      const store = createSeenStore({ storage: activity.storage, now: () => 1000, schedule: () => 1, cancel() {}, every: null });
      views.push({ storage, store });
    }
    views[0].store.add('a');
    views[1].store.add('b');
    await assert.doesNotReject(Promise.all(views.map(({ store }) => store.flush())), `flush incognito=${incognito}`);
    if (incognito) {
      assert.deepEqual(chrome.data[key], { normal: 50 });
      assert.deepEqual([...views[0].store.since(0)], ['a']);
      assert.deepEqual([...views[1].store.since(0)], ['b']);
    } else {
      assert.deepEqual(Object.keys(chrome.data[key]).sort(), ['a', 'b', 'normal']);
    }
    await assert.doesNotReject(Promise.resolve(views[0].store.clear()), `clear incognito=${incognito}`);
    if (!incognito) {
      await views[1].storage.mutate(key, { seen: { add: { stale: 999, equal: 1000 }, at: 1000 } });
      assert.deepEqual(chrome.data[key], {});
    } else assert.deepEqual(chrome.data[key], { normal: 50 });
  }
});

test('a story recorded before the initial bridge snapshot merges with saved history and survives its late arrival', async () => {
  const key = activityKeyFor(WATCHED_KEY, null);
  const old = { kind: 'video', id: '123456789', at: 10 };
  let release;
  const snapshot = { [key]: [old] };
  const chrome = fakeChrome(snapshot, { read: () => new Promise((resolve) => { release = () => resolve(structuredClone(snapshot)); }) });
  const win = page();
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const activity = createActivityStorage({ storage });
  let recordStory;
  let delay;
  const list = createWatchList({
    doc: win.document, storage: activity.storage, enabled: () => true, now: () => 5000,
    href: () => 'https://www.facebook.com/stories/bucket/card/',
    setTimer: (run, ms) => { recordStory = run; delay = ms; return 1; }, clearTimer() {},
  });
  list.start();
  assert.equal(delay, 3000);
  await settle();
  assert.equal(storage.status().state, 'loading');
  recordStory();
  await list.retry();
  assert.deepEqual(entriesOf(chrome.data[key]).map((entry) => entry.id), ['card', old.id]);
  release();
  await new Promise((resolve) => storage.whenReady(resolve));
  assert.deepEqual(list.entries().map((entry) => entry.id), ['card', old.id]);
  await list.clear();
  await activity.storage.mutate(WATCHED_KEY, { watched: { add: old } });
  assert.deepEqual(list.entries(), [], 'a delayed older operation cannot revive a cleared entry');
});

test('the halves find each other whichever starts first, and the secret stays off the page after', async () => {
  for (const isolatedFirst of [true, false]) {
    const win = page();
    const chrome = fakeChrome({ 'keepSpeed.rate': 1.5 });
    if (isolatedFirst) await startIsolated(win, chrome);
    const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
    if (!isolatedFirst) await startIsolated(win, chrome);
    await settle();
    assert.equal(bridge.connected(), true, `connected when the isolated half starts ${isolatedFirst ? 'first' : 'second'}`);
    assert.deepEqual({ ...(await bridge.request('storage:load')) }, { 'keepSpeed.rate': 1.5 });

    // A page script asking later hears nothing.
    const heard = [];
    win.document.addEventListener(HELLO_MAIN, (event) => heard.push(event.detail));
    win.document.dispatchEvent(new win.CustomEvent(HELLO_ISOLATED));
    assert.deepEqual(heard, []);
  }
});

test('MAIN-first requests wait for readiness and are dispatched exactly once', async () => {
  const win = page();
  const secret = randomUUID();
  const { toIsolated } = channelNames(secret);
  const sent = [];
  win.document.addEventListener(toIsolated, (event) => sent.push(JSON.parse(event.detail)));
  const bridge = connectBridge({ doc: win.document, win, secret });
  const load = bridge.request('storage:load', null, { timeout: 100 });
  assert.deepEqual(sent, [], 'the request stays queued until the isolated half is listening');

  await startIsolated(win, fakeChrome({ 'keepSpeed.rate': 1.5 }));
  assert.deepEqual({ ...(await load) }, { 'keepSpeed.rate': 1.5 });
  assert.equal(sent.length, 1);
  win.document.dispatchEvent(new win.CustomEvent(channelNames(secret).toMain, { detail: JSON.stringify({ ready: true }) }));
  assert.equal(sent.length, 1, 'a repeated ready signal does not dispatch it again');
});

test('the pre-ready request queue is bounded and queued requests expire', async () => {
  const win = page();
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID(), maxPending: 1 });
  const first = bridge.request('storage:load', null, { timeout: 20 });
  await assert.rejects(bridge.request('storage:load', null, { timeout: 20 }), /too many extension requests/);
  await assert.rejects(first, /did not answer/);
  await assert.rejects(bridge.request('storage:load', null, { timeout: 20 }), /did not answer/, 'an expired request frees its queue slot');
});

test("a hello that isn't a secret is ignored, and only the real one opens the channel", async () => {
  const win = page();
  await startIsolated(win, fakeChrome({ 'keepSpeed.rate': 2 }));
  win.document.dispatchEvent(new win.CustomEvent(HELLO_MAIN, { detail: 'not-a-secret' }));
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  await settle();
  assert.equal(bridge.connected(), true);
  assert.deepEqual({ ...(await bridge.request('storage:load')) }, { 'keepSpeed.rate': 2 });
});

test('requests the isolated half has no answer for, or never answers, reject', async () => {
  const win = page();
  await startIsolated(win, fakeChrome());
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  await assert.rejects(bridge.request('nonsense'), /unknown request nonsense/);

  const silent = page();
  const alone = connectBridge({ doc: silent.document, win: silent, secret: randomUUID() });
  await assert.rejects(alone.request('storage:load', null, { timeout: 20 }), /did not answer/);
});

test('a tab the extension was reloaded under says so once, and its storage stays failed until the page reloads', async () => {
  const win = page();
  const chrome = fakeChrome({ 'keepSpeed.rate': 1.5 });
  await startIsolated(win, chrome);
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  const errors = [];
  const storage = createBridgeStorage(bridge, { log: { error: (...args) => errors.push(args) } });
  const told = () => errors.filter(([message]) => /reloaded or updated/.test(message)).length;
  await untilState(storage, 'ready');
  await assert.rejects(bridge.request('nonsense'), (error) => error.code === undefined, 'a live extension fails the ordinary way');

  // What Chrome leaves an open tab after a reload of the extension: no id, and every call throws.
  let calls = 0;
  const invalidated = () => {
    calls++;
    throw new Error('Extension context invalidated.');
  };
  delete chrome.runtime.id;
  chrome.runtime.sendMessage = invalidated;
  Object.assign(chrome.storage.local, { get: invalidated, set: invalidated, remove: invalidated });

  storage.set('keepSpeed.rate', 2);
  await settle();
  assert.equal(told(), 1);
  assert.equal(storage.status().state, 'error');
  assert.equal(storage.status().error.code, EXTENSION_RELOADED);
  assert.equal(extensionReloaded(storage), true);
  storage.set('keepSpeed.rate', 3);
  await assert.rejects(storage.mutate('seen', { replace: {} }), (error) => error.code === EXTENSION_RELOADED);
  await settle();
  assert.equal(told(), 1, 'told once, however many saves fail');
  const sentBefore = calls;
  assert.equal(await storage.retry(), false);
  assert.equal(calls, sentBefore, 'Retry sends nothing, so there is no loop');
  assert.equal(extensionReloaded(storage), true);
  assert.equal(chrome.data['keepSpeed.rate'], 1.5);
});

test('storage reads defaults until the saved copy arrives, then tells listeners and whenReady', async () => {
  const win = page();
  const chrome = fakeChrome({ 'keepSpeed.rate': 1.5, seen: { a: 1 } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  assert.equal(storage.kind, 'extension');
  assert.equal(storage.get('keepSpeed.rate', 1), 1, 'the default until it loads');
  const told = [];
  storage.onChange('keepSpeed.rate', (value) => told.push(value));
  let ready = false;
  storage.whenReady(() => {
    ready = true;
  });
  await settle();
  assert.equal(ready, true);
  assert.deepEqual(told, [1.5]);
  assert.equal(storage.get('keepSpeed.rate', 1), 1.5);
  assert.equal(storage.getAtLoad('keepSpeed.rate', 1), 1.5);
  const ran = [];
  storage.whenReady(() => ran.push('now'));
  assert.deepEqual(ran, ['now'], 'once loaded, whenReady runs at once');
});

test('a write before the load keeps the newer value, and writes reach chrome.storage', async () => {
  const win = page();
  const chrome = fakeChrome({ 'keepSpeed.rate': 1.5 });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  storage.set('keepSpeed.rate', 2);
  await settle();
  assert.equal(storage.get('keepSpeed.rate'), 2);
  assert.equal(storage.getAtLoad('keepSpeed.rate'), 1.5, 'the original loaded value remains available');
  assert.equal(chrome.data['keepSpeed.rate'], 2);

  storage.remove('keepSpeed.rate');
  await settle();
  assert.equal(Object.hasOwn(chrome.data, 'keepSpeed.rate'), false);
  storage.set('gone', undefined);
  await settle();
  assert.equal(Object.hasOwn(chrome.data, 'gone'), false, 'undefined is a removal');
});

test('a rejected activity clear restores the cache and Retry confirms the retained deletion', async () => {
  const key = 'resumeVideos.positions';
  const previous = { 1234567890: { t: 60, d: 500, at: 1 } };
  const saved = { [key]: previous };
  const errors = [];
  const told = [];
  let reject = true;
  let reads = 0;
  let removes = 0;
  const storage = createBridgeStorage({
    on() {},
    async request(type, payload) {
      if (type === 'storage:load') { reads++; return structuredClone(saved); }
      assert.equal(type, 'storage:remove');
      removes++;
      if (reject) throw new Error('storage unavailable');
      delete saved[payload.key];
    },
  }, { log: { error: (message) => errors.push(message) } });
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.onChange(key, (value) => told.push(value));
  await assert.rejects(storage.remove(key), /storage unavailable/);
  assert.deepEqual(storage.get(key), previous, 'a failed clear never looks permanently empty');
  assert.deepEqual(told, [previous]);
  assert.equal(storage.status().state, 'error');
  assert.equal(removes, 1);
  assert.equal(await storage.retry(), false, 'a repeated failure stays recoverable');
  assert.equal(storage.status().state, 'error');
  reject = false;
  assert.equal(await storage.retry(), true);
  assert.equal(removes, 3, 'Retry replays the clear instead of just reading the old history');
  assert.equal(reads, 2);
  assert.equal(Object.hasOwn(saved, key), false);
  assert.equal(storage.get(key, 'empty'), 'empty');
  assert.equal(storage.status().state, 'ready');
  assert.equal(errors.length, 2);
});

test('a confirmed legacy import rolls back failed writes and Retry saves the retained value', async () => {
  const saved = { 'keepSpeed.rate': 1.5 };
  let reject = true;
  let writes = 0;
  const storage = createBridgeStorage({
    on() {},
    async request(type, payload) {
      if (type === 'storage:load') return structuredClone(saved);
      assert.equal(type, 'storage:set');
      writes++;
      if (reject) throw new Error('storage unavailable');
      saved[payload.key] = payload.value;
    },
  });
  await new Promise((resolve) => storage.whenReady(resolve));
  await assert.rejects(storage.setConfirmed('keepSpeed.rate', 2), /storage unavailable/);
  assert.equal(storage.get('keepSpeed.rate'), 1.5);
  assert.equal(storage.status().state, 'error');
  reject = false;
  assert.equal(await storage.retry(), true);
  assert.equal(writes, 2);
  assert.equal(saved['keepSpeed.rate'], 2);
  assert.equal(storage.get('keepSpeed.rate'), 2);
  assert.equal(storage.status().state, 'ready');
});

test('a plain set the extension refuses rolls back, shows the error and goes again on Retry', async () => {
  const key = 'keepSpeed.rate';
  const saved = { [key]: 1.5 };
  let reject = true;
  let writes = 0;
  const errors = [];
  const told = [];
  const storage = createBridgeStorage({
    on() {},
    async request(type, payload) {
      if (type === 'storage:load') return structuredClone(saved);
      assert.equal(type, 'storage:set');
      writes++;
      if (reject) throw new Error('storage unavailable');
      saved[payload.key] = payload.value;
    },
  }, { log: { error: (message) => errors.push(message) } });
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.onChange(key, (value, { source }) => told.push([value, source]));
  storage.set(key, 2);
  assert.equal(storage.get(key), 2, 'the page shows the change at once');
  await settle();
  assert.equal(storage.get(key), 1.5, "a value that wasn't saved doesn't stay on the page");
  assert.deepEqual(told, [[1.5, 'rollback']]);
  assert.equal(storage.status().state, 'error');
  assert.deepEqual(errors, ["A setting couldn't be saved in the extension"]);
  reject = false;
  assert.equal(await storage.retry(), true);
  assert.equal(writes, 2, 'Retry sends it again');
  assert.equal(saved[key], 2);
  assert.equal(storage.get(key), 2);
  assert.equal(storage.status().state, 'ready');
});

test("a Retry whose resend a newer write replaced doesn't leave the status loading", async () => {
  const key = 'keepSpeed.rate';
  const saved = { [key]: 1.5 };
  const writes = [];
  const storage = createBridgeStorage({
    on() {},
    request(type, payload) {
      if (type === 'storage:load') return Promise.resolve(structuredClone(saved));
      const answer = deferred();
      writes.push({ value: payload.value, answer });
      return answer.promise;
    },
  }, { log: { error() {} } });
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.set(key, 2);
  writes[0].answer.reject(new Error('storage unavailable'));
  await settle();
  assert.equal(storage.status().state, 'error');
  const retrying = storage.retry();
  await settle();
  // The page picks 3 while Retry's resend of 2 is on its way, and only 3 gets saved.
  storage.set(key, 3);
  assert.deepEqual(writes.map(({ value }) => value), [2, 2, 3]);
  writes[1].answer.reject(new Error('storage unavailable'));
  await settle();
  saved[key] = 3;
  writes[2].answer.resolve();
  await settle();
  assert.equal(storage.status().state, 'ready', 'the panel offers Retry or nothing, never an endless load');
  assert.equal(await retrying, true);
  assert.equal(storage.get(key), 3);

  // When the newer write fails too, it's the error that shows, with Retry.
  storage.set(key, 4);
  writes[3].answer.reject(new Error('storage unavailable'));
  await settle();
  const retryingAgain = storage.retry();
  await settle();
  storage.set(key, 5);
  assert.deepEqual(writes.map(({ value }) => value), [2, 2, 3, 4, 4, 5]);
  writes[4].answer.reject(new Error('storage unavailable'));
  await settle();
  writes[5].answer.reject(new Error('storage unavailable'));
  await settle();
  await retryingAgain;
  assert.equal(storage.status().state, 'error');
  assert.equal(storage.get(key), 3, 'nothing after 3 was saved');
});

test('a confirmed set and then remove of one key end at what storage holds, whichever answer comes first', async () => {
  const key = 'keepSpeed.rate';
  // Storage applies writes in the order they were sent, so it holds the last one that worked,
  // or what it had before when neither did.
  const cases = [
    { set: 'fail', remove: 'fail', first: 'set', ends: 1.5 },
    { set: 'fail', remove: 'fail', first: 'remove', ends: 1.5 },
    { set: 'ok', remove: 'fail', first: 'set', ends: 2 },
    { set: 'ok', remove: 'fail', first: 'remove', ends: 2 },
    { set: 'fail', remove: 'ok', first: 'set', ends: 'removed' },
    { set: 'fail', remove: 'ok', first: 'remove', ends: 'removed' },
  ];
  for (const { set, remove, first, ends } of cases) {
    const label = `set ${set}, remove ${remove}, ${first} answered first`;
    const answers = { 'storage:set': deferred(), 'storage:remove': deferred() };
    const storage = createBridgeStorage({
      on() {},
      async request(type) {
        if (type === 'storage:load') return { [key]: 1.5 };
        return answers[type].promise;
      },
    }, { log: { error() {} } });
    await new Promise((resolve) => storage.whenReady(resolve));
    const setting = storage.setConfirmed(key, 2).then(() => 'ok', () => 'fail');
    const removing = storage.remove(key).then(() => 'ok', () => 'fail');
    const answer = (type, outcome) => (outcome === 'ok' ? answers[type].resolve() : answers[type].reject(new Error(`${type} failed`)));
    const order = first === 'set' ? [['storage:set', set], ['storage:remove', remove]] : [['storage:remove', remove], ['storage:set', set]];
    for (const [type, outcome] of order) {
      answer(type, outcome);
      await settle();
    }
    assert.deepEqual([await setting, await removing], [set, remove], label);
    assert.equal(storage.get(key, 'removed'), ends, label);
    assert.equal(storage.status().state, remove === 'fail' ? 'error' : 'ready', label);
  }
});

test('a write that replaced one still waiting for the first load rolls back to what storage holds', async () => {
  const key = 'keepSpeed.rate';
  const loading = deferred();
  const sent = [];
  const storage = createBridgeStorage({
    on() {},
    request(type, payload) {
      if (type === 'storage:load') return loading.promise;
      sent.push(payload.value);
      return Promise.reject(new Error('storage unavailable'));
    },
  }, { log: { error() {} } });
  // Both wait for the read, so only the second is ever sent.
  storage.set(key, 2);
  storage.set(key, 3);
  loading.resolve({ [key]: 1.5 });
  await settle();
  assert.deepEqual(sent, [3]);
  assert.equal(storage.get(key), 1.5, "the first write never reached storage, so it isn't what the page goes back to");
  assert.equal(storage.status().state, 'error');
});

test('Retry in the same turn as the first load still reads storage again', async () => {
  let push;
  let loads = 0;
  const storage = createBridgeStorage({
    on(name, listener) { if (name === 'storage') push = listener; },
    async request(type) {
      if (type === 'storage:load') loads++;
      return { 'keepSpeed.rate': 1.5 };
    },
  }, { log: { error() {} } });
  await new Promise((resolve) => storage.whenReady(resolve));
  // Before the load has wound up, a read fails in the extension and the page asks again.
  push({}, { error: 'read failed' });
  assert.equal(storage.status().state, 'error');
  assert.equal(await storage.retry(), true);
  assert.equal(loads, 2, 'Retry read storage again');
  assert.equal(storage.status().state, 'ready');
});

test('a failed clear never rolls a newer local or remote activity change back', async () => {
  for (const newer of ['local', 'remote', 'remote removal']) {
    const key = 'keepSpeed.rate';
    const removal = deferred();
    let push;
    const storage = createBridgeStorage({
      on(name, listener) { if (name === 'storage') push = listener; },
      request(type) {
        if (type === 'storage:load') return Promise.resolve({ [key]: 1.5 });
        if (type === 'storage:remove') return removal.promise;
        return Promise.resolve();
      },
    });
    await new Promise((resolve) => storage.whenReady(resolve));
    const clearing = storage.remove(key);
    const rejected = assert.rejects(clearing, /storage unavailable/);
    if (newer === 'local') storage.set(key, 2);
    else push({ [key]: newer === 'remote' ? 2 : null });
    removal.reject(new Error('storage unavailable'));
    await rejected;
    assert.equal(storage.get(key, 'empty'), newer === 'remote removal' ? 'empty' : 2, newer);
    assert.equal(storage.status().state, newer === 'local' ? 'ready' : 'error', newer);
  }
});

test("Retry doesn't send a failed write again over another tab's newer value", async () => {
  const key = 'resumeVideos.positions';
  const previous = { 1234567890: { t: 60, d: 500, at: 1 } };
  const newer = { 1234567890: { t: 90, d: 500, at: 2 } };
  for (const [write, when] of [['remove', 'after'], ['setConfirmed', 'after'], ['remove', 'during']]) {
    const saved = { [key]: previous };
    const sent = [];
    const answer = deferred();
    let reject = true;
    let push;
    const storage = createBridgeStorage({
      on(name, listener) { if (name === 'storage') push = listener; },
      async request(type, payload) {
        if (type === 'storage:load') return structuredClone(saved);
        sent.push(type);
        if (when === 'during' && sent.length === 1) await answer.promise;
        if (reject) throw new Error('storage unavailable');
        if (type === 'storage:remove') delete saved[payload.key];
        else saved[payload.key] = payload.value;
      },
    }, { log: { error() {} } });
    await new Promise((resolve) => storage.whenReady(resolve));
    const writing = write === 'remove' ? storage.remove(key) : storage.setConfirmed(key, { 1234567890: { t: 5, d: 500, at: 0 } });
    const rejected = assert.rejects(writing, /storage unavailable/);
    const otherTab = () => {
      saved[key] = newer;
      push({ [key]: newer }, {});
    };
    if (when === 'during') {
      otherTab();
      answer.resolve();
      await rejected;
    } else {
      await rejected;
      otherTab();
    }
    assert.deepEqual(storage.get(key), newer, `${write} ${when}`);
    reject = false;
    assert.equal(await storage.retry(), true, `${write} ${when}`);
    assert.equal(sent.length, 1, `${write} ${when}: the old write isn't sent again`);
    assert.deepEqual(saved[key], newer, `${write} ${when}`);
    assert.deepEqual(storage.get(key), newer, `${write} ${when}`);
    assert.equal(storage.status().state, 'ready', `${write} ${when}`);
  }
});

test("Retry's reload takes another tab's newer value for a key this tab wrote earlier", async () => {
  const key = 'keepSpeed.rate';
  for (const later of [3, undefined]) {
    const loads = [{ [key]: 1 }, later === undefined ? {} : { [key]: later }];
    let push;
    const storage = createBridgeStorage({
      on(name, listener) { if (name === 'storage') push = listener; },
      async request(type) {
        if (type === 'storage:load') return loads.shift();
      },
    }, { log: { error() {} } });
    await new Promise((resolve) => storage.whenReady(resolve));
    storage.set(key, 2);
    await settle();
    push({ [key]: 2 }, {});
    // Another tab writes or removes it, and this tab can't read that change, so it never hears it.
    push({}, { error: 'read failed' });
    assert.equal(storage.status().state, 'error');
    assert.equal(await storage.retry(), true);
    assert.equal(storage.get(key, 'missing'), later ?? 'missing', String(later));
    assert.equal(storage.getAtLoad(key, 'missing'), later ?? 'missing', String(later));
  }
});

test("Retry's reload keeps this tab's write that hasn't been answered yet", async () => {
  const key = 'keepSpeed.rate';
  const loads = [{ [key]: 1 }, { [key]: 1 }];
  const answer = deferred();
  let push;
  const storage = createBridgeStorage({
    on(name, listener) { if (name === 'storage') push = listener; },
    request(type) {
      if (type === 'storage:load') return Promise.resolve(loads.shift());
      return answer.promise;
    },
  }, { log: { error() {} } });
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.set(key, 2);
  push({}, { error: 'read failed' });
  assert.equal(await storage.retry(), true);
  assert.equal(storage.get(key), 2, 'a read that may predate the write does not undo it');
  answer.resolve();
});

test('a clear queued before load waits for acknowledgement and restores the loaded history on failure', async () => {
  const key = 'keepSpeed.rate';
  const snapshot = deferred();
  let removes = 0;
  const storage = createBridgeStorage({
    on() {},
    request(type) {
      if (type === 'storage:load') return snapshot.promise;
      removes++;
      return Promise.reject(new Error('storage unavailable'));
    },
  });
  const clearing = storage.remove(key);
  const rejected = assert.rejects(clearing, /storage unavailable/);
  assert.equal(removes, 0);
  snapshot.resolve({ [key]: 1.5 });
  await rejected;
  assert.equal(removes, 1);
  assert.equal(storage.get(key), 1.5);
  assert.equal(storage.status().state, 'error');
});

test('the real adapter preserves newer changes against a delayed snapshot in both script orders', async () => {
  // The isolated half only carries keys it knows, each in its own shape.
  const changed = 'seenPostsCleared';
  const removed = 'keepSpeed.rate';
  const local = 'hidePostsByWords.cssWarned';
  const untouched = 'extensionUpdate.told';
  const localThenRemote = 'tasks';
  const localThenRemoved = 'storageCheck';
  for (const isolatedFirst of [true, false]) {
    const win = page();
    const load = deferred();
    const readStarted = deferred();
    const stale = {
      [changed]: 1, [removed]: 1, [local]: '1:a', [untouched]: '0.0.1',
      [localThenRemote]: { a: 1 }, [localThenRemoved]: { token: 'old', at: 1 },
    };
    const chrome = fakeChrome(stale, { read: () => {
      readStarted.resolve();
      return load.promise;
    } });
    if (isolatedFirst) await startIsolated(win, chrome);
    const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
    if (!isolatedFirst) await startIsolated(win, chrome);
    await readStarted.promise;

    await chrome.storage.local.set({ [changed]: 2 });
    await chrome.storage.local.remove(removed);
    storage.set(local, '3:c');
    storage.set(localThenRemote, { a: 3 });
    storage.set(localThenRemoved, { token: 'mine', at: 3 });
    await chrome.storage.local.set({ [localThenRemote]: { a: 4 } });
    await chrome.storage.local.remove(localThenRemoved);
    await settle();
    const ready = new Promise((resolve) => storage.whenReady(resolve));
    load.resolve(stale);
    await ready;
    await settle();

    assert.equal(storage.get(changed), 2);
    assert.equal(storage.get(removed, 'missing'), 'missing');
    assert.equal(storage.get(local), '3:c');
    assert.equal(storage.get(untouched), '0.0.1');
    assert.deepEqual(storage.get(localThenRemote), { a: 4 });
    assert.equal(storage.get(localThenRemoved, 'missing'), 'missing');
    assert.equal(storage.getAtLoad(changed), 2);
    assert.equal(storage.getAtLoad(removed, 'missing'), undefined, 'the remote deletion is a load-time tombstone');
    assert.equal(storage.getAtLoad(local), '1:a');
    assert.deepEqual(chrome.data[localThenRemote], { a: 4 }, 'a newer remote set cancels the queued local write');
    assert.equal(Object.hasOwn(chrome.data, localThenRemoved), false, 'a newer remote removal cancels the queued local write');
  }
});

test("another tab's worker change before the load doesn't drop this tab's queued write", async () => {
  const key = 'keepSpeed.rate';
  const load = deferred();
  const readStarted = deferred();
  const win = page();
  const stale = { [key]: 1.5, settings: { old: true } };
  const chrome = fakeChrome(stale, { read: () => {
    readStarted.resolve();
    return load.promise;
  } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await readStarted.promise;

  storage.set(key, 2);
  // A settings change in another tab goes through the worker, and the page hears every stored
  // key again with it, this one unchanged.
  await chrome.storage.local.set({ settings: { old: true, other: true }, [STORAGE_REVISIONS_KEY]: revisions('gen', 1, { settings: 1 }) });
  await settle();
  const ready = new Promise((resolve) => storage.whenReady(resolve));
  load.resolve(stale);
  await ready;
  await settle();

  assert.equal(storage.get(key), 2);
  assert.equal(chrome.data[key], 2);
  assert.deepEqual(storage.get('settings'), { old: true, other: true });
});

test("after a change this tab couldn't read, a snapshot outranks its queued write", async () => {
  for (const write of ['set', 'remove']) {
    const key = write === 'set' ? 'keepSpeed.rate' : 'resumeVideos.positions';
    const newer = write === 'set' ? 3 : { 1234567890: { t: 90, d: 500, at: 2 } };
    const saved = { [key]: write === 'set' ? 1 : { 1234567890: { t: 60, d: 500, at: 1 } } };
    const firstLoad = deferred();
    let loads = 0;
    let push;
    const storage = createBridgeStorage({
      on(name, listener) { if (name === 'storage') push = listener; },
      async request(type, payload) {
        if (type === 'storage:load') {
          if (++loads === 1) await firstLoad.promise;
          return structuredClone(saved);
        }
        if (type === 'storage:set') saved[payload.key] = payload.value;
        if (type === 'storage:remove') delete saved[payload.key];
      },
    }, { log: { error() {} } });
    const outcome = write === 'set' ? storage.set(key, 2) : assert.rejects(storage.remove(key), /changed before/);
    // Another tab changes it, and this tab can't read that change.
    saved[key] = newer;
    push({}, { error: 'read failed' });
    firstLoad.resolve();
    await settle();
    // A worker change elsewhere repeats every stored key, this one with the other tab's value.
    push({ [key]: newer, other: 1 }, { snapshot: true, revisions: {}, barriers: {} });
    assert.equal(await storage.retry(), true, write);
    await settle();
    assert.deepEqual(saved[key], newer, `${write}: the queued write isn't sent over it`);
    assert.deepEqual(storage.get(key), newer, write);
    assert.equal(storage.status().state, 'ready', write);
    await outcome;
  }
});

test('Retry sends a failed write again when the key only heard its old value meanwhile', async () => {
  const key = 'resumeVideos.positions';
  const old = { 1234567890: { t: 60, d: 500, at: 1 } };
  const mine = { 1234567890: { t: 90, d: 500, at: 2 } };
  for (const heard of ['snapshot repeat', 'echo of an earlier write']) {
    const saved = { [key]: old };
    const sent = [];
    const answer = deferred();
    let failRemove = true;
    let push;
    const storage = createBridgeStorage({
      on(name, listener) { if (name === 'storage') push = listener; },
      async request(type, payload) {
        if (type === 'storage:load') return structuredClone(saved);
        sent.push(type);
        if (type === 'storage:set') {
          saved[payload.key] = payload.value;
          return;
        }
        if (failRemove) {
          await answer.promise;
          throw new Error('storage unavailable');
        }
        delete saved[payload.key];
      },
    }, { log: { error() {} } });
    await new Promise((resolve) => storage.whenReady(resolve));
    await settle();
    if (heard === 'echo of an earlier write') {
      storage.set(key, mine);
      await settle();
    }
    const stored = structuredClone(saved[key]);
    const removing = assert.rejects(storage.remove(key), /storage unavailable/);
    if (heard === 'snapshot repeat') push({ [key]: stored, other: 1 }, { snapshot: true, revisions: {}, barriers: {} });
    else push({ [key]: stored }, {});
    answer.resolve();
    await removing;
    assert.deepEqual(storage.get(key), stored, `${heard}: the page shows what is saved`);
    assert.equal(storage.status().state, 'error', heard);
    failRemove = false;
    assert.equal(await storage.retry(), true, heard);
    assert.equal(sent.filter((type) => type === 'storage:remove').length, 2, `${heard}: Retry sends the remove again`);
    assert.equal(Object.hasOwn(saved, key), false, heard);
    assert.equal(storage.get(key, 'removed'), 'removed', heard);
    assert.equal(storage.status().state, 'ready', heard);
  }
});

test("a bridge that throws right away doesn't leave the write counted as on its way", async () => {
  const key = 'keepSpeed.rate';
  const saved = { [key]: 1 };
  let push;
  let throwNow = true;
  const storage = createBridgeStorage({
    on(name, listener) { if (name === 'storage') push = listener; },
    request(type, payload) {
      if (type === 'storage:load') return Promise.resolve(structuredClone(saved));
      if (throwNow) throw new Error('bridge unavailable');
      saved[payload.key] = payload.value;
      return Promise.resolve();
    },
  }, { log: { error() {} } });
  await new Promise((resolve) => storage.whenReady(resolve));
  assert.doesNotThrow(() => storage.set(key, 2));
  await settle();
  throwNow = false;
  // Another tab's change this tab can't read. The reload then finds it.
  saved[key] = 3;
  push({}, { error: 'read failed' });
  assert.equal(await storage.retry(), true);
  assert.equal(storage.get(key), 3, 'the write that never left is not kept over the saved value');
});

test('a write the bridge refuses right away is answered before a load in the same moment starts', async () => {
  const key = 'keepSpeed.rate';
  const saved = { [key]: 1 };
  let push;
  let throwNow = true;
  const storage = createBridgeStorage({
    on(name, listener) { if (name === 'storage') push = listener; },
    request(type, payload) {
      if (type === 'storage:load') return Promise.resolve(structuredClone(saved));
      if (throwNow) throw new Error('bridge unavailable');
      saved[payload.key] = payload.value;
      return Promise.resolve();
    },
  }, { log: { error() {} } });
  await new Promise((resolve) => storage.whenReady(resolve));
  await settle();
  storage.set(key, 2);
  throwNow = false;
  // Another tab's change this tab can't read, and Retry, all before any promise settles.
  saved[key] = 3;
  push({}, { error: 'read failed' });
  const retried = storage.retry();
  assert.equal(await retried, true);
  assert.equal(storage.get(key), 3, 'the write that never left is not kept over the saved value');
  assert.equal(saved[key], 3);
});

// Each case: this tab's write of `key` waits for the first load, another tab saves 3 meanwhile,
// and the page hears `pushes` before the load and Retry.
const queuedWriteRace = async ({ write, pushes }) => {
  const key = 'keepSpeed.rate';
  const saved = { [key]: 1 };
  const firstLoad = deferred();
  let loads = 0;
  let push;
  const storage = createBridgeStorage({
    on(name, listener) { if (name === 'storage') push = listener; },
    async request(type, payload) {
      if (type === 'storage:load') {
        if (++loads === 1) await firstLoad.promise;
        return structuredClone(saved);
      }
      if (type === 'storage:set') saved[payload.key] = payload.value;
      if (type === 'storage:remove') delete saved[payload.key];
    },
  }, { log: { error() {} } });
  const outcome = write === 'set' ? (storage.set(key, 2), Promise.resolve('sent')) : storage.remove(key).then(() => 'sent', (error) => error.message);
  saved[key] = 3;
  for (const [changes, meta] of pushes(key)) push(changes, meta);
  firstLoad.resolve();
  await settle();
  assert.equal(await storage.retry(), true);
  await settle();
  return { saved, storage, key, outcome: await outcome };
};

test("a storage failure about another key doesn't stop this tab's queued write", async () => {
  for (const write of ['set', 'remove']) {
    const { saved, storage, key, outcome } = await queuedWriteRace({
      write,
      pushes: (key) => [
        [{}, { error: 'read failed', keys: ['settings'] }],
        // A snapshot repeating the key with no revision doesn't outrank the write.
        [{ [key]: 1, settings: {} }, { snapshot: true, revisions: {}, barriers: {} }],
      ],
    });
    assert.equal(outcome, 'sent', write);
    assert.equal(saved[key], write === 'set' ? 2 : undefined, `${write}: the write is sent`);
    assert.equal(storage.get(key, 'removed'), write === 'set' ? 2 : 'removed', write);
    assert.equal(storage.status().state, 'ready', write);
  }
});

test("a storage failure about the key after a snapshot repeat leaves the saved value standing", async () => {
  for (const write of ['set', 'remove']) {
    const { saved, storage, key, outcome } = await queuedWriteRace({
      write,
      pushes: (key) => [
        // The repeat comes first and doesn't outrank the write, then the failure that may have
        // hidden the other tab's change to this key.
        [{ [key]: 3, settings: {} }, { snapshot: true, revisions: {}, barriers: {} }],
        [{}, { error: 'read failed', keys: [key] }],
      ],
    });
    assert.equal(saved[key], 3, `${write}: the queued write isn't sent over it`);
    assert.equal(storage.get(key), 3, write);
    assert.equal(storage.status().state, 'ready', write);
    if (write === 'remove') assert.match(outcome, /changed before/);
  }
});

test("a storage failure about the key keeps a failed save from going again on Retry", async () => {
  const key = 'resumeVideos.positions';
  const old = { 1234567890: { t: 60, d: 500, at: 1 } };
  const newer = { 1234567890: { t: 90, d: 500, at: 2 } };
  for (const [when, about] of [['on its way', key], ['after it failed', key], ['on its way', 'settings']]) {
    const label = `${when}, about ${about}`;
    const saved = { [key]: old };
    const sent = [];
    const answer = deferred();
    let failRemove = true;
    let push;
    const storage = createBridgeStorage({
      on(name, listener) { if (name === 'storage') push = listener; },
      async request(type, payload) {
        if (type === 'storage:load') return structuredClone(saved);
        sent.push(type);
        if (failRemove) {
          await answer.promise;
          throw new Error('storage unavailable');
        }
        delete saved[payload.key];
      },
    }, { log: { error() {} } });
    await new Promise((resolve) => storage.whenReady(resolve));
    await settle();
    const removing = assert.rejects(storage.remove(key), /storage unavailable/);
    // Another tab saves a newer value, and this tab can't read that change.
    saved[key] = newer;
    if (when === 'on its way') push({}, { error: 'read failed', keys: [about] });
    answer.resolve();
    await removing;
    if (when === 'after it failed') push({}, { error: 'read failed', keys: [about] });
    assert.deepEqual(storage.get(key), old, `${label}: the failed remove is rolled back`);
    failRemove = false;
    assert.equal(await storage.retry(), true, label);
    if (about === key) {
      assert.equal(sent.length, 1, `${label}: Retry doesn't send the remove again`);
      assert.deepEqual(saved[key], newer, label);
      assert.deepEqual(storage.get(key), newer, `${label}: Retry's read shows the other tab's value`);
    } else {
      assert.equal(sent.length, 2, `${label}: a failure about another key leaves Retry sending it`);
      assert.equal(Object.hasOwn(saved, key), false, label);
    }
    assert.equal(storage.status().state, 'ready', label);
  }
});

test("the extension says which of the page's keys a change it couldn't read was for", async () => {
  const win = page();
  const record = revisions('stable-generation', 5, { settings: 5 });
  const chrome = fakeChrome({ settings: { current: true }, [STORAGE_REVISIONS_KEY]: record });
  await startIsolated(win, chrome);
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  const failures = [];
  bridge.on('storage', (changes, meta) => { if (meta && Object.hasOwn(meta, 'error')) failures.push(meta); });
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  chrome.emitStorageChange({
    settings: { oldValue: { current: true }, newValue: { fresh: true } },
    'hushfacebookWeb.keptTabs': { newValue: { 5: { document: 'a', at: 1 } } },
  });
  await new Promise((resolve) => setTimeout(resolve, 300));

  assert.equal(failures.length, 1);
  assert.deepEqual([...failures[0].keys], ['settings'], "only the page's own key");
  assert.equal(storage.status().state, 'error');
});

test('a save still on its way when the extension goes away fails as the reload once the tab knows', async () => {
  let stall;
  const logged = [];
  const storage = createBridgeStorage({
    on() {},
    request(type) {
      if (type === 'storage:load') return Promise.resolve({});
      if (!stall) return new Promise((resolve, reject) => { stall = reject; });
      return Promise.reject(Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED }));
    },
  }, { log: { error: (message, error) => logged.push([message, error?.code]) } });
  await new Promise((resolve) => storage.whenReady(resolve));
  const onItsWay = storage.setConfirmed('keepSpeed.rate', 2);
  storage.set('keepVolume.level', 0.5);
  await settle();
  assert.equal(storage.status().error?.code, EXTENSION_RELOADED, 'the second save found the extension gone');
  stall(new Error('the extension did not answer'));
  await assert.rejects(onItsWay, (error) => error.code === EXTENSION_RELOADED);
  assert.ok(logged.every(([, code]) => code === EXTENSION_RELOADED), 'every failure logged after it reads as the reload');
});

test("a write made while the first load was failing survives Retry's load and is sent", async () => {
  const key = 'keepSpeed.rate';
  const saved = { [key]: 1 };
  let loads = 0;
  const storage = createBridgeStorage({
    on() {},
    request(type, payload) {
      if (type === 'storage:load') {
        return ++loads === 1 ? Promise.reject(new Error('bridge unavailable')) : Promise.resolve(structuredClone(saved));
      }
      saved[payload.key] = payload.value;
      return Promise.resolve();
    },
  }, { log: { error() {} } });
  const told = [];
  const atReady = [];
  storage.onChange(key, (value, { source }) => told.push(`${value} ${source}`));
  storage.whenReady(() => atReady.push(storage.get(key)));
  await settle();
  storage.set(key, 2);
  assert.equal(await storage.retry(), true);
  await settle();
  assert.deepEqual(atReady, [2]);
  assert.deepEqual(told, [], 'the older saved value is never shown');
  assert.equal(saved[key], 2);
  assert.equal(storage.get(key), 2);
});

test('seen posts recorded before load merge with saved history before the queued write is sent', async () => {
  const win = page();
  const load = deferred();
  const readStarted = deferred();
  const key = activityKeyFor(SEEN_KEY, null);
  const saved = { [key]: { old: 100, same: 100 } };
  const chrome = fakeChrome(saved, { read: () => {
    readStarted.resolve();
    return load.promise;
  } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  let scheduled = null;
  const seen = createSeenStore({
    storage: createActivityStorage({ storage }).storage,
    now: () => 200,
    schedule: (run) => { scheduled = run; return 1; },
    cancel: () => {},
    every: null,
  });
  await readStarted.promise;
  seen.add(['new', 'same']);
  scheduled();
  load.resolve(saved);
  await new Promise((resolve) => storage.whenReady(resolve));
  await seen.flush();

  assert.equal(seen.has('old'), true);
  assert.equal(seen.has('new'), true);
  assert.deepEqual(chrome.data[key], { new: 200, same: 100, old: 100 });
});

test('a failed initial load stays unready and can be retried', async () => {
  const retry = deferred();
  let loads = 0;
  const bridge = {
    request(type) {
      assert.equal(type, 'storage:load');
      loads++;
      return loads === 1 ? Promise.reject(new Error('bridge unavailable')) : retry.promise;
    },
    on() {},
  };
  const errors = [];
  const storage = createBridgeStorage(bridge, { log: { error: (...args) => errors.push(args) } });
  const settings = createSettings({ storage, features: [{ id: 'alpha', title: 'Alpha', default: true }], migrations: [] });
  const loaded = [];
  const states = [];
  const startupStates = [];
  storage.onStatus(({ state }) => states.push(state));
  settings.startup.onStatus(() => startupStates.push(settings.startup.status()));
  settings.whenLoaded(() => loaded.push(settings.get('alpha')));
  await settle();

  assert.equal(storage.status().state, 'error');
  assert.deepEqual(loaded, [], 'failed loading is not reported as loaded defaults');
  assert.equal(settings.startup.status(), 'error');
  assert.equal(errors.length, 1);
  const retried = storage.retry();
  assert.equal(storage.status().state, 'loading');
  retry.resolve({ settings: { alpha: false } });
  await retried;
  assert.equal(storage.status().state, 'ready');
  assert.deepEqual(loaded, [false]);
  assert.deepEqual(states, ['loading', 'error', 'loading', 'ready']);
  assert.deepEqual(startupStates, ['loading', 'error', 'loading', 'ready']);
  assert.deepEqual(storage.get('settings'), { alpha: false });
});

test('writes after a failed load wait for retry and retain untouched saved settings', async () => {
  const retry = deferred();
  const requests = [];
  let loads = 0;
  const bridge = {
    request(type, payload) {
      requests.push([type, payload]);
      if (type === 'storage:mutate') {
        return Promise.resolve({
          value: { beta: true, alpha: true },
          revision: 1,
          epoch: 'settings-generation',
          revisions: revisions('settings-generation', 1, { settings: 1 }),
        });
      }
      if (type !== 'storage:load') return Promise.resolve();
      loads++;
      return loads === 1 ? Promise.reject(new Error('bridge unavailable')) : retry.promise;
    },
    on() {},
  };
  const storage = createBridgeStorage(bridge);
  const features = [
    { id: 'alpha', title: 'Alpha', default: false },
    { id: 'beta', title: 'Beta', default: false },
  ];
  const settings = createSettings({ storage, features, migrations: [] });
  await settle();
  settings.set('alpha', true);
  assert.deepEqual(requests, [['storage:load', undefined]], 'the partial default-backed record is not sent after failure');

  const loaded = storage.retry();
  retry.resolve({ settings: { beta: true } });
  await loaded;
  await settle();

  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.get('beta'), true);
  assert.deepEqual(requests, [
    ['storage:load', undefined],
    ['storage:load', undefined],
    ['storage:mutate', { key: 'settings', mutation: { set: { alpha: true }, remove: [] } }],
  ]);
});

test('a pre-load remote settings record merges with the independent local draft', async () => {
  for (const remote of [{ beta: true }, undefined]) {
    const win = page();
    const load = deferred();
    const readStarted = deferred();
    const stale = { settings: { alpha: false, beta: false } };
    const chrome = fakeChrome(stale, { read: () => {
      readStarted.resolve();
      return load.promise;
    } });
    await startIsolated(win, chrome);
    const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
    const settings = createSettings({
      storage,
      features: [
        { id: 'alpha', title: 'Alpha', default: false },
        { id: 'beta', title: 'Beta', default: false },
      ],
      migrations: [],
    });
    await readStarted.promise;
    const saved = settings.set('alpha', true);
    if (remote === undefined) await chrome.storage.local.remove('settings');
    else await chrome.storage.local.set({ settings: remote });
    load.resolve(stale);
    await new Promise((resolve) => settings.whenLoaded(resolve));
    await saved;
    await settle();

    assert.equal(settings.get('alpha'), true, `remote ${JSON.stringify(remote)}`);
    assert.equal(settings.get('beta'), remote?.beta ?? false);
    assert.deepEqual(chrome.data.settings, { ...(remote ?? {}), alpha: true });
  }
});

test('default-enabled features stay inactive until extension settings are confirmed', async () => {
  const load = deferred();
  const bridge = {
    request: (type) => {
      assert.equal(type, 'storage:load');
      return load.promise;
    },
    on() {},
  };
  const storage = createBridgeStorage(bridge);
  const settings = createSettings({ storage, features: [{ id: 'alpha', title: 'Alpha', default: true }], migrations: [] });
  assert.equal(settings.startup.status(), 'loading');
  assert.equal(settings.startup.matchesAccount(null), true);
  assert.equal(settings.startup.matchesAccount('another-account'), false);
  assert.equal(settings.get('alpha'), true, 'the settings UI can still show the default');
  assert.equal(settings.enabled('alpha'), false, 'irreversible feature decisions wait for storage');
  load.resolve({ settings: {} });
  await new Promise((resolve) => settings.whenLoaded(resolve));
  assert.equal(settings.startup.status(), 'ready');
  assert.equal(settings.enabled('alpha'), true);
});

test("another tab's change reaches listeners, and this tab's own write doesn't come back as one", async () => {
  const win = page();
  const chrome = fakeChrome();
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  const told = [];
  const key = 'keepSpeed.rate';
  storage.onChange(key, (value) => told.push(value));
  storage.set(key, 1.5);
  await settle();
  // A key the page may set, so the write reaches storage and its echo really comes back.
  assert.equal((await chrome.storage.local.get(key))[key], 1.5, 'our own write was saved');
  assert.deepEqual(told, [], 'the echo of our own write is skipped');
  await chrome.storage.local.set({ [key]: 2 });
  await settle();
  assert.deepEqual(told, [2]);
  assert.equal(storage.get(key), 2);
  await chrome.storage.local.remove(key);
  await settle();
  assert.deepEqual(told, [2, undefined]);
  assert.equal(storage.get(key, 'none'), 'none');
  assert.equal(storage.status().state, 'ready');
});

test('accepted revisions reject stale pushes and let a later direct deletion win', async () => {
  const mutations = [];
  const errors = [];
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') {
        return Promise.resolve({
          settings: { original: true },
          [STORAGE_REVISIONS_KEY]: revisions('settings-generation', 0, { settings: 0 }),
        });
      }
      assert.equal(type, 'storage:mutate');
      const waiting = deferred();
      mutations.push(waiting);
      return waiting.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge, { log: { error: (...args) => errors.push(args) } });
  await new Promise((resolve) => storage.whenReady(resolve));

  const first = storage.mutate('settings', { set: { alpha: true } });
  push({ settings: { original: true, beta: true } }, {
    epoch: 'settings-generation',
    state: revisions('settings-generation', 1, { settings: 1 }),
    revisions: { settings: 1 },
  });
  mutations[0].resolve({
    value: { original: true, alpha: true, beta: true },
    revision: 2,
    epoch: 'settings-generation',
    revisions: revisions('settings-generation', 2, { settings: 2 }),
  });
  assert.deepEqual(await first, { original: true, alpha: true, beta: true });
  assert.deepEqual(storage.get('settings'), { original: true, alpha: true, beta: true });

  push({ settings: null }, {
    epoch: 'settings-generation',
    state: revisions('settings-generation', 2, { settings: 2 }),
    barriers: { settings: 2 },
  });
  assert.equal(storage.get('settings', 'missing'), 'missing');

  push({ settings: { stale: true } }, {
    epoch: 'settings-generation',
    state: revisions('settings-generation', 2, { settings: 2 }),
    revisions: { settings: 2 },
  });
  assert.equal(storage.get('settings', 'missing'), 'missing', 'an older push cannot resurrect a deleted record');

  for (const message of ['QUOTA_BYTES quota exceeded', 'the extension did not answer']) {
    const failed = storage.mutate('settings', { remove: ['alpha'] });
    mutations.at(-1).reject(new Error(message));
    await assert.rejects(failed, new RegExp(message.split(' ')[0], 'i'));
    assert.equal(storage.get('settings', 'missing'), 'missing');
  }
  assert.equal(errors.length, 2);
});

test('removing revision metadata starts a new accepted-write epoch', async () => {
  const mutations = [];
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') {
        return Promise.resolve({
          settings: { old: true },
          [STORAGE_REVISIONS_KEY]: revisions('old-epoch', 5, { settings: 5 }),
        });
      }
      const waiting = deferred();
      mutations.push(waiting);
      return waiting.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  const oldEpoch = storage.mutate('settings', { set: { stale: true } });
  push({ settings: null }, {
    resetRevisions: true,
    epoch: 'reset-epoch',
    state: revisions('reset-epoch', 0),
  });
  mutations[0].resolve({
    value: { stale: true },
    revision: 6,
    epoch: 'old-epoch',
    revisions: revisions('old-epoch', 6, { settings: 6 }),
  });
  assert.equal(await oldEpoch, undefined, 'a response from before the reset cannot enter the new epoch');

  const newEpoch = storage.mutate('settings', { set: { current: true } });
  push({ settings: { current: true } }, {
    epoch: 'reset-epoch',
    state: revisions('reset-epoch', 1, { settings: 1 }),
    revisions: { settings: 1 },
  });
  mutations[1].resolve({
    value: { current: true },
    revision: 1,
    epoch: 'reset-epoch',
    revisions: revisions('reset-epoch', 1, { settings: 1 }),
  });
  assert.deepEqual(await newEpoch, { current: true });
  assert.deepEqual(storage.get('settings'), { current: true });
});

test('a mutation started before reset can commit in the new worker epoch', async () => {
  const mutation = deferred();
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') {
        return Promise.resolve({
          settings: { old: true },
          [STORAGE_REVISIONS_KEY]: revisions('old-epoch', 5, { settings: 5 }),
        });
      }
      return mutation.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  const saving = storage.mutate('settings', { set: { current: true } });
  push({}, { resetRevisions: true, epoch: 'reset-epoch', state: revisions('reset-epoch', 0) });
  push({ settings: { old: true, current: true } }, {
    epoch: 'reset-epoch',
    state: revisions('reset-epoch', 1, { settings: 1 }),
    revisions: { settings: 1 },
  });
  mutation.resolve({
    value: { old: true, current: true },
    revision: 1,
    epoch: 'reset-epoch',
    revisions: revisions('reset-epoch', 1, { settings: 1 }),
  });

  assert.deepEqual(await saving, { old: true, current: true });
  assert.deepEqual(storage.get('settings'), { old: true, current: true });
  push({ settings: { stale: true } }, {
    revisions: { settings: 99 },
    resetRevisions: true,
    epoch: 'old-epoch',
    state: revisions('old-epoch', 99, { settings: 99 }),
  });
  assert.deepEqual(storage.get('settings'), { old: true, current: true }, 'the retired pre-reset epoch stays retired');
});

test('a later receipt commit does not hide a delayed settings value from the same generation', async () => {
  let push;
  const bridge = {
    request(type) {
      assert.equal(type, 'storage:load');
      return Promise.resolve({
        settings: { first: true },
        'settings.migrated': [],
        [STORAGE_REVISIONS_KEY]: revisions('stable-generation', 4, { settings: 4, 'settings.migrated': 0 }),
      });
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  push({ 'settings.migrated': ['one'] }, {
    revisions: { 'settings.migrated': 6 },
    state: revisions('stable-generation', 6, { settings: 5, 'settings.migrated': 6 }),
    epoch: 'stable-generation',
  });
  push({ settings: { fresh: true } }, {
    revisions: { settings: 5 },
    state: revisions('stable-generation', 5, { settings: 5, 'settings.migrated': 0 }),
    epoch: 'stable-generation',
  });

  assert.deepEqual(storage.get('settings'), { fresh: true });
  assert.deepEqual(storage.get('settings.migrated'), ['one']);
});

test('a retired generation rejects a delayed push even when its counter is higher', async () => {
  let push;
  const bridge = {
    request(type) {
      assert.equal(type, 'storage:load');
      return Promise.resolve({
        settings: { current: true },
        [STORAGE_REVISIONS_KEY]: revisions('old-epoch', 7, { settings: 7 }),
      });
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  push({ settings: { reset: true } }, {
    revisions: { settings: 1 },
    resetRevisions: true,
    epoch: 'current-epoch',
    state: revisions('current-epoch', 1, { settings: 1 }),
  });
  push({ settings: { stale: true } }, {
    revisions: { settings: 99 },
    resetRevisions: true,
    epoch: 'old-epoch',
    state: revisions('old-epoch', 99, { settings: 99 }),
  });

  assert.deepEqual(storage.get('settings'), { reset: true });
});

test('a delayed startup snapshot cannot restore revision metadata from before a reset', async () => {
  const load = deferred();
  const mutations = [];
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') return load.promise;
      const waiting = deferred();
      mutations.push(waiting);
      return waiting.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  push({}, { resetRevisions: true, epoch: 'reset-epoch', state: revisions('reset-epoch', 0) });
  load.resolve({ settings: { old: true }, [STORAGE_REVISIONS_KEY]: revisions('old-epoch', 5, { settings: 5 }) });
  await new Promise((resolve) => storage.whenReady(resolve));

  const saving = storage.mutate('settings', { set: { current: true } });
  push({ settings: { old: true, current: true } }, {
    epoch: 'reset-epoch',
    state: revisions('reset-epoch', 1, { settings: 1 }),
    revisions: { settings: 1 },
  });
  mutations[0].resolve({
    value: { old: true, current: true },
    revision: 1,
    epoch: 'reset-epoch',
    revisions: revisions('reset-epoch', 1, { settings: 1 }),
  });
  assert.deepEqual(await saving, { old: true, current: true });
  assert.deepEqual(storage.get('settings'), { old: true, current: true });
});

test('a current-epoch push outranks a delayed snapshot from before the revision reset', async () => {
  const load = deferred();
  let push;
  const bridge = {
    request(type) {
      assert.equal(type, 'storage:load');
      return load.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  push({}, { resetRevisions: true, epoch: 'new-epoch', state: revisions('new-epoch', 0) });
  push({ settings: { fresh: true } }, {
    epoch: 'new-epoch',
    state: revisions('new-epoch', 1, { settings: 1 }),
    revisions: { settings: 1 },
  });
  load.resolve({ settings: { stale: true }, [STORAGE_REVISIONS_KEY]: revisions('old-epoch', 5, { settings: 5 }) });
  await new Promise((resolve) => storage.whenReady(resolve));

  assert.deepEqual(storage.get('settings'), { fresh: true });
  assert.deepEqual(storage.getAtLoad('settings'), { fresh: true });
});

test('a delayed startup snapshot rejects an older versioned push', async () => {
  const load = deferred();
  let push;
  const bridge = {
    request(type) {
      assert.equal(type, 'storage:load');
      return load.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  push({ settings: { stale: true } }, {
    epoch: 'same-epoch',
    state: revisions('same-epoch', 4, { settings: 4 }),
    revisions: { settings: 4 },
  });
  load.resolve({ settings: { newer: true }, [STORAGE_REVISIONS_KEY]: revisions('same-epoch', 5, { settings: 5 }) });
  await new Promise((resolve) => storage.whenReady(resolve));

  assert.deepEqual(storage.get('settings'), { newer: true });
  assert.deepEqual(storage.getAtLoad('settings'), { newer: true });
});

test('a delayed load cannot regress the isolated revision barrier', async () => {
  const load = deferred();
  const readStarted = deferred();
  let captured;
  const win = page();
  const chrome = fakeChrome({
    settings: { old: true },
    [STORAGE_REVISIONS_KEY]: revisions('stable-generation', 5, { settings: 5 }),
  }, {
    read: (data) => {
      captured = structuredClone(data);
      readStarted.resolve();
      return load.promise;
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await readStarted.promise;

  await chrome.storage.local.set({
    settings: { old: true, current: true },
    [STORAGE_REVISIONS_KEY]: revisions('stable-generation', 6, { settings: 6 }),
  });
  await settle();
  load.resolve(captured);
  await new Promise((resolve) => storage.whenReady(resolve));
  assert.deepEqual(storage.get('settings'), { old: true, current: true });

  await chrome.storage.local.set({ settings: { direct: true } });
  await settle();
  assert.deepEqual(storage.get('settings'), { direct: true });
});

test('a malformed revision change before load completes preserves its newer settings value', async () => {
  const load = deferred();
  const readStarted = deferred();
  let captured;
  const firstRecord = { __epoch: 'broken', __order: 1, settings: 'invalid' };
  const secondRecord = { __epoch: 'broken-again', __order: 2, settings: 'still-invalid' };
  const win = page();
  const chrome = fakeChrome({ settings: { old: true }, [STORAGE_REVISIONS_KEY]: firstRecord }, {
    read: (data) => {
      captured = structuredClone(data);
      readStarted.resolve();
      return load.promise;
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await readStarted.promise;

  await chrome.storage.local.set({
    settings: { current: true },
    [STORAGE_REVISIONS_KEY]: secondRecord,
  });
  await settle();
  load.resolve(captured);
  await new Promise((resolve) => storage.whenReady(resolve));

  assert.deepEqual(storage.get('settings'), { current: true });
  assert.deepEqual(storage.getAtLoad('settings'), { current: true });
});

test('a barrier-proven older direct push does not hide a newer worker response', async () => {
  const mutation = deferred();
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') {
        return Promise.resolve({
          settings: { old: true },
          [STORAGE_REVISIONS_KEY]: revisions('stable-generation', 5, { settings: 5 }),
        });
      }
      return mutation.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  const saving = storage.mutate('settings', { set: { current: true } });
  push({ settings: { old: true, direct: true } }, {
    epoch: 'stable-generation',
    state: revisions('stable-generation', 5, { settings: 5 }),
    barriers: { settings: 5 },
  });
  mutation.resolve({
    value: { old: true, direct: true, current: true },
    revision: 6,
    epoch: 'stable-generation',
    revisions: revisions('stable-generation', 6, { settings: 6 }),
  });
  assert.deepEqual(await saving, { old: true, direct: true, current: true });
  assert.deepEqual(storage.get('settings'), { old: true, direct: true, current: true });
});

test('a worker response that incorporates a barrierless direct write remains authoritative', async () => {
  const mutation = deferred();
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') return Promise.resolve({ settings: { old: true } });
      return mutation.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  const saving = storage.mutate('settings', { set: { current: true } });
  push({ settings: { old: true, direct: true } }, {});
  mutation.resolve({
    value: { old: true, direct: true, current: true },
    revision: 1,
    epoch: 'first-epoch',
    revisions: revisions('first-epoch', 1, { settings: 1 }),
  });

  assert.deepEqual(await saving, { old: true, direct: true, current: true });
  assert.deepEqual(storage.get('settings'), { old: true, direct: true, current: true });
});

test('an epoch-tagged replacement response outranks an earlier barrierless push', async () => {
  const mutation = deferred();
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') return Promise.resolve({ settings: { old: true } });
      return mutation.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  const saving = storage.mutate('settings', { replace: { current: true } });
  push({ settings: { direct: true } }, {});
  mutation.resolve({
    value: { current: true },
    revision: 1,
    epoch: 'first-epoch',
    revisions: revisions('first-epoch', 1, { settings: 1 }),
  });

  assert.deepEqual(await saving, { current: true });
  assert.deepEqual(storage.get('settings'), { current: true });
});

test('a delayed direct push cannot overwrite a newer accepted worker response', async () => {
  const mutation = deferred();
  let push;
  const bridge = {
    request(type) {
      if (type === 'storage:load') {
        return Promise.resolve({
          settings: { old: true },
          [STORAGE_REVISIONS_KEY]: revisions('stable-generation', 5, { settings: 5 }),
        });
      }
      return mutation.promise;
    },
    on(type, listener) {
      assert.equal(type, 'storage');
      push = listener;
    },
  };
  const storage = createBridgeStorage(bridge);
  await new Promise((resolve) => storage.whenReady(resolve));

  const saving = storage.mutate('settings', { set: { current: true } });
  mutation.resolve({
    value: { old: true, direct: true, current: true },
    revision: 6,
    epoch: 'stable-generation',
    revisions: revisions('stable-generation', 6, { settings: 6 }),
  });
  await saving;
  push({ settings: { old: true, direct: true } }, {
    epoch: 'stable-generation',
    state: revisions('stable-generation', 5, { settings: 5 }),
    barriers: { settings: 5 },
  });

  assert.deepEqual(storage.get('settings'), { old: true, direct: true, current: true });
});

test('the isolated bridge forwards a revision-record reset even when no setting changes with it', async () => {
  const win = page();
  const chrome = fakeChrome({ settings: { old: true }, [STORAGE_REVISIONS_KEY]: { settings: 5 } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  await chrome.storage.local.remove(STORAGE_REVISIONS_KEY);
  await settle();
  assert.deepEqual(await storage.mutate('settings', { set: { current: true } }), { old: true, current: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY].settings, 1);

  await chrome.storage.local.set({ [STORAGE_REVISIONS_KEY]: {} });
  await settle();
  assert.deepEqual(await storage.mutate('settings', { set: { restarted: true } }), { old: true, current: true, restarted: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY].settings, 1, 'a valid but lower revision map also starts a new epoch');
});

test('restoring a retired storage generation reactivates it through a verified reset', async () => {
  const win = page();
  const original = revisions('restored-generation', 1, { settings: 1 });
  const chrome = fakeChrome({ settings: { old: true }, [STORAGE_REVISIONS_KEY]: original });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  await chrome.storage.local.remove(STORAGE_REVISIONS_KEY);
  await settle();
  await chrome.storage.local.set({
    settings: { restored: true },
    [STORAGE_REVISIONS_KEY]: original,
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { restored: true });
  assert.deepEqual(await storage.mutate('settings', { set: { current: true } }), { restored: true, current: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY][STORAGE_REVISION_EPOCH_KEY], 'restored-generation');
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY].settings, 2);
});

test('a restored generation waits for its new mutation event instead of its retired high-water mark', async () => {
  const win = page();
  const original = revisions('restored-generation', 5, { settings: 5 });
  const restored = revisions('restored-generation', 1, { settings: 1 });
  const committed = revisions('restored-generation', 2, { settings: 2 });
  const chrome = fakeChrome({ settings: { old: true }, [STORAGE_REVISIONS_KEY]: original });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  await chrome.storage.local.remove(STORAGE_REVISIONS_KEY);
  await settle();
  await chrome.storage.local.set({ settings: { restored: true }, [STORAGE_REVISIONS_KEY]: restored });
  await settle();

  const send = chrome.runtime.sendMessage;
  chrome.runtime.sendMessage = async (message) => {
    if (message.type !== 'storage:mutate') return send(message);
    return {
      ok: true,
      result: {
        value: { restored: true, current: true },
        revision: 2,
        epoch: 'restored-generation',
        revisions: committed,
      },
    };
  };
  let settled = false;
  const saving = storage.mutate('settings', { set: { current: true } }).then((value) => {
    settled = true;
    return value;
  });
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(settled, false, 'the retired generation order cannot acknowledge the new write');

  chrome.data.settings = { restored: true, current: true };
  chrome.data[STORAGE_REVISIONS_KEY] = committed;
  chrome.emitStorageChange({
    settings: { oldValue: { restored: true }, newValue: { restored: true, current: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: restored, newValue: committed },
  });
  assert.deepEqual(await saving, { restored: true, current: true });
});

test('a lower revision with the same epoch resets its floor before the next worker commit', async () => {
  const win = page();
  const chrome = fakeChrome({
    settings: { old: true },
    [STORAGE_REVISIONS_KEY]: revisions('same-epoch', 5, { settings: 5 }),
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  await chrome.storage.local.set({
    [STORAGE_REVISIONS_KEY]: revisions('same-epoch', 2, { settings: 2 }),
  });
  await settle();
  await chrome.storage.local.set({ settings: { direct: true } });
  await settle();
  assert.deepEqual(storage.get('settings'), { direct: true }, 'direct writes remain visible in the reset generation');
  assert.deepEqual(await storage.mutate('settings', { set: { current: true } }), { direct: true, current: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY].settings, 1);
  assert.notEqual(chrome.data[STORAGE_REVISIONS_KEY][STORAGE_REVISION_EPOCH_KEY], 'same-epoch');
});

test('a delayed old generation cannot replace the generation loaded by a fresh tab', async () => {
  const win = page();
  const current = revisions('current-generation', 8, { settings: 8 });
  const chrome = fakeChrome({ settings: { current: true }, [STORAGE_REVISIONS_KEY]: current });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  chrome.emitStorageChange({
    settings: { oldValue: { older: true }, newValue: { stale: true } },
    [STORAGE_REVISIONS_KEY]: {
      oldValue: revisions('original-generation', 2, { settings: 2 }),
      newValue: revisions('delayed-generation', 3, { settings: 3 }),
    },
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { current: true });
  assert.deepEqual(await storage.mutate('settings', { set: { saved: true } }), { current: true, saved: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY][STORAGE_REVISION_EPOCH_KEY], 'current-generation');
});

test('reordered generation callbacks keep the generation that is current in storage', async () => {
  const win = page();
  const first = revisions('first-generation', 1, { settings: 1 });
  const second = revisions('second-generation', 1, { settings: 1 });
  const current = revisions('current-generation', 1, { settings: 1 });
  const chrome = fakeChrome({ settings: { first: true }, [STORAGE_REVISIONS_KEY]: first });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  chrome.data.settings = { current: true };
  chrome.data[STORAGE_REVISIONS_KEY] = current;
  chrome.emitStorageChange({
    settings: { oldValue: { second: true }, newValue: { current: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: second, newValue: current },
  });
  chrome.emitStorageChange({
    settings: { oldValue: { first: true }, newValue: { second: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: first, newValue: second },
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { current: true });
  assert.deepEqual(await storage.mutate('settings', { set: { saved: true } }), { current: true, saved: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY][STORAGE_REVISION_EPOCH_KEY], 'current-generation');
});

test('a delayed atomic callback cannot overwrite a newer direct value', async () => {
  const win = page();
  const first = revisions('first-generation', 1, { settings: 1 });
  const current = revisions('current-generation', 1, { settings: 1 });
  const chrome = fakeChrome({ settings: { first: true }, [STORAGE_REVISIONS_KEY]: first });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  chrome.data.settings = { current: true };
  chrome.data[STORAGE_REVISIONS_KEY] = current;
  chrome.emitStorageChange({ settings: { oldValue: { stale: true }, newValue: { current: true } } });
  chrome.emitStorageChange({
    settings: { oldValue: { first: true }, newValue: { stale: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: first, newValue: current },
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { current: true });
});

test('a newer direct value wins when its callback precedes an older same-generation commit', async () => {
  const win = page();
  const before = revisions('stable-generation', 5, { settings: 5 });
  const committed = revisions('stable-generation', 6, { settings: 6 });
  const chrome = fakeChrome({ settings: { before: true }, [STORAGE_REVISIONS_KEY]: before });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  chrome.data.settings = { direct: true };
  chrome.data[STORAGE_REVISIONS_KEY] = committed;
  chrome.emitStorageChange({ settings: { oldValue: { worker: true }, newValue: { direct: true } } });
  chrome.emitStorageChange({
    settings: { oldValue: { before: true }, newValue: { worker: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: before, newValue: committed },
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { direct: true });
});

test('a transient storage read failure retries the same callback without waiting for another event', async () => {
  const win = page();
  const record = revisions('stable-generation', 5, { settings: 5 });
  const chrome = fakeChrome({ settings: { current: true }, [STORAGE_REVISIONS_KEY]: record });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  const read = chrome.storage.local.get;
  let attempts = 0;
  chrome.storage.local.get = async (...args) => {
    attempts++;
    if (attempts === 1) throw new Error('storage briefly unavailable');
    return read(...args);
  };
  chrome.data.settings = { fresh: true };
  chrome.emitStorageChange({ settings: { oldValue: { current: true }, newValue: { fresh: true } } });
  await new Promise((resolve) => setTimeout(resolve, 75));

  assert.equal(attempts, 2);
  assert.deepEqual(storage.get('settings'), { fresh: true });
  assert.equal(storage.status().state, 'ready');
});

test("a change to the worker's own records, which the page can't see, isn't read or passed on", async () => {
  const win = page();
  const record = revisions('stable-generation', 5, { settings: 5 });
  const chrome = fakeChrome({ settings: { current: true }, [STORAGE_REVISIONS_KEY]: record });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));
  const before = chrome.reads.length;
  chrome.emitStorageChange({ 'hushfacebookWeb.keptTabs': { newValue: { 5: { document: 'a', at: 1 } } } });
  await settle();
  assert.equal(chrome.reads.length, before);

  chrome.data.settings = { fresh: true };
  chrome.emitStorageChange({ settings: { oldValue: { current: true }, newValue: { fresh: true } } });
  await settle();
  assert.ok(chrome.reads.length > before, "a change to the page's own keys is still read");
  assert.deepEqual(storage.get('settings'), { fresh: true });

  // One change can carry both, and the page's part still arrives.
  chrome.data.settings = { both: true };
  chrome.emitStorageChange({
    'hushfacebookWeb.keptTabs': { newValue: { 6: { document: 'b', at: 2 } } },
    settings: { oldValue: { fresh: true }, newValue: { both: true } },
  });
  await settle();
  assert.deepEqual(storage.get('settings'), { both: true });
});

test("the release check's record, which only the worker writes, still reaches the page when it changes", async () => {
  const win = page();
  const record = revisions('stable-generation', 5, { settings: 5 });
  const first = { current: '0.0.2', latest: '0.0.3', url: null, newer: true, checkedAt: 5, triedAt: 6, state: 'offline', failures: 1, nextAt: 7, checking: null };
  const chrome = fakeChrome({ settings: { current: true }, [STORAGE_REVISIONS_KEY]: record, extensionUpdate: first });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));
  assert.equal(storage.get('extensionUpdate')?.latest, '0.0.3');
  const next = { ...first, latest: '0.0.4', checkedAt: 8 };
  chrome.data.extensionUpdate = next;
  chrome.emitStorageChange({ extensionUpdate: { oldValue: first, newValue: next } });
  await settle();
  assert.equal(storage.get('extensionUpdate')?.latest, '0.0.4');
});

test('an unverifiable storage callback reports an error without replacing confirmed data', async () => {
  const win = page();
  const record = revisions('stable-generation', 5, { settings: 5 });
  const chrome = fakeChrome({ settings: { current: true }, [STORAGE_REVISIONS_KEY]: record });
  await startIsolated(win, chrome);
  const errors = [];
  const states = [];
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }), {
    log: { error: (...args) => errors.push(args) },
  });
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.onStatus(({ state }) => states.push(state));

  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  chrome.emitStorageChange({ settings: { oldValue: { older: true }, newValue: { stale: true } } });
  await untilState(storage, 'error');

  assert.deepEqual(storage.get('settings'), { current: true });
  assert.equal(storage.status().state, 'error');
  assert.match(storage.status().error.message, /storage unavailable/);
  assert.equal(errors.length, 1);
  assert.deepEqual(states, ['ready', 'error']);

  chrome.storage.local.get = read;
  assert.equal(await storage.retry(), true);

  assert.deepEqual(storage.get('settings'), { current: true });
  assert.equal(storage.status().state, 'ready');
});

test('retry adopts the current storage generation after its transition callback could not be read', async () => {
  const win = page();
  const before = revisions('before-generation', 3, { settings: 3 });
  const current = revisions('current-generation', 1, { settings: 1 });
  const chrome = fakeChrome({ settings: { before: true }, [STORAGE_REVISIONS_KEY]: before });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }), {
    log: { error() {} },
  });
  await new Promise((resolve) => storage.whenReady(resolve));

  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  chrome.data.settings = { fresh: true };
  chrome.data[STORAGE_REVISIONS_KEY] = current;
  chrome.emitStorageChange({
    settings: { oldValue: { before: true }, newValue: { fresh: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: before, newValue: current },
  });
  await untilState(storage, 'error');
  assert.equal(storage.status().state, 'error');
  assert.deepEqual(storage.get('settings'), { before: true });

  chrome.storage.local.get = read;
  assert.equal(await storage.retry(), true);
  assert.deepEqual(storage.get('settings'), { fresh: true });
  assert.deepEqual(await storage.mutate('settings', { set: { saved: true } }), { fresh: true, saved: true });
  assert.deepEqual(storage.get('settings'), { fresh: true, saved: true });
  assert.equal(storage.status().state, 'ready');
});

test('retry classifies a missed same-token rollback as a new generation', async () => {
  const win = page();
  const before = revisions('same-generation', 5, { settings: 5 });
  const rolledBack = revisions('same-generation', 2, { settings: 2 });
  const chrome = fakeChrome({ settings: { before: true }, [STORAGE_REVISIONS_KEY]: before });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }), {
    log: { error() {} },
  });
  await new Promise((resolve) => storage.whenReady(resolve));

  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  chrome.data.settings = { rolledBack: true };
  chrome.data[STORAGE_REVISIONS_KEY] = rolledBack;
  chrome.emitStorageChange({
    settings: { oldValue: { before: true }, newValue: { rolledBack: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: before, newValue: rolledBack },
  });
  await untilState(storage, 'error');
  assert.equal(storage.status().state, 'error');

  chrome.storage.local.get = read;
  assert.equal(await storage.retry(), true);
  assert.deepEqual(storage.get('settings'), { rolledBack: true });
  assert.deepEqual(await storage.mutate('settings', { set: { saved: true } }), { rolledBack: true, saved: true });
  const request = chrome.sent.findLast((message) => message.type === 'storage:mutate');
  assert.notEqual(request.generation, 'same-generation');
  assert.equal(request.baseRevisions[STORAGE_REVISION_ORDER_KEY], 2);
  assert.notEqual(chrome.data[STORAGE_REVISIONS_KEY][STORAGE_REVISION_EPOCH_KEY], 'same-generation');
});

test('a same-generation push during retry outranks its delayed snapshot', async () => {
  const win = page();
  const before = revisions('stable-generation', 5, { settings: 5 });
  const current = revisions('stable-generation', 6, { settings: 6 });
  const chrome = fakeChrome({ settings: { before: true }, [STORAGE_REVISIONS_KEY]: before });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }), {
    log: { error() {} },
  });
  await new Promise((resolve) => storage.whenReady(resolve));

  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  chrome.emitStorageChange({ settings: { oldValue: { older: true }, newValue: { missed: true } } });
  await untilState(storage, 'error');
  assert.equal(storage.status().state, 'error');

  const delayed = deferred();
  let reads = 0;
  chrome.storage.local.get = async (...args) => {
    reads++;
    if (reads === 1) return delayed.promise;
    return read(...args);
  };
  const retrying = storage.retry();
  await settle();
  chrome.data.settings = { newer: true };
  chrome.data[STORAGE_REVISIONS_KEY] = current;
  chrome.emitStorageChange({
    settings: { oldValue: { before: true }, newValue: { newer: true } },
    [STORAGE_REVISIONS_KEY]: { oldValue: before, newValue: current },
  });
  await settle();
  assert.deepEqual(storage.get('settings'), { newer: true });

  delayed.resolve({ settings: { stale: true }, [STORAGE_REVISIONS_KEY]: before });
  assert.equal(await retrying, true);
  assert.deepEqual(storage.get('settings'), { newer: true });
  assert.deepEqual(await storage.mutate('settings', { set: { saved: true } }), { newer: true, saved: true });
  assert.deepEqual(storage.get('settings'), { newer: true, saved: true });
});

test('a reconciliation failure during retry keeps its error and rejects the older snapshot', async () => {
  const win = page();
  const record = revisions('stable-generation', 5, { settings: 5 });
  const chrome = fakeChrome({ settings: { before: true }, [STORAGE_REVISIONS_KEY]: record });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }), {
    log: { error() {} },
  });
  await new Promise((resolve) => storage.whenReady(resolve));

  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => { throw new Error('first callback unavailable'); };
  chrome.emitStorageChange({ settings: { oldValue: { before: true }, newValue: { missed: true } } });
  await untilState(storage, 'error');
  assert.equal(storage.status().state, 'error');

  const delayed = deferred();
  let reads = 0;
  chrome.storage.local.get = async () => {
    reads++;
    if (reads === 1) return delayed.promise;
    throw new Error('second callback unavailable');
  };
  const retrying = storage.retry();
  await settle();
  chrome.data.settings = { newer: true };
  chrome.emitStorageChange({ settings: { oldValue: { missed: true }, newValue: { newer: true } } });
  await untilState(storage, 'error');
  assert.equal(storage.status().state, 'error');

  delayed.resolve({ settings: { stale: true }, [STORAGE_REVISIONS_KEY]: record });
  assert.equal(await retrying, false);
  assert.deepEqual(storage.get('settings'), { before: true });
  assert.equal(storage.status().state, 'error');

  chrome.storage.local.get = read;
  assert.equal(await storage.retry(), true);
  assert.deepEqual(storage.get('settings'), { newer: true });
  assert.equal(storage.status().state, 'ready');
});

test('a verified full snapshot recovers a dropped direct value at the same key revision', async () => {
  const win = page();
  const initial = revisions('stable-generation', 1, { settings: 1, 'settings.migrated': 0 });
  const chrome = fakeChrome({
    settings: { old: true },
    'settings.migrated': [],
    [STORAGE_REVISIONS_KEY]: initial,
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  const read = chrome.storage.local.get;
  chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  await chrome.storage.local.set({ settings: { fresh: true } });
  await untilState(storage, 'error');
  chrome.storage.local.get = read;
  assert.deepEqual(storage.get('settings'), { old: true }, 'the unverified direct callback stays hidden');

  await chrome.storage.local.set({
    'settings.migrated': ['one'],
    [STORAGE_REVISIONS_KEY]: revisions('stable-generation', 2, { settings: 1, 'settings.migrated': 2 }),
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { fresh: true });
  assert.deepEqual(storage.get('settings.migrated'), ['one']);
});

test('a validated skipped generation reconciles values changed by the missing callback', async () => {
  const win = page();
  const first = revisions('first-generation', 1, { settings: 1, 'settings.migrated': 0 });
  const skipped = revisions('skipped-generation', 1, { settings: 1, 'settings.migrated': 0 });
  const current = revisions('current-generation', 1, { settings: 1, 'settings.migrated': 1 });
  const chrome = fakeChrome({
    settings: { old: true },
    'settings.migrated': [],
    [STORAGE_REVISIONS_KEY]: first,
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  chrome.data.settings = { fresh: true };
  chrome.data['settings.migrated'] = ['one'];
  chrome.data[STORAGE_REVISIONS_KEY] = current;
  chrome.emitStorageChange({
    'settings.migrated': { oldValue: [], newValue: ['one'] },
    [STORAGE_REVISIONS_KEY]: { oldValue: skipped, newValue: current },
  });
  await settle();

  assert.deepEqual(storage.get('settings'), { fresh: true });
  assert.deepEqual(storage.get('settings.migrated'), ['one']);
});

test('a malformed startup revision record is discarded as one unit', async () => {
  const win = page();
  const chrome = fakeChrome({
    settings: { old: true },
    [STORAGE_REVISIONS_KEY]: {
      [STORAGE_REVISION_EPOCH_KEY]: 'malformed-epoch',
      [STORAGE_REVISION_ORDER_KEY]: 5,
      settings: 5,
      broken: 'not a revision',
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  await chrome.storage.local.set({ [STORAGE_REVISIONS_KEY]: { settings: 2 } });
  await settle();
  assert.deepEqual(await storage.mutate('settings', { set: { current: true } }), { old: true, current: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY].settings, 1);
});

test('the toolbar button reaches the page as open-settings', async () => {
  const win = page();
  const chrome = fakeChrome();
  await startIsolated(win, chrome);
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  let opened = 0;
  bridge.on('open-settings', () => opened++);
  chrome.openSettings();
  assert.equal(opened, 1);
});

test('a page asks as it starts whether the toolbar button is waiting on it, and opens the panel only if so', async () => {
  for (const [pendingOpen, drops] of [[true, 0], [false, 0], [true, 1]]) {
    const win = page();
    const chrome = fakeChrome({}, { pendingOpen });
    // A worker on its way out drops the first ask.
    const send = chrome.runtime.sendMessage;
    let dropped = 0;
    chrome.runtime.sendMessage = async (message) => {
      if (message.type === 'settings:pending' && dropped < drops) {
        dropped++;
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      return send(message);
    };
    await startIsolated(win, chrome);
    const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
    let opened = 0;
    bridge.on('open-settings', () => opened++);
    await settle();
    const label = `waiting ${pendingOpen}, dropped ${drops}`;
    assert.equal(chrome.asked.length, 1, label);
    assert.deepEqual(Object.keys(chrome.asked[0]), ['type'], label);
    assert.equal(opened, pendingOpen ? 1 : 0, label);
  }
});

test("downloads go to the background in GM_download's shape and count as saved only once the browser has the whole file", async () => {
  const win = page();
  const video = (file) => `https://video.xx.fbcdn.net/v/${file}.mp4`;
  let workerGone = true;
  const chrome = fakeChrome({}, {
    download: (message) => {
      if (message.type === 'download:cancel') return { ok: true, result: { cancelled: true } };
      const file = message.url.match(/(\w+)\.mp4$/)[1];
      if (file === 'six' && workerGone) {
        workerGone = false;
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      if (file === 'five') return { ok: false, error: 'that download belongs to another page' };
      return { ok: true, result: { id: 7, state: file === 'three' ? 'complete' : 'in_progress' } };
    },
  });
  await startIsolated(win, chrome);
  const keys = Array.from({ length: 6 }, (_, n) => `0f8e2a52-6a51-4c39-9d3b-00000000000${n + 1}`);
  let made = 0;
  const download = bridgeDownload(connectBridge({ doc: win.document, win, secret: randomUUID() }), { makeKey: () => keys[made++] });
  const ends = {};
  const finals = {};
  const start = (file) => download({
    url: video(file), name: 'Pat video.mp4',
    onload: () => { ends[file] = 'saved'; },
    onerror: (error) => { ends[file] = error.error; finals[file] = error.final === true; },
    ontimeout: () => { ends[file] = 'timeout'; },
  });
  start('one');
  start('two');
  await settle();
  assert.deepEqual(ends, {}, 'taken by the browser is not saved yet');
  chrome.tellPage({ type: 'download-state', key: keys[0], state: 'complete' });
  chrome.tellPage({ type: 'download-state', key: 'not a key', state: 'complete' });
  await settle();
  assert.deepEqual(ends, { one: 'saved' });
  chrome.tellPage({ type: 'download-state', key: keys[1], state: 'interrupted', error: `NETWORK_FAILED ${'x'.repeat(300)}` });
  chrome.tellPage({ type: 'download-state', key: keys[0], state: 'interrupted', error: 'late' });
  await settle();
  assert.equal(ends.one, 'saved', 'a download ends once');
  assert.match(ends.two, /^NETWORK_FAILED x+$/);
  assert.equal(ends.two.length, 200, 'the isolated half cuts a long error');
  assert.equal(finals.two, true, 'a download the browser took and then stopped is final');

  start('three');
  await settle();
  assert.equal(ends.three, 'saved', 'a download already finished when the browser answered');

  const four = start('four');
  await settle();
  four.abort();
  chrome.tellPage({ type: 'download-state', key: keys[3], state: 'interrupted', error: 'USER_CANCELED' });
  await settle();
  assert.equal(Object.hasOwn(ends, 'four'), false, 'an abort reports nothing');

  start('five');
  await settle();
  start('six');
  await settle();
  assert.equal(ends.five, 'that download belongs to another page');
  assert.equal(finals.five, false, 'a download the browser never took can be tried another way');
  assert.equal(Object.hasOwn(ends, 'six'), false, 'the isolated half asked once more after the worker went away');
  assert.deepEqual(chrome.sent.map(({ type, url, key }) => [type, url && url.match(/(\w+)\.mp4$/)[1], keys.indexOf(key)]), [
    ['download', 'one', 0],
    ['download', 'two', 1],
    ['download', 'three', 2],
    ['download', 'four', 3],
    ['download:cancel', undefined, 3],
    ['download', 'five', 4],
    ['download:cancel', undefined, 4],
    ['download', 'six', 5],
    ['download', 'six', 5],
  ]);
  // Its end comes, as the worker would send it, so nothing is left for the reload check to watch.
  chrome.tellPage({ type: 'download-state', key: keys[5], state: 'complete' });
  await settle();
  assert.equal(ends.six, 'saved');
});

test('a download the browser took hears that the extension was reloaded instead of waiting out its deadline', async (t) => {
  const win = page();
  const keys = Array.from({ length: 3 }, (_, n) => `0f8e2a52-6a51-4c39-9d3b-00000000010${n + 1}`);
  let chrome = null;
  chrome = fakeChrome({}, {
    download: (message) => {
      // The third one's end comes in before the worker's answer about starting it.
      if (message.key === keys[2]) chrome.tellPage({ type: 'download-state', key: keys[2], state: 'complete' });
      return { ok: true, result: { id: 7, state: 'in_progress' } };
    },
  });
  await startIsolated(win, chrome);
  t.mock.timers.enable({ apis: ['setInterval'] });
  let made = 0;
  const download = bridgeDownload(connectBridge({ doc: win.document, win, secret: randomUUID() }), { makeKey: () => keys[made++] });
  const ends = {};
  for (const file of ['one', 'two', 'three']) {
    download({
      url: `https://video.xx.fbcdn.net/v/${file}.mp4`, name: 'Pat video.mp4',
      onload: () => { ends[file] = 'saved'; },
      onerror: (error) => { ends[file] = error; },
    });
  }
  await settle();
  chrome.tellPage({ type: 'download-state', key: keys[0], state: 'complete' });
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(ends, { one: 'saved', three: 'saved' }, 'nothing changes while the extension is there');

  delete chrome.runtime.id;
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(ends.two, { error: 'the extension was updated while it saved', code: EXTENSION_RELOADED, final: true });
  assert.equal(ends.three, 'saved', 'one that ended before its answer is not reported again');
});

test('a download the page cancels is not watched for a reload, and an empty answer leaves one waiting', async (t) => {
  const win = page();
  const keys = Array.from({ length: 2 }, (_, n) => `0f8e2a52-6a51-4c39-9d3b-00000000020${n + 1}`);
  const chrome = fakeChrome({}, {
    // The first gets the browser's usual answer, the second one with nothing in it.
    download: (message) => (message.type === 'download' && message.key === keys[0]
      ? { ok: true, result: { id: 7, state: 'in_progress' } }
      : { ok: true }),
  });
  await startIsolated(win, chrome);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  const pushed = [];
  bridge.on('download', (data) => pushed.push(data.state));
  let made = 0;
  const download = bridgeDownload(bridge, { makeKey: () => keys[made++] });
  const ends = {};
  const start = (file) => download({
    url: `https://video.xx.fbcdn.net/v/${file}.mp4`, name: 'Pat video.mp4',
    onload: () => { ends[file] = 'saved'; },
    onerror: (error) => { ends[file] = error; },
  });
  const one = start('one');
  await settle();
  one.abort();
  await settle();
  assert.equal(chrome.sent.filter((message) => message.type === 'download:cancel').length, 1);
  delete chrome.runtime.id;
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(pushed, [], 'nothing was left to watch');

  chrome.runtime.id = 'hushfacebook-web-test';
  start('two');
  await settle();
  assert.deepEqual(ends, {}, 'an empty answer says nothing about how it ended');
  delete chrome.runtime.id;
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(pushed, ['gone']);
  assert.deepEqual(ends.two, { error: 'the extension was updated while it saved', code: EXTENSION_RELOADED, final: true });
});

test("a stopped download says why in plain words and keeps the browser's name for it", async () => {
  const stopped = (error) => new Promise((resolve) => {
    const bridge = {
      on: () => () => {},
      request: (type) => (type === 'download' ? Promise.resolve({ id: 7, state: 'interrupted', error }) : Promise.resolve({})),
    };
    bridgeDownload(bridge, { makeKey: () => '0f8e2a52-6a51-4c39-9d3b-000000000009' })({
      url: 'https://video.xx.fbcdn.net/v/one.mp4', name: 'Pat video.mp4', onerror: resolve,
    });
  });
  assert.deepEqual(await stopped('SERVER_CONTENT_LENGTH_MISMATCH'), { error: "Facebook's server stopped sending it (SERVER_CONTENT_LENGTH_MISMATCH)", final: true });
  assert.equal((await stopped('NETWORK_DISCONNECTED')).error, 'the connection dropped (NETWORK_DISCONNECTED)');
  assert.equal((await stopped('FILE_NO_SPACE')).error, 'the disk is full (FILE_NO_SPACE)');
  assert.equal((await stopped('FILE_ACCESS_DENIED')).error, "the browser couldn't write the file (FILE_ACCESS_DENIED)");
  assert.equal((await stopped('CRASH')).error, 'the browser stopped it (CRASH)');
  assert.match((await stopped('USER_CANCELED')).error, /USER_CANCELED/, 'a cancel still reads as one');
  assert.equal((await stopped(undefined)).error, 'the download stopped');
  assert.equal((await stopped('the download stopped')).error, 'the download stopped');
});

test('a download that failed because the extension was reloaded keeps that as its code', async () => {
  const failed = (rejection, reloaded) => new Promise((resolve) => {
    const bridge = { on: () => () => {}, request: (type) => (type === 'download' ? Promise.reject(rejection) : Promise.resolve({})) };
    bridgeDownload(bridge, { makeKey: () => '0f8e2a52-6a51-4c39-9d3b-000000000009', reloaded })({
      url: 'https://video.xx.fbcdn.net/v/one.mp4', name: 'Pat video.mp4', onerror: resolve, ontimeout: () => resolve('timeout'),
    });
  });
  const gone = Object.assign(new Error('Extension context invalidated.'), { code: EXTENSION_RELOADED });
  assert.deepEqual(await failed(gone), { error: 'Extension context invalidated.', code: EXTENSION_RELOADED });
  assert.equal(await failed(new Error('the extension did not answer')), 'timeout');
  // Once the tab knows, a download that was on its way when the extension went away is the reload too.
  assert.deepEqual(await failed(new Error('the extension did not answer'), () => true), { error: 'the extension did not answer', code: EXTENSION_RELOADED });
  assert.deepEqual(await failed(new Error('that download belongs to another page')), { error: 'that download belongs to another page' });
});

test('the isolated half refuses download requests without a key or with anything extra', async () => {
  const win = page();
  const chrome = fakeChrome({}, { download: () => ({ ok: true, result: { id: 7, state: 'in_progress' } }) });
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  const key = '0f8e2a52-6a51-4c39-9d3b-0e9c3b0d6a11';
  const url = 'https://scontent.xx.fbcdn.net/v/a.jpg';
  for (const [type, payload] of [
    ['download', { url, name: 'a.jpg' }],
    ['download', { url, name: 'a.jpg', key: 'short' }],
    ['download', { url, name: 'a.jpg', key: `${key}/..` }],
    ['download', { url, name: 'a.jpg', key, saveAs: true }],
    ['download:cancel', {}],
    ['download:cancel', { key, id: 7 }],
  ]) await refused(forged.send(type, payload), /not allowed/, JSON.stringify(payload));
  assert.deepEqual(chrome.sent, []);
  assert.deepEqual((await forged.send('download', { url, name: 'a.jpg', key })).result, { id: 7, state: 'in_progress' });
  // Its end comes, as the worker would send it, so nothing is left for the reload check to watch.
  chrome.tellPage({ type: 'download-state', key, state: 'complete' });
});

test("a save the extension fetches itself goes through to the worker and ends like a download, a failed one saying if it's final", async (t) => {
  const win = page();
  const chrome = fakeChrome({}, {
    download: (message) => (message.type === 'download:cancel'
      ? { ok: true, result: { cancelled: true } }
      : { ok: true, result: { state: 'fetching' } }),
  });
  await startIsolated(win, chrome);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const keys = Array.from({ length: 5 }, (_, n) => `0f8e2a52-6a51-4c39-9d3b-00000000030${n + 1}`);
  let made = 0;
  const fetchSave = bridgeFetchSave(connectBridge({ doc: win.document, win, secret: randomUUID() }), { makeKey: () => keys[made++] });
  const url = 'https://scontent.xx.fbcdn.net/v/a.jpg';
  const parts = ['https://video.xx.fbcdn.net/v/p.mp4', 'https://video.xx.fbcdn.net/v/s.mp4'];
  const ends = {};
  const start = (name, source) => fetchSave({
    ...source, name, byteLimit: 750e6,
    onload: () => { ends[name] = 'saved'; },
    onerror: (error) => { ends[name] = error; },
  });
  start('a.jpg', { url });
  start('b.mp4', { parts });
  start('c.jpg', { url });
  await settle();
  assert.deepEqual(chrome.sent, [
    { type: 'fetch-save', url, name: 'a.jpg', key: keys[0], byteLimit: 750e6 },
    { type: 'fetch-save', parts, name: 'b.mp4', key: keys[1], byteLimit: 750e6 },
    { type: 'fetch-save', url, name: 'c.jpg', key: keys[2], byteLimit: 750e6 },
  ]);
  assert.deepEqual(ends, {}, 'started is not saved');
  chrome.tellPage({ type: 'download-state', key: keys[0], state: 'complete' });
  chrome.tellPage({ type: 'download-state', key: keys[1], state: 'failed', error: 'it went past the transfer limit. Try a lower quality', final: true });
  chrome.tellPage({ type: 'download-state', key: keys[2], state: 'failed', error: 'the server answered 403', final: 'yes' });
  await settle();
  assert.deepEqual(ends, {
    'a.jpg': 'saved',
    'b.mp4': { error: 'it went past the transfer limit. Try a lower quality', final: true },
    'c.jpg': { error: 'the server answered 403', final: false },
  });

  // A cancel stops it in the worker, and a reload while one is fetched lets the page try its own.
  start('d.jpg', { url }).abort();
  await settle();
  assert.deepEqual(chrome.sent.at(-1), { type: 'download:cancel', key: keys[3] });
  start('e.jpg', { url });
  await settle();
  delete chrome.runtime.id;
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(ends['e.jpg'], { error: 'the extension was updated while it saved', code: EXTENSION_RELOADED, final: false });
  assert.equal(Object.hasOwn(ends, 'd.jpg'), false);
});

test('the isolated half passes on only a well-formed fetch-save, within the download allowance, and never in Firefox', async () => {
  // Refused or not, each ask counts toward the page's download allowance, so a new page takes
  // over before it runs out.
  const fresh = async () => {
    const win = page();
    const chrome = fakeChrome({}, { download: () => ({ ok: true, result: { state: 'fetching' } }) });
    await startIsolated(win, chrome);
    return { chrome, forged: forgedChannel(win) };
  };
  const pages = [];
  const key = (n = 0) => `0f8e2a52-6a51-4c39-9d3b-00000000040${n}`;
  const url = 'https://scontent.xx.fbcdn.net/v/a.jpg';
  const parts = ['https://video.xx.fbcdn.net/v/p.mp4', 'https://video.xx.fbcdn.net/v/s.mp4'];
  const photo = { url, name: 'a.jpg', key: key(), byteLimit: 750e6 };
  for (const [index, payload] of [
    { url, name: 'a.jpg', byteLimit: 750e6 },
    { ...photo, key: 'short' },
    { ...photo, url: '' },
    { ...photo, name: '' },
    { ...photo, parts },
    { ...photo, url: undefined, parts: [...parts, url] },
    { ...photo, url: undefined, parts: [] },
    { ...photo, url: undefined, parts: [7] },
    { ...photo, byteLimit: 750e6 + 1 },
    { ...photo, byteLimit: 1.5 },
    { ...photo, byteLimit: undefined },
    { ...photo, href: 'blob:chrome-extension://hfw/x' },
  ].entries()) {
    if (index % BRIDGE_MAX_DOWNLOADS_PER_WINDOW === 0) pages.push(await fresh());
    await refused(pages.at(-1).forged.send('fetch-save', JSON.parse(JSON.stringify(payload))), /not allowed/, JSON.stringify(payload));
  }
  for (const { chrome } of pages) assert.deepEqual(chrome.sent, []);

  const { chrome: passed, forged } = await fresh();
  assert.deepEqual((await forged.send('fetch-save', photo)).result, { state: 'fetching' });
  const video = { parts, name: 'b.mp4', key: key(1), byteLimit: 750e6 };
  assert.deepEqual((await forged.send('fetch-save', video)).result, { state: 'fetching' });
  assert.deepEqual(passed.sent, [{ type: 'fetch-save', ...photo }, { type: 'fetch-save', ...video }]);
  for (let n = 2; n < BRIDGE_MAX_DOWNLOADS_PER_WINDOW; n++) {
    assert.equal((await forged.send(n % 2 ? 'download' : 'fetch-save', { url, name: 'a.jpg', key: key(n), ...(n % 2 ? {} : { byteLimit: 750e6 }) })).ok, true);
  }
  await refused(forged.send('fetch-save', { ...photo, key: key(9) }), /too many extension requests/);
  for (let n = 0; n < BRIDGE_MAX_DOWNLOADS_PER_WINDOW; n++) passed.tellPage({ type: 'download-state', key: key(n), state: 'complete' });

  // Firefox has no offscreen documents, so the request never reaches its worker.
  const firefoxWin = page();
  const firefox = fakeChrome({}, { download: () => ({ ok: true, result: { state: 'fetching' } }) });
  firefox.runtime.getURL = (path) => `moz-extension://hfw/${path}`;
  await startIsolated(firefoxWin, firefox);
  await refused(forgedChannel(firefoxWin).send('fetch-save', photo), /outside the page/);
  assert.deepEqual(firefox.sent, []);
});

test('Check now reaches the worker as a bare request and brings its answer back', async () => {
  const win = page();
  const chrome = fakeChrome({}, { download: (message) => ({ ok: true, result: message.type === 'update:check' ? { asked: false, nextAt: 5 } : null }) });
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  const checks = () => chrome.sent.filter((message) => message.type === 'update:check');
  await refused(forged.send('update:check', { force: true }), /not allowed/);
  assert.deepEqual(checks(), [], 'nothing extra rides along');
  assert.deepEqual((await forged.send('update:check')).result, { asked: false, nextAt: 5 });
  assert.deepEqual(checks(), [{ type: 'update:check' }]);
});

test('Keep your place asks the worker to keep its tab with a yes or no and nothing else', async () => {
  const win = page();
  const chrome = fakeChrome({}, { download: (message) => ({ ok: true, result: message.type === 'tab:keep' ? true : null }) });
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  const asks = () => chrome.sent.filter((message) => message.type === 'tab:keep');
  for (const payload of [undefined, {}, { keep: 'yes' }, { keep: 1 }, { keep: true, tab: 2 }]) {
    await refused(forged.send('tab:keep', payload), /not allowed/, JSON.stringify(payload));
  }
  assert.deepEqual(asks(), [], 'nothing reaches the worker');
  assert.equal((await forged.send('tab:keep', { keep: true })).result, true);
  assert.equal((await forged.send('tab:keep', { keep: false })).result, true);
  assert.deepEqual(asks(), [{ type: 'tab:keep', keep: true }, { type: 'tab:keep', keep: false }]);
});

test('the toolbar count reaches the worker as a whole number and nothing else', async () => {
  const win = page();
  const chrome = fakeChrome({}, { download: (message) => ({ ok: true, result: message.type === 'badge:count' ? true : null }) });
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  const counts = () => chrome.sent.filter((message) => message.type === 'badge:count');
  for (const payload of [undefined, {}, { count: -1 }, { count: 1.5 }, { count: '3' }, { count: Number.MAX_SAFE_INTEGER + 1 }, { count: 3, tab: 2 }]) {
    await refused(forged.send('badge:count', payload), /not allowed/, JSON.stringify(payload));
  }
  assert.deepEqual(counts(), [], 'nothing reaches the worker');
  assert.equal((await forged.send('badge:count', { count: 12 })).result, true);
  assert.equal((await forged.send('badge:count', { count: 0 })).result, true);
  assert.deepEqual(counts(), [{ type: 'badge:count', count: 12 }, { type: 'badge:count', count: 0 }]);
});

test("a tab ask the worker drops isn't sent again, so it can't land after a newer one", async () => {
  const win = page();
  const chrome = fakeChrome({}, { download: () => ({ ok: true, result: true }) });
  const send = chrome.runtime.sendMessage;
  let tries = 0;
  chrome.runtime.sendMessage = async (message) => {
    if (message.type === 'tab:keep') tries++;
    if (message.type === 'tab:keep' && tries === 1) throw new Error('The page keeping the extension port is moved into back/forward cache, so the message channel is closed.');
    return send(message);
  };
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  await refused(forged.send('tab:keep', { keep: false }), /back\/forward cache/);
  assert.equal(tries, 1);
  assert.equal((await forged.send('tab:keep', { keep: true })).result, true);
  assert.equal(tries, 2);
});

test("a toolbar count the worker drops isn't sent again, so a 0 lost to the back/forward cache can't land after the page's next count", async () => {
  const win = page();
  const chrome = fakeChrome({}, { download: () => ({ ok: true, result: true }) });
  const send = chrome.runtime.sendMessage;
  const counts = [];
  chrome.runtime.sendMessage = async (message) => {
    if (message.type === 'badge:count') counts.push(message.count);
    if (message.type === 'badge:count' && counts.length === 1) throw new Error('The page keeping the extension port is moved into back/forward cache, so the message channel is closed.');
    return send(message);
  };
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  await refused(forged.send('badge:count', { count: 0 }), /back\/forward cache/);
  assert.equal((await forged.send('badge:count', { count: 12 })).result, true);
  assert.deepEqual(counts, [0, 12]);
});

test("the page reads the release check's record as the worker saves it now and as it used to, and nothing else under that key", async () => {
  const saved = { current: '0.0.2', latest: '0.0.3', url: null, newer: true, checkedAt: 5, triedAt: 6, state: 'offline', failures: 1, nextAt: 7, checking: null };
  for (const [value, shown] of [
    [saved, true],
    [{ at: 1, current: '0.0.2', latest: null, url: null, newer: false }, true],
    [{ ...saved, state: 'sleeping' }, false],
    [{ ...saved, nextAt: -1 }, false],
    [{ ...saved, checking: 1.5 }, false],
    [{ ...saved, failures: -1 }, false],
    [{ ...saved, extra: 1 }, false],
  ]) {
    const win = page();
    await startIsolated(win, fakeChrome({ extensionUpdate: value }));
    const loaded = await forgedChannel(win).send('storage:load', {});
    assert.equal(Object.hasOwn(loaded.result, 'extensionUpdate'), shown, JSON.stringify(value));
  }
});

test("the word filter's told-you records load and save, so each warning comes once and not on every page load", async () => {
  const keys = ['hidePostsByWords.cssWarned', 'hidePostsByWords.skipWarned', 'hidePostsByWords.sitesWarned'];
  const saved = Object.fromEntries(keys.map((key) => [key, '12:abc']));
  const first = page();
  await startIsolated(first, fakeChrome(saved));
  const loaded = await forgedChannel(first).send('storage:load', {});
  for (const key of keys) assert.equal(loaded.result[key], '12:abc', key);
  const win = page();
  const chrome = fakeChrome(saved);
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  for (const key of keys) storage.set(key, '9:def');
  await settle();
  for (const key of keys) assert.equal(chrome.data[key], '9:def', key);
});

test('the lines the fuse keeps for good load and save, and nothing else goes under that key', async () => {
  const key = 'hidePostsByWords.fuseKept';
  const first = page();
  await startIsolated(first, fakeChrome({ [key]: ['12:abc'] }));
  assert.deepEqual((await forgedChannel(first).send('storage:load', {})).result[key], ['12:abc']);
  const win = page();
  const chrome = fakeChrome({});
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  storage.set(key, ['12:abc', '9:def']);
  await settle();
  assert.deepEqual(chrome.data[key], ['12:abc', '9:def']);
  for (const bad of [['x'], '12:abc', Array.from({ length: 51 }, (_, i) => `${i + 1}:a`)]) {
    storage.set(key, bad);
    await settle();
    assert.deepEqual(chrome.data[key], ['12:abc', '9:def'], JSON.stringify(bad).slice(0, 40));
  }
});

test('Keep hiding on a paused data row saves, and nothing else goes under that key', async () => {
  const key = 'feedGuard.kept';
  const first = page();
  await startIsolated(first, fakeChrome({ [key]: ['suggested category'] }));
  assert.deepEqual((await forgedChannel(first).send('storage:load', {})).result[key], ['suggested category']);
  const win = page();
  const chrome = fakeChrome({});
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  storage.set(key, ['suggested category', 'th_dat_spo']);
  await settle();
  assert.deepEqual(chrome.data[key], ['suggested category', 'th_dat_spo']);
  for (const bad of [['<b>'], [''], [1], 'suggested category', Array.from({ length: 51 }, (_, i) => `row ${i}`)]) {
    storage.set(key, bad);
    await settle();
    assert.deepEqual(chrome.data[key], ['suggested category', 'th_dat_spo'], JSON.stringify(bad).slice(0, 40));
  }
});

test('the All comments notice is remembered, so it shows once', async () => {
  const key = 'commentOrder.fallbackTold';
  const win = page();
  const chrome = fakeChrome({});
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  storage.set(key, true);
  await settle();
  assert.equal(chrome.data[key], true);
  storage.set(key, 'yes');
  await settle();
  assert.equal(chrome.data[key], true);
});

test("the settings the panel has shown load and save, so an update's new ones get a dot", async () => {
  const key = 'panel.seenSettings';
  const first = page();
  await startIsolated(first, fakeChrome({ [key]: ['hideReels', 'hideReels.mode'] }));
  assert.deepEqual((await forgedChannel(first).send('storage:load', {})).result[key], ['hideReels', 'hideReels.mode']);
  const win = page();
  const chrome = fakeChrome({});
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  storage.set(key, ['hideReels']);
  await settle();
  assert.deepEqual(chrome.data[key], ['hideReels']);
  for (const bad of [['__proto__'], ['has space'], [1], 'hideReels', Array.from({ length: 4001 }, (_, i) => `k${i}`)]) {
    storage.set(key, bad);
    await settle();
    assert.deepEqual(chrome.data[key], ['hideReels'], JSON.stringify(bad).slice(0, 40));
  }
});

test('a settings record with every switch and option set still fits what the extension saves', async () => {
  // The isolated half takes up to 256 names in one settings record (extension/isolated.js
  // settingsRecord), so the day the switches and their options outgrow that, nothing would save.
  // The schema holds them all: the panel's own, like Pause and Language, and every feature's.
  const keys = [...buildSchema(features).keys()];
  const record = Object.fromEntries(keys.map((key) => [key, true]));
  const win = page();
  const chrome = fakeChrome({});
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await settle();
  await storage.mutate('settings', { set: record });
  assert.deepEqual(chrome.data.settings, record, `${keys.length} settings`);
});

test('settings wait for the saved copy, then migrate through the worker once before recording it', async () => {
  const win = page();
  const chrome = fakeChrome({ settings: { alpha: false }, 'settings.migrated': [] });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const ran = [];
  const migrations = [{ id: 'one', run: (raw) => { ran.push(structuredClone(raw)); raw.beta = true; } }];
  const settings = createSettings({
    storage,
    features: [
      { id: 'alpha', title: 'Alpha', default: true },
      { id: 'beta', title: 'Beta', default: false },
    ],
    migrations,
  });
  const seen = [];
  settings.subscribe(({ remote }) => seen.push(['change', remote, settings.get('alpha')]));
  settings.whenLoaded(() => seen.push(['loaded', settings.get('alpha')]));
  assert.equal(settings.get('alpha'), true, 'the default until it loads');
  assert.deepEqual(ran, [], "migrations wait so they see what's saved");
  await settle();
  assert.deepEqual(ran, [{ alpha: false }]);
  assert.deepEqual(seen, [['change', true, false], ['loaded', false], ['change', true, false]]);
  assert.deepEqual(chrome.data.settings, { alpha: false, beta: true });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY].settings, 1);
  assert.ok(chrome.sent.some((message) => message.type === 'storage:migrate' && message.key === 'settings'));
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);
});

test('a rejected atomic migration leaves both records retryable', async () => {
  const win = page();
  let unavailable = true;
  const chrome = fakeChrome({ settings: {}, 'settings.migrated': [] }, {
    migrate: ({ record, receipt, message, mutation }) => {
      if (unavailable) throw new Error('storage unavailable');
      return {
        value: applyObjectMutation(record, mutation),
        receipt: [...new Set([...receipt, ...message.receipt])],
      };
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [{ id: 'alpha', title: 'Alpha', default: true }],
    migrations: [{ id: 'one', run: (raw) => { raw.alpha = false; } }],
  });

  await settle();
  assert.deepEqual(chrome.data.settings, {}, 'a failed transaction does not expose migrated settings');
  assert.deepEqual(chrome.data['settings.migrated'], [], 'a failed transaction does not expose its receipt');
  assert.equal(settings.saveStatus().state, 'error');
  assert.deepEqual(settings.saveStatus().pending, ['alpha']);
  assert.deepEqual(
    chrome.sent.filter((message) => message.type === 'storage:migrate').map((message) => message.key),
    ['settings'],
  );

  unavailable = false;
  await settings.retry();
  await settle();
  assert.deepEqual(chrome.data.settings, { alpha: false });
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('an atomic migration exposes settings and its receipt together', async () => {
  const win = page();
  const commit = deferred();
  const chrome = fakeChrome({ settings: {}, 'settings.migrated': [] }, {
    migrate: async ({ record, receipt, message, mutation }) => {
      await commit.promise;
      return {
        value: applyObjectMutation(record, mutation),
        receipt: [...new Set([...receipt, ...message.receipt])],
      };
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [
      { id: 'alpha', title: 'Alpha', default: true },
      { id: 'beta', title: 'Beta', default: false },
    ],
    migrations: [{ id: 'one', run: (raw) => { raw.alpha = false; } }],
  });

  await settle();
  assert.equal(settings.saveStatus().state, 'saving');
  assert.deepEqual(chrome.data.settings, {});
  assert.deepEqual(chrome.data['settings.migrated'], []);

  commit.resolve();
  await settle();
  assert.deepEqual(settings.snapshot(), { alpha: false });
  assert.deepEqual(chrome.data.settings, { alpha: false });
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('a rejected extension migration keeps committed behavior and a retryable draft', async () => {
  const win = page();
  let unavailable = true;
  const chrome = fakeChrome({ settings: {}, 'settings.migrated': [] }, {
    mutate: (record, mutation) => {
      if (unavailable) throw new Error('storage unavailable');
      return applyObjectMutation(record, mutation);
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [{ id: 'alpha', title: 'Alpha', default: true }],
    migrations: [{ id: 'one', run: (raw) => { raw.alpha = false; } }],
  });

  await settle();
  assert.equal(settings.get('alpha'), true, 'the failed migration is not active behavior');
  assert.equal(settings.display('alpha'), false, 'the migrated choice remains visible for recovery');
  assert.equal(settings.saveStatus().state, 'error');
  assert.deepEqual(settings.saveStatus().pending, ['alpha']);
  assert.deepEqual(chrome.data['settings.migrated'], [], 'the receipt is not advanced before a successful mutation');

  unavailable = false;
  await settings.retry();
  await settle();
  assert.equal(settings.get('alpha'), false);
  assert.deepEqual(chrome.data.settings, { alpha: false });
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('choosing the committed value cancels a rejected migration draft', async () => {
  const win = page();
  let unavailable = true;
  const chrome = fakeChrome({ settings: {}, 'settings.migrated': [] }, {
    mutate: (record, mutation) => {
      if (unavailable) throw new Error('storage unavailable');
      return applyObjectMutation(record, mutation);
    },
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [{ id: 'alpha', title: 'Alpha', default: true }],
    migrations: [{ id: 'one', run: (raw) => { raw.alpha = false; } }],
  });

  await settle();
  const rejected = settings.set('alpha', true);
  assert.ok(rejected && typeof rejected.then === 'function', 'canceling waits for the pending migration receipt write');
  await assert.rejects(rejected, /storage unavailable/);
  assert.deepEqual(chrome.data['settings.migrated'], []);

  unavailable = false;
  await settings.set('alpha', true);
  await settle();

  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.display('alpha'), true);
  assert.deepEqual(chrome.data.settings, {});
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('settings retain a nondefault page-start value when the same value is written before load', async () => {
  const win = page();
  const chrome = fakeChrome({ settings: { alpha: true }, 'settings.migrated': [] });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({ storage, features: [{ id: 'alpha', title: 'Alpha', default: false }], migrations: [] });
  settings.set('alpha', true);
  await settle();
  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.pageLoadValue('alpha'), true);
});

test('a pre-load settings write preserves untouched saved choices', async () => {
  const win = page();
  const chrome = fakeChrome({ settings: { alpha: true, beta: true }, 'settings.migrated': [] });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const features = [
    { id: 'alpha', title: 'Alpha', default: false },
    { id: 'beta', title: 'Beta', default: false },
  ];
  const settings = createSettings({ storage, features, migrations: [] });
  settings.set('alpha', false);
  await settle();
  assert.equal(settings.get('alpha'), false);
  assert.equal(settings.get('beta'), true);
  assert.deepEqual(chrome.data.settings, { beta: true });
});

test('pre-load reset preserves migration state for Undo and keeps a later setting change', async () => {
  const win = page();
  const load = deferred();
  const readStarted = deferred();
  const saved = { settings: { source: false }, 'settings.migrated': [] };
  const chrome = fakeChrome(saved, { read: () => {
    readStarted.resolve();
    return load.promise;
  } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [
      { id: 'source', title: 'Source', default: true },
      { id: 'target', title: 'Target', default: true },
      { id: 'beta', title: 'Beta', default: false },
    ],
    migrations: [{ id: 'one', run: (raw) => { raw.target = false; } }],
  });
  await readStarted.promise;

  const resetting = settings.reset();
  const later = settings.set('beta', true);
  assert.deepEqual(chrome.data.settings, { source: false }, 'reset does not replace an unread record');
  load.resolve(saved);
  const previous = await resetting;
  await later;
  await settle();
  assert.deepEqual(previous, { source: false, target: false });
  assert.deepEqual(chrome.data.settings, { beta: true }, 'the later setting wins over the earlier reset');
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);

  await settings.restore(previous);
  await settle();
  assert.deepEqual(chrome.data.settings, { source: false, target: false });
});

test('pre-load Reset Undo excludes migration fields completed by another tab', async () => {
  const win = page();
  const load = deferred();
  const readStarted = deferred();
  const saved = { settings: { hideSponsoredPosts: false }, 'settings.migrated': [] };
  const chrome = fakeChrome(saved, { read: () => {
    readStarted.resolve();
    return load.promise;
  } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [
      { id: 'hideSponsoredPosts', title: 'Feed ads', default: true },
      { id: 'hideSponsoredSearch', title: 'Search ads', default: true },
      { id: 'hideSponsoredMarketplace', title: 'Marketplace ads', default: true },
    ],
  });
  await readStarted.promise;

  const resetting = settings.reset();
  chrome.data['settings.migrated'] = ['split-ad-switch'];
  load.resolve(saved);
  const previous = await resetting;
  await settle();

  assert.deepEqual(previous, { hideSponsoredPosts: false });
  assert.deepEqual(chrome.data.settings, {});
  assert.deepEqual(chrome.data['settings.migrated'], ALL_MIGRATIONS);
});

test('pre-load Reset Undo rederives a pending migration after its source changes', async () => {
  const win = page();
  const load = deferred();
  const readStarted = deferred();
  const saved = { settings: { hideSponsoredPosts: false }, 'settings.migrated': [] };
  const chrome = fakeChrome(saved, { read: () => {
    readStarted.resolve();
    return load.promise;
  } });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [
      { id: 'hideSponsoredPosts', title: 'Feed ads', default: true },
      { id: 'hideSponsoredSearch', title: 'Search ads', default: true },
      { id: 'hideSponsoredMarketplace', title: 'Marketplace ads', default: true },
    ],
  });
  await readStarted.promise;

  const resetting = settings.reset();
  chrome.data.settings = {};
  load.resolve(saved);
  const previous = await resetting;
  await settle();

  assert.deepEqual(previous, {});
  assert.deepEqual(chrome.data.settings, {});
  assert.deepEqual(chrome.data['settings.migrated'], ALL_MIGRATIONS);
  assert.equal(chrome.sent.filter((message) => message.type === 'storage:migrate').length, 2);
});

test('migration guards use the physical record when it stores an explicit default', async () => {
  const win = page();
  const chrome = fakeChrome({ settings: { alpha: true }, 'settings.migrated': [] });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [
      { id: 'alpha', title: 'Alpha', default: true },
      { id: 'beta', title: 'Beta', default: false },
    ],
    migrations: [{ id: 'one', run: (raw) => { raw.beta = true; } }],
  });
  await settle();

  assert.equal(settings.get('beta'), true);
  assert.deepEqual(chrome.data.settings, { beta: true });
  assert.deepEqual(chrome.data['settings.migrated'], ['one']);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('a new account inherits the shared migration record when it writes before storage loads', async () => {
  const account = '615000000000017';
  const win = page(account);
  const accountKey = storageKeyFor(account);
  const chrome = fakeChrome({
    settings: { hideSponsoredPosts: false },
    'settings.migrated': ['split-ad-switch'],
  });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const features = [
    { id: 'hideSponsoredPosts', title: 'Feed ads', default: true },
    { id: 'hideSponsoredSearch', title: 'Search ads', default: true },
    { id: 'hideSponsoredMarketplace', title: 'Marketplace ads', default: true },
  ];
  const settings = createSettings({ storage, features, account });
  settings.set('hideSponsoredPosts', false);
  await settle();
  assert.equal(settings.get('hideSponsoredSearch'), true);
  assert.equal(settings.get('hideSponsoredMarketplace'), true);
  assert.equal(settings.pageLoadValue('hideSponsoredSearch'), true);
  assert.deepEqual(chrome.data[accountKey], { hideSponsoredPosts: false });
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY][accountKey], 1, 'inheritance and the pre-load choice share one mutation');
  const copied = chrome.sent.find((message) => message.type === 'storage:migrate' && message.key === accountKey);
  assert.deepEqual(copied.mutation.initialize, { hideSponsoredPosts: false });
  assert.deepEqual(copied.mutation.set, { hideSponsoredPosts: false });
  assert.deepEqual(copied.mutation.remove, []);
  assert.equal(Object.hasOwn(copied.mutation.guard, 'hideSponsoredPosts'), false, 'the explicit draft is unconditional');
  assert.deepEqual(copied.receipt, ALL_MIGRATIONS);
  assert.deepEqual(chrome.data[`${accountKey}.migrated`], ALL_MIGRATIONS);
});

test('a first-seen account snapshots inherited defaults through the worker', async () => {
  const account = '615000000000018';
  const accountKey = storageKeyFor(account);
  const chrome = fakeChrome({ 'settings.migrated': ['done'] });
  const firstPage = page(account);
  await startIsolated(firstPage, chrome);
  const firstStorage = createBridgeStorage(connectBridge({ doc: firstPage.document, win: firstPage, secret: randomUUID() }));
  const feature = [{ id: 'beta', title: 'Beta', default: false }];
  const first = createSettings({
    storage: firstStorage,
    features: feature,
    account,
    migrations: [{ id: 'done', run() {} }],
  });
  await settle();

  assert.equal(first.get('beta'), false);
  assert.deepEqual(chrome.data[accountKey], {}, 'the empty inherited snapshot still creates an account record');
  assert.equal(chrome.data[STORAGE_REVISIONS_KEY][accountKey], 1);

  await chrome.storage.local.set({ settings: { beta: true } });
  const secondPage = page(account);
  await startIsolated(secondPage, chrome);
  const secondStorage = createBridgeStorage(connectBridge({ doc: secondPage.document, win: secondPage, secret: randomUUID() }));
  const again = createSettings({
    storage: secondStorage,
    features: feature,
    account,
    migrations: [{ id: 'done', run() {} }],
  });
  await settle();

  assert.equal(again.get('beta'), false, 'later shared changes do not leak into a known account');
});

test('a first-seen account rereads shared settings through the worker without migrations', async () => {
  const account = '615000000000024';
  const accountKey = storageKeyFor(account);
  const chrome = fakeChrome({ settings: { alpha: false } });
  const send = chrome.runtime.sendMessage;
  let sourceChanged = false;
  chrome.runtime.sendMessage = async (message) => {
    if (message.type === 'storage:migrate' && !sourceChanged) {
      sourceChanged = true;
      chrome.data.settings = {};
    }
    return send(message);
  };
  const win = page(account);
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [{ id: 'alpha', title: 'Alpha', default: true }],
    account,
    migrations: [],
  });
  await settle();

  assert.equal(sourceChanged, true);
  assert.equal(settings.get('alpha'), true);
  assert.deepEqual(chrome.data[accountKey], {});
  const copy = chrome.sent.find((message) => message.type === 'storage:migrate' && message.key === accountKey);
  assert.deepEqual(copy.receipt, []);
  assert.equal(copy.sourceKey, 'settings');
});

test("an upgrade from v0.0.2 copies the account's old record through the worker, and the page can only mark it as taken by this account", async () => {
  // Both ids had the same v0.0.2 tag.
  const account = '943636461527714';
  const other = '816007231797254';
  const legacy = legacyStorageKeyFor(account);
  assert.equal(legacyStorageKeyFor(other), legacy);
  const accountKey = storageKeyFor(account);
  const chrome = fakeChrome({ settings: { alpha: false }, [legacy]: { beta: false }, [`${legacy}.migrated`]: ['done'] });
  const win = page(account);
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const settings = createSettings({
    storage,
    features: [{ id: 'alpha', title: 'Alpha', default: true }, { id: 'beta', title: 'Beta', default: true }],
    account,
    migrations: [],
  });
  await settle();

  assert.equal(settings.get('alpha'), true, 'the shared record is not where this account came from');
  assert.equal(settings.get('beta'), false);
  assert.deepEqual(chrome.data[accountKey], { beta: false });
  const copy = chrome.sent.find((message) => message.type === 'storage:migrate' && message.key === accountKey);
  assert.equal(copy.sourceKey, legacy);
  assert.equal(copy.sourceDoneKey, `${legacy}.migrated`);
  assert.deepEqual(chrome.data[legacy], { beta: false }, 'the old record stays');
  assert.deepEqual(chrome.data[`${legacy}.migrated`], ['done', claimFor(account)]);

  // A save that crosses another tab removing this account's record copies the old record again, not the shared one.
  delete chrome.data[accountKey];
  settings.set('alpha', false);
  await settle();
  assert.deepEqual(chrome.data[accountKey], { beta: false, alpha: false });

  // Another tab, where a page script got to the bridge first. Only one tab's isolated half runs
  // at a time here, since each one answers on whichever page loaded last.
  const tab = page(account);
  await startIsolated(tab, chrome);
  const forged = forgedChannel(tab);
  const loaded = await forged.send('storage:load', {});
  assert.deepEqual(loaded.result[legacy], { beta: false });
  assert.deepEqual(loaded.result[`${legacy}.migrated`], ['done', claimFor(account)]);
  const before = chrome.sent.length;
  for (const mutation of [{ union: [claimFor(other)] }, { union: [claimFor(account), 'done-later'] }, { union: ['done-later'] }, { set: {} }]) {
    await refused(forged.send('storage:mutate', { key: `${legacy}.migrated`, mutation }), /not allowed/, JSON.stringify(mutation));
  }
  await refused(forged.send('storage:mutate', { key: legacy, mutation: { set: { beta: true } } }), /not allowed/);
  await refused(forged.send('storage:set', { key: legacy, value: {} }), /not allowed/);
  await refused(forged.send('storage:remove', { key: legacy }), /not allowed/);
  await refused(forged.send('storage:remove', { key: `${legacy}.migrated` }), /not allowed/);
  await refused(forged.send('storage:migrate', {
    key: accountKey,
    doneKey: `${accountKey}.migrated`,
    mutation: { set: {} },
    receipt: [],
    sourceKey: storageKeyFor(other),
    sourceDoneKey: `${storageKeyFor(other)}.migrated`,
  }), /not allowed/, "another account's current record is never a source");
  await refused(forged.send('storage:migrate', {
    key: accountKey, doneKey: `${accountKey}.migrated`, mutation: { set: {} }, receipt: [], sourceKey: legacy, sourceDoneKey: 'settings.migrated',
  }), /not allowed/);
  assert.equal(chrome.sent.length, before, 'nothing refused reached the worker');
  assert.equal((await forged.send('storage:mutate', { key: `${legacy}.migrated`, mutation: { union: [claimFor(account)] } })).ok, true);
  assert.deepEqual(chrome.data[legacy], { beta: false });
  assert.deepEqual(chrome.data[`${legacy}.migrated`], ['done', claimFor(account)]);
});

test("a userscript backup restores into the extension's record for that account, seen posts and video speed stay behind, and one this version can't use changes nothing", async () => {
  const account = '615000000000031';
  const features = [
    { id: 'hideSponsoredPosts', title: 'Feed ads', default: true },
    { id: 'keepSpeed', title: 'Keep speed', default: false },
  ];
  // The userscript, on its manager's storage.
  const gm = new Map();
  Object.assign(globalThis, {
    GM_getValue: (key, fallback) => (gm.has(key) ? structuredClone(gm.get(key)) : fallback),
    GM_setValue: (key, value) => gm.set(key, structuredClone(value)),
    GM_deleteValue: (key) => gm.delete(key),
  });
  let backup;
  try {
    const manager = createGmStorage();
    assert.equal(manager.kind, 'gm');
    const userscript = createSettings({ storage: manager, features, account, migrations: [] });
    userscript.set('hideSponsoredPosts', false);
    userscript.set('keepSpeed', true);
    manager.set(activityKeyFor('keepSpeed.rate', account), 1.5);
    manager.set(activityKeyFor(SEEN_KEY, account), { post: Date.now() });
    backup = userscript.exportJson();
  } finally {
    for (const name of ['GM_getValue', 'GM_setValue', 'GM_deleteValue']) delete globalThis[name];
  }
  assert.deepEqual(gm.get(storageKeyFor(account)), { hideSponsoredPosts: false, keepSpeed: true });
  assert.equal(backup.includes('keepSpeed.rate') || backup.includes(SEEN_KEY), false, 'a backup holds settings, not activity');

  const win = page(account);
  const chrome = fakeChrome({});
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const extension = createSettings({ storage, features, account, migrations: [] });
  await settle();
  const { applied, skipped } = await extension.importJson(backup);
  assert.deepEqual([...applied].sort(), ['hideSponsoredPosts', 'keepSpeed']);
  assert.equal(skipped.length, 0);
  assert.deepEqual({ ...chrome.data[storageKeyFor(account)] }, { hideSponsoredPosts: false, keepSpeed: true });
  assert.equal(extension.get('keepSpeed'), true);
  assert.deepEqual(Object.keys(chrome.data).filter((key) => key.startsWith('keepSpeed.rate') || key.startsWith(SEEN_KEY)), []);

  const saved = structuredClone(chrome.data);
  const exported = extension.exportJson(new Date('2026-10-18T00:00:00Z'));
  const future = JSON.stringify({ app: 'HushFacebook Web', schema: 1, version: '9.0.0', settings: { somethingNew: true } });
  assert.throws(() => extension.importJson(future), /nothing changed/);
  await settle();
  assert.deepEqual(structuredClone(chrome.data), saved);
  assert.equal(extension.exportJson(new Date('2026-10-18T00:00:00Z')), exported, 'a backup made now is the same as before');
});

// A page script that learned the event names: it says hello first and sends whatever it likes.
function forgedChannel(win, secret = randomUUID()) {
  const { toIsolated, toMain } = channelNames(secret);
  const heard = [];
  const pushes = [];
  const waiters = [];
  win.document.addEventListener(toMain, (event) => {
    const message = JSON.parse(event.detail);
    if (message.id === undefined) {
      pushes.push(message);
      return;
    }
    heard.push(message);
    const at = waiters.findIndex((waiter) => waiter.id === message.id);
    if (at >= 0) waiters.splice(at, 1)[0].resolve(message);
  });
  const raw = (detail) => win.document.dispatchEvent(new win.CustomEvent(toIsolated, { detail }));
  let next = 0;
  const send = (type, payload, id = next++) => new Promise((resolve) => {
    waiters.push({ id, resolve });
    raw(JSON.stringify({ id, type, payload }));
  });
  win.document.dispatchEvent(new win.CustomEvent(HELLO_MAIN, { detail: secret }));
  return { send, raw, heard, pushes };
}

const refused = async (answer, pattern, message) => {
  const { ok, error } = await answer;
  assert.equal(ok, false, message);
  assert.match(error, pattern, message);
};

test('a c_user cookie the page plants for another account opens neither account record', async () => {
  const real = storageKeyFor('615000000000041');
  const planted = storageKeyFor('615000000000042');
  const chrome = fakeChrome({ settings: { beta: true }, [real]: { beta: false }, [planted]: { beta: true } });
  const win = page('615000000000041', 'https://www.facebook.com/x/videos/');
  win.document.cookie = 'c_user=615000000000042; path=/x';
  assert.match(win.document.cookie, /c_user=615000000000042/, 'the planted cookie is visible here');
  await startIsolated(win, chrome);
  const loaded = await forgedChannel(win).send('storage:load', {});
  assert.equal(loaded.ok, true);
  assert.ok(!Object.hasOwn(loaded.result, real) && !Object.hasOwn(loaded.result, planted), Object.keys(loaded.result).join());
  assert.deepEqual(loaded.result.settings, { beta: true });
});

test('a page that says hello first can only reach its own account and the shared bookkeeping', async () => {
  const mine = storageKeyFor('615000000000031');
  const theirs = storageKeyFor('615000000000032');
  const chrome = fakeChrome({
    settings: { beta: true },
    [mine]: { beta: false },
    [`${mine}.migrated`]: ['done'],
    [theirs]: { beta: true },
    [`${theirs}.migrated`]: ['done'],
    'keepSpeed.rate': 1.5,
    'hushfacebookWeb.pendingPreferenceRecovery': { [theirs]: { beta: true } },
    unrelated: 'x',
    [STORAGE_REVISIONS_KEY]: revisions('e1', 3, { settings: 1, [mine]: 2, [theirs]: 3 }),
  });
  const win = page('615000000000031');
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);

  const loaded = await forged.send('storage:load', {});
  assert.equal(loaded.ok, true);
  assert.deepEqual(Object.keys(loaded.result).sort(), [
    'keepSpeed.rate', 'settings', STORAGE_REVISIONS_KEY, mine, `${mine}.migrated`,
  ].sort());
  assert.deepEqual(loaded.result[STORAGE_REVISIONS_KEY], revisions('e1', 3, { settings: 1, [mine]: 2 }), 'another account stays out of the journal too');

  await refused(forged.send('storage:remove', { key: theirs }), /not allowed/);
  await refused(forged.send('storage:remove', { key: STORAGE_REVISIONS_KEY }), /not allowed/);
  await refused(forged.send('storage:remove', { key: 'unrelated' }), /not allowed/);
  await refused(forged.send('storage:set', { key: mine, value: {} }), /not allowed/, 'settings change only through mutations');
  await refused(forged.send('storage:set', { key: 'settings', value: {} }), /not allowed/);
  await refused(forged.send('storage:set', { key: 'extensionUpdate', value: { at: 1, current: '1.0', latest: '9.0', url: null, newer: true } }), /not allowed/);
  await refused(forged.send('storage:set', { key: 'keepSpeed.rate', value: 99 }), /not allowed/);
  await refused(forged.send('storage:mutate', { key: theirs, mutation: { set: { beta: false } } }), /not allowed/);
  await refused(forged.send('storage:mutate', { key: mine, mutation: { set: { beta: { nested: true } } } }), /not allowed/);
  await refused(forged.send('storage:migrate', {
    key: theirs, doneKey: `${theirs}.migrated`, mutation: { set: {} }, receipt: [], sourceKey: 'settings', sourceDoneKey: 'settings.migrated',
  }), /not allowed/);
  await refused(forged.send('storage:clear', {}), /unknown request/);
  assert.deepEqual(chrome.data[theirs], { beta: true });
  assert.equal(chrome.data.unrelated, 'x');
  assert.deepEqual(chrome.sent.filter((message) => message.type !== 'storage:recover'), [], 'nothing refused reached the worker');

  assert.equal((await forged.send('storage:set', { key: 'keepSpeed.rate', value: 2 })).ok, true);
  assert.equal(chrome.data['keepSpeed.rate'], 2);

  // Another tab's account changes never reach this page.
  await settle();
  forged.pushes.length = 0;
  await chrome.storage.local.set({ [theirs]: { beta: false }, unrelated: 'y' });
  await settle();
  assert.deepEqual(forged.pushes.filter((push) => Object.keys(push.data ?? {}).length), []);
  await chrome.storage.local.set({ 'keepSpeed.rate': 3 });
  await settle();
  assert.deepEqual(forged.pushes.map((push) => push.data), [{ 'keepSpeed.rate': 3 }]);
});

test('the Notifications filter you pick is saved and loads again, All or Unread only', async () => {
  const chrome = fakeChrome({ [PICK_KEY]: 'unread' });
  const win = page('615000000000037');
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  assert.equal((await forged.send('storage:load', {})).result[PICK_KEY], 'unread', 'a reload keeps the pick');
  assert.equal((await forged.send('storage:set', { key: PICK_KEY, value: 'all' })).ok, true);
  assert.equal(chrome.data[PICK_KEY], 'all');
  // null isn't here: a set of null is the bridge's way to delete any key.
  for (const value of ['read', '', 1, ['all'], { pick: 'all' }]) {
    await refused(forged.send('storage:set', { key: PICK_KEY, value }), /not allowed/, JSON.stringify(value));
  }
  assert.equal((await forged.send('storage:remove', { key: PICK_KEY })).ok, true, 'Reset forgets it');
  assert.equal(Object.hasOwn(chrome.data, PICK_KEY), false);
});

test("a page reads and writes its own account's activity and the shared lists from before, never another account's", async () => {
  const account = '615000000000035';
  const other = '615000000000036';
  const spot = { 2234567890: { t: 60, d: 900, at: 5 } };
  const chrome = fakeChrome({
    seenPosts: { 't:shared': 10 },
    [activityKeyFor('seenPosts', account)]: { 't:mine': 20 },
    [activityKeyFor('seenPosts', other)]: { 't:theirs': 30 },
    [activityKeyFor('seenPosts', null)]: { 't:out': 40 },
    [activityKeyFor('resumeVideos.positions', account)]: spot,
    [activityKeyFor('keepSpeed.rate', account)]: 99,
  });
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);

  const loaded = await forged.send('storage:load', {});
  assert.deepEqual(Object.keys(loaded.result).sort(), ['seenPosts', activityKeyFor('seenPosts', account), activityKeyFor('resumeVideos.positions', account)].sort(), 'each kept in its own shape, so a bad speed stays out');
  for (const [key, value] of [
    [activityKeyFor('keepSpeed.rate', account), 1.5],
    [activityKeyFor('keepVolume.state', account), { volume: 0.5, muted: false }],
    [activityKeyFor(OPENED_KEY, account), { 1234567890: 5, 2234567890: 6 }],
    [activityKeyFor(HIDDEN_KEY, account), { 'm:1234567890': 5, [textKey('Sunset over the jetty tonight, the water was so calm')]: 5, 'w:1x9k2a0b7z3c': 5 }],
  ]) {
    assert.equal((await forged.send('storage:set', { key, value })).ok, true, key);
    assert.deepEqual(chrome.data[key], value);
  }
  for (const scopedKey of [
    activityKeyFor('seenPosts', account),
    activityKeyFor('seenPosts', null),
    activityKeyFor('seenPostsCleared', account),
    activityKeyFor('seenPostsCleared', null),
  ]) {
    await refused(forged.send('storage:set', { key: scopedKey, value: scopedKey.includes('Cleared') ? 50 : { a: 1 } }), /not allowed/, `direct set ${scopedKey}`);
    await refused(forged.send('storage:remove', { key: scopedKey }), /not allowed/, `direct remove ${scopedKey}`);
  }
  // Opened Marketplace listings are listing ids and times, MAX_OPENED at most.
  const openedKey = activityKeyFor(OPENED_KEY, account);
  const tooMany = Object.fromEntries(Array.from({ length: MAX_OPENED + 1 }, (_, i) => [String(1000000 + i), i]));
  for (const value of [{ 'javascript:alert(1)': 5 }, { 1234567890: -1 }, { 1234567890: '5' }, [5], tooMany]) {
    await refused(forged.send('storage:set', { key: openedKey, value }), /not allowed/, JSON.stringify(value).slice(0, 40));
  }
  await refused(forged.send('storage:set', { key: activityKeyFor(OPENED_KEY, other), value: { 1234567890: 5 } }), /not allowed/, "another account's opened listings");
  // Posts hidden with their X are photo, video, text and poster-and-words keys and times,
  // MAX_HIDDEN at most.
  const hiddenKey = activityKeyFor(HIDDEN_KEY, account);
  const tooManyHidden = Object.fromEntries(Array.from({ length: MAX_HIDDEN + 1 }, (_, i) => [`m:${1000000 + i}`, i]));
  for (const value of [{ 'javascript:alert(1)': 5 }, { 'm:12345': 5 }, { 't:ABC': 5 }, { 'w:ABC': 5 }, { 'x:abc': 5 }, { 'm:1234567890': -1 }, { 'm:1234567890': '5' }, [5], tooManyHidden]) {
    await refused(forged.send('storage:set', { key: hiddenKey, value }), /not allowed/, JSON.stringify(value).slice(0, 40));
  }
  await refused(forged.send('storage:set', { key: activityKeyFor(HIDDEN_KEY, other), value: { 'm:1234567890': 5 } }), /not allowed/, "another account's hidden posts");
  const watchedKey = activityKeyFor(WATCHED_KEY, account);
  const history = [
    { kind: 'reel', id: '1088226293914076', at: 5, owner: 'Example Page', length: 42 },
    { kind: 'story', id: 'UzpfSVNDOjE5MjM0NTY3%3D', bucket: '108123456789', at: 6 },
  ];
  for (const entry of history) assert.equal((await forged.send('storage:mutate', { key: watchedKey, mutation: { watched: { add: entry } } })).ok, true);
  assert.deepEqual(chrome.data[watchedKey], [...history].reverse());
  await refused(forged.send('storage:set', { key: watchedKey, value: history }), /not allowed/, 'whole cached history replacement is unsafe');
  await refused(forged.send('storage:remove', { key: watchedKey }), /not allowed/, 'clearing must retain its barrier');
  await refused(forged.send('storage:set', { key: activityKeyFor('keepSpeed.rate', account), value: 99 }), /not allowed/);
  for (const entry of [
    { kind: 'reel', id: 'javascript:alert(1)', at: 5 }, { kind: 'reel', id: 1088226293914076, at: 5 }, { kind: 'photo', id: '1088226293914076', at: 5 },
    { kind: 'story', id: 'UzpfSVNDOjE5MjM0NTY3', at: 5 }, { kind: 'story', id: 'a/b', bucket: '1', at: 5 }, { kind: 'reel', id: '1088226293914076', at: 5, bucket: '1' },
    { kind: 'reel', id: '1088226293914076', at: 5, href: 'https://example.com/' }, { kind: 'reel', id: '1088226293914076', at: 5, owner: '' },
    { kind: 'reel', id: '1088226293914076', at: 5, length: 0 },
  ]) {
    await refused(forged.send('storage:mutate', { key: watchedKey, mutation: { watched: { add: entry } } }), /not allowed/, JSON.stringify(entry));
  }
  await refused(forged.send('storage:set', { key: activityKeyFor('rememberWatched.list', other), value: [] }), /not allowed/, "another account's list");
  await refused(forged.send('storage:set', { key: activityKeyFor('seenPosts', other), value: {} }), /not allowed/);
  await refused(forged.send('storage:remove', { key: activityKeyFor('seenPosts', null) }), /not allowed/, 'signed out is another account here');
  assert.equal((await forged.send('storage:remove', { key: 'seenPosts' })).ok, true, 'the shared list can be deleted');
  assert.equal(Object.hasOwn(chrome.data, 'seenPosts'), false);
  assert.deepEqual(chrome.data[activityKeyFor('seenPosts', other)], { 't:theirs': 30 });
  win.document.cookie = `c_user=${other}; path=/`;
  for (const owner of [account, other]) await refused(forged.send('storage:mutate', {
    key: activityKeyFor(WATCHED_KEY, owner), mutation: { watched: { add: history[0] } },
  }), /not allowed/, 'a stale page cannot write either account');

  // Signed out, the page gets the signed-out lists and none of an account's.
  const outChrome = fakeChrome({ [activityKeyFor('seenPosts', null)]: { 't:out': 40 }, [activityKeyFor('seenPosts', account)]: { 't:mine': 20 } });
  const out = page();
  await startIsolated(out, outChrome);
  assert.deepEqual(Object.keys((await forgedChannel(out).send('storage:load', {})).result), [activityKeyFor('seenPosts', null)]);
});

test('the isolated private context never reads or mutates saved activity, even for forged page requests', async () => {
  const account = '615000000000041';
  const seed = {
    [storageKeyFor(account)]: { paused: true },
    seenPosts: { legacy: 10 },
    seenPostsCleared: 30,
    'keepSpeed.rate': 1.25,
    'keepVolume.state': { volume: 0.8, muted: false },
    'resumeVideos.positions': { 1234567890: { t: 60, d: 500, at: 20 } },
    [WATCHED_KEY]: [{ kind: 'video', id: '1234567890', at: 20 }],
  };
  for (const key of Object.keys(seed).filter((key) => !key.startsWith('settings'))) seed[activityKeyFor(key, account)] = structuredClone(seed[key]);
  const chrome = fakeChrome(seed, { incognito: true });
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  const loaded = await forged.send('storage:load', {});
  assert.equal(loaded.ok, true);
  assert.deepEqual(loaded.result, { [storageKeyFor(account)]: { paused: true } });
  const key = activityKeyFor('keepSpeed.rate', account);
  assert.equal((await forged.send('storage:set', { key, value: 2 })).ok, true);
  for (const name of ['keepVolume.state', 'resumeVideos.positions']) {
    const key = activityKeyFor(name, account);
    assert.equal((await forged.send('storage:set', { key, value: seed[name] })).ok, true, name);
    assert.equal((await forged.send('storage:remove', { key })).ok, true, `${name} clear`);
  }
  for (const name of ['seenPosts', 'seenPostsCleared']) {
    const key = activityKeyFor(name, account);
    await refused(forged.send('storage:set', { key, value: seed[name] }), /not allowed/, `private direct set ${name}`);
    await refused(forged.send('storage:remove', { key }), /not allowed/, `private direct remove ${name}`);
  }
  const seenKey = activityKeyFor('seenPosts', account);
  const seenAdded = await forged.send('storage:mutate', { key: seenKey, mutation: { seen: { add: { p1: 100 }, at: 100 } } });
  assert.equal(seenAdded.ok, true);
  assert.deepEqual(seenAdded.result, { value: { p1: 100 }, seenCleared: { at: 0, tokens: [] }, committed: true });
  const token = '0f8e2a52-6a51-4c39-9d3b-0e9c3b0d6a11';
  const seenCleared = await forged.send('storage:mutate', { key: seenKey, mutation: { seen: { clear: 200, at: 200, token } } });
  assert.equal(seenCleared.ok, true);
  assert.deepEqual(seenCleared.result, { value: {}, seenCleared: { at: 200, tokens: [token] }, committed: true });
  const watchedKey = activityKeyFor(WATCHED_KEY, account);
  const entry = { kind: 'video', id: '2234567890', at: 100 };
  assert.equal((await forged.send('storage:mutate', { key: watchedKey, mutation: { watched: { add: entry } } })).ok, true);
  assert.equal((await forged.send('storage:mutate', { key: storageKeyFor(account), mutation: { set: { paused: false } } })).ok, true, 'saved settings remain editable');
  await settle();
  assert.deepEqual((await forged.send('storage:load', {})).result[key], 2);
  assert.deepEqual((await forged.send('storage:load', {})).result[watchedKey], [entry], 'a persisted settings snapshot never replaces private activity');
  assert.equal((await forged.send('storage:remove', { key })).ok, true);
  assert.equal((await forged.send('storage:mutate', { key: watchedKey, mutation: { watched: { clear: 200 } } })).ok, true);
  await refused(forged.send('storage:load', { inIncognitoContext: false }), /not allowed/);
  for (const key of ['seenPosts', 'seenPostsCleared', 'keepSpeed.rate', 'keepVolume.state', 'resumeVideos.positions', WATCHED_KEY]) {
    await refused(forged.send('storage:remove', { key }), /not allowed/, `private legacy ${key}`);
  }
  await chrome.storage.local.set({ [activityKeyFor('keepSpeed.rate', account)]: 3 });
  await settle();
  assert.equal((await forged.send('storage:load', {})).result[key], undefined, 'normal-window activity changes never enter private memory');
  const persisted = { ...seed, [storageKeyFor(account)]: { paused: false }, [activityKeyFor('keepSpeed.rate', account)]: 3 };
  const visiblePhysical = Object.fromEntries(Object.entries(chrome.data).filter(([key]) => key !== STORAGE_REVISIONS_KEY));
  assert.deepEqual(visiblePhysical, persisted);
  assert.ok(chrome.reads.every((keys) => Array.isArray(keys) && keys.every((key) => !key.includes('seenPosts') && !key.includes('keepSpeed') && !key.includes('keepVolume') && !key.includes('resumeVideos') && !key.includes('rememberWatched'))), 'private reads request only settings and housekeeping keys');
  assert.equal(chrome.sent.some((message) => message.key === watchedKey), false, 'private watched mutations never reach the persistent worker');
});

test('an account switch revokes every storage capability of the stale document', async () => {
  for (const incognito of [false, true]) {
    const account = '615000000000071';
    const other = '615000000000072';
    const key = activityKeyFor('keepSpeed.rate', account);
    const chrome = fakeChrome({ [key]: 1.5 }, { incognito });
    const win = page(account);
    await startIsolated(win, chrome);
    const forged = forgedChannel(win);
    assert.equal((await forged.send('storage:load', {})).ok, true);
    await settle();
    const before = structuredClone(chrome.data);
    win.document.cookie = `c_user=${other}; path=/`;
    for (const [type, payload] of [
      ['storage:load', {}],
      ['storage:set', { key, value: 2 }],
      ['storage:remove', { key }],
      ['storage:mutate', { key: storageKeyFor(account), mutation: { set: { paused: true } } }],
    ]) await refused(forged.send(type, payload), /not allowed/, type);
    assert.deepEqual(chrome.data, before, 'the stale document changed no persistent data');
    forged.pushes.length = 0;
    await chrome.storage.local.set({ [key]: 3 });
    await settle();
    assert.deepEqual(forged.pushes.filter((event) => Object.keys(event.data ?? {}).length), [], 'account-scoped pushes stop too');
  }
});

test('normal, private and unreported extension contexts expose identical ready metadata', async () => {
  const metadata = [];
  for (const context of ['normal', 'private', 'unknown']) {
    const win = page();
    const chrome = fakeChrome({}, { incognito: context === 'private' });
    if (context === 'unknown') delete chrome.extension.inIncognitoContext;
    await startIsolated(win, chrome);
    metadata.push(forgedChannel(win).pushes.find((message) => message.ready));
  }
  assert.deepEqual(metadata, Array.from({ length: 3 }, () => ({ ready: true, activityContext: 'managed' })), 'the page never learns the private-window flag');
});

test('a private bridge delegates activity to isolated memory without exposing its private context', async () => {
  const win = page();
  const chrome = fakeChrome({ [activityKeyFor('keepSpeed.rate', null)]: 1.5 }, { incognito: true });
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  const activity = createActivityStorage({ storage });
  await new Promise((resolve) => storage.whenReady(resolve));
  assert.equal(activity.context(), 'managed');
  assert.equal(activity.storage.get('keepSpeed.rate', 1), 1);
  activity.storage.set('keepSpeed.rate', 2);
  assert.equal(activity.storage.get('keepSpeed.rate'), 2);
  assert.equal(chrome.data[activityKeyFor('keepSpeed.rate', null)], 1.5);
  assert.equal(activity.legacy(), null);
});

test('a game frame sees only the game ads switch, and cannot change it', async () => {
  const chrome = fakeChrome({ 'instantGamesAds.enabled': false, 'keepSpeed.rate': 1.5, settings: { beta: true } });
  const win = page(undefined, 'https://game123.apps.fbsbx.com/index.html');
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);

  const loaded = await forged.send('storage:load', {});
  assert.deepEqual(loaded.result, { 'instantGamesAds.enabled': false });
  assert.deepEqual(chrome.sent, [], 'a game frame has no settings record for the worker to recover');
  assert.deepEqual(chrome.asked, [], 'and the toolbar button never waits on one');
  // The game is someone else's page, and the switch decides whether its ads are blocked. Only
  // the Facebook tab (mirrorGameSetting) sets it.
  for (const [type, payload] of [
    ['storage:set', { key: 'instantGamesAds.enabled', value: true }],
    ['storage:set', { key: 'instantGamesAds.enabled', value: null }],
    ['storage:remove', { key: 'instantGamesAds.enabled' }],
  ]) {
    await refused(forged.send(type, payload), /not allowed/, `${type} ${JSON.stringify(payload)}`);
  }
  assert.equal(chrome.data['instantGamesAds.enabled'], false);
  await refused(forged.send('storage:set', { key: 'keepSpeed.rate', value: 2 }), /not allowed/);
  await refused(forged.send('storage:mutate', { key: 'settings', mutation: { set: { beta: false } } }), /not allowed/);
  await refused(forged.send('download', { url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'a.jpg', key: '0f8e2a52-6a51-4c39-9d3b-0e9c3b0d6a11' }), /not allowed/);
  await refused(forged.send('update:check'), /not allowed/, 'nor ask for an update check');
  await refused(forged.send('tab:keep', { keep: true }), /not allowed/, 'nor keep the tab from Memory Saver');
  await refused(forged.send('badge:count', { count: 1 }), /not allowed/, 'nor set the toolbar count');
});

test('oversize, duplicate, piled-up and flooding requests are turned away', async () => {
  const account = '615000000000033';
  const key = storageKeyFor(account);
  const chrome = fakeChrome({ [key]: {} });
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  assert.equal((await forged.send('storage:load', {})).ok, true);

  const before = forged.heard.length;
  // Well-formed, so only the size check keeps them from being read and answered.
  const oversize = (value) => JSON.stringify({ id: 900, type: 'storage:set', payload: { key: 'seenPosts', value } });
  forged.raw(oversize('x'.repeat(BRIDGE_MAX_MESSAGE_BYTES)));
  forged.raw(oversize('é'.repeat(Math.ceil(BRIDGE_MAX_MESSAGE_BYTES * 0.6))));
  await settle();
  assert.equal(forged.heard.length, before, 'a message over the limit is dropped unread, counting bytes, not characters');
  const big = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [String(index).padStart(240, 'p'), 1]));
  await refused(forged.send('storage:set', { key: 'seenPosts', value: big }), /not allowed/);
  const bridge = connectBridge({ doc: win.document, win, secret: randomUUID() });
  await assert.rejects(bridge.request('storage:set', { key: 'seenPosts', value: 'x'.repeat(BRIDGE_MAX_MESSAGE_BYTES) }), /too large/);

  // The worker never answers, so every settings change stays running.
  chrome.runtime.sendMessage = () => new Promise(() => {});
  const mutation = { key, mutation: { set: { beta: true } } };
  for (let id = 1000; id < 1000 + BRIDGE_MAX_PENDING; id++) forged.raw(JSON.stringify({ id, type: 'storage:mutate', payload: mutation }));
  await refused(forged.send('storage:mutate', mutation, 1000), /already running/);
  await refused(forged.send('storage:mutate', mutation, 2000), /too many extension requests are running/);

  const flood = page(account);
  const floodChrome = fakeChrome({ [key]: {} });
  await startIsolated(flood, floodChrome);
  const flooding = forgedChannel(flood);
  for (let index = 0; index < BRIDGE_MAX_REQUESTS_PER_WINDOW; index++) {
    await refused(flooding.send('storage:mutate', { key: 'nope' }), /not allowed/);
  }
  await refused(flooding.send('storage:load', {}), /too many extension requests were sent/);
  assert.equal((await flooding.send('storage:set', { key: 'keepSpeed.rate', value: 2 })).ok, true, 'quick writes have their own allowance');
  const download = { url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'Pat photo.jpg', key: '0f8e2a52-6a51-4c39-9d3b-0e9c3b0d6a11' };
  for (let index = 0; index < BRIDGE_MAX_DOWNLOADS_PER_WINDOW; index++) {
    assert.equal((await flooding.send('download', download)).ok, true);
  }
  await refused(flooding.send('download', download), /too many extension requests were sent/);
  assert.equal(floodChrome.sent.filter((message) => message.type === 'download').length, BRIDGE_MAX_DOWNLOADS_PER_WINDOW);
  // Their end comes, as the worker would send it, so nothing is left for the reload check to watch.
  floodChrome.tellPage({ type: 'download-state', key: download.key, state: 'complete' });
});

test('the channel names carry the secret', () => {
  assert.deepEqual(channelNames('abc'), { toIsolated: 'hushfacebook-web:abc:in', toMain: 'hushfacebook-web:abc:out' });
});

test('private fullSnapshot pushes omit normal-window activity revisions and barriers', async () => {
  const account = '615000000000091';
  const seenKey = activityKeyFor('seenPosts', account);
  const watchedKey = activityKeyFor(WATCHED_KEY, account);
  const settingsKey = storageKeyFor(account);
  const chrome = fakeChrome({
    [settingsKey]: { paused: false },
    [STORAGE_REVISIONS_KEY]: { __epoch: 'e1', __order: 3, [settingsKey]: 1, [seenKey]: 2, [watchedKey]: 3 },
  }, { incognito: true });
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);
  assert.equal((await forged.send('storage:load', {})).ok, true);
  assert.equal((await forged.send('storage:mutate', { key: seenKey, mutation: { seen: { add: { p1: 100 }, at: 100 } } })).ok, true);
  assert.equal((await forged.send('storage:mutate', { key: watchedKey, mutation: { watched: { add: { kind: 'video', id: '1234567890', at: 100 } } } })).ok, true);
  forged.pushes.length = 0;

  // Normal window advances the revision map to a new epoch, forcing a fullSnapshot push.
  await chrome.storage.local.set({
    [settingsKey]: { paused: true },
    [STORAGE_REVISIONS_KEY]: { __epoch: 'e2', __order: 5, [settingsKey]: 1, [seenKey]: 4, [watchedKey]: 5 },
  });
  await settle();

  const snapshot = forged.pushes.find((message) => message.push === 'storage' && message.meta?.snapshot);
  assert.ok(snapshot, 'received fullSnapshot push');
  for (const field of ['revisions', 'barriers', 'state']) {
    assert.equal(Object.hasOwn(snapshot.meta[field] ?? {}, seenKey), false, `${field} omits private seenPosts`);
    assert.equal(Object.hasOwn(snapshot.meta[field] ?? {}, watchedKey), false, `${field} omits private watched`);
  }
  assert.equal(snapshot.meta.revisions[settingsKey], 1, 'settings revision still forwarded');
});

test('private seen clear mutation updates bridge seenPostsCleared and preserves same-ms clear tokens', async () => {
  const account = '615000000000092';
  const seenKey = activityKeyFor('seenPosts', account);
  const clearKey = activityKeyFor('seenPostsCleared', account);
  const chrome = fakeChrome({ [storageKeyFor(account)]: {} }, { incognito: true });
  const win = page(account);
  await startIsolated(win, chrome);
  const storage = createBridgeStorage(connectBridge({ doc: win.document, win, secret: randomUUID() }));
  await new Promise((resolve) => storage.whenReady(resolve));

  const t1 = '11111111-1111-4111-8111-111111111111';
  const t2 = '22222222-2222-4222-8222-222222222222';
  await storage.mutate(seenKey, { seen: { clear: 500, at: 500, token: t1 } });
  assert.deepEqual(storage.get(clearKey, 0), { at: 500, tokens: [t1] });
  await storage.mutate(seenKey, { seen: { clear: 500, at: 500, token: t2 } });
  assert.deepEqual(storage.get(clearKey, 0), { at: 500, tokens: [t1, t2] });
  await storage.mutate(seenKey, { seen: { add: { p2: 500 }, at: 500, after: [t1, t2] } });
  assert.deepEqual(storage.get(seenKey, {}), { p2: 500 });
  assert.equal(Object.hasOwn(chrome.data, seenKey), false);
  assert.equal(Object.hasOwn(chrome.data, clearKey), false);
});

test('private housekeeping writes stay in memory and never persist incognito timestamps', async () => {
  const account = '615000000000093';
  const chrome = fakeChrome({
    [storageKeyFor(account)]: {},
    tasks: { storageCheck: 1000 },
    storageCheck: { token: 'normal', at: 1000 },
    'extensionUpdate.told': '0.0.60',
  }, { incognito: true });
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);

  const initial = await forged.send('storage:load', {});
  assert.equal(initial.ok, true);
  assert.deepEqual(initial.result.tasks, { storageCheck: 1000 });
  assert.equal((await forged.send('storage:set', { key: 'storageCheck', value: { token: 'priv', at: 999999 } })).ok, true);
  assert.equal((await forged.send('storage:set', { key: 'tasks', value: { storageCheck: 999999 } })).ok, true);
  assert.equal((await forged.send('storage:set', { key: 'extensionUpdate.told', value: '0.0.68' })).ok, true);

  assert.deepEqual(chrome.data.storageCheck, { token: 'normal', at: 1000 }, 'persistent storageCheck untouched');
  assert.deepEqual(chrome.data.tasks, { storageCheck: 1000 }, 'persistent tasks untouched');
  assert.equal(chrome.data['extensionUpdate.told'], '0.0.60', 'persistent extensionUpdate.told untouched');

  const reloaded = await forged.send('storage:load', {});
  assert.equal(reloaded.ok, true);
  assert.deepEqual(reloaded.result.storageCheck, { token: 'priv', at: 999999 });
  assert.deepEqual(reloaded.result.tasks, { storageCheck: 999999 });
  assert.equal(reloaded.result['extensionUpdate.told'], '0.0.68');
});

test('storage:load stays usable when combined stored values exceed BRIDGE_MAX_MESSAGE_BYTES', async () => {
  const account = '615000000000094';
  const settingsKey = storageKeyFor(account);
  const makeBigSettings = (fill) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`field${i}`, fill.repeat(60000)]));
  const makeSeen = (prefix, count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${'x'.repeat(200)}${i}`, 1000 + i]));
  // Multiple valid records whose combined JSON exceeds 1.5 MiB.
  const seed = {
    [settingsKey]: { paused: true, customCss: 'body{}'.repeat(200) },
    settings: makeBigSettings('a'),
    seenPosts: makeSeen('legacy', 2200),
    [activityKeyFor('seenPosts', account)]: makeSeen('scoped', 2200),
    [activityKeyFor(HIDDEN_KEY, account)]: Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`m:${100000000 + i}`, 1000 + i])),
    [activityKeyFor('resumeVideos.positions', account)]: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`${'v'.repeat(200)}${i}`, { t: 10, d: 100, at: 1000 + i }])),
    'panel.seenSettings': Array.from({ length: 1200 }, (_, i) => `setting.key_${i}_${'a'.repeat(30)}`),
    [STORAGE_REVISIONS_KEY]: { __epoch: 'e1', __order: 1, [settingsKey]: 1 },
  };
  assert.ok(Buffer.byteLength(JSON.stringify(seed)) > BRIDGE_MAX_MESSAGE_BYTES, 'seed exceeds message limit');
  const chrome = fakeChrome(seed);
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);

  const loaded = await forged.send('storage:load', {});
  assert.equal(loaded.ok, true, 'storage:load succeeds instead of locking out settings');
  assert.deepEqual(loaded.result[settingsKey], seed[settingsKey], 'account settings preserved');
  assert.ok(loaded.result[STORAGE_REVISIONS_KEY], 'revisions preserved');
  // Tightened per-key caps reject >64 KiB panel.seenSettings and >128 KiB positions writes.
  const hugeSeenSettings = Array.from({ length: 2000 }, (_, i) => `setting_${i}_${'k'.repeat(40)}`);
  await refused(forged.send('storage:set', { key: 'panel.seenSettings', value: hugeSeenSettings }), /not allowed/);
  const hugePositions = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`${'p'.repeat(220)}${i}`, { t: 1, d: 2, at: 3 }]));
  await refused(forged.send('storage:set', { key: activityKeyFor('resumeVideos.positions', account), value: hugePositions }), /not allowed/);
  // Oversized seenPosts mutation (> 512 KiB) is refused on storage:mutate too.
  const hugeSeenMutation = Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`${'s'.repeat(220)}${i}`, 1000 + i]));
  await refused(forged.send('storage:mutate', { key: activityKeyFor('seenPosts', account), mutation: { seen: { add: hugeSeenMutation, at: 5000 } } }), /not allowed/);

  // An oversized fullSnapshot clears meta.snapshot so bridge.js does not delete omitted keys.
  forged.pushes.length = 0;
  await chrome.storage.local.set({
    [settingsKey]: { paused: false, customCss: 'body{}'.repeat(200) },
    [STORAGE_REVISIONS_KEY]: { __epoch: 'e2', __order: 2, [settingsKey]: 2 },
  });
  await settle();
  const trimmedPush = forged.pushes.find((message) => message.push === 'storage' && message.meta?.epoch === 'e2');
  assert.ok(trimmedPush, 'received trimmed push for new epoch');
  assert.equal(trimmedPush.meta.snapshot, false, 'trimmed snapshot does not mark itself exhaustive');
  assert.deepEqual(trimmedPush.data[settingsKey], { paused: false, customCss: 'body{}'.repeat(200) });

  // Two valid ~850 KiB settings records (shared + account) totaling >1.5 MiB must not brick storage:load.
  const dualChrome = fakeChrome({
    [settingsKey]: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`acct${i}`, 'a'.repeat(60000)])),
    settings: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`shared${i}`, 'b'.repeat(60000)])),
    [STORAGE_REVISIONS_KEY]: { __epoch: 'e1', __order: 1, [settingsKey]: 1 },
  });
  const dualWin = page(account);
  await startIsolated(dualWin, dualChrome);
  const dualLoaded = await forgedChannel(dualWin).send('storage:load', {});
  assert.equal(dualLoaded.ok, true, 'account settings load even when shared+account settings exceed 1.5 MiB');
  assert.ok(dualLoaded.result[settingsKey], 'account settings retained');
});

test('exportLists.friendsSnapshot enforces shape, 5000/384 KiB caps, account scoping, and private isolation', async () => {
  const account = '615000000000095';
  const other = '615000000000096';
  const ownKey = activityKeyFor('exportLists.friendsSnapshot', account);
  const otherKey = activityKeyFor('exportLists.friendsSnapshot', other);

  const chrome = fakeChrome();
  const win = page(account);
  await startIsolated(win, chrome);
  const forged = forgedChannel(win);

  const valid = { at: 1700000000000, list: [{ id: '101', name: 'Alice', link: '' }, { id: '102', name: 'Bob', link: 'https://www.facebook.com/bob' }] };
  const ok = await forged.send('storage:set', { key: ownKey, value: valid });
  assert.equal(ok.ok, true, 'valid snapshot accepted');
  assert.deepEqual(chrome.data[ownKey], valid);

  // Reject wrong account key, extra entry fields, >5000 entries, and >384 KiB payload.
  await refused(forged.send('storage:set', { key: otherKey, value: valid }), /not allowed/);
  await refused(forged.send('storage:set', { key: ownKey, value: { at: 1, list: [{ id: '1', name: 'A', link: '', extra: 1 }] } }), /not allowed/);
  const tooMany = { at: 1, list: Array.from({ length: 5001 }, (_, i) => ({ id: String(i), name: 'A', link: '' })) };
  await refused(forged.send('storage:set', { key: ownKey, value: tooMany }), /not allowed/);
  const tooBig = { at: 1, list: Array.from({ length: 2200 }, (_, i) => ({ id: String(i), name: 'N'.repeat(110), link: `https://www.facebook.com/${'u'.repeat(160)}` })) };
  assert.ok(Buffer.byteLength(JSON.stringify(tooBig)) > 393_216);
  await refused(forged.send('storage:set', { key: ownKey, value: tooBig }), /not allowed/);

  // Private browsing keeps friendsSnapshot in isolated memory only.
  const privChrome = fakeChrome({}, { incognito: true });
  const privWin = page(account);
  await startIsolated(privWin, privChrome);
  const priv = forgedChannel(privWin);
  const privWrite = await priv.send('storage:set', { key: ownKey, value: valid });
  assert.equal(privWrite.ok, true);
  assert.equal(privChrome.data[ownKey], undefined, 'private snapshot never persisted to chrome.storage');
  const privLoad = await priv.send('storage:load', {});
  assert.deepEqual(privLoad.result[ownKey], valid, 'private snapshot stays readable in-tab');
});
