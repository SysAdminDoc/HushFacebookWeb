// The extension's service worker (extension/background.js), run in a vm context with a stand-in
// for the chrome APIs and fetch, the way Chrome runs it as a classic script.

import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import vm from 'node:vm';
import { BUNDLE_TARGET } from '../scripts/manifest.mjs';
import { availableUpdate, UPDATE_KEY, updateStatus } from '../src/core/extension.js';
import { createMemoryStorage } from '../src/core/storage.js';
import * as HfwSchema from '../src/core/storage-schema.js';
import * as HfwWatched from '../src/core/watched.js';
import * as HfwSeen from '../src/core/seen.js';

const SOURCE = buildSync({
  entryPoints: [fileURLToPath(new URL('../extension/background.js', import.meta.url))],
  bundle: true,
  format: 'iife',
  target: BUNDLE_TARGET,
  minify: false,
  charset: 'utf8',
  write: false,
}).outputFiles[0].text;
const DAY = 24 * 60 * 60 * 1000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
};

// items: the browser's downloads, shared between workers to stand for one browser whose worker
// Chrome stopped and started again. finishes: state a new download is in once download() resolves.
// release: what GitHub answers. A release object, an Error (offline), { status, headers } (an
// error status), { body } (that text as the answer), { stallBody } (the body's reader), or a
// function of the fetch options that gives one of those. alarmSet false stands for the update alarm Chrome dropped.
// discardError: what tabs.update throws when it's given autoDiscardable (a browser without it).
// offscreen false stands for a browser with no offscreen documents (Firefox), and fbcdn false for
// an extension that doesn't hold Facebook's file server. offscreenStart: the document's answer
// to a start.
function worker({ version = '0.0.4', saved = {}, session = {}, release = null, tabs = {}, writeError = null, readError = null, badgeError = null, alarmSet = true, items = new Map(), finishes = 'in_progress', scheme = 'chrome-extension', discardError = null, gone = [], hold = null, offscreen = true, fbcdn = true, offscreenStart = () => ({ ok: true }) } = {}) {
  const data = structuredClone(saved);
  // badge: the button everywhere; tabButton: [tabId, badge or title] for one tab. toOffscreen:
  // the worker's messages to the offscreen document; opened and closed: that document's.
  const calls = { fetch: 0, badge: [], tabButton: [], alarms: [], created: [], activated: [], reloaded: [], sent: [], downloads: [], told: [], cancelled: [], erased: [], discardable: [], tabColor: [], toOffscreen: [], opened: [], closed: 0, permissions: [] };
  // The offscreen document: whether it's open, and the jobs it holds.
  const shown = { open: false, jobs: new Set() };
  const listeners = { updated: [], downloadChanged: [], messages: [], storageChanged: [], removed: [], alarm: [], installed: [], startup: [] };
  const tellStorage = (changes) => queueMicrotask(() => (
    listeners.storageChanged.forEach((listener) => listener(changes, 'local'))
  ));
  const chrome = {
    runtime: {
      id: 'hfw', getManifest: () => ({ version }), getURL: (path) => `${scheme}://hfw/${path}`, onMessage: { addListener: (fn) => listeners.messages.push(fn) },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) }, onStartup: { addListener: (fn) => listeners.startup.push(fn) },
      // Reaches every extension page, which here is the offscreen document alone.
      sendMessage: async (message) => {
        calls.toOffscreen.push(structuredClone(message));
        if (!shown.open) throw new Error('Could not establish connection. Receiving end does not exist.');
        if (message.type === 'start') {
          const answer = offscreenStart(message);
          if (answer?.ok) shown.jobs.add(message.job);
          return answer;
        }
        if (message.type === 'stop') {
          shown.jobs.delete(message.job);
          return { ok: true, remaining: shown.jobs.size };
        }
        return undefined;
      },
      ...(offscreen ? {
        getContexts: async ({ contextTypes, documentUrls }) => (
          shown.open && contextTypes.includes('OFFSCREEN_DOCUMENT') && documentUrls.includes(`${scheme}://hfw/offscreen.html`)
            ? [{ contextType: 'OFFSCREEN_DOCUMENT', documentUrl: `${scheme}://hfw/offscreen.html` }] : []
        ),
      } : {}),
    },
    ...(offscreen ? {
      offscreen: {
        createDocument: async (options) => {
          calls.opened.push(structuredClone(options));
          if (shown.open) throw new Error('Only a single offscreen document may be created.');
          shown.open = true;
        },
        closeDocument: async () => {
          if (!shown.open) throw new Error('No current offscreen document.');
          calls.closed++;
          shown.open = false;
          shown.jobs.clear();
        },
      },
    } : {}),
    permissions: {
      contains: async ({ origins }) => (calls.permissions.push(origins), fbcdn && JSON.stringify(origins) === '["https://*.fbcdn.net/*"]'),
    },
    storage: { local: {
      get: async (keys) => {
        if (readError) throw readError;
        const names = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(names.filter((key) => key in data).map((key) => [key, structuredClone(data[key])]));
      },
      set: async (items) => {
        if (writeError) throw writeError;
        const changes = {};
        for (const [key, value] of Object.entries(items)) {
          if (JSON.stringify(data[key]) !== JSON.stringify(value)) {
            changes[key] = { oldValue: structuredClone(data[key]), newValue: structuredClone(value) };
          }
          data[key] = structuredClone(value);
        }
        if (Object.keys(changes).length) tellStorage(changes);
      },
      remove: async (key) => {
        if (writeError) throw writeError;
        if (!Object.hasOwn(data, key)) return;
        const changes = { [key]: { oldValue: structuredClone(data[key]) } };
        delete data[key];
        tellStorage(changes);
      },
    }, session: {
      get: async (key) => (Object.hasOwn(session, key) ? { [key]: structuredClone(session[key]) } : {}),
      set: async (items) => void Object.assign(session, structuredClone(items)),
    }, onChanged: { addListener: (fn) => listeners.storageChanged.push(fn) } },
    action: {
      onClicked: { addListener() {} },
      setBadgeText: async ({ tabId, text }) => {
        if (badgeError && tabId === undefined) throw badgeError;
        if (tabId === undefined) calls.badge.push(text);
        else calls.tabButton.push([tabId, text]);
      },
      setTitle: async ({ tabId, title }) => void calls.tabButton.push([tabId, title]),
      setBadgeBackgroundColor: async ({ tabId, color }) => void (tabId !== undefined && calls.tabColor.push([tabId, color])),
      // The text every tab shares, which is all the worker reads.
      getBadgeText: async ({ tabId }) => (tabId === undefined ? calls.badge.at(-1) ?? '' : undefined),
    },
    alarms: {
      onAlarm: { addListener: (fn) => listeners.alarm.push(fn) },
      get: async () => (alarmSet ? { name: 'update-check' } : undefined),
      create: async (name, info) => void calls.alarms.push([name, info.when]),
    },
    tabs: {
      query: async () => Object.keys(tabs).map((id) => ({ id: Number(id) })),
      create: async ({ url }) => (calls.created.push(url), { id: 99 }),
      // The tab Chrome hands back. discardError 'ignored' stands for a browser that takes the
      // property and does nothing with it. gone: tab ids that are closed. hold: a promise the
      // answer waits on.
      update: async (id, { active, autoDiscardable }) => {
        if (active) calls.activated.push(id);
        if (autoDiscardable === undefined) return { id };
        if (discardError === 'ignored') return { id };
        if (discardError) throw discardError;
        if (gone.includes(id)) throw new Error(`No tab with id: ${id}.`);
        calls.discardable.push([id, autoDiscardable]);
        if (hold) await hold;
        return { id, autoDiscardable };
      },
      reload: async (id) => void calls.reloaded.push(id),
      sendMessage: async (id, message, options) => {
        calls.sent.push([id, message.type]);
        if (message.type === 'download-state') calls.told.push([id, structuredClone(message), structuredClone(options)]);
        if (!tabs[id]) throw new Error('Could not establish connection. Receiving end does not exist.');
      },
      onUpdated: { addListener: (fn) => listeners.updated.push(fn), removeListener: (fn) => listeners.updated.splice(listeners.updated.indexOf(fn), 1) },
      onRemoved: { addListener: (fn) => listeners.removed.push(fn) },
    },
    downloads: {
      download: async (options) => {
        calls.downloads.push(options);
        const id = 7 + items.size;
        items.set(id, { id, url: options.url, state: finishes, byExtensionId: 'hfw', startTime: new Date().toISOString() });
        return id;
      },
      search: async ({ id, url, startedAfter }) => [...items.values()]
        .filter((item) => !item.erased && (id === undefined || item.id === id) && (url === undefined || item.url === url)
          && (startedAfter === undefined || item.startTime > startedAfter))
        .map((item) => ({ ...item })),
      cancel: async (id) => {
        calls.cancelled.push(id);
        if (items.get(id)?.state !== 'in_progress') throw new Error('Download must be in progress');
        end(id, 'interrupted', 'USER_CANCELED');
      },
      // Takes a download off the browser's list. Like Chrome, an unfinished one would be cancelled.
      erase: async ({ id }) => {
        calls.erased.push([id, items.get(id)?.state]);
        if (items.has(id)) items.get(id).erased = true;
        return [id];
      },
      onChanged: { addListener: (fn) => listeners.downloadChanged.push(fn), removeListener() {} },
    },
  };
  // How the browser reports a download ending.
  const end = (id, state, error) => {
    Object.assign(items.get(id), { state, ...(error ? { error } : {}) });
    listeners.downloadChanged.forEach((fn) => fn({ id, state: { current: state }, ...(error ? { error: { current: error } } : {}) }));
  };
  let answer = release;
  const fetch = async (url, options) => {
    calls.fetch++;
    const given = typeof answer === 'function' ? await answer(options) : answer;
    if (given instanceof Error) throw given;
    const status = given?.status ?? (given === null ? 404 : 200);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(given?.headers ?? {}),
      json: async () => {
        if (given?.stallBody) return given.stallBody();
        return given?.body === undefined ? given : JSON.parse(given.body);
      },
    };
  };
  const context = vm.createContext({
    HfwSchema,
    HfwWatched,
    HfwSeen,
    chrome,
    crypto: globalThis.crypto,
    fetch,
    AbortController,
    URL,
    Date,
    structuredClone,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(SOURCE, context);
  return { context, chrome, data, calls, listeners, session, items, end, offscreenDocument: shown, setRelease: (next) => { answer = next; } };
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const RELEASES_LATEST = 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/latest';
// GitHub never answers, or answers and never finishes the body, until the worker gives up.
const stalled = (options) => new Promise((resolve, reject) => {
  options.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
});
const neverAnswers = (options) => stalled(options);
const bodyNeverEnds = (options) => ({ stallBody: () => stalled(options) });

test('a newer release is saved, lights the badge, and the page reads it as an update', async () => {
  const { context, data, calls } = worker({ release: { tag_name: 'v0.0.10', html_url: 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/tag/v0.0.10' } });
  const record = await context.checkForUpdate(1000);
  assert.equal(record.newer, true);
  assert.deepEqual(calls.badge, ['NEW']);
  assert.deepEqual(availableUpdate(createMemoryStorage(data)), { version: '0.0.10', url: 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/tag/v0.0.10' });
});

test('the same or an older release shows nothing', async () => {
  for (const tag of ['v0.0.4', '0.0.3', 'v0.0.4.0']) {
    const { context, data, calls } = worker({ release: { tag_name: tag } });
    await context.checkForUpdate(1000);
    assert.deepEqual(calls.badge, [''], tag);
    assert.equal(availableUpdate(createMemoryStorage(data)), null, tag);
  }
});

test('one check a day: a fresh record is reused without asking GitHub, and a new install asks again', async () => {
  const saved = { [UPDATE_KEY]: { at: 1000, current: '0.0.4', latest: '0.0.5', url: null, newer: true } };
  const fresh = worker({ saved, release: { tag_name: 'v0.0.6' } });
  await fresh.context.checkForUpdate(1000 + DAY - 1);
  assert.equal(fresh.calls.fetch, 0);
  assert.deepEqual(fresh.calls.badge, ['NEW']);

  const stale = worker({ saved, release: { tag_name: 'v0.0.6' } });
  await stale.context.checkForUpdate(1000 + DAY);
  assert.equal(stale.calls.fetch, 1);
  assert.equal(stale.data[UPDATE_KEY].latest, '0.0.6');

  const updated = worker({ version: '0.0.5', saved, release: { tag_name: 'v0.0.5' } });
  await updated.context.checkForUpdate(2000);
  assert.equal(updated.calls.fetch, 1, 'a new version of the extension checks at once');
  assert.deepEqual(updated.calls.badge, ['']);
});

test('a check that fails says how, keeps the release it knew lit, and tries again in 15 minutes', async () => {
  // Saved before checkedAt existed, so nothing says a check ever worked.
  const saved = { [UPDATE_KEY]: { at: 1, current: '0.0.4', latest: '0.0.5', url: null, newer: true } };
  const now = 1 + DAY * 2;
  for (const [release, state] of [
    [new Error('Failed to fetch'), 'offline'],
    [{ status: 403 }, 'rate-limited'],
    [{ status: 429 }, 'rate-limited'],
    [{ status: 500 }, 'failed'],
    [null, 'failed'],
    [{ tag_name: 'nightly' }, 'failed'],
    [{ tag_name: 7 }, 'failed'],
    [{ tag_name: `v${'1.'.repeat(20)}1` }, 'failed'],
    [{ body: '{"tag_name":' }, 'failed'],
    [{ body: 'null' }, 'failed'],
  ]) {
    const label = `${state} ${JSON.stringify(release) ?? release}`;
    const { context, data, calls } = worker({ saved, release });
    const record = await context.checkForUpdate(now);
    assert.deepEqual({ ...record }, {
      current: '0.0.4', latest: '0.0.5', url: null, newer: true,
      checkedAt: null, triedAt: now, state, failures: 1, nextAt: now + 15 * MINUTE, checking: null,
    }, label);
    assert.deepEqual({ ...data[UPDATE_KEY] }, { ...record }, label);
    assert.deepEqual(calls.badge, ['NEW'], label);
    assert.deepEqual(calls.alarms, [['update-check', now + 15 * MINUTE]], label);
    const shown = updateStatus(createMemoryStorage(data), '0.0.4', now);
    assert.equal(shown.state, state, label);
    assert.deepEqual(shown.update, { version: '0.0.5', url: RELEASES_LATEST }, label);
  }
});

test('failures back off to 15 minutes, an hour, four hours, then a day, and the next check that works starts over', async () => {
  const w = worker({ release: new Error('Failed to fetch') });
  let now = 10 * DAY;
  const waits = [];
  for (let i = 0; i < 5; i++) {
    const record = await w.context.checkForUpdate(now);
    waits.push(record.nextAt - now);
    now = record.nextAt;
  }
  assert.deepEqual(waits, [15 * MINUTE, HOUR, 4 * HOUR, DAY, DAY]);
  await w.context.checkForUpdate(now - 1);
  assert.equal(w.calls.fetch, 5, 'nothing is asked before its time');

  w.setRelease({ tag_name: 'v0.0.4', html_url: 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/tag/v0.0.4' });
  const back = await w.context.checkForUpdate(now);
  assert.equal(back.state, 'current');
  assert.equal(back.checkedAt, now);
  assert.equal(back.failures, 0);
  assert.equal(back.nextAt, now + DAY);
  assert.equal(updateStatus(createMemoryStorage(w.data), '0.0.4', now).state, 'current');
});

test("GitHub's Retry-After and rate limit reset only move the next check later, and never more than a day out", async () => {
  const now = 10 * DAY;
  for (const [headers, nextAt] of [
    [{ 'retry-after': '3600' }, now + HOUR],
    [{ 'retry-after': '5' }, now + 15 * MINUTE],
    [{ 'retry-after': new Date(now + 3 * HOUR).toUTCString() }, now + 3 * HOUR],
    [{ 'retry-after': '999999999' }, now + DAY],
    [{ 'retry-after': 'soon' }, now + 15 * MINUTE],
    [{ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((now + 2 * HOUR) / 1000) }, now + 2 * HOUR],
    [{ 'x-ratelimit-remaining': '12', 'x-ratelimit-reset': String((now + 2 * HOUR) / 1000) }, now + 15 * MINUTE],
  ]) {
    for (const status of [403, 429]) {
      const { context } = worker({ release: { status, headers } });
      const record = await context.checkForUpdate(now);
      assert.equal(record.state, 'rate-limited');
      assert.equal(record.nextAt, nextAt, `${status} ${JSON.stringify(headers)}`);
    }
  }
});

test('a check GitHub never answers, or never finishes answering, ends at the deadline as offline', async () => {
  for (const release of [neverAnswers, bodyNeverEnds]) {
    const w = worker({ release });
    const record = await w.context.checkForUpdate(5 * DAY, { deadline: 20 });
    assert.equal(record.state, 'offline', release.name);
    assert.equal(record.nextAt, 5 * DAY + 15 * MINUTE, release.name);
  }
});

test('while a check runs the record says so, and the page stops believing it after half a minute', async () => {
  const answer = deferred();
  const w = worker({ release: () => answer.promise });
  const now = 5 * DAY;
  const running = w.context.checkForUpdate(now);
  await settle();
  assert.equal(w.data[UPDATE_KEY].checking, now);
  const page = (at) => updateStatus(createMemoryStorage(w.data), '0.0.4', at);
  assert.equal(page(now + 1000).checking, true);
  assert.equal(page(now + 30 * 1000).checking, false, 'one Chrome cut off never finishes');
  assert.equal(page(now - 1000).checking, false, 'nor does one from the future');
  answer.resolve({ tag_name: 'v0.0.5' });
  assert.equal((await running).state, 'newer');
  assert.equal(w.data[UPDATE_KEY].checking, null);
  assert.equal(page(now + 1000).checking, false);
});

test('Check now asks at once, but not again within two minutes, not while GitHub asked for a pause, and never twice at the same time', async () => {
  const now = Date.now();
  const record = { current: '0.0.4', latest: '0.0.4', url: null, newer: false, checkedAt: now - HOUR, triedAt: now - 3 * MINUTE, state: 'current', failures: 0, nextAt: now - HOUR + DAY, checking: null };
  const w = worker({ saved: { [UPDATE_KEY]: record }, release: { tag_name: 'v0.0.4' } });
  const both = await Promise.all([ask(w, { type: 'update:check' }), ask(w, { type: 'update:check' })]);
  assert.deepEqual(both.map((answer) => answer.result.asked), [true, true]);
  assert.equal(w.calls.fetch, 1, 'two clicks at once ask GitHub once');
  assert.equal((await ask(w, { type: 'update:check' })).result.asked, false, 'the second click a moment later waits');
  assert.equal(w.calls.fetch, 1);

  const paused = worker({ saved: { [UPDATE_KEY]: { ...record, state: 'rate-limited', triedAt: now - 10 * MINUTE, nextAt: now + 30 * MINUTE } }, release: { tag_name: 'v0.0.4' } });
  assert.deepEqual({ ...(await ask(paused, { type: 'update:check' })).result }, { asked: false, nextAt: now + 30 * MINUTE });
  assert.equal(paused.calls.fetch, 0);

  const failed = worker({ saved: { [UPDATE_KEY]: { ...record, state: 'offline', failures: 3, nextAt: now + 4 * HOUR } }, release: { tag_name: 'v0.0.4' } });
  assert.equal((await ask(failed, { type: 'update:check' })).result.asked, true, "a back-off after failures doesn't hold up a click");
  assert.equal(failed.data[UPDATE_KEY].state, 'current');
});

test('a clock set back past the last check asks again instead of waiting for a day it already counted', async () => {
  const now = 5 * DAY;
  const record = { current: '0.0.4', latest: '0.0.4', url: null, newer: false, checkedAt: now + 2 * DAY, triedAt: now + 2 * DAY, state: 'current', failures: 0, nextAt: now + 3 * DAY, checking: null };
  const w = worker({ saved: { [UPDATE_KEY]: record }, release: { tag_name: 'v0.0.4' } });
  const after = await w.context.checkForUpdate(now);
  assert.equal(w.calls.fetch, 1);
  assert.equal(after.triedAt, now);
  assert.equal(after.nextAt, now + DAY);
});

test('a worker Chrome started again books the next check from the record, and asks nothing as it starts', async () => {
  const now = Date.now();
  const record = { current: '0.0.4', latest: null, url: null, newer: false, checkedAt: null, triedAt: now - MINUTE, state: 'offline', failures: 1, nextAt: now + 10 * MINUTE, checking: null };
  const resumed = worker({ alarmSet: false, saved: { [UPDATE_KEY]: record } });
  await settle();
  assert.deepEqual(resumed.calls.alarms, [['update-check', now + 10 * MINUTE]]);
  assert.equal(resumed.calls.fetch, 0);

  for (const saved of [{}, { [UPDATE_KEY]: { ...record, nextAt: now - HOUR } }, { [UPDATE_KEY]: { ...record, current: '0.0.3' } }]) {
    const soon = worker({ alarmSet: false, saved });
    await settle();
    assert.equal(soon.calls.alarms.length, 1, JSON.stringify(saved));
    const [[name, when]] = soon.calls.alarms;
    assert.equal(name, 'update-check');
    assert.ok(when >= now + MINUTE && when <= Date.now() + MINUTE, `due ones go a minute out: ${JSON.stringify(saved)}`);
  }

  const kept = worker({ saved: { [UPDATE_KEY]: record } });
  await settle();
  assert.deepEqual(kept.calls.alarms, [], 'an alarm Chrome kept is left alone');
});

test("storage or a badge the browser refuses doesn't stop a check or lose the next one", async () => {
  const broken = worker({ writeError: new Error('QUOTA_BYTES quota exceeded'), badgeError: new Error('No tab'), release: { tag_name: 'v0.0.5' } });
  const record = await broken.context.checkForUpdate(5 * DAY);
  assert.equal(record.state, 'newer');
  assert.deepEqual(broken.calls.alarms, [['update-check', 6 * DAY]]);

  const unreadable = worker({ readError: new Error('storage is unavailable'), release: { tag_name: 'v0.0.5' } });
  assert.equal(await unreadable.context.checkForUpdate(5 * DAY), null);
  assert.equal(unreadable.calls.fetch, 0, "without the record it can't tell when it last asked");
  assert.deepEqual(unreadable.calls.alarms, [['update-check', 5 * DAY + 15 * MINUTE]]);

  const woken = worker({ alarmSet: false, readError: new Error('storage is unavailable') });
  await settle();
  assert.equal(woken.calls.alarms.length, 1, 'a worker that starts without storage still books a check');
  woken.listeners.alarm.forEach((listener) => listener({ name: 'update-check' }));
  await settle();
  assert.equal(woken.calls.fetch, 0);
});

test('General reads how the last check went, skips a record made for another version, and an old record still shows a newer release', () => {
  const read = (record, now = 100) => updateStatus(createMemoryStorage({ [UPDATE_KEY]: record }), '0.0.4', now);
  const record = { current: '0.0.4', latest: '0.0.5', url: null, newer: true, checkedAt: 10, triedAt: 20, state: 'offline', failures: 1, nextAt: 30, checking: null };
  assert.deepEqual(read(record), { state: 'offline', update: { version: '0.0.5', url: RELEASES_LATEST }, checking: false, checkedAt: 10, triedAt: 20, nextAt: 30 });
  const nothing = { state: 'waiting', update: null, checking: false, checkedAt: null, triedAt: null, nextAt: null };
  assert.deepEqual(read({ ...record, current: '0.0.3' }), nothing, 'made before this version was installed');
  assert.deepEqual(updateStatus(createMemoryStorage(), '0.0.4'), nothing);
  assert.equal(read({ at: 5, current: '0.0.4', latest: '0.0.5', url: null, newer: true }).state, 'newer');
  assert.equal(read({ at: 5, current: '0.0.4', latest: null, url: null, newer: false }).state, 'waiting', "an old record doesn't say whether its check worked");
  assert.equal(availableUpdate(createMemoryStorage({ [UPDATE_KEY]: { ...record, current: '0.0.3' } }), '0.0.4'), null, 'no toast for a release found before this version');
});

test("the page only links to this repo's releases", () => {
  const record = (url) => createMemoryStorage({ [UPDATE_KEY]: { latest: '0.0.9', newer: true, url } });
  assert.equal(availableUpdate(record('https://evil.example/x')).url, 'https://github.com/SysAdminDoc/HushFacebookWeb/releases/latest');
  assert.equal(availableUpdate(createMemoryStorage({ [UPDATE_KEY]: { latest: '<b>', newer: true } })), null);
});

test('the toolbar button opens settings on Facebook, reloads a tab without the script, and opens Facebook from elsewhere', async () => {
  const { context, calls, listeners } = worker({ tabs: { 1: true } });
  assert.equal(await context.openSettings({ id: 1, index: 0, url: 'https://www.facebook.com/groups/feed/' }), 'opened');
  assert.equal(await context.openSettings({ id: 2, index: 1, url: 'https://web.facebook.com/' }), 'reloaded');
  assert.deepEqual(calls.reloaded, [2]);
  assert.deepEqual(listeners.updated, [], 'nothing listens to every tab');
  assert.equal(await context.openSettings({ id: 3, index: 4, url: 'https://example.com/' }), 'new tab');
  assert.equal(await context.openSettings({ id: 4, index: 5, url: undefined }), 'new tab');
  assert.deepEqual(calls.created, ['https://www.facebook.com/', 'https://www.facebook.com/']);
  assert.equal(await context.openSettings({ id: 5, index: 0, url: 'https://www.facebook.com.evil.example/' }), 'new tab');
});

test('downloads take only Facebook files and answer once the browser has them', async () => {
  const { context, calls } = worker();
  await assert.rejects(context.save({ url: 'https://example.com/a.jpg', name: 'a.jpg' }), /not a Facebook file/);
  await assert.rejects(context.save({ url: 'http://scontent.xx.fbcdn.net/a.jpg', name: 'a.jpg' }), /not a Facebook file/);
  const answer = await context.save({ url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'Pat photo.jpg' });
  assert.deepEqual(JSON.parse(JSON.stringify(calls.downloads)), [{ url: 'https://scontent.xx.fbcdn.net/v/a.jpg', filename: 'Pat photo.jpg', saveAs: false, conflictAction: 'uniquify' }]);
  assert.deepEqual({ ...answer }, { id: 7, state: 'in_progress' });
});

const KEY = '0f8e2a52-6a51-4c39-9d3b-0e9c3b0d6a11';
const OTHER_KEY = '8b1c7d2e-3f40-4a5b-9c6d-7e8f9a0b1c2d';

test('seen history additions and clears commit atomically across tabs and worker restart', async () => {
  const key = 'seenPosts@signed-out';
  const clearKey = 'seenPostsCleared@signed-out';
  const current = worker();
  const operation = (seen) => ({ type: 'storage:mutate', key, mutation: { seen } });
  const replies = await Promise.all([
    answerOf(current, operation({ add: { a: 100 }, at: 200 }), topFrame(1)),
    answerOf(current, operation({ add: { b: 150, a: 120 }, at: 200 }), topFrame(2)),
  ]);
  assert.ok(replies.every((reply) => reply.ok));
  assert.deepEqual(current.data[key], { b: 150, a: 100 });
  assert.equal(HfwSeen.seenTime(current.data[clearKey]), 0);
  await answerOf(current, operation({ clear: 200, at: 200 }));
  const restarted = worker({ saved: current.data });
  await answerOf(restarted, operation({ add: { a: 100, equal: 200, after: 201 }, at: 201 }));
  assert.deepEqual(restarted.data[key], { after: 201 });
  assert.equal(HfwSeen.seenTime(restarted.data[clearKey]), 200);
  const revisions = restarted.data['hushfacebookWeb.storageRevisions'];
  assert.equal(revisions[key], revisions[clearKey], 'map and tombstone have one commit revision');
  assert.equal((await answerOf(restarted, operation({ add: { bad: -1 }, at: 200 })))?.ok, false);
});
const photoDownload = (key = KEY, url = 'https://scontent.xx.fbcdn.net/v/a.jpg') => ({ type: 'download', url, name: 'Pat photo.jpg', key });
const recordsOf = (session) => session['hushfacebookWeb.downloads'] ?? {};

// The worker's answers come from its own realm, so they're copied out before comparing.
const answerOf = async (...through) => JSON.parse(JSON.stringify(await ask(...through)));
test('a download longer than any answer counts only once the browser says complete, and the page that asked hears it', async () => {
  const current = worker({ tabs: { 1: true } });
  const answer = await answerOf(current, photoDownload());
  assert.deepEqual(answer, { ok: true, result: { id: 7, state: 'in_progress' } }, 'the answer comes as soon as the browser has it');
  assert.deepEqual(Object.keys(recordsOf(current.session)), [KEY], 'kept where a restarted worker finds it');
  assert.deepEqual(current.calls.told, []);
  current.end(7, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.told, [[1, { type: 'download-state', key: KEY, state: 'complete' }, { documentId: 'document-1' }]]);
  assert.deepEqual(recordsOf(current.session), {});

  // A late interruption, the network dropping minutes in, reaches the page as a failure.
  await answerOf(current, photoDownload(OTHER_KEY));
  current.end(8, 'interrupted', 'NETWORK_FAILED');
  await settle();
  await settle();
  assert.deepEqual(current.calls.told[1][1], { type: 'download-state', key: OTHER_KEY, state: 'interrupted', error: 'NETWORK_FAILED' });
});

test('a download that ends before its id is written down is reported in the answer itself', async () => {
  const current = worker({ tabs: { 1: true }, finishes: 'complete' });
  assert.deepEqual(await answerOf(current, photoDownload()), { ok: true, result: { id: 7, state: 'complete' } });
  current.end(7, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.told, [], 'the page is told once, by the answer');
  assert.deepEqual(recordsOf(current.session), {});
});

test('a worker Chrome stopped and started again still tells the page, and the same request again starts nothing new', async () => {
  const session = {};
  const items = new Map();
  const first = worker({ tabs: { 1: true }, session, items });
  assert.equal((await answerOf(first, photoDownload())).result.state, 'in_progress');

  // The isolated half asks again when the worker went away before answering.
  const second = worker({ tabs: { 1: true }, session, items });
  assert.deepEqual(await answerOf(second, photoDownload()), { ok: true, result: { id: 7, state: 'in_progress' } });
  assert.equal(first.calls.downloads.length + second.calls.downloads.length, 1, 'one download for one key');
  second.end(7, 'complete');
  await settle();
  await settle();
  assert.deepEqual(second.calls.told.map(([tab, message]) => [tab, message.key, message.state]), [[1, KEY, 'complete']]);

  // Stopped between asking Chrome and writing down the id: the record has no id yet.
  const third = worker({ tabs: { 1: true }, session, items });
  items.set(20, { id: 20, url: 'https://scontent.xx.fbcdn.net/v/b.jpg', state: 'in_progress', byExtensionId: 'hfw', startTime: new Date(Date.now() + 5).toISOString() });
  session['hushfacebookWeb.downloads'] = { [OTHER_KEY]: { tab: 1, document: 'document-1', url: 'https://scontent.xx.fbcdn.net/v/b.jpg', at: Date.now() } };
  assert.deepEqual(await answerOf(third, photoDownload(OTHER_KEY, 'https://scontent.xx.fbcdn.net/v/b.jpg')), { ok: true, result: { id: 20, state: 'in_progress' } });
  assert.equal(third.calls.downloads.length, 0, 'it took up the download already going');
});

test('a download whose id the worker never wrote down ends right whether its page asks again or not', async () => {
  const session = {};
  const items = new Map();
  const url = 'https://scontent.xx.fbcdn.net/v/b.jpg';
  const at = Date.now();
  const going = (id, by = 'hfw') => items.set(id, { id, url, state: 'in_progress', byExtensionId: by, startTime: new Date(at + id).toISOString() });
  const current = worker({ tabs: { 1: true, 2: true, 3: true }, session, items });
  const told = () => current.calls.told.map(([tab, message]) => [tab, message.key, message.state]);
  // Stopped between asking Chrome and writing down the id, for a private window's save.
  going(20);
  session['hushfacebookWeb.downloads'] = { [KEY]: { tab: 1, document: 'document-1', url, at, secret: true } };
  // Another extension's download of the same file isn't it.
  going(21, 'someone-else');
  current.end(21, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased, []);
  current.end(20, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased, [[20, 'complete']], 'off the list');
  assert.deepEqual(told(), [[1, KEY, 'complete']], 'and the page hears it');
  // The page's own ask again, reaching the worker after the end did, gets that end and no
  // second file.
  assert.deepEqual(await answerOf(current, photoDownload(KEY, url)), { ok: true, result: { id: 20, state: 'complete' } });
  assert.equal(current.calls.downloads.length, 0, 'one file for one save');
  assert.deepEqual(recordsOf(session), {});

  // A page that doesn't ask again: its end is let go when the tab closes.
  going(22);
  session['hushfacebookWeb.downloads'] = { [OTHER_KEY]: { tab: 2, document: 'document-2', url, at, secret: true } };
  current.end(22, 'interrupted', 'NETWORK_FAILED');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased.at(-1), [22, 'interrupted']);
  assert.deepEqual(told().at(-1), [2, OTHER_KEY, 'interrupted']);
  current.listeners.removed.forEach((fn) => fn(2));
  await settle();
  await settle();
  assert.deepEqual(recordsOf(session), {});

  // The private window closed before it ended.
  going(23);
  session['hushfacebookWeb.downloads'] = { [KEY]: { tab: 3, document: 'document-3', url, at, secret: true } };
  current.listeners.removed.forEach((fn) => fn(3));
  await settle();
  await settle();
  current.end(23, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased.at(-1), [23, 'complete']);
  assert.equal(current.calls.told.length, 2, 'a closed page hears nothing');
  assert.deepEqual(recordsOf(session), {});
});

// A save the extension fetches itself (Chrome): a JPEG's address, or a video's picture and sound.
const PHOTO_ADDRESS = 'https://scontent.xx.fbcdn.net/v/a.jpg?stp=dst-jpg';
const PICTURE = 'https://video.xx.fbcdn.net/v/p.mp4';
const SOUND = 'https://video.xx.fbcdn.net/v/s.mp4';
const fetchPhoto = (key = KEY, url = PHOTO_ADDRESS) => ({ type: 'fetch-save', url, name: 'Pat photo.jpg', key, byteLimit: 750e6 });
const fetchVideo = (key = KEY, parts = [PICTURE, SOUND]) => ({ type: 'fetch-save', parts, name: 'Pat video 1234 720p.mp4', key, byteLimit: 750e6 });
// The offscreen document, as Chrome describes the sender of its reports.
const offscreenPage = { id: 'hfw', url: 'chrome-extension://hfw/offscreen.html', origin: 'chrome-extension://hfw' };
const OWN_BLOB = 'blob:chrome-extension://hfw/5d3e1c2b-8a4f-4b6e-9c0d-1e2f3a4b5c6d';
const startsOf = (calls) => calls.toOffscreen.filter((message) => message.type === 'start');
const stopsOf = (calls) => calls.toOffscreen.filter((message) => message.type === 'stop').map((message) => message.job);
const settled = async () => {
  for (let i = 0; i < 10; i++) await settle();
};

test("a page's fetch-save takes only Facebook's file server addresses, never a blob: or data: one", async () => {
  const current = worker({ tabs: { 1: true } });
  // A page of its own for each address, so the eight-a-window allowance doesn't answer first.
  let page = 10;
  for (const url of [
    'https://example.com/a.jpg',
    'http://scontent.xx.fbcdn.net/v/a.jpg',
    'https://scontent.xx.fbcdn.net.example.com/v/a.jpg',
    OWN_BLOB,
    'blob:https://www.facebook.com/5d3e1c2b-8a4f-4b6e-9c0d-1e2f3a4b5c6d',
    'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  ]) {
    assert.deepEqual(await answerOf(current, fetchPhoto(KEY, url), topFrame(page)), { ok: false, error: 'that address is not a Facebook file' }, url);
    assert.deepEqual(await answerOf(current, fetchVideo(KEY, [PICTURE, url]), topFrame(page++)), { ok: false, error: 'that address is not a Facebook file' }, url);
  }
  // Shapes no save has: a name that isn't the file's kind, more than a picture and a sound, a
  // limit past the largest, an address and parts at once, or anything extra.
  for (const message of [
    { ...fetchPhoto(), name: 'Pat photo.png' },
    { ...fetchVideo(), name: 'Pat video.jpg' },
    fetchVideo(KEY, [PICTURE, SOUND, SOUND]),
    fetchVideo(KEY, []),
    { ...fetchPhoto(), byteLimit: 750e6 + 1 },
    { ...fetchPhoto(), byteLimit: 0 },
    { ...fetchPhoto(), parts: [PICTURE] },
    { ...fetchPhoto(), href: OWN_BLOB },
    { ...fetchPhoto(), key: 'short' },
  ]) {
    assert.deepEqual(await answerOf(current, message), { ok: false, error: 'that extension request is not allowed' }, JSON.stringify(message));
  }
  assert.deepEqual([current.calls.opened, current.calls.toOffscreen, current.calls.downloads], [[], [], []]);
  assert.deepEqual(recordsOf(current.session), {});

  // The real thing starts.
  assert.deepEqual(await answerOf(current, fetchPhoto()), { ok: true, result: { state: 'fetching' } });
  assert.equal(startsOf(current.calls).length, 1);
});

test('a fetch-save runs in one offscreen document, and the browser saves the blob: address that document hands back', async () => {
  const current = worker({ tabs: { 1: true } });
  assert.deepEqual(await answerOf(current, fetchPhoto()), { ok: true, result: { state: 'fetching' } });
  assert.deepEqual(JSON.parse(JSON.stringify(current.calls.permissions)), [['https://*.fbcdn.net/*']]);
  assert.deepEqual(current.calls.opened.map(({ url, reasons }) => [url, reasons]), [['offscreen.html', ['BLOBS']]]);
  const [photo] = startsOf(current.calls);
  assert.deepEqual({ ...photo, job: typeof photo.job }, { target: 'hushfacebook-web:offscreen', type: 'start', job: 'string', url: PHOTO_ADDRESS, byteLimit: 750e6 });
  const record = recordsOf(current.session)[KEY];
  assert.deepEqual([record.tab, record.document, record.job, record.url, record.id], [1, 'document-1', photo.job, undefined, undefined]);

  // A second save shares the open document, and the same key asked again starts nothing.
  assert.deepEqual(await answerOf(current, fetchVideo(OTHER_KEY)), { ok: true, result: { state: 'fetching' } });
  assert.deepEqual(await answerOf(current, fetchPhoto()), { ok: true, result: { state: 'fetching' } });
  assert.equal(current.calls.opened.length, 1, 'never a second document');
  const starts = startsOf(current.calls);
  assert.equal(starts.length, 2);
  assert.deepEqual(starts[1].parts, [PICTURE, SOUND]);
  assert.equal((await answerOf(current, fetchPhoto(), topFrame(2))).ok, false, "another page can't take up a key it didn't make");

  // Only the document can say the file is ready, and only with this extension's own blob: address.
  for (const sender of [topFrame(), { ...offscreenPage, url: 'chrome-extension://hfw/popup.html' }, { ...offscreenPage, id: 'another' }, { id: 'hfw', url: 'https://www.facebook.com/' }]) {
    await ask(current, { type: 'offscreen:done', job: photo.job, href: OWN_BLOB }, sender);
  }
  for (const href of [PHOTO_ADDRESS, 'blob:https://www.facebook.com/5d3e1c2b-8a4f-4b6e-9c0d-1e2f3a4b5c6d', 'blob:chrome-extension://another/5d3e1c2b', 'data:image/jpeg;base64,AAAA']) {
    assert.equal((await answerOf(current, { type: 'offscreen:done', job: photo.job, href }, offscreenPage)).ok, false, href);
  }
  assert.deepEqual(current.calls.downloads, []);

  assert.deepEqual(await answerOf(current, { type: 'offscreen:done', job: photo.job, href: OWN_BLOB }, offscreenPage), { ok: true });
  assert.deepEqual(JSON.parse(JSON.stringify(current.calls.downloads)), [{ url: OWN_BLOB, filename: 'Pat photo.jpg', saveAs: false, conflictAction: 'uniquify' }]);
  assert.equal(recordsOf(current.session)[KEY].id, 7);
  assert.deepEqual(await answerOf(current, fetchPhoto()), { ok: true, result: { id: 7, state: 'in_progress' } }, 'asked again, the page hears about the download');

  // The download ends: its page hears, and the document lets go of the file. It closes once the
  // other save is over too.
  current.end(7, 'complete');
  await settled();
  assert.deepEqual(current.calls.told.map(([tab, message]) => [tab, message]), [[1, { type: 'download-state', key: KEY, state: 'complete' }]]);
  assert.deepEqual(stopsOf(current.calls), [photo.job]);
  assert.equal(current.calls.closed, 0, 'the video is still being fetched');
  await answerOf(current, { type: 'offscreen:done', job: starts[1].job, href: `${OWN_BLOB}0` }, offscreenPage);
  current.end(8, 'complete');
  await settled();
  assert.deepEqual(stopsOf(current.calls), [photo.job, starts[1].job]);
  assert.equal(current.calls.closed, 1);
  assert.deepEqual(recordsOf(current.session), {});
});

test('cancelling a fetch-save stops the offscreen fetch, or the download once the browser has it', async () => {
  const current = worker({ tabs: { 1: true } });
  await answerOf(current, fetchPhoto());
  const [first] = startsOf(current.calls);
  assert.deepEqual(await answerOf(current, { type: 'download:cancel', key: KEY }, topFrame(2)), { ok: true, result: { cancelled: false } }, 'only its own page');
  assert.deepEqual(await answerOf(current, { type: 'download:cancel', key: KEY }), { ok: true, result: { cancelled: true } });
  await settled();
  assert.deepEqual(stopsOf(current.calls), [first.job]);
  assert.equal(current.calls.closed, 1);
  // The file arriving after the cancel is let go of, and never saved.
  await answerOf(current, { type: 'offscreen:done', job: first.job, href: OWN_BLOB }, offscreenPage);
  await settled();
  assert.deepEqual(current.calls.downloads, []);

  await answerOf(current, fetchPhoto());
  const second = startsOf(current.calls)[1];
  assert.equal(current.calls.opened.length, 2, 'opened again for the next save');
  await answerOf(current, { type: 'offscreen:done', job: second.job, href: OWN_BLOB }, offscreenPage);
  assert.deepEqual(await answerOf(current, { type: 'download:cancel', key: KEY }), { ok: true, result: { cancelled: true } });
  await settled();
  assert.deepEqual(current.calls.cancelled, [7]);
  assert.ok(stopsOf(current.calls).includes(second.job));
  assert.deepEqual(current.calls.told, [], 'a page that cancelled already knows');
  assert.deepEqual(recordsOf(current.session), {});
});

test('a fetch-save that fails tells its page, final when the page would fail the same way, and a closed page stops it', async () => {
  const current = worker({ tabs: { 1: true } });
  await answerOf(current, fetchVideo());
  await answerOf(current, fetchPhoto(OTHER_KEY));
  const [video, photo] = startsOf(current.calls);
  assert.deepEqual(await answerOf(current, { type: 'offscreen:failed', job: video.job, error: 'it went past the transfer limit. Try a lower quality', final: true }, offscreenPage), { ok: true });
  assert.deepEqual(await answerOf(current, { type: 'offscreen:failed', job: photo.job, error: 'the server answered 403' }, offscreenPage), { ok: true });
  await settled();
  assert.deepEqual(current.calls.told.map(([tab, message, options]) => [tab, message, options]), [
    [1, { type: 'download-state', key: KEY, state: 'failed', error: 'it went past the transfer limit. Try a lower quality', final: true }, { documentId: 'document-1' }],
    [1, { type: 'download-state', key: OTHER_KEY, state: 'failed', error: 'the server answered 403' }, { documentId: 'document-1' }],
  ]);
  assert.deepEqual(recordsOf(current.session), {});

  await answerOf(current, fetchPhoto());
  const third = startsOf(current.calls)[2];
  current.listeners.removed.forEach((fn) => fn(1));
  await settled();
  assert.ok(stopsOf(current.calls).includes(third.job), 'nothing left to save it for');
  assert.deepEqual(recordsOf(current.session), {});
});

test("a fetch-save the browser is saving when its page closes still lets go of the document's file when the download ends", async () => {
  const current = worker({ tabs: { 1: true } });
  await answerOf(current, fetchPhoto());
  const [photo] = startsOf(current.calls);
  await answerOf(current, { type: 'offscreen:done', job: photo.job, href: OWN_BLOB }, offscreenPage);
  current.listeners.removed.forEach((fn) => fn(1));
  await settled();
  assert.deepEqual(stopsOf(current.calls), [], 'the browser is still reading the file');
  assert.deepEqual([recordsOf(current.session)[KEY]?.tab, recordsOf(current.session)[KEY]?.id], [null, 7]);
  current.end(7, 'complete');
  await settled();
  assert.deepEqual(stopsOf(current.calls), [photo.job]);
  assert.equal(current.calls.closed, 1);
  assert.deepEqual(current.calls.told, [], 'no page left to tell');
  assert.deepEqual(recordsOf(current.session), {});
});

test("without offscreen documents (Firefox), Facebook's file server or a document that starts, a fetch-save is refused and leaves nothing behind", async () => {
  const firefox = worker({ tabs: { 1: true }, offscreen: false, scheme: 'moz-extension' });
  assert.equal((await answerOf(firefox, fetchPhoto())).ok, false);
  const unpermitted = worker({ tabs: { 1: true }, fbcdn: false });
  assert.equal((await answerOf(unpermitted, fetchPhoto())).ok, false);
  assert.deepEqual(unpermitted.calls.opened, []);
  const broken = worker({ tabs: { 1: true }, offscreenStart: () => undefined });
  assert.equal((await answerOf(broken, fetchPhoto())).ok, false);
  for (const current of [firefox, unpermitted, broken]) assert.deepEqual(recordsOf(current.session), {});
  await settled();
  assert.equal(broken.calls.closed, 1, 'the document that never started closes');
});

test('fetch-saves and downloads share the eight a window each page gets', async () => {
  const current = worker();
  const key = (n) => `key-${String(n).padStart(4, '0')}`;
  const saving = await Promise.all(Array.from({ length: 8 }, (_, n) => ask(current, n % 2 ? fetchPhoto(key(n)) : photoDownload(key(n)))));
  for (const answer of saving) assert.equal(answer.ok, true);
  const ninth = await ask(current, fetchPhoto(key(8)));
  assert.match(ninth.error, /too many extension requests/);
  assert.equal(startsOf(current.calls).length, 4);
});

test('only the page that started a download can cancel it, and cancelling calls the browser', async () => {
  const current = worker({ tabs: { 1: true, 2: true } });
  await answerOf(current, photoDownload());
  assert.deepEqual(await answerOf(current, { type: 'download:cancel', key: KEY }, topFrame(2)), { ok: true, result: { cancelled: false } });
  assert.deepEqual(current.calls.cancelled, []);
  assert.deepEqual(await answerOf(current, { type: 'download:cancel', key: KEY }), { ok: true, result: { cancelled: true } });
  assert.deepEqual(current.calls.cancelled, [7]);
  await settle();
  await settle();
  assert.deepEqual(current.calls.told, [], 'a page that cancelled already knows');
  assert.equal(current.items.get(7).state, 'interrupted');
  assert.deepEqual(await answerOf(current, photoDownload(KEY)), { ok: true, result: { id: 8, state: 'in_progress' } }, 'a cancelled key is free again');
  assert.equal((await answerOf(current, photoDownload(KEY), topFrame(2))).ok, false, "another page can't take up a key it didn't make");
});

test('a closed page leaves its download to the browser and its record goes', async () => {
  const current = worker({ tabs: { 1: true } });
  await answerOf(current, photoDownload());
  current.listeners.removed.forEach((fn) => fn(1));
  await settle();
  await settle();
  assert.deepEqual(recordsOf(current.session), {});
  current.end(7, 'complete');
  await settle();
  assert.deepEqual(current.calls.told, []);
  assert.deepEqual(current.calls.cancelled, [], 'the file still saves');
});

// A tab in a private window, as the browser describes the sender.
const privateFrame = (id = 1) => {
  const sender = topFrame(id);
  return { ...sender, tab: { ...sender.tab, incognito: true } };
};

test("in Chrome a private window's download comes off the browser's list once it ends, and the file stays", async () => {
  const current = worker({ tabs: { 1: true, 2: true, 3: true } });
  await answerOf(current, photoDownload(), privateFrame(1));
  assert.equal(Object.hasOwn(current.calls.downloads[0], 'incognito'), false, 'Chrome has no such option and would refuse it');
  assert.deepEqual(current.calls.erased, [], 'still going, and erasing would cancel it');
  current.end(7, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased, [[7, 'complete']]);
  assert.equal(current.calls.told.length, 1, 'the page still hears it saved');

  // Ended before its id was written down, cancelled, or still going when the window closed.
  const quick = worker({ tabs: { 1: true }, finishes: 'complete' });
  await answerOf(quick, photoDownload(), privateFrame(1));
  assert.deepEqual(quick.calls.erased, [[7, 'complete']]);
  await answerOf(current, photoDownload(OTHER_KEY), privateFrame(2));
  await answerOf(current, { type: 'download:cancel', key: OTHER_KEY }, privateFrame(2));
  await settle();
  assert.deepEqual(current.calls.erased.at(-1), [8, 'interrupted']);
  await answerOf(current, photoDownload(KEY), privateFrame(3));
  current.listeners.removed.forEach((fn) => fn(3));
  await settle();
  await settle();
  current.end(9, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased.at(-1), [9, 'complete']);
  assert.equal(current.calls.told.length, 1, 'a closed page hears nothing');
  assert.deepEqual(recordsOf(current.session), {});

  // A normal window's download stays on the list.
  const normal = worker({ tabs: { 1: true } });
  await answerOf(normal, photoDownload());
  normal.end(7, 'complete');
  await settle();
  await settle();
  assert.deepEqual(normal.calls.erased, []);
});

test("in Firefox a private window's download is filed with that window", async () => {
  const current = worker({ tabs: { 1: true }, scheme: 'moz-extension' });
  await answerOf(current, photoDownload(), privateFrame(1));
  await answerOf(current, photoDownload(OTHER_KEY));
  assert.deepEqual(current.calls.downloads.map((options) => options.incognito), [true, undefined]);
  current.end(7, 'complete');
  await settle();
  await settle();
  assert.deepEqual(current.calls.erased, [], 'Firefox keeps it out of the normal list itself');
});

test('downloads refuse a file name with a control character or a path in it', async () => {
  const { context, calls } = worker();
  const url = 'https://scontent.xx.fbcdn.net/v/a.jpg';
  // Chromium's IsFilenameLegal refuses every control and format character and noncharacter.
  for (const code of [0x00, 0x1f, 0x7f, 0x9f, 0x202e, 0x600, 0x110bd, 0xfdd0, 0xfffe, 0x10ffff]) {
    await assert.rejects(context.save({ url, name: `Pat${String.fromCodePoint(code)}photo.jpg` }), /not safe/, `U+${code.toString(16)}`);
  }
  // And whitespace, dots and tildes at the ends, and on Windows a tilde in a name that could be a short name.
  for (const name of ['Pat/photo.jpg', ' Pat.jpg', `${String.fromCodePoint(0x3000)}Pat.jpg`, '~Pat.jpg', 'a~b.jpg']) {
    await assert.rejects(context.save({ url, name }), /not safe/, name);
  }
  assert.equal(calls.downloads.length, 0);
});

test('downloads save only the media Facebook serves, from its media servers', async () => {
  const { context, calls } = worker();
  const url = 'https://scontent.xx.fbcdn.net/v/a.jpg';
  // The endings src/core/download.js extensionOf gives a name, and nothing else.
  for (const name of ['Pat.exe', 'Pat.html', 'Pat.svg', 'Pat.lnk', 'Pat.jpeg', 'Pat.mp4.bat']) {
    await assert.rejects(context.save({ url, name }), /not safe/, name);
  }
  // facebook.com serves pages, and l.facebook.com sends you to any site.
  for (const page of ['https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fa.jpg', 'https://www.facebook.com/photo/download/?fbid=1']) {
    await assert.rejects(context.save({ url: page, name: 'Pat.jpg' }), /not a Facebook file/, page);
  }
  assert.equal(calls.downloads.length, 0);
  for (const ending of ['mp4', 'm4v', 'webm', 'jpg', 'png', 'gif', 'webp', 'heic', 'JPG']) {
    await context.save({ url: 'https://video.xx.fbcdn.net/v/a', name: `Pat video.${ending}` });
  }
  assert.equal(calls.downloads.length, 9);
});

test('settings mutations from two tabs merge at the worker and same-field requests use accepted order', async () => {
  const { context, data } = worker({ saved: { settings: { existing: true } } });
  const [first, second] = await Promise.all([
    context.mutateStorage({ key: 'settings', mutation: { set: { alpha: true } } }),
    context.mutateStorage({ key: 'settings', mutation: { set: { beta: true } } }),
  ]);
  assert.deepEqual({ ...first.value }, { existing: true, alpha: true });
  assert.equal(first.revision, 1);
  assert.deepEqual({ ...second.value }, { existing: true, alpha: true, beta: true });
  assert.equal(second.revision, 2);
  assert.equal(first.epoch, second.epoch, 'ordinary commits stay in one storage generation');
  assert.deepEqual(data.settings, { existing: true, alpha: true, beta: true });
  assert.equal(data['hushfacebookWeb.storageRevisions'].settings, 2);
  assert.equal(data['hushfacebookWeb.storageRevisions'].__epoch, second.epoch);
  assert.equal(data['hushfacebookWeb.storageRevisions'].__order, 2);

  await Promise.all([
    context.mutateStorage({ key: 'settings', mutation: { set: { alpha: false } } }),
    context.mutateStorage({ key: 'settings', mutation: { set: { alpha: 'last' } } }),
  ]);
  assert.equal(data.settings.alpha, 'last', 'the last request accepted by the worker wins one field');
  assert.equal(data['hushfacebookWeb.storageRevisions'].settings, 4);
  assert.equal(data['hushfacebookWeb.storageRevisions'].__order, 4);
});

test('watched appends from two tabs merge and a clear survives worker restart and older retries', async () => {
  const key = `rememberWatched.list@${'a'.repeat(32)}`;
  const { context, data } = worker({ saved: { [key]: [{ kind: 'video', id: '123456', at: 1 }] } });
  const add = (id, at) => ({ key, mutation: { watched: { add: { kind: 'video', id, at } } } });
  await Promise.all([context.mutateStorage(add('234567', 2)), context.mutateStorage(add('345678', 3))]);
  assert.deepEqual(data[key].map((entry) => entry.id), ['345678', '234567', '123456']);
  await context.mutateStorage({ key, mutation: { watched: { clear: 4 } } });
  const restarted = worker({ saved: data });
  await restarted.context.mutateStorage(add('123456', 2));
  assert.deepEqual(restarted.data[key], { entries: [], clearedAt: 4 });
  await restarted.context.mutateStorage(add('456789', 5));
  assert.deepEqual(restarted.data[key].entries.map((entry) => entry.id), ['456789']);
  assert.equal(context.validWorkerRequest({ type: 'storage:mutate', ...add('123456', 2) }), true);
  assert.equal(context.validWorkerRequest({ type: 'storage:mutate', key, mutation: { replace: [] } }), false);
  assert.equal(context.validWorkerRequest({ type: 'storage:mutate', key: 'rememberWatched.list', mutation: { watched: { clear: 4 } } }), false);
});

test('an ordinary settings mutation repairs a malformed stored record', async () => {
  const { context, data } = worker({ saved: { settings: 'bad' } });

  const result = await context.mutateStorage({
    key: 'settings',
    mutation: { set: { alpha: true }, remove: [] },
  });

  assert.deepEqual(result.value, { alpha: true });
  assert.deepEqual(data.settings, { alpha: true });
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('different keys share commit order without replacing their generation', async () => {
  const { context, data } = worker();
  const settings = await context.mutateStorage({ key: 'settings', mutation: { set: { alpha: true } } });
  const receipt = await context.mutateStorage({ key: 'settings.migrated', mutation: { replace: ['one'] } });

  assert.equal(receipt.epoch, settings.epoch);
  assert.equal(settings.revision, 1);
  assert.equal(receipt.revision, 2);
  assert.equal(data['hushfacebookWeb.storageRevisions'].settings, 1);
  assert.equal(data['hushfacebookWeb.storageRevisions']['settings.migrated'], 2);
  assert.equal(data['hushfacebookWeb.storageRevisions'].__order, 2);
});

test('account initialization applies its snapshot only while the record is absent', async () => {
  const { context, data } = worker();
  await context.mutateStorage({
    key: 'account-settings',
    mutation: { initialize: { inherited: true }, set: { alpha: true }, remove: [] },
  });
  await context.mutateStorage({
    key: 'account-settings',
    mutation: { initialize: { inherited: false }, set: { beta: true }, remove: [] },
  });

  assert.deepEqual(data['account-settings'], { inherited: true, alpha: true, beta: true });
});

test('logical account recovery inherits the current shared record', async () => {
  const accountKey = 'settings@abc';
  const doneKey = `${accountKey}.migrated`;
  const recoveryKey = 'hushfacebookWeb.pendingPreferenceRecovery';
  const { context, data } = worker({
    saved: {
      settings: { fresh: true },
      'settings.migrated': [],
      [accountKey]: 'bad',
    },
    session: {
      [recoveryKey]: {
        [accountKey]: {
          missing: false,
          expected: 'bad',
          mutation: { removeRecord: true, expected: 'bad' },
        },
      },
    },
  });

  const result = await context.migrateStorage({
    key: accountKey,
    doneKey,
    sourceKey: 'settings',
    sourceDoneKey: 'settings.migrated',
    receipt: ['one'],
    mutation: {
      initialize: { stale: true },
      set: { explicit: true },
      remove: [],
      guard: { fresh: { exists: true, value: true }, explicit: { exists: false } },
      conditions: {},
      guarded: [],
      migrationOwners: {},
    },
  });

  assert.equal(result.conflict, undefined);
  assert.deepEqual(data[accountKey], { fresh: true, explicit: true });
  assert.deepEqual(data[doneKey], ['one']);
});

test("an account copied from its v0.0.2 record keeps that record's migrations but not who claimed it", async () => {
  const tag = 'a'.repeat(32);
  const accountKey = `settings@${tag}`;
  const legacy = 'settings@1z141z3';
  const claims = ['one', `claimed-by-${tag}`, `claimed-by-${'b'.repeat(32)}`];
  const current = worker({ saved: { settings: { shared: true }, [legacy]: { beta: false }, [`${legacy}.migrated`]: claims } });
  const answer = await ask(current, {
    type: 'storage:migrate',
    key: accountKey,
    doneKey: `${accountKey}.migrated`,
    sourceKey: legacy,
    sourceDoneKey: `${legacy}.migrated`,
    receipt: [],
    mutation: { initialize: {}, set: {}, remove: [] },
  });

  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(current.data[accountKey], { beta: false });
  assert.deepEqual(current.data[`${accountKey}.migrated`], ['one']);
  assert.deepEqual(current.data[legacy], { beta: false }, 'the old record stays for anyone else who had that tag');
  assert.deepEqual(current.data[`${legacy}.migrated`], claims);
});

test('two accounts that share a v0.0.2 record and copy it at once: the first takes it, the other copies the shared settings', async () => {
  const legacy = 'settings@1z141z3';
  const [a, b] = ['a', 'b'].map((letter) => letter.repeat(32));
  const copy = (tag) => ({
    type: 'storage:migrate',
    key: `settings@${tag}`,
    doneKey: `settings@${tag}.migrated`,
    sourceKey: legacy,
    sourceDoneKey: `${legacy}.migrated`,
    receipt: [],
    mutation: { initialize: {}, set: {}, remove: [] },
  });
  // Neither page had seen a claim when it asked, as when two tabs open at the same moment.
  const current = worker({ saved: { settings: { shared: true }, 'settings.migrated': ['one'], [legacy]: { beta: false } } });
  const answers = await Promise.all([ask(current, copy(b)), ask(current, copy(a))]);
  for (const answer of answers) assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(current.data[`settings@${b}`], { beta: false });
  assert.deepEqual(current.data[`settings@${a}`], { shared: true });
  assert.deepEqual(current.data[`settings@${a}.migrated`], ['one']);
  assert.deepEqual(current.data[`${legacy}.migrated`], [`claimed-by-${b}`], 'the copy wrote its claim, and only the first one claims');
  assert.equal(current.data['hushfacebookWeb.storageRevisions'][`${legacy}.migrated`] > 0, true, 'the claim has a revision like any write');

  // The pages' own claims got there first, in the other order.
  const claimed = worker({
    saved: { settings: { shared: true }, [legacy]: { beta: false }, [`${legacy}.migrated`]: ['one', `claimed-by-${a}`, `claimed-by-${b}`] },
  });
  for (const answer of await Promise.all([ask(claimed, copy(b)), ask(claimed, copy(a))])) assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(claimed.data[`settings@${a}`], { beta: false });
  assert.deepEqual(claimed.data[`settings@${b}`], { shared: true });
  assert.deepEqual(claimed.data[`${legacy}.migrated`], ['one', `claimed-by-${a}`, `claimed-by-${b}`], 'nothing more is claimed');
});

test('commit-order overflow starts a fresh generation with a safe first revision', async () => {
  const oldEpoch = 'full-generation';
  const { context, data } = worker({
    saved: {
      settings: { old: true },
      'hushfacebookWeb.storageRevisions': {
        __epoch: oldEpoch,
        __order: Number.MAX_SAFE_INTEGER,
        settings: Number.MAX_SAFE_INTEGER,
      },
    },
  });

  const result = await context.mutateStorage({ key: 'settings', mutation: { set: { current: true } } });
  assert.notEqual(result.epoch, oldEpoch);
  assert.equal(result.revision, 1);
  assert.equal(Number.isSafeInteger(result.revision), true);
  assert.deepEqual(data.settings, { old: true, current: true });
  assert.deepEqual(JSON.parse(JSON.stringify(data['hushfacebookWeb.storageRevisions'])), {
    __epoch: result.epoch,
    __order: 1,
    settings: 1,
  });
});

test('a same-generation rollback observed during the worker read starts a fresh generation', async () => {
  const epoch = 'before-reset';
  const baseRevisions = { __epoch: epoch, __order: 5, settings: 5 };
  const { context, data } = worker({
    saved: {
      settings: { direct: true },
      'hushfacebookWeb.storageRevisions': { __epoch: epoch, __order: 2, settings: 2 },
    },
  });

  const result = await context.mutateStorage({
    key: 'settings',
    mutation: { set: { current: true } },
    generation: epoch,
    baseRevisions,
  });

  assert.notEqual(result.epoch, epoch);
  assert.equal(result.revision, 1);
  assert.deepEqual(data.settings, { direct: true, current: true });
  assert.deepEqual(JSON.parse(JSON.stringify(data['hushfacebookWeb.storageRevisions'])), {
    __epoch: result.epoch,
    __order: 1,
    settings: 1,
  });
});

test('a rejected settings mutation reports the storage error and retains the committed record', async () => {
  const { context, data } = worker({ saved: { settings: { alpha: true } }, writeError: new Error('QUOTA_BYTES quota exceeded') });
  await assert.rejects(
    context.mutateStorage({ key: 'settings', mutation: { set: { beta: true } } }),
    /quota exceeded/i,
  );
  assert.deepEqual(data.settings, { alpha: true });
  assert.equal(data['hushfacebookWeb.storageRevisions'], undefined, 'a rejected write does not advance accepted order');
});

test('an acknowledged mutation atomically unions migration receipts', async () => {
  const { context, data } = worker({ saved: { 'settings.migrated': ['two'] } });
  const result = await context.mutateStorage({
    key: 'settings.migrated',
    mutation: { union: ['one', 'two'] },
  });

  assert.deepEqual([...result.value], ['two', 'one']);
  assert.deepEqual(data['settings.migrated'], ['two', 'one']);
  assert.equal(result.revision, 1);
  assert.equal(data['hushfacebookWeb.storageRevisions']['settings.migrated'], 1);
});

test('a migration commits settings and its receipt in one accepted order', async () => {
  const { context, data } = worker({
    saved: { settings: { source: false }, 'settings.migrated': [] },
  });

  const result = await context.migrateStorage({
    key: 'settings',
    doneKey: 'settings.migrated',
    receipt: ['one'],
    mutation: {
      set: { target: false },
      remove: [],
      conditions: { target: { exists: false } },
      guard: { source: { exists: true, value: false }, target: { exists: false } },
      guarded: ['target'],
    },
  });

  assert.deepEqual({ ...result.previous }, { source: false });
  assert.deepEqual([...result.completedBefore], []);
  assert.deepEqual(data.settings, { source: false, target: false });
  assert.deepEqual(data['settings.migrated'], ['one']);
  assert.equal(data['hushfacebookWeb.storageRevisions'].settings, 1);
  assert.equal(data['hushfacebookWeb.storageRevisions']['settings.migrated'], 1);
});

test('a completed migration skips stale derived fields but keeps an explicit draft', async () => {
  const { context, data } = worker({
    saved: { settings: { source: true }, 'settings.migrated': ['one'] },
  });

  await context.migrateStorage({
    key: 'settings',
    doneKey: 'settings.migrated',
    receipt: ['one'],
    mutation: {
      set: { target: false, explicit: true },
      remove: [],
      conditions: { target: { exists: false } },
      guard: { source: { exists: true, value: false }, target: { exists: false } },
      guarded: ['target'],
    },
  });

  assert.deepEqual(data.settings, { source: true, explicit: true });
  assert.deepEqual(data['settings.migrated'], ['one']);
});

test('a pending receipt recovery is committed before migration classification', async () => {
  const doneKey = 'settings.migrated';
  const recoveryKey = 'hushfacebookWeb.pendingPreferenceRecovery';
  const { context, data } = worker({
    saved: { settings: { hideSponsoredPosts: false }, [doneKey]: [] },
    session: {
      [recoveryKey]: {
        [doneKey]: {
          missing: false,
          expected: [],
          mutation: { union: ['split-ad-switch'] },
        },
      },
    },
  });

  const result = await context.migrateStorage({
    key: 'settings',
    doneKey,
    receipt: ['split-ad-switch'],
    mutation: {
      set: { hideSponsoredSearch: false },
      remove: [],
      conditions: { hideSponsoredSearch: { exists: false } },
      guard: { hideSponsoredPosts: { exists: true, value: false } },
      guarded: ['hideSponsoredSearch'],
      migrationOwners: { hideSponsoredSearch: 'split-ad-switch' },
    },
  });

  assert.deepEqual(data.settings, { hideSponsoredPosts: false });
  assert.deepEqual(data[doneKey], ['split-ad-switch']);
  assert.equal(result.committed, true, 'the no-op migration still acknowledges its receipt recovery');
  assert.equal(result.revisions.__order, 1);
});

test('a partially completed migration applies only fields owned by pending receipts', async () => {
  const { context, data } = worker({
    saved: { settings: {}, 'settings.migrated': ['one', 7] },
  });

  await context.migrateStorage({
    key: 'settings',
    doneKey: 'settings.migrated',
    receipt: ['one', 'two'],
    mutation: {
      set: { fromOne: false, fromTwo: true, explicit: true },
      remove: [],
      conditions: { fromOne: { exists: false }, fromTwo: { exists: false } },
      guard: { fromOne: { exists: false }, fromTwo: { exists: false } },
      guarded: ['fromOne', 'fromTwo'],
      migrationOwners: { fromOne: 'one', fromTwo: 'two' },
    },
  });

  assert.deepEqual(data.settings, { fromTwo: true, explicit: true });
  assert.deepEqual(data['settings.migrated'], ['one', 'two']);
});

test('a pending migration conflicts when it was derived from a stale completed field', async () => {
  const { context, data } = worker({
    saved: { settings: { fromOne: true }, 'settings.migrated': ['one'] },
  });

  const result = await context.migrateStorage({
    key: 'settings',
    doneKey: 'settings.migrated',
    receipt: ['one', 'two'],
    mutation: {
      set: { fromOne: false, fromTwo: 'derived-from-false' },
      remove: [],
      conditions: { fromOne: { exists: false }, fromTwo: { exists: false } },
      guard: { fromOne: { exists: false }, fromTwo: { exists: false } },
      guarded: ['fromOne', 'fromTwo'],
      migrationOwners: { fromOne: 'one', fromTwo: 'two' },
    },
  });

  assert.equal(result.conflict, true);
  assert.deepEqual(data.settings, { fromOne: true });
  assert.deepEqual(data['settings.migrated'], ['one']);
});

test('account initialization does not replay a migration already completed by its source', async () => {
  const { context, data } = worker({
    saved: { settings: { source: false }, 'settings.migrated': ['one'] },
  });

  await context.migrateStorage({
    key: 'settings@account',
    doneKey: 'settings@account.migrated',
    sourceKey: 'settings',
    sourceDoneKey: 'settings.migrated',
    receipt: ['one'],
    mutation: {
      initialize: { source: false },
      set: { target: false, explicit: true },
      remove: [],
      conditions: { target: { exists: false } },
      guard: { source: { exists: true, value: false }, target: { exists: false } },
      guarded: ['target'],
    },
  });

  assert.deepEqual(data['settings@account'], { source: false, explicit: true });
  assert.deepEqual(data['settings@account.migrated'], ['one']);
});

test('account initialization preserves both orphaned and source migration receipts', async () => {
  const { context, data } = worker({
    saved: {
      settings: { source: false },
      'settings.migrated': ['one', 'legacy'],
      'settings@account.migrated': ['one'],
    },
  });

  await context.migrateStorage({
    key: 'settings@account',
    doneKey: 'settings@account.migrated',
    sourceKey: 'settings',
    sourceDoneKey: 'settings.migrated',
    receipt: ['one'],
    mutation: {
      initialize: { source: false },
      set: {},
      remove: [],
      guard: { source: { exists: true, value: false } },
    },
  });

  assert.deepEqual(data['settings@account'], { source: false });
  assert.deepEqual(data['settings@account.migrated'], ['one', 'legacy']);
});

test('account initialization repairs a malformed target and preserves every receipt', async () => {
  const { context, data } = worker({
    saved: {
      settings: { beta: true },
      'settings.migrated': ['shared'],
      'settings@abc': 'bad',
      'settings@abc.migrated': ['orphan'],
    },
  });

  await context.migrateStorage({
    key: 'settings@abc',
    doneKey: 'settings@abc.migrated',
    sourceKey: 'settings',
    sourceDoneKey: 'settings.migrated',
    receipt: [],
    mutation: { initialize: {}, set: { alpha: true }, remove: [] },
  });

  assert.deepEqual(data['settings@abc'], { beta: true, alpha: true });
  assert.deepEqual([...data['settings@abc.migrated']].sort(), ['orphan', 'shared']);
});

test('account initialization treats a malformed shared source as an empty record', async () => {
  const { context, data } = worker({
    saved: { settings: 'bad', 'settings.migrated': ['shared'] },
  });

  await context.migrateStorage({
    key: 'settings@abc',
    doneKey: 'settings@abc.migrated',
    sourceKey: 'settings',
    sourceDoneKey: 'settings.migrated',
    receipt: [],
    mutation: { initialize: {}, set: { alpha: true }, remove: [] },
  });

  assert.deepEqual(data['settings@abc'], { alpha: true });
  assert.deepEqual(data['settings@abc.migrated'], ['shared']);
});

test('a migration whose source record changed reports conflict without recording its receipt', async () => {
  const { context, data } = worker({
    saved: { settings: { source: true }, 'settings.migrated': [] },
  });

  const result = await context.migrateStorage({
    key: 'settings',
    doneKey: 'settings.migrated',
    receipt: ['one'],
    mutation: {
      set: { target: false },
      remove: [],
      conditions: { target: { exists: false } },
      guard: { source: { exists: true, value: false }, target: { exists: false } },
      guarded: ['target'],
    },
  });

  assert.equal(result.conflict, true);
  assert.equal(result.committed, false);
  assert.deepEqual(data.settings, { source: true });
  assert.deepEqual(data['settings.migrated'], []);
  assert.equal(data['hushfacebookWeb.storageRevisions'], undefined);
});

test('a direct preference write between worker read and commit is merged back conditionally', async () => {
  const { context, chrome, data } = worker({ saved: { settings: { base: true } } });
  const read = chrome.storage.local.get;
  const readStarted = deferred();
  const resume = deferred();
  let pauseRead = true;
  chrome.storage.local.get = async (keys) => {
    const snapshot = await read(keys);
    if (pauseRead) {
      pauseRead = false;
      readStarted.resolve();
      await resume.promise;
    }
    return snapshot;
  };

  const local = context.mutateStorage({ key: 'settings', mutation: { set: { local: true } } });
  await readStarted.promise;
  await chrome.storage.local.set({ settings: { base: true, direct: true } });
  resume.resolve();
  await local;
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { base: true, local: true, direct: true });
});

test('a later direct same-field write wins over a worker commit that read first', async () => {
  const { context, chrome, data } = worker({ saved: { settings: { alpha: 0 } } });
  const read = chrome.storage.local.get;
  const readStarted = deferred();
  const resume = deferred();
  let pauseRead = true;
  chrome.storage.local.get = async (keys) => {
    const snapshot = await read(keys);
    if (pauseRead) {
      pauseRead = false;
      readStarted.resolve();
      await resume.promise;
    }
    return snapshot;
  };

  const local = context.mutateStorage({ key: 'settings', mutation: { set: { alpha: 1 } } });
  await readStarted.promise;
  await chrome.storage.local.set({ settings: { alpha: 2 } });
  resume.resolve();
  await local;
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { alpha: 2 });
});

test('a later direct whole-record deletion wins over a worker commit that read first', async () => {
  const { context, chrome, data } = worker({ saved: { settings: { base: true } } });
  const read = chrome.storage.local.get;
  const readStarted = deferred();
  const resume = deferred();
  let pauseRead = true;
  chrome.storage.local.get = async (keys) => {
    const snapshot = await read(keys);
    if (pauseRead) {
      pauseRead = false;
      readStarted.resolve();
      await resume.promise;
    }
    return snapshot;
  };

  const local = context.mutateStorage({ key: 'settings', mutation: { set: { local: true } } });
  await readStarted.promise;
  await chrome.storage.local.remove('settings');
  resume.resolve();
  await local;
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.equal(Object.hasOwn(data, 'settings'), false);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('out-of-order direct callbacks cannot roll a newer field value back', async () => {
  const { context, data, listeners } = worker({ saved: { settings: { alpha: 0 } } });
  data.settings = { alpha: 2 };
  for (const listener of listeners.storageChanged) {
    listener({ settings: { oldValue: { alpha: 1 }, newValue: { alpha: 2 } } }, 'local');
    listener({ settings: { oldValue: { alpha: 0 }, newValue: { alpha: 1 } } }, 'local');
  }
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { alpha: 2 });
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('a direct whole-record deletion stays absent while entering the revision stream', async () => {
  const { context, chrome, data } = worker({
    saved: {
      settings: { shared: true },
      'settings@abc': { account: true },
    },
  });

  await chrome.storage.local.remove('settings@abc');
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.equal(Object.hasOwn(data, 'settings@abc'), false);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings@abc']), true);
});

test('a direct migration-receipt replacement keeps every completed migration', async () => {
  const { context, chrome, data } = worker({ saved: { 'settings.migrated': ['one'] } });

  await chrome.storage.local.set({ 'settings.migrated': ['two'] });
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual([...data['settings.migrated']].sort(), ['one', 'two']);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings.migrated']), true);
});

test('overtaken direct replacements preserve confirmed settings and every migration receipt', async () => {
  const { context, chrome, data } = worker({
    saved: {
      settings: { alpha: 0, beta: 2 },
      'settings.migrated': ['one'],
    },
  });
  const read = chrome.storage.local.get;
  const blocked = new Map();
  chrome.storage.local.get = async (keys) => {
    const key = Array.isArray(keys) && keys.length === 1 ? keys[0] : null;
    const gate = blocked.get(key);
    if (gate && !gate.started) {
      gate.started = true;
      gate.entered.resolve();
      await gate.resume.promise;
    }
    return read(keys);
  };

  for (const [key, first, second] of [
    ['settings', 7, { alpha: 1 }],
    ['settings.migrated', ['two'], ['three']],
  ]) {
    const gate = { started: false, entered: deferred(), resume: deferred() };
    blocked.set(key, gate);
    await chrome.storage.local.set({ [key]: first });
    await gate.entered.promise;
    await chrome.storage.local.set({ [key]: second });
    gate.resume.resolve();
    await settle();
  }
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { alpha: 1, beta: 2 });
  assert.deepEqual([...data['settings.migrated']].sort(), ['one', 'three', 'two']);
});

test('consecutive malformed writes preserve the last valid record or receipt absence', async () => {
  const { context, chrome, data } = worker({ saved: { settings: { alpha: true, beta: true } } });
  const read = chrome.storage.local.get;
  const blocked = new Map();
  chrome.storage.local.get = async (keys) => {
    const key = Array.isArray(keys) && keys.length === 1 ? keys[0] : null;
    const gate = blocked.get(key);
    if (gate && !gate.started) {
      gate.started = true;
      gate.entered.resolve();
      await gate.resume.promise;
    }
    return read(keys);
  };

  for (const key of ['settings', 'settings@abc.migrated']) {
    const gate = { started: false, entered: deferred(), resume: deferred() };
    blocked.set(key, gate);
    await chrome.storage.local.set({ [key]: 7 });
    await gate.entered.promise;
    await chrome.storage.local.set({ [key]: 8 });
    gate.resume.resolve();
    await settle();
  }
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { alpha: true, beta: true });
  assert.equal(Object.hasOwn(data, 'settings@abc.migrated'), false);
});

test('an empty valid successor advances a malformed-record recovery chain', async () => {
  const { context, chrome, data } = worker({ saved: { settings: { alpha: true, beta: true } } });
  const read = chrome.storage.local.get;
  const entered = deferred();
  const resume = deferred();
  let block = true;
  chrome.storage.local.get = async (keys) => {
    if (block && Array.isArray(keys) && keys.length === 1 && keys[0] === 'settings') {
      block = false;
      entered.resolve();
      await resume.promise;
    }
    return read(keys);
  };

  await chrome.storage.local.set({ settings: 7 });
  await entered.promise;
  await chrome.storage.local.set({ settings: {} });
  resume.resolve();
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { alpha: true, beta: true });
});

test('a stale callback cannot replace durable recovery for the current direct value', async () => {
  const { context, chrome, data, listeners } = worker({ saved: { settings: { alpha: 0 } } });
  const write = chrome.storage.local.set;
  data.settings = { alpha: 2 };
  chrome.storage.local.set = async () => { throw new Error('commit unavailable'); };
  listeners.storageChanged.forEach((listener) => listener({
    settings: { oldValue: { alpha: 1 }, newValue: { alpha: 2 } },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 225));

  chrome.storage.local.set = write;
  listeners.storageChanged.forEach((listener) => listener({
    settings: { oldValue: { alpha: 0 }, newValue: { alpha: 1 } },
  }, 'local'));
  await settle();
  await context.recoverDirectPreferences();

  assert.deepEqual(data.settings, { alpha: 2 });
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('an unreadable stale callback cannot replace durable recovery for the current value', async () => {
  const { context, chrome, data, listeners } = worker({ saved: { settings: { alpha: 0 } } });
  const read = chrome.storage.local.get;
  const write = chrome.storage.local.set;
  data.settings = { alpha: 2 };
  chrome.storage.local.set = async () => { throw new Error('commit unavailable'); };
  listeners.storageChanged.forEach((listener) => listener({
    settings: { oldValue: { alpha: 1 }, newValue: { alpha: 2 } },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 225));

  chrome.storage.local.set = write;
  chrome.storage.local.get = async () => { throw new Error('read unavailable'); };
  listeners.storageChanged.forEach((listener) => listener({
    settings: { oldValue: { alpha: 0 }, newValue: { alpha: 1 } },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 225));
  chrome.storage.local.get = read;
  await context.recoverDirectPreferences();

  assert.deepEqual(data.settings, { alpha: 2 });
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('a retained receipt union survives a later direct replacement', async () => {
  const { context, chrome, data, listeners } = worker({ saved: { 'settings.migrated': ['one'] } });
  const write = chrome.storage.local.set;
  data['settings.migrated'] = ['two'];
  chrome.storage.local.set = async () => { throw new Error('commit unavailable'); };
  listeners.storageChanged.forEach((listener) => listener({
    'settings.migrated': { oldValue: ['one'], newValue: ['two'] },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 225));

  chrome.storage.local.set = write;
  data['settings.migrated'] = ['three'];
  listeners.storageChanged.forEach((listener) => listener({
    'settings.migrated': { oldValue: ['two'], newValue: ['three'] },
  }, 'local'));
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual([...data['settings.migrated']].sort(), ['one', 'three', 'two']);
});

test('multiple durable receipt failures merge before recovery', async () => {
  const { context, data } = worker({ saved: { 'settings.migrated': ['three'] } });

  await context.rememberDirectRecovery('settings.migrated', ['two'], { union: ['one', 'two'] });
  await context.rememberDirectRecovery('settings.migrated', ['three'], { union: ['two', 'three'] });
  await context.recoverDirectPreferences();

  assert.deepEqual([...data['settings.migrated']].sort(), ['one', 'three', 'two']);
});

test('a stale receipt callback still joins a newer durable union', async () => {
  const { context, data, listeners } = worker({ saved: { 'settings.migrated': ['two'] } });
  await context.rememberDirectRecovery('settings.migrated', ['two'], { union: ['one', 'two'] });

  listeners.storageChanged.forEach((listener) => listener({
    'settings.migrated': { oldValue: ['zero'], newValue: ['one'] },
  }, 'local'));
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual([...data['settings.migrated']].sort(), ['one', 'two', 'zero']);
});

test('a delayed receipt union joins a conditional malformed-value repair', async () => {
  const key = 'settings@abc.migrated';
  const { context, data, listeners } = worker({ saved: { [key]: 7 } });
  await context.rememberDirectRecovery(key, 7, { removeRecord: true });

  listeners.storageChanged.forEach((listener) => listener({
    [key]: { oldValue: ['one'], newValue: undefined },
  }, 'local'));
  await settle();
  await context.recoverDirectPreferences();

  assert.deepEqual(data[key], ['one']);
});

test('a current receipt callback turns a conditional repair into a monotonic union', async () => {
  const key = 'settings@abc.migrated';
  const { context, data, listeners } = worker({ saved: { [key]: ['two'] } });
  await context.rememberDirectRecovery(key, 7, { removeRecord: true });

  listeners.storageChanged.forEach((listener) => listener({
    [key]: { oldValue: ['one'], newValue: ['two'] },
  }, 'local'));
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual([...data[key]].sort(), ['one', 'two']);
});

test('a valid empty receipt successor is acknowledged after malformed recovery', async () => {
  const key = 'settings@abc.migrated';
  const { context, data, listeners } = worker({ saved: { [key]: [] } });
  await context.rememberDirectRecovery(key, 7, { removeRecord: true });

  listeners.storageChanged.forEach((listener) => listener({
    [key]: { oldValue: 7, newValue: [] },
  }, 'local'));
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data[key], []);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'][key]), true);
});

test('a malformed direct preference record is restored and acknowledged immediately', async () => {
  const { context, chrome, data } = worker({ saved: { settings: { alpha: true } } });

  await chrome.storage.local.set({ settings: 7 });
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data.settings, { alpha: true });
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('direct empty account records are acknowledged from absence or malformed storage', async () => {
  const { context, chrome, data } = worker({ saved: { 'settings@def': 7 } });

  await chrome.storage.local.set({ 'settings@abc': {}, 'settings@def': {} });
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data['settings@abc'], {});
  assert.deepEqual(data['settings@def'], {});
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings@abc']), true);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings@def']), true);
});

test('direct deletion of malformed preference records stays absent and is acknowledged', async () => {
  const keys = ['settings@abc', 'settings@abc.migrated'];
  const { context, chrome, data } = worker({
    saved: Object.fromEntries(keys.map((key) => [key, 7])),
  });

  for (const key of keys) await chrome.storage.local.remove(key);
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  for (const key of keys) {
    assert.equal(Object.hasOwn(data, key), false, key);
    assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'][key]), true, key);
  }
});

test('direct deletion of valid migration receipts retains their accepted ids', async () => {
  const key = 'settings@abc.migrated';
  const { context, chrome, data } = worker({ saved: { [key]: ['one'] } });

  await chrome.storage.local.remove(key);
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.deepEqual(data[key], ['one']);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'][key]), true);
});

test('a malformed direct record cannot turn an absent account into an empty one', async () => {
  const { context, chrome, data } = worker({
    saved: { settings: { shared: true } },
  });

  await chrome.storage.local.set({ 'settings@abc': 7, 'settings@abc.migrated': [7] });
  await settle();
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.equal(Object.hasOwn(data, 'settings@abc'), false);
  assert.equal(Object.hasOwn(data, 'settings@abc.migrated'), false);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings@abc']), true);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings@abc.migrated']), true);
});

test('a malformed absent-record repair finishes its revision after a partial removal failure', async () => {
  const { context, chrome, data, listeners, calls } = worker({ tabs: { 7: true } });
  const write = chrome.storage.local.set;
  let failRevision = true;
  chrome.storage.local.set = async (items) => {
    if (failRevision && Object.keys(items).length === 1 && Object.hasOwn(items, 'hushfacebookWeb.storageRevisions')) {
      failRevision = false;
      throw new Error('brief revision failure');
    }
    return write(items);
  };
  data['settings@abc'] = 7;
  listeners.storageChanged.forEach((listener) => listener({
    'settings@abc': { oldValue: undefined, newValue: 7 },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 75));
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

  assert.equal(Object.hasOwn(data, 'settings@abc'), false);
  assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions']['settings@abc']), true);
  assert.deepEqual(calls.sent, []);
});

test('malformed absent-record recovery cannot erase a valid worker commit', async () => {
  for (const [key, mutation, expected] of [
    ['settings@abc', { set: { alpha: true } }, { alpha: true }],
    ['settings@abc.migrated', { union: ['one'] }, ['one']],
  ]) {
    const { context, chrome, data } = worker();
    const read = chrome.storage.local.get;
    const readStarted = deferred();
    const resume = deferred();
    let pauseRead = true;
    chrome.storage.local.get = async (keys) => {
      const snapshot = await read(keys);
      if (pauseRead) {
        pauseRead = false;
        readStarted.resolve();
        await resume.promise;
      }
      return snapshot;
    };

    const local = context.mutateStorage({ key, mutation });
    await readStarted.promise;
    await chrome.storage.local.set({ [key]: 7 });
    resume.resolve();
    await local;
    await settle();
    await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });

    assert.deepEqual(data[key], expected, key);
    assert.equal(Number.isSafeInteger(data['hushfacebookWeb.storageRevisions'][key]), true, key);
  }
});

test('direct reconciliation retries transient reads and reports an exhausted failure', async () => {
  const transient = worker({ saved: { settings: { alpha: 0 } } });
  const transientRead = transient.chrome.storage.local.get;
  let transientAttempts = 0;
  transient.chrome.storage.local.get = async (...args) => {
    transientAttempts++;
    if (transientAttempts < 3) throw new Error('brief read failure');
    return transientRead(...args);
  };
  transient.data.settings = { alpha: 1 };
  transient.listeners.storageChanged.forEach((listener) => listener({
    settings: { oldValue: { alpha: 0 }, newValue: { alpha: 1 } },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 225));
  assert.equal(transientAttempts, 4, 'three event-verification attempts plus the authoritative commit read');
  assert.equal(Number.isSafeInteger(transient.data['hushfacebookWeb.storageRevisions'].settings), true);

  const recoverySession = {};
  const exhausted = worker({
    saved: {
      settings: { alpha: 0, beta: 2 },
      'settings.migrated': ['one'],
    },
    session: recoverySession,
    tabs: { 7: true },
  });
  exhausted.chrome.storage.local.get = async () => { throw new Error('storage unavailable'); };
  exhausted.data.settings = 7;
  exhausted.data['settings@abc'] = 'bad';
  exhausted.data['settings.migrated'] = ['two'];
  exhausted.listeners.storageChanged.forEach((listener) => listener({
    settings: { oldValue: { alpha: 0, beta: 2 }, newValue: 7 },
    'settings@abc': { oldValue: undefined, newValue: 'bad' },
    'settings.migrated': { oldValue: ['one'], newValue: ['two'] },
  }, 'local'));
  await new Promise((resolve) => setTimeout(resolve, 225));
  assert.deepEqual(exhausted.calls.sent, [
    [7, 'storage-error'],
    [7, 'storage-error'],
    [7, 'storage-error'],
  ]);
  assert.equal(exhausted.data['hushfacebookWeb.storageRevisions'], undefined);

  const restarted = worker({ saved: exhausted.data, session: recoverySession });
  await restarted.context.recoverDirectPreferences();
  assert.deepEqual(restarted.data.settings, { alpha: 0, beta: 2 });
  assert.equal(Object.hasOwn(restarted.data, 'settings@abc'), false);
  assert.deepEqual([...restarted.data['settings.migrated']].sort(), ['one', 'two']);
  const recovered = await restarted.context.mutateStorage({
    key: 'settings',
    mutation: { set: { alpha: 2 } },
  });
  assert.deepEqual(recovered.value, { alpha: 2, beta: 2 });
  assert.deepEqual(restarted.data.settings, { alpha: 2, beta: 2 });
  assert.equal(Number.isSafeInteger(restarted.data['hushfacebookWeb.storageRevisions'].settings), true);
});

test('durable direct recovery retries transient session reads and reports journal write failures', async () => {
  const recoveryKey = 'hushfacebookWeb.pendingPreferenceRecovery';
  const session = {
    [recoveryKey]: {
      settings: {
        missing: false,
        expected: 7,
        mutation: { replace: { alpha: true } },
      },
    },
  };
  const recovering = worker({ saved: { settings: 7 }, session });
  const readSession = recovering.chrome.storage.session.get;
  let failRead = true;
  recovering.chrome.storage.session.get = async (...args) => {
    if (failRead) {
      failRead = false;
      throw new Error('brief session read failure');
    }
    return readSession(...args);
  };

  await assert.rejects(recovering.context.recoverDirectPreferences(), /brief session read failure/);
  await recovering.context.recoverDirectPreferences();
  assert.deepEqual(recovering.data.settings, { alpha: true });

  const retaining = worker({ saved: { settings: 7 } });
  const writeSession = retaining.chrome.storage.session.set;
  retaining.chrome.storage.session.set = async () => { throw new Error('session journal unavailable'); };
  await assert.rejects(
    retaining.context.rememberDirectRecovery('settings', 7, { replace: { beta: true } }),
    /session journal unavailable/,
  );
  retaining.chrome.storage.session.set = writeSession;
  await retaining.context.recoverDirectPreferences();
  assert.deepEqual(retaining.data.settings, { beta: true });
});

test('a failed first journal read retains new direct records and receipts for Retry', async () => {
  for (const { key, initial, direct, expected } of [
    { key: 'settings', initial: { alpha: true }, direct: 7, expected: { alpha: true } },
    { key: 'settings.migrated', initial: ['one'], direct: ['two'], expected: ['one', 'two'] },
  ]) {
    const failed = deferred();
    const current = worker({ saved: { [key]: initial } });
    const readSession = current.chrome.storage.session.get;
    current.chrome.storage.session.get = async () => {
      failed.resolve();
      throw new Error('brief session read failure');
    };

    await current.chrome.storage.local.set({ [key]: direct });
    await failed.promise;
    await settle();
    current.chrome.storage.session.get = readSession;
    await current.context.recoverDirectPreferences();

    const actual = key.endsWith('.migrated') ? [...current.data[key]].sort() : current.data[key];
    assert.deepEqual(actual, expected, key);
    assert.equal(Number.isSafeInteger(current.data['hushfacebookWeb.storageRevisions'][key]), true, key);
  }
});

test('a deferred direct change composes with recovery loaded on Retry', async () => {
  const recoveryKey = 'hushfacebookWeb.pendingPreferenceRecovery';
  for (const { key, saved, recovery, direct, expected } of [
    {
      key: 'settings',
      saved: 7,
      recovery: { missing: false, expected: 7, mutation: { replace: { alpha: true } } },
      direct: 8,
      expected: { alpha: true },
    },
    {
      key: 'settings.migrated',
      saved: ['two'],
      recovery: { missing: false, expected: ['two'], mutation: { union: ['one', 'two'] } },
      direct: ['three'],
      expected: ['one', 'three', 'two'],
    },
  ]) {
    const failed = deferred();
    const current = worker({
      saved: { [key]: saved },
      session: { [recoveryKey]: { [key]: recovery } },
    });
    const readSession = current.chrome.storage.session.get;
    current.chrome.storage.session.get = async () => {
      failed.resolve();
      throw new Error('brief session read failure');
    };

    await current.chrome.storage.local.set({ [key]: direct });
    await failed.promise;
    await settle();
    current.chrome.storage.session.get = readSession;
    await current.context.recoverDirectPreferences();

    const actual = key.endsWith('.migrated') ? [...current.data[key]].sort() : current.data[key];
    assert.deepEqual(actual, expected, key);
  }
});

test('deferred direct changes stay bounded per key without losing fields or receipts', async () => {
  const { context, data } = worker({ saved: { settings: {}, 'settings.migrated': [] } });
  let record = {};
  let receipt = [];
  for (let index = 0; index < 100; index++) {
    const nextRecord = { ...record, [`field${index}`]: index };
    const recordChange = { oldValue: record, newValue: nextRecord };
    context.deferDirectChange(
      'settings',
      recordChange,
      context.directPreferenceMutation('settings', recordChange),
      index === 99,
    );
    record = nextRecord;

    const nextReceipt = [`migration${index}`];
    const receiptChange = { oldValue: receipt, newValue: nextReceipt };
    context.deferDirectChange(
      'settings.migrated',
      receiptChange,
      context.directPreferenceMutation('settings.migrated', receiptChange),
      index === 99,
    );
    receipt = nextReceipt;
  }
  data.settings = structuredClone(record);
  data['settings.migrated'] = structuredClone(receipt);

  assert.equal(vm.runInContext('deferredDirectChanges.size', context), 2);
  await context.recoverDirectPreferences();

  assert.deepEqual(data.settings, record);
  assert.equal(data['settings.migrated'].length, 100);
  assert.deepEqual(new Set(data['settings.migrated']), new Set(Array.from({ length: 100 }, (_, i) => `migration${i}`)));
  assert.equal(vm.runInContext('deferredDirectChanges.size', context), 0);
});

test('a failed direct-write verification reports an older worker overwrite instead of dropping it', async () => {
  const { context, chrome, data, calls } = worker({
    saved: { settings: { alpha: 0 } },
    tabs: { 7: true },
  });
  const read = chrome.storage.local.get;
  const workerRead = deferred();
  const resumeWorker = deferred();
  const verificationFailed = deferred();
  let reads = 0;
  chrome.storage.local.get = async (keys) => {
    reads++;
    if (reads === 1) {
      const snapshot = await read(keys);
      workerRead.resolve();
      await resumeWorker.promise;
      return snapshot;
    }
    if (reads === 2) {
      verificationFailed.resolve();
      throw new Error('brief verification failure');
    }
    return read(keys);
  };

  const local = context.mutateStorage({ key: 'settings', mutation: { set: { alpha: 1 } } });
  await workerRead.promise;
  await chrome.storage.local.set({ settings: { alpha: 2 } });
  await verificationFailed.promise;
  resumeWorker.resolve();
  await local;
  await new Promise((resolve) => setTimeout(resolve, 75));
  await context.mutateStorage({ key: 'drain', mutation: { set: { done: true } } });
  await context.recoverDirectPreferences();

  assert.deepEqual(data.settings, { alpha: 1 });
  assert.deepEqual(calls.sent, [[7, 'storage-error']]);
});

// Facebook's top frame, as Chrome describes the sender of the isolated script's messages.
const topFrame = (id = 1, url = 'https://www.facebook.com/') => ({
  tab: { id }, frameId: 0, origin: new URL(url).origin, url, documentId: `document-${id}`,
});
// One message through the worker's listener. Null means it never answered.
function ask({ listeners }, message, sender = topFrame()) {
  return new Promise((resolve) => {
    let answered = false;
    const kept = listeners.messages[0](message, sender, (answer) => {
      answered = true;
      resolve(answer);
    });
    if (!kept && !answered) resolve(null);
  });
}

test('the worker answers only the isolated script in a Facebook top frame', async () => {
  const current = worker({ saved: { settings: { alpha: true } } });
  const recover = { type: 'storage:recover' };
  assert.equal(await ask(current, recover, { id: 'popup', url: 'chrome-extension://abc/popup.html' }), null);
  for (const sender of [
    { ...topFrame(), frameId: 3 },
    { ...topFrame(), frameId: 3, documentLifecycle: 'active' },
    { tab: { id: 1 }, frameId: 2, origin: 'https://game1.apps.fbsbx.com', url: 'https://game1.apps.fbsbx.com/' },
    topFrame(1, 'http://www.facebook.com/'),
    topFrame(1, 'https://www.facebook.com.evil.example/'),
    { ...topFrame(), origin: 'https://evil.example' },
    { ...topFrame(), url: 'https://evil.example/' },
    { ...topFrame(), tab: { id: '1' } },
  ]) {
    const answer = await ask(current, recover, sender);
    assert.equal(answer.ok, false, JSON.stringify(sender));
    assert.match(answer.error, /cannot ask the extension/);
  }
  assert.equal((await ask(current, recover, topFrame(2, 'https://web.facebook.com/groups/feed/'))).ok, true);
  // Chrome gives a prerendered page's top frame its own frameId until the page is shown.
  const prerendered = { ...topFrame(3), frameId: 41, documentLifecycle: 'prerender' };
  assert.equal((await ask(current, recover, prerendered)).ok, true, 'a prerendered Facebook page loads its settings');
});

const OPENS_KEY = 'hushfacebookWeb.pendingOpens';
const KEPT_TABS_KEY = 'hushfacebookWeb.keptTabs';
const OPEN_FAILED = "HushFacebook Web settings didn't open in this tab. Reload Facebook, then click again.";
// The tabs the toolbar button is waiting on, as storage.session has them.
const pending = (current) => Object.keys(current.session[OPENS_KEY] ?? {}).map(Number);
async function pendingAsk(current, sender) {
  const answer = await ask(current, { type: 'settings:pending' }, sender);
  assert.equal(answer.ok, true);
  return answer.result;
}

test('a tab the toolbar button reloaded opens the panel once, even after Chrome stopped the worker', async () => {
  const first = worker();
  assert.equal(await first.context.openSettings({ id: 2, index: 1, url: 'https://web.facebook.com/' }), 'reloaded');
  assert.deepEqual(pending(first), [2]);
  const [name, when] = first.calls.alarms.at(-1);
  assert.equal(name, 'open-settings-wait');
  assert.ok(when > Date.now() + 55 * 1000 && when <= Date.now() + 62 * 1000, String(when - Date.now()));
  // The worker that starts for the page's ask has nothing but storage.session.
  const restarted = worker({ session: first.session, tabs: { 2: true } });
  const frame = topFrame(2, 'https://web.facebook.com/');
  assert.equal(await pendingAsk(restarted, frame), true);
  assert.equal(await pendingAsk(restarted, frame), false, 'once');
  assert.deepEqual(pending(restarted), []);
  assert.deepEqual(restarted.calls.sent, [], 'the page opens the panel itself');
  assert.equal(await pendingAsk(restarted, topFrame(3)), false, 'a tab the button never asked for');
});

test('from another site the panel opens in the new Facebook tab, and more clicks go back to it', async () => {
  const current = worker();
  const elsewhere = { id: 3, index: 4, url: 'https://example.com/' };
  assert.equal(await current.context.openSettings(elsewhere), 'new tab');
  assert.equal(current.session[OPENS_KEY][99].opener, 3);
  assert.equal(await current.context.openSettings(elsewhere), 'waiting');
  assert.equal(await current.context.openSettings({ id: 99, index: 5, url: 'https://www.facebook.com/' }), 'waiting');
  assert.deepEqual(current.calls.created, ['https://www.facebook.com/'], 'one tab however many clicks');
  assert.deepEqual(current.calls.reloaded, []);
  assert.deepEqual(current.calls.activated, [99]);
  assert.equal(await pendingAsk(current, topFrame(99)), true);
  assert.equal(await current.context.openSettings(elsewhere), 'new tab', 'once it opened, a click starts over');
});

test("a tab whose script is up but never heard opens the panel at once or on the next click", async () => {
  // A new tab whose page was up before its record was saved hears straight away.
  const quick = worker({ tabs: { 99: true } });
  assert.equal(await quick.context.openSettings({ id: 3, index: 0, url: 'https://example.com/' }), 'new tab');
  assert.deepEqual(quick.calls.sent, [[99, 'open-settings']]);
  assert.deepEqual(pending(quick), []);
  assert.equal(await pendingAsk(quick, topFrame(99)), false, 'and its own ask does not open it twice');

  // That page asked too early, and the worker stopped before it could tell it: the record stays.
  const stopped = worker();
  await stopped.context.openSettings({ id: 3, index: 0, url: 'https://example.com/' });
  const next = worker({ session: stopped.session, tabs: { 99: true } });
  assert.equal(await next.context.openSettings({ id: 3, index: 0, url: 'https://example.com/' }), 'opened');
  assert.deepEqual(next.calls.activated, [99]);
  assert.deepEqual(next.calls.sent, [[99, 'open-settings']]);
  assert.deepEqual(next.calls.created, []);
  assert.deepEqual(pending(next), []);
});

test('a closed tab drops its record, and one that never asks gets a "!" saying why', async () => {
  const current = worker();
  await current.context.openSettings({ id: 2, index: 1, url: 'https://www.facebook.com/' });
  await current.context.openSettings({ id: 6, index: 2, url: 'https://www.facebook.com/' });
  assert.deepEqual(current.calls.reloaded, [2, 6]);
  current.listeners.removed.forEach((fn) => fn(6));
  await settle();
  assert.deepEqual(pending(current), [2]);

  await current.context.sweepOpens(current.calls.alarms.at(-1)[1]);
  assert.deepEqual(pending(current), []);
  assert.deepEqual(current.calls.tabButton.slice(-2), [[2, '!'], [2, OPEN_FAILED]]);
  assert.deepEqual(current.calls.badge, [], 'the button elsewhere keeps its badge');
  assert.equal(await pendingAsk(current, topFrame(2)), false, 'a page that loads after that leaves the panel shut');
  assert.equal(await current.context.openSettings({ id: 2, index: 1, url: 'https://www.facebook.com/' }), 'reloaded', 'a click tries again');
  assert.deepEqual(current.calls.tabButton.slice(-2), [[2, null], [2, 'HushFacebook Web settings']]);
});

test('the wait ends on the alarm, and a page that asks too late lights the "!" as well', async () => {
  const at = Date.now() - 61 * 1000;
  const alarmed = worker({ session: { [OPENS_KEY]: { 4: { at } } } });
  alarmed.listeners.alarm.forEach((fn) => fn({ name: 'open-settings-wait' }));
  await settle();
  assert.deepEqual(pending(alarmed), []);
  assert.deepEqual(alarmed.calls.tabButton, [[4, '!'], [4, OPEN_FAILED]]);

  const late = worker({ session: { [OPENS_KEY]: { 4: { at } } } });
  assert.equal(await pendingAsk(late, topFrame(4)), false);
  assert.deepEqual(late.calls.tabButton, [[4, '!'], [4, OPEN_FAILED]]);
  assert.equal(await late.context.openSettings({ id: 4, index: 0, url: 'https://www.facebook.com/' }), 'reloaded', 'an old record is no reason to wait');
});

// Chrome drops a tab's own badge and tooltip when the tab loads a page, so the reloaded page's
// count paints the "!" again, and has to bring back the tooltip that says why with it.
test('a "!" painted again after a reload keeps the tooltip that says why', async () => {
  const failed = worker({ session: { [OPENS_KEY]: { 5: { at: Date.now() - 61 * 1000 } } }, tabs: { 5: true } });
  await failed.context.sweepOpens();
  await ask(failed, { type: 'badge:count', count: 12 }, topFrame(5));
  assert.deepEqual(failed.calls.tabButton.slice(-2), [[5, '!'], [5, OPEN_FAILED]]);
  await ask(failed, { type: 'badge:count', count: 3 }, topFrame(6));
  assert.deepEqual(failed.calls.tabButton.slice(-2), [[6, '3'], [6, 'HushFacebook Web settings']], 'other tabs keep the usual tooltip');
});

// What one tab's button says now: its last badge text, titles left out.
const tabText = (current, tabId) => current.calls.tabButton
  .filter(([id, value]) => id === tabId && !(typeof value === 'string' && value.startsWith('HushFacebook Web'))).at(-1)?.[1];
const tabColor = (current, tabId) => current.calls.tabColor.filter(([id]) => id === tabId).at(-1)?.[1];
const showCount = (current, count, sender = topFrame(5)) => ask(current, { type: 'badge:count', count }, sender);

test("a Facebook tab's button shows how many posts were hidden there, 999+ past 999, and nothing at 0", async () => {
  const current = worker();
  assert.equal((await showCount(current, 3)).ok, true);
  assert.equal(tabText(current, 5), '3');
  assert.equal(tabColor(current, 5), '#5F6368');
  await showCount(current, 999);
  assert.equal(tabText(current, 5), '999');
  await showCount(current, 1000);
  assert.equal(tabText(current, 5), '999+', 'four characters at most');
  await showCount(current, 4, topFrame(6));
  assert.equal(tabText(current, 6), '4');
  await showCount(current, 0);
  assert.equal(tabText(current, 5), null, 'back to what every tab shows');
  assert.equal(tabText(current, 6), '4', 'each tab its own');
  assert.deepEqual(current.calls.badge, [], 'the button elsewhere keeps its badge');

  for (const message of [{ type: 'badge:count' }, { type: 'badge:count', count: -1 }, { type: 'badge:count', count: 1.5 }, { type: 'badge:count', count: '2' }, { type: 'badge:count', count: 2, tab: 6 }]) {
    assert.equal((await ask(current, message, topFrame(6))).ok, false, JSON.stringify(message));
  }
  assert.equal(tabText(current, 6), '4');
  const prerendered = await showCount(current, 8, { ...topFrame(7), frameId: 2, documentLifecycle: 'prerender' });
  assert.equal(prerendered.result, false, 'a prerendered page is not the tab yet');
  assert.equal(tabText(current, 7), undefined);
  assert.equal((await showCount(current, 2, topFrame(8, 'https://example.com/'))).ok, false, 'only Facebook');

  // A tab showing nothing keeps no record, and a closed tab's count goes with it.
  assert.deepEqual(Object.keys(current.session['hushfacebookWeb.tabBadges']), ['6']);
  await showCount(current, 3);
  current.listeners.removed.forEach((fn) => fn(6));
  await settle();
  assert.deepEqual(Object.keys(current.session['hushfacebookWeb.tabBadges']), ['5']);
});

test('a click or a page with nothing hidden keeps no badge record, so they never crowd out the tabs that have one', async () => {
  const current = worker({ tabs: { 5: true } });
  assert.equal(await current.context.openSettings({ id: 5, index: 0, url: 'https://www.facebook.com/' }), 'opened');
  await showCount(current, 0, topFrame(6));
  assert.deepEqual(Object.keys(current.session['hushfacebookWeb.tabBadges'] ?? {}), []);
  await showCount(current, 4, topFrame(6));
  assert.deepEqual(Object.keys(current.session['hushfacebookWeb.tabBadges']), ['6']);
  await showCount(current, 0, topFrame(6));
  assert.equal(tabText(current, 6), null, 'still taken off the button');
  assert.deepEqual(Object.keys(current.session['hushfacebookWeb.tabBadges']), []);
});

test('"!" and NEW come before the count, and the count comes back once they go', async () => {
  // A tab whose settings never opened keeps its "!", and a click puts its count back.
  const failed = worker({ session: { [OPENS_KEY]: { 5: { at: Date.now() - 61 * 1000 } } }, tabs: { 5: true } });
  await failed.context.sweepOpens();
  assert.equal(tabText(failed, 5), '!');
  await showCount(failed, 12);
  assert.equal(tabText(failed, 5), '!');
  assert.equal(await failed.context.openSettings({ id: 5, index: 0, url: 'https://www.facebook.com/' }), 'opened');
  assert.equal(tabText(failed, 5), '12');
  assert.deepEqual(failed.calls.tabButton.at(-1), [5, 'HushFacebook Web settings']);

  // NEW is the text every tab shares, so a tab with a count sets none while it shows.
  const newer = worker({ release: { tag_name: 'v0.0.10' } });
  await showCount(newer, 3);
  await showCount(newer, 4, topFrame(6));
  await newer.context.checkForUpdate(1000);
  assert.deepEqual(newer.calls.badge, ['NEW']);
  assert.equal(tabText(newer, 5), null);
  assert.equal(tabText(newer, 6), null);
  assert.equal(tabColor(newer, 5), '#9D70EB', "in NEW's color");
  await showCount(newer, 5);
  assert.equal(tabText(newer, 5), null, 'a count that comes in later waits too');
  newer.setRelease({ tag_name: 'v0.0.4' });
  await newer.context.checkForUpdate(1000 + DAY);
  assert.deepEqual(newer.calls.badge, ['NEW', '']);
  assert.equal(tabText(newer, 5), '5');
  assert.equal(tabText(newer, 6), '4');
});

test("a page being left takes only its own count off the button, never the next page's", async () => {
  const current = worker();
  const first = { ...topFrame(5), documentId: 'first' };
  await showCount(current, 9, first);
  // The next page in the tab sends before the page it replaced is gone.
  await showCount(current, 2, { ...topFrame(5), documentId: 'second' });
  const leaving = { ...first, frameId: 3, documentLifecycle: 'pending_deletion' };
  assert.equal((await showCount(current, 0, leaving)).result, false);
  assert.equal(tabText(current, 5), '2');
  // Gone to another site: the page left is the tab's last, so its count comes off.
  await showCount(current, 7, { ...topFrame(6), documentId: 'third' });
  assert.equal((await showCount(current, 0, { ...topFrame(6), documentId: 'third', frameId: 4, documentLifecycle: 'cached' })).result, true);
  assert.equal(tabText(current, 6), null);
  assert.equal((await showCount(current, 3, { ...topFrame(6), documentId: 'third', frameId: 4, documentLifecycle: 'cached' })).ok, false, 'a page being left can only take it off');

  // Even asking from the top frame, onto a next page that has nothing hidden and so no record.
  await showCount(current, 9, { ...topFrame(7), documentId: 'fourth' });
  await showCount(current, 0, { ...topFrame(7), documentId: 'fifth' });
  assert.equal((await showCount(current, 5, { ...topFrame(7), documentId: 'fourth', documentLifecycle: 'pending_deletion' })).result, false);
  assert.equal(tabText(current, 7), null);
  assert.equal(current.session['hushfacebookWeb.tabBadges']?.[7], undefined);
});

test('Keep your place keeps its own tab from Memory Saver and lets it go, where the browser can', async () => {
  // The answer comes from the worker's own realm, so it's compared field by field.
  const keep = async (w, value, sender = topFrame(5)) => {
    const answer = await ask(w, { type: 'tab:keep', keep: value }, sender);
    return [answer.ok, answer.result];
  };
  const current = worker();
  assert.deepEqual(await keep(current, true), [true, true]);
  assert.deepEqual(await keep(current, false), [true, true]);
  assert.deepEqual(current.calls.discardable, [[5, false], [5, true]]);
  assert.deepEqual(await keep(current, true, { ...topFrame(6), frameId: 2, documentLifecycle: 'prerender' }), [true, false], 'a prerendered page is not the tab yet');
  assert.deepEqual(current.calls.discardable, [[5, false], [5, true]]);
  assert.equal(current.listeners.updated.length, 0, 'and nothing listens to every tab for it');

  const older = worker({ discardError: new TypeError('Unexpected property "autoDiscardable"') });
  assert.deepEqual(await keep(older, true), [true, false], 'a browser without the setting is told no, not an error');
  assert.deepEqual(await keep(worker({ discardError: 'ignored' }), true), [true, false], 'and so is one that takes it and does nothing');
});

test("a page left for another site can let go of its tab, and a late let-go never undoes the next page's hold", async () => {
  const keep = async (w, value, sender) => {
    const answer = await ask(w, { type: 'tab:keep', keep: value }, sender);
    return [answer.ok, answer.result];
  };
  const page = (documentId, more = {}) => ({ ...topFrame(5), documentId, ...more });
  // How Chrome 156 describes a page whose tab has already moved on to another site.
  const leaving = (documentId, documentLifecycle = 'pending_deletion') => page(documentId, { frameId: 6, documentLifecycle });
  const current = worker();
  assert.deepEqual(await keep(current, true, page('a')), [true, true]);
  assert.deepEqual(await keep(current, false, leaving('a')), [true, true]);
  assert.deepEqual(current.calls.discardable, [[5, false], [5, true]]);
  assert.deepEqual(await keep(current, true, page('a')), [true, true]);
  assert.deepEqual(await keep(current, false, leaving('a', 'cached')), [true, true], 'so can one on its way into the back/forward cache');
  assert.deepEqual(current.calls.discardable, [[5, false], [5, true], [5, false], [5, true]]);
  current.calls.discardable.splice(2);
  assert.equal((await ask(current, { type: 'tab:keep', keep: false }, leaving('a', 'active'))).ok, false, 'a frame that is not leaving gets nothing');
  assert.equal((await ask(current, { type: 'tab:keep', keep: true }, leaving('a'))).ok, false, 'a page on its way out cannot keep the tab');
  assert.equal((await ask(current, { type: 'storage:recover' }, leaving('a'))).ok, false, 'or ask for anything else');
  assert.equal((await ask(current, { type: 'tab:keep', keep: false }, { ...leaving('a'), url: 'https://evil.example/', origin: 'https://evil.example' })).ok, false);

  assert.deepEqual(await keep(current, true, page('a')), [true, true]);
  assert.deepEqual(await keep(current, true, page('b')), [true, true]);
  assert.deepEqual(await keep(current, false, leaving('a')), [true, true], 'the page before is told it is let go');
  assert.deepEqual(current.calls.discardable, [[5, false], [5, true], [5, false], [5, false]], 'and the tab stays kept for the page after it');
  assert.deepEqual(await keep(current, false, page('b')), [true, true]);
  assert.deepEqual(current.calls.discardable.at(-1), [5, true]);

  const letGo = current.calls.discardable.length;
  assert.deepEqual(await keep(current, false, leaving('c')), [true, true]);
  assert.equal(current.calls.discardable.length, letGo + 1, 'once let go, the tab has no page holding it');
  assert.deepEqual(current.calls.discardable.at(-1), [5, true]);
  const unsupported = worker({ discardError: new TypeError('Unexpected property "autoDiscardable"') });
  assert.deepEqual(await keep(unsupported, true, page('a')), [true, false]);
  assert.deepEqual(await keep(unsupported, false, leaving('b')), [true, false], "a hold that never took isn't anyone's to guard");
  assert.deepEqual(await keep(current, true, page('b')), [true, true]);
  current.listeners.removed.forEach((fn) => fn(5));
  const before = current.calls.discardable.length;
  assert.deepEqual(await keep(current, false, leaving('c')), [true, true]);
  assert.equal(current.calls.discardable.length, before + 1, 'a closed tab is forgotten, so its id is free for the next tab');
});

test("a let-go that arrives while the next page's hold is still on its way waits for it, and loses", async () => {
  const page = (documentId, more = {}) => ({ ...topFrame(5), documentId, ...more });
  const current = worker();
  await ask(current, { type: 'tab:keep', keep: true }, page('a'));
  const next = ask(current, { type: 'tab:keep', keep: true }, page('b'));
  const late = ask(current, { type: 'tab:keep', keep: false }, page('a', { frameId: 6, documentLifecycle: 'pending_deletion' }));
  assert.deepEqual([(await next).result, (await late).result], [true, true]);
  assert.deepEqual(current.calls.discardable, [[5, false], [5, false]]);
});

const KEPT_SESSION_KEY = 'hushfacebookWeb.keptTabsSession';

test('a kept tab is remembered while the worker stops and starts, and the first worker after an update, reload or restart lets it go', async () => {
  const page = (documentId, more = {}) => ({ ...topFrame(5), documentId, ...more });
  const first = worker();
  await settle();
  assert.deepEqual(first.session, { [KEPT_SESSION_KEY]: true }, 'the first worker marks the session');
  assert.equal(KEPT_TABS_KEY in first.data, false, 'and with nothing kept, writes nothing');
  assert.equal((await ask(first, { type: 'tab:keep', keep: true }, page('b'))).result, true);
  assert.deepEqual(Object.keys(first.data[KEPT_TABS_KEY]), ['5']);
  // Made a day before the worker restarts, so only the session mark can keep it.
  first.data[KEPT_TABS_KEY][5].at -= DAY;

  // Chrome stopped the worker and started it again: same session, same holds.
  const restarted = worker({ saved: first.data, session: { ...first.session } });
  await settle();
  assert.equal((await ask(restarted, { type: 'tab:keep', keep: false }, page('a', { frameId: 6, documentLifecycle: 'pending_deletion' }))).result, true);
  assert.deepEqual(restarted.calls.discardable, [], "a page let go late still can't undo the hold once the worker has stopped and started");

  // Updated, reloaded, turned off and on, or a browser started again: storage.session is empty,
  // the old pages can't ask any more, so the new worker lets their tabs go.
  const old = { [KEPT_TABS_KEY]: { 5: { document: 'b', at: Date.now() - DAY }, 6: { document: 'c', at: Date.now() - DAY } } };
  const updated = worker({ saved: old, gone: [6] });
  await settle();
  assert.deepEqual(updated.calls.discardable, [[5, true]], 'tab 6 is closed by now');
  assert.deepEqual(Object.keys(updated.data[KEPT_TABS_KEY]), [], 'a closed tab is cleared with the rest');
  assert.deepEqual(updated.session, { [KEPT_SESSION_KEY]: true });

  // A page that kept its tab once this worker had started keeps it, even when its ask came first.
  const quick = worker({ saved: old });
  assert.equal((await ask(quick, { type: 'tab:keep', keep: true }, { ...page('d'), tab: { id: 8 } })).result, true);
  await settle();
  assert.deepEqual(Object.keys(quick.data[KEPT_TABS_KEY]), ['8']);
  assert.deepEqual(quick.calls.discardable.filter(([id]) => id === 8), [[8, false]]);

  // The records go only once the browser has the tabs back.
  let open;
  const slow = worker({ saved: old, hold: new Promise((resolve) => { open = resolve; }) });
  await settle();
  assert.deepEqual(slow.calls.discardable, [[5, true], [6, true]]);
  assert.deepEqual(Object.keys(slow.data[KEPT_TABS_KEY]), ['5', '6'], 'nothing is cleared while the browser is still being asked');
  open();
  await settle();
  assert.deepEqual(Object.keys(slow.data[KEPT_TABS_KEY]), []);
});

test('a hold is saved before the browser is asked, and the newest holds stay when there are too many', async () => {
  const page = (id) => ({ ...topFrame(id), documentId: `d${id}` });
  const marked = { [KEPT_SESSION_KEY]: true };
  let open;
  const current = worker({ session: marked, hold: new Promise((resolve) => { open = resolve; }) });
  const asked = ask(current, { type: 'tab:keep', keep: true }, page(5));
  await settle();
  assert.deepEqual(Object.keys(current.data[KEPT_TABS_KEY]), ['5'], 'a worker stopped mid-ask still knows the tab may be kept');
  open();
  assert.equal((await asked).result, true);

  // Kept a day ago in this browser session, and still kept.
  const busy = worker({ session: marked, saved: { [KEPT_TABS_KEY]: { 9: { document: 'x', at: Date.now() - DAY } } } });
  for (let id = 100; id < 163; id++) assert.equal((await ask(busy, { type: 'tab:keep', keep: true }, page(id))).result, true);
  assert.equal(Object.keys(busy.data[KEPT_TABS_KEY]).length, 64);
  assert.equal('9' in busy.data[KEPT_TABS_KEY], true, 'an old hold stays while there is room');
  await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal((await ask(busy, { type: 'tab:keep', keep: true }, page(1))).result, true);
  const ids = Object.keys(busy.data[KEPT_TABS_KEY]);
  assert.equal(ids.length, 64);
  assert.equal(ids.includes('1'), true, 'the newest hold stays, whatever its tab id');
  assert.equal(ids.includes('9'), false, 'the oldest goes');
});

test("a let-go whose records can't be read still lets the tab go", async () => {
  const current = worker({ session: { [KEPT_SESSION_KEY]: true }, readError: new Error('storage is broken') });
  const leaving = { ...topFrame(5), documentId: 'a', frameId: 6, documentLifecycle: 'pending_deletion' };
  assert.equal((await ask(current, { type: 'tab:keep', keep: false }, leaving)).result, true);
  assert.deepEqual(current.calls.discardable, [[5, true]]);
  assert.equal((await ask(current, { type: 'tab:keep', keep: true }, { ...topFrame(5), documentId: 'b' })).ok, false, 'a hold that cannot be recorded is not made');
  assert.deepEqual(current.calls.discardable, [[5, true]]);
});

test('a save that fails after the browser has answered, or after a newer hold wins, changes nothing', async () => {
  const page = (documentId, more = {}) => ({ ...topFrame(5), documentId, ...more });
  const marked = { [KEPT_SESSION_KEY]: true };
  const full = async () => { throw new Error('QUOTA_BYTES quota exceeded'); };

  // A late let-go meets the next page's hold while saves fail: the hold stays.
  const current = worker({ session: { ...marked } });
  assert.equal((await ask(current, { type: 'tab:keep', keep: true }, page('b'))).result, true);
  current.chrome.storage.local.set = full;
  const late = await ask(current, { type: 'tab:keep', keep: false }, page('a', { frameId: 6, documentLifecycle: 'pending_deletion' }));
  assert.equal(late.ok, true);
  assert.equal(late.result, true);
  assert.deepEqual(current.calls.discardable, [[5, false]], "the next page's hold isn't undone");

  // A hold the browser made, where only the save after it failed, is kept and said so.
  let open;
  const kept = worker({ session: { ...marked }, hold: new Promise((resolve) => { open = resolve; }) });
  const asked = ask(kept, { type: 'tab:keep', keep: true }, page('c'));
  await settle();
  assert.deepEqual(kept.calls.discardable, [[5, false]]);
  kept.chrome.storage.local.set = full;
  open();
  const answer = await asked;
  assert.equal(answer.ok, true, 'not reported as lost');
  assert.equal(answer.result, true);
  assert.deepEqual(Object.keys(kept.data[KEPT_TABS_KEY]), ['5'], 'saved before the browser was asked');

  // A hold whose first save fails is never asked for.
  const refused = worker({ session: { ...marked }, writeError: new Error('QUOTA_BYTES quota exceeded') });
  assert.equal((await ask(refused, { type: 'tab:keep', keep: true }, page('d'))).ok, false);
  assert.deepEqual(refused.calls.discardable, []);
});

test('the worker refuses request shapes, keys and file names it does not know', async () => {
  const current = worker({ saved: { settings: { alpha: true }, other: 'x' } });
  for (const message of [
    { type: 'storage:remove', key: 'other' },
    { type: 'storage:set', key: 'settings', value: {} },
    { type: 'storage:recover', extra: true },
    { type: 'settings:pending', tab: 2 },
    { type: 'update:check', force: true },
    { type: 'tab:keep' },
    { type: 'tab:keep', keep: 'yes' },
    { type: 'tab:keep', keep: true, tab: 2 },
    { type: 'storage:mutate', key: 'hushfacebookWeb.storageRevisions', mutation: { set: {} } },
    { type: 'storage:mutate', key: 'other', mutation: { set: {} } },
    { type: 'storage:mutate', key: 'settings', mutation: { set: { alpha: { nested: true } } } },
    { type: 'storage:mutate', key: 'settings', mutation: { set: JSON.parse('{"__proto__":true}') } },
    { type: 'storage:mutate', key: 'settings', mutation: { set: { css: 'x'.repeat(70000) } } },
    { type: 'storage:mutate', key: 'settings.migrated', mutation: { union: ['Bad id'] } },
    { type: 'storage:migrate', key: 'settings@abc', doneKey: 'settings@abc.migrated', mutation: { set: {} }, receipt: [], sourceKey: 'other', sourceDoneKey: 'settings.migrated' },
    // Only a v0.0.2 account record (seven characters at most) can be copied, never another account's current one.
    { type: 'storage:migrate', key: 'settings@abc', doneKey: 'settings@abc.migrated', mutation: { set: {} }, receipt: [], sourceKey: `settings@${'a'.repeat(32)}`, sourceDoneKey: `settings@${'a'.repeat(32)}.migrated` },
    { type: 'storage:migrate', key: 'settings@abc', doneKey: 'settings@abc.migrated', mutation: { set: {} }, receipt: [], sourceKey: 'settings@1z141z3', sourceDoneKey: 'settings.migrated' },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: '../a.jpg', key: KEY },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'CON.jpg', key: KEY },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'flag \u{e0067}\u{e0062}.jpg', key: KEY },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'photo.jpg‮gpj', key: KEY },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: '.hidden.jpg', key: KEY },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'no extension', key: KEY },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'a.jpg', key: KEY, saveAs: true },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'a.jpg' },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'a.jpg', key: 'short' },
    { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'a.jpg', key: '../../0f8e2a52-6a51' },
    { type: 'download:cancel' },
    { type: 'download:cancel', key: KEY, id: 7 },
  ]) {
    const answer = await ask(current, message);
    assert.equal(answer.ok, false, JSON.stringify(message));
    assert.match(answer.error, /not allowed/, JSON.stringify(message));
  }
  assert.equal(current.data.other, 'x');
  assert.deepEqual(current.calls.downloads, []);

  const css = await ask(current, { type: 'storage:mutate', key: 'settings', mutation: { set: { customCss: 'x'.repeat(50000) } } });
  assert.equal(css.ok, true, 'the longest text setting still saves');
  assert.equal(current.data.settings.customCss.length, 50000);
  for (const [url, error] of [
    ['https://example.com/a.jpg', /not a Facebook file/],
    ['https://user:pass@scontent.xx.fbcdn.net/a.jpg', /not a Facebook file/],
    ['https://scontent.xx.fbcdn.net:8443/a.jpg', /not a Facebook file/],
  ]) {
    const answer = await ask(current, { type: 'download', url, name: 'a.jpg', key: KEY });
    assert.equal(answer.ok, false, url);
    assert.match(answer.error, error, url);
  }
});

test('downloads stop at eight a window for each page, and another page keeps its own allowance', async () => {
  const current = worker();
  const download = (n) => ({ type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'Pat photo.jpg', key: `key-${String(n).padStart(4, '0')}` });
  const saving = await Promise.all(Array.from({ length: 8 }, (_, n) => ask(current, download(n))));
  for (const answer of saving) assert.equal(answer.ok, true);
  assert.equal(current.calls.downloads.length, 8);
  const ninth = await ask(current, download(8));
  assert.equal(ninth.ok, false);
  assert.match(ninth.error, /too many extension requests/);
  assert.equal(current.calls.downloads.length, 8, 'the ninth never reached chrome.downloads');

  assert.equal((await ask(current, download(9), topFrame(2))).ok, true);
  assert.equal(current.calls.downloads.length, 9);
});

test('download keys matching Object.prototype names do not collide with prototype properties', async () => {
  const current = worker();
  for (const key of ['constructor', 'toString', 'hasOwnProperty']) {
    const start = await ask(current, { type: 'download', url: 'https://scontent.xx.fbcdn.net/v/a.jpg', name: 'Pat photo.jpg', key });
    assert.equal(start.ok, true, `download with key ${key} succeeds`);
    const cancel = await ask(current, { type: 'download:cancel', key });
    assert.equal(cancel.ok, true, `cancel with key ${key} succeeds`);
  }
});

test('background accepts .m4a audio-only download filenames', async () => {
  const current = worker();
  const res = await ask(current, {
    type: 'download',
    url: 'https://video.xx.fbcdn.net/v/t42/audio_128.mp4',
    name: 'Pat reel 12345 audio.m4a',
    key: '11111111-2222-4333-8444-555555555555',
  });
  assert.equal(res.ok, true);
});
