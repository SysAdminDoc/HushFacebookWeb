// The page half's storage (createBridgeStorage in src/core/bridge.js) when a write fails while a
// read is on its way: the cases five earlier designs were refuted with, then every ordering of a
// small set of events, each checked against what storage really holds.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBridgeStorage } from '../src/core/bridge.js';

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
const quiet = { log: { error() {} } };
const KEY = 'keepSpeed.rate';

// The isolated half and chrome.storage as the page sees them: requests wait until the test
// answers them, unless auto is on. commit() is a change landing in storage from another tab
// (or this one's write the test lets land), with no push unless the test sends one.
function fakeWorker(initial = {}) {
  const stored = structuredClone(initial);
  const requests = [];
  let push;
  const commit = (key, value) => {
    if (value === undefined || value === null) delete stored[key];
    else stored[key] = structuredClone(value);
    return null;
  };
  const snapshot = () => structuredClone(stored);
  const run = ({ type, payload }) => (type === 'storage:load' ? snapshot()
    : commit(payload.key, type === 'storage:remove' ? undefined : payload.value));
  const worker = {
    auto: false,
    stored,
    requests,
    commit,
    snapshot,
    push: (data, meta) => push(data, meta),
    of: (type) => requests.filter((request) => request.type === type),
    bridge: {
      on(name, listener) { if (name === 'storage') push = listener; },
      request(type, payload) {
        const request = { type, payload, ...deferred() };
        requests.push(request);
        if (worker.auto) request.resolve(run(request));
        return request.promise;
      },
    },
  };
  return worker;
}

// P1: this tab's write of 2 is on its way, another tab saves 3 (its push lost), and a failure
// about another key starts Retry, whose read finds 3 before or after the write fails.
for (const first of ['write fails', 'read answers']) {
  test(`P1 a write that fails while Retry reads ends on the other tab's change the read found (${first})`, async () => {
    const worker = fakeWorker({ [KEY]: 1 });
    const storage = createBridgeStorage(worker.bridge, quiet);
    worker.of('storage:load')[0].resolve(worker.snapshot());
    await new Promise((resolve) => storage.whenReady(resolve));
    const writing = storage.setConfirmed(KEY, 2).then(() => 'saved', () => 'failed');
    worker.commit(KEY, 3);
    worker.push({}, { error: 'read failed', keys: ['settings'] });
    const retrying = storage.retry();
    await settle();
    const [, read] = worker.of('storage:load');
    if (first === 'write fails') {
      worker.of('storage:set')[0].reject(new Error('storage unavailable'));
      await settle();
      read.resolve(worker.snapshot());
    } else {
      read.resolve(worker.snapshot());
      await settle();
      assert.equal(storage.get(KEY), 2, 'the write still on its way stays on the page');
      worker.of('storage:set')[0].reject(new Error('storage unavailable'));
    }
    worker.auto = true;
    await retrying;
    assert.equal(await writing, 'failed');
    await settle();
    assert.equal(storage.get(KEY), 3, 'the page shows what storage holds');
    assert.equal(await storage.retry(), true);
    await settle();
    assert.deepEqual(worker.of('storage:set').map(({ payload }) => payload.value), [2], "Retry doesn't send 2 over 3");
    assert.equal(worker.stored[KEY], 3);
    assert.equal(storage.get(KEY), 3);
    assert.equal(storage.status().state, 'ready');
  });
}

test("P2 a write that fails after this tab's earlier save landed shows that save, not an older read's value", async () => {
  const worker = fakeWorker({ [KEY]: 1 });
  const storage = createBridgeStorage(worker.bridge, quiet);
  worker.of('storage:load')[0].resolve(worker.snapshot());
  await new Promise((resolve) => storage.whenReady(resolve));
  worker.push({}, { error: 'read failed', keys: ['settings'] });
  const retrying = storage.retry();
  await settle();
  storage.set(KEY, 5);
  const writing = storage.setConfirmed(KEY, 2).then(() => 'saved', () => 'failed');
  const [five, two] = worker.of('storage:set');
  worker.of('storage:load')[1].resolve(worker.snapshot());
  await retrying;
  assert.equal(storage.get(KEY), 2, 'the writes still on their way stay on the page');
  five.resolve(worker.commit(KEY, 5));
  await settle();
  two.reject(new Error('storage unavailable'));
  assert.equal(await writing, 'failed');
  await settle();
  assert.equal(storage.get(KEY), 5, 'the page shows what storage holds');
  assert.equal(storage.status().state, 'error', '2 is still waiting for Retry');
  worker.auto = true;
  assert.equal(await storage.retry(), true);
  assert.deepEqual(worker.of('storage:set').map(({ payload }) => payload.value), [5, 2, 2], 'Retry sends 2, still the latest this tab wants');
  assert.equal(worker.stored[KEY], 2);
  assert.equal(storage.get(KEY), 2);
  assert.equal(storage.status().state, 'ready');
});

test('P3 a write queued before the first load that then fails stays for Retry over an unchanged key', async () => {
  const worker = fakeWorker({ [KEY]: 1 });
  const storage = createBridgeStorage(worker.bridge, quiet);
  storage.set(KEY, 5);
  const writing = storage.setConfirmed(KEY, 2).then(() => 'saved', () => 'failed');
  worker.of('storage:load')[0].resolve(worker.snapshot());
  await settle();
  assert.deepEqual(worker.of('storage:set').map(({ payload }) => payload.value), [2], 'only the newer write goes');
  worker.of('storage:set')[0].reject(new Error('storage unavailable'));
  assert.equal(await writing, 'failed');
  await settle();
  assert.equal(storage.get(KEY), 1);
  assert.equal(storage.status().state, 'error');
  worker.auto = true;
  assert.equal(await storage.retry(), true);
  assert.equal(worker.of('storage:set').length, 2, 'Retry sends 2 again');
  assert.equal(worker.stored[KEY], 2);
  assert.equal(storage.get(KEY), 2);
  assert.equal(storage.status().state, 'ready');
});

for (const first of ['read answers', 'write answers']) {
  test(`P4 a write queued before the first load that lands isn't undone by an older read Retry made (${first})`, async () => {
    const worker = fakeWorker({ [KEY]: 1 });
    const storage = createBridgeStorage(worker.bridge, quiet);
    const writing = storage.setConfirmed(KEY, 2);
    worker.of('storage:load')[0].resolve(worker.snapshot());
    await settle();
    worker.push({}, { error: 'read failed', keys: ['settings'] });
    const retrying = storage.retry();
    await settle();
    const before = worker.snapshot();
    worker.commit(KEY, 2);
    const [write] = worker.of('storage:set');
    const read = worker.of('storage:load')[1];
    if (first === 'read answers') {
      read.resolve(before);
      await retrying;
      write.resolve(null);
    } else {
      write.resolve(null);
      await settle();
      read.resolve(before);
      await retrying;
    }
    await writing;
    await settle();
    assert.equal(worker.stored[KEY], 2);
    assert.equal(storage.get(KEY), 2, 'the page shows the write that landed');
    assert.equal(storage.status().state, 'ready');
  });
}

// The fifth attempt's review: a write that landed, then an older read answering after a load
// in between had finished.
test('a landed write is not undone by an older read that answers after it', async () => {
  const worker = fakeWorker({ [KEY]: 1 });
  const storage = createBridgeStorage(worker.bridge, quiet);
  worker.of('storage:load')[0].resolve(worker.snapshot());
  await new Promise((resolve) => storage.whenReady(resolve));
  worker.push({}, { error: 'read failed', keys: ['settings'] });
  const retry1 = storage.retry();
  await settle();
  storage.set(KEY, 5);
  worker.of('storage:load')[1].resolve(worker.snapshot());
  await retry1;
  assert.equal(storage.get(KEY), 5);
  worker.push({}, { error: 'read failed', keys: ['settings'] });
  const retry2 = storage.retry();
  await settle();
  const before = worker.snapshot();
  const [five] = worker.of('storage:set');
  five.resolve(worker.commit(KEY, 5));
  await settle();
  worker.of('storage:load')[2].resolve(before);
  await retry2;
  await settle();
  assert.deepEqual({ stored: worker.stored[KEY], shown: storage.get(KEY) }, { stored: 5, shown: 5 });
});

// The bridge refuses the write at once (too many waiting, too large) while another tab's change
// sits unheard behind a failure that named no key.
for (const write of ['set', 'remove', 'setConfirmed']) {
  test(`a ${write} the bridge refuses before Retry reads ends on the saved value, and Retry agrees with the status`, async () => {
    const worker = fakeWorker({ [KEY]: 1 });
    worker.auto = true;
    let refuse = true;
    const real = worker.bridge.request;
    worker.bridge.request = (type, payload) => (
      refuse && type !== 'storage:load' ? Promise.reject(new Error('too many extension requests are waiting')) : real(type, payload)
    );
    const storage = createBridgeStorage(worker.bridge, quiet);
    await new Promise((resolve) => storage.whenReady(resolve));
    await settle();
    const outcome = write === 'set' ? (storage.set(KEY, 2), null)
      : (write === 'remove' ? storage.remove(KEY) : storage.setConfirmed(KEY, 2)).then(() => 'saved', () => 'failed');
    refuse = false;
    worker.commit(KEY, 3);
    worker.push({}, { error: 'read failed' });
    const first = await storage.retry();
    await settle();
    const after = { first, shown: storage.get(KEY), state: storage.status().state };
    const second = await storage.retry();
    await settle();
    assert.deepEqual(
      { ...after, second, shownAfter: storage.get(KEY), stored: worker.stored[KEY], outcome: outcome && await outcome },
      { first: true, shown: 3, state: 'ready', second: true, shownAfter: 3, stored: 3, outcome: outcome ? 'failed' : null },
    );
  });
}

test('a plain save that fails before Retry reads answers leaves what the read found', async () => {
  const worker = fakeWorker({ [KEY]: 1 });
  const storage = createBridgeStorage(worker.bridge, quiet);
  worker.of('storage:load')[0].resolve(worker.snapshot());
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.set(KEY, 2);
  worker.commit(KEY, 3);
  worker.push({}, { error: 'read failed' });
  const retried = storage.retry();
  await settle();
  worker.of('storage:set')[0].reject(new Error('the browser refused the change'));
  await settle();
  worker.of('storage:load')[1].resolve(worker.snapshot());
  const result = await retried;
  await settle();
  assert.deepEqual({ result, shown: storage.get(KEY), state: storage.status().state }, { result: true, shown: 3, state: 'ready' });
});

// A read that began before this tab's save of 5 was answered can't say anything about the key's
// value, since it may have run before 5 landed. Another tab's 100 it found is still news, so the
// write of 2 refused under it isn't sent over 100 by Retry.
for (const first of ['write fails', 'read answers']) {
  test(`a read that may predate this tab's landed save still shows another tab's change (${first})`, async () => {
    const worker = fakeWorker({ [KEY]: 1 });
    const storage = createBridgeStorage(worker.bridge, quiet);
    worker.of('storage:load')[0].resolve(worker.snapshot());
    await new Promise((resolve) => storage.whenReady(resolve));
    worker.push({}, { error: 'read failed', keys: ['settings'] });
    const retrying = storage.retry();
    await settle();
    storage.set(KEY, 5);
    worker.of('storage:set')[0].resolve(worker.commit(KEY, 5));
    await settle();
    const writing = storage.setConfirmed(KEY, 2).then(() => 'saved', () => 'failed');
    worker.commit(KEY, 100);
    const refuse = () => worker.of('storage:set')[1].reject(new Error('storage unavailable'));
    if (first === 'write fails') refuse();
    await settle();
    worker.of('storage:load')[1].resolve(worker.snapshot());
    await retrying;
    if (first === 'read answers') refuse();
    assert.equal(await writing, 'failed');
    worker.auto = true;
    assert.equal(await storage.retry(), true);
    await settle();
    // The push for 100 comes last, so only what the read found could have stopped the resend.
    worker.push({ [KEY]: 100 });
    await settle();
    assert.deepEqual(
      { sent: worker.of('storage:set').map(({ payload }) => payload.value), stored: worker.stored[KEY], shown: storage.get(KEY), state: storage.status().state },
      { sent: [5, 2], stored: 100, shown: 100, state: 'ready' },
    );
  });
}

// Answers that come back out of order (one timed out on the page's side, say): the older save's
// late answer doesn't make the page think storage went back to it.
test("an older save's late answer doesn't count over a newer one's", async () => {
  const worker = fakeWorker({ [KEY]: 1 });
  const storage = createBridgeStorage(worker.bridge, quiet);
  worker.of('storage:load')[0].resolve(worker.snapshot());
  await new Promise((resolve) => storage.whenReady(resolve));
  storage.set(KEY, 5);
  storage.set(KEY, 2);
  const [five, two] = worker.of('storage:set');
  worker.commit(KEY, 5);
  two.resolve(worker.commit(KEY, 2));
  await settle();
  five.resolve(null);
  await settle();
  const writing = storage.setConfirmed(KEY, 7).then(() => 'saved', () => 'failed');
  worker.of('storage:set')[2].reject(new Error('storage unavailable'));
  assert.equal(await writing, 'failed');
  await settle();
  assert.deepEqual({ shown: storage.get(KEY), stored: worker.stored[KEY], state: storage.status().state }, { shown: 2, stored: 2, state: 'error' });
});

// ---------------------------------------------------------------------------- every ordering
//
// A small model checker. One key. This tab runs a fixed list of writes, another tab may save
// fresh values (100, 101, ...), storage runs one operation at a time, and what the isolated half
// sends the page arrives in the order storage ran it: chrome.storage answers one context's calls
// in order, and a push leaves when the isolated half's own read of the change comes back. With
// lateReads, a read's answer may also arrive after later ones, as a delayed snapshot can. Every
// ordering of the enabled events is run, depth first, from a fresh page each time.
//
// Checked after every step:
// - a read's answer never puts back a value from before a write of this tab's that landed after
//   that read ran;
// - Retry resends only this tab's latest write, and never after the page heard of another tab's
//   change (or a failure that may have hidden one) it didn't know of when that write was made;
// - Retry answers true only with the status ready;
// - once nothing is on its way: the status isn't stuck loading, ready means the page shows what
//   storage holds, and with no change hidden from the page it shows what storage holds anyway.
// At the end, Retry is pressed until the status is ready (nothing fails any more), and the page
// must show what storage holds; with no other tab and nothing hidden, storage holds this tab's
// latest write.

const flush = () => new Promise((resolve) => setImmediate(resolve));
const shownAs = (value) => JSON.stringify(value === undefined ? null : value);
const SYSTEM_EVENTS = new Set(['run-write', 'run-read', 'forward', 'deliver', 'deliver-late']);

// Two events commute when one only touches the page (the bridge, and the tail of the request
// queues) and the other only storage (and the head of those queues, or the tail of what goes back
// to the page). An ordering that differs from one already run only by swapping such a pair
// reaches the same states, so it's skipped (sleep sets). A delivery is checked against the writes
// that landed before it, so it never commutes with a landing.
const PAGE_EVENTS = new Set(['act', 'deliver', 'deliver-late', 'retry']);
const LANDINGS = new Set(['run-write', 'other']);
const QUEUE_ONLY = new Set(['refuse-write', 'fail-read', 'unrelated-failure']);
// With late reads a read's answer waits on its own, so the read only meets the queue of what
// goes back to the page through the writes that land around it.
const BESIDE_LATE_READS = new Set(['refuse-write', 'unrelated-failure', 'forward', 'forward-fails']);
function independent(a, b, lateReads) {
  const [x, y] = [a.split(':')[0], b.split(':')[0]];
  if (x === 'end' || y === 'end') return false;
  if (PAGE_EVENTS.has(x) && PAGE_EVENTS.has(y)) return false;
  if (!PAGE_EVENTS.has(x) && !PAGE_EVENTS.has(y)) {
    const pair = (one, two) => (x === one && two.has(y)) || (y === one && two.has(x));
    return pair('other', QUEUE_ONLY) || (lateReads && pair('run-read', BESIDE_LATE_READS));
  }
  const [page, store] = PAGE_EVENTS.has(x) ? [x, y] : [y, x];
  return !(page.startsWith('deliver') && LANDINGS.has(store));
}

async function runSchedule(config, path, maxSteps) {
  const w = {
    stored: { value: 1, prov: 'I' },
    pendingWrites: [],
    pendingLoads: [],
    changes: 0,
    fifo: [],
    late: [],
    ops: 0,
    step: 0,
    used: { act: 0, other: 0, fail: 0, readFail: 0, forwardFail: 0, unrelated: 0, retry: 0 },
    actionSteps: [],
    actionOf: new WeakMap(),
    reveals: [],
    hidden: [],
    landings: [],
    loaded: false,
    loadedStep: 0,
    recovering: false,
    violation: null,
    trace: [],
  };
  let push;
  const fail = (message) => {
    w.violation ??= `${message}\n    ${config.name}: ${w.trace.join(' > ')}`;
  };
  const checkResend = (action) => {
    if (action !== w.used.act - 1) fail(`Retry resent write ${action}, not this tab's latest`);
    // A write made before the first load goes over whatever that load finds, as before.
    const made = Math.max(w.actionSteps[action], w.loadedStep);
    for (const reveal of w.reveals) {
      if (!reveal.prov.startsWith('O') || reveal.step <= made) continue;
      if (w.reveals.some((earlier) => earlier.prov === reveal.prov && earlier.step <= made)) continue;
      fail(`Retry resent write ${action} after the page heard of ${reveal.prov}, newer than that write`);
    }
    if (w.hidden.some((step) => step > made)) fail(`Retry resent write ${action} after a failure that may have hidden a change`);
  };
  const bridge = {
    on(name, listener) { if (name === 'storage') push = listener; },
    request(type, payload) {
      const request = { type, payload, ...deferred() };
      if (type === 'storage:load') {
        w.pendingLoads.push(request);
        return request.promise;
      }
      if (w.actionOf.has(payload)) checkResend(w.actionOf.get(payload));
      else w.actionOf.set(payload, w.used.act - 1);
      request.action = w.actionOf.get(payload);
      w.pendingWrites.push(request);
      return request.promise;
    },
  };
  const storage = createBridgeStorage(bridge, quiet);
  storage.whenReady(() => {
    w.loaded = true;
    w.loadedStep = w.step;
  });
  const shown = () => storage.get(KEY);
  const quietNow = () => !w.pendingWrites.length && !w.pendingLoads.length && !w.changes && !w.fifo.length && !w.late.length;
  const enabled = () => {
    const list = [];
    const budget = (name) => !w.recovering && w.used[name] < (config[name] ?? 0);
    if (!w.recovering && w.used.act < config.actions.length) list.push('act');
    if (budget('other')) list.push('other');
    if (w.pendingWrites.length) {
      list.push('run-write');
      if (budget('fail')) list.push('refuse-write');
    }
    if (w.pendingLoads.length) {
      list.push('run-read');
      if (budget('readFail')) list.push('fail-read');
    }
    if (w.changes) {
      list.push('forward');
      if (budget('forwardFail')) list.push('forward-fails');
    }
    if (budget('unrelated')) list.push('unrelated-failure');
    if (w.fifo.length) list.push('deliver');
    for (let index = 0; index < w.late.length; index++) list.push(`deliver-late:${index}`);
    if (budget('retry') && storage.status().state === 'error') list.push('retry');
    if (!w.recovering && quietNow() && w.used.act === config.actions.length) list.push('end');
    return list;
  };
  const land = (value, prov) => {
    w.landings.push({ prov, op: ++w.ops });
    if (shownAs(value) === shownAs(w.stored.value)) return;
    w.stored = { value, prov };
    w.changes++;
  };
  const deliverRead = async ({ request, snap }) => {
    w.reveals.push({ prov: snap.prov, step: w.step });
    const before = shownAs(shown());
    request.resolve(snap.value === undefined ? {} : { [KEY]: snap.value });
    await flush();
    const after = shownAs(shown());
    if (after !== before && after === shownAs(snap.value)
      && w.landings.some(({ prov, op }) => prov.startsWith('T') && op > snap.op)) {
      fail("a read's answer undid a write of this tab's that landed after the read ran");
    }
  };
  const perform = async (event) => {
    w.trace.push(event);
    const [name, index] = event.split(':');
    if (name === 'act') {
      const action = config.actions[w.used.act];
      w.actionSteps.push(w.step);
      w.used.act++;
      const [kind, text] = action.split(':');
      w.trace[w.trace.length - 1] = action;
      if (kind === 'set') storage.set(KEY, Number(text));
      else if (kind === 'confirm') void storage.setConfirmed(KEY, Number(text)).catch(() => {});
      else void storage.remove(KEY).catch(() => {});
    } else if (name === 'other') {
      const value = 100 + w.used.other++;
      w.trace[w.trace.length - 1] = `other:${value}`;
      land(value, `O${value}`);
    } else if (name === 'run-write') {
      const request = w.pendingWrites.shift();
      const value = request.type === 'storage:remove' || request.payload.value === null ? undefined : request.payload.value;
      land(value, `T${request.action}`);
      w.fifo.push({ kind: 'answer', request, ok: true });
    } else if (name === 'refuse-write') {
      w.used.fail++;
      w.fifo.push({ kind: 'answer', request: w.pendingWrites.shift(), ok: false });
    } else if (name === 'run-read') {
      const request = w.pendingLoads.shift();
      const entry = { kind: 'read', request, snap: { value: w.stored.value, prov: w.stored.prov, op: ++w.ops } };
      if (config.lateReads) w.late.push(entry);
      else w.fifo.push(entry);
    } else if (name === 'fail-read') {
      w.used.readFail++;
      w.fifo.push({ kind: 'answer', request: w.pendingLoads.shift(), ok: false });
    } else if (name === 'forward') {
      w.changes--;
      w.fifo.push({ kind: 'push', value: w.stored.value, prov: w.stored.prov });
    } else if (name === 'forward-fails') {
      w.used.forwardFail++;
      w.changes--;
      w.fifo.push({ kind: 'failure', keys: [KEY] });
    } else if (name === 'unrelated-failure') {
      w.used.unrelated++;
      w.fifo.push({ kind: 'failure', keys: ['settings'] });
    } else if (name === 'deliver' || name === 'deliver-late') {
      const entry = name === 'deliver' ? w.fifo.shift() : w.late.splice(Number(index), 1)[0];
      if (entry.kind === 'answer') {
        if (entry.ok) entry.request.resolve(null);
        else entry.request.reject(new Error('storage unavailable'));
      } else if (entry.kind === 'read') {
        await deliverRead(entry);
        return;
      } else if (entry.kind === 'push') {
        w.reveals.push({ prov: entry.prov, step: w.step });
        push({ [KEY]: entry.value ?? null }, {});
      } else {
        if (entry.keys.includes(KEY)) w.hidden.push(w.step);
        push({}, { error: 'read failed', keys: entry.keys });
      }
    } else if (name === 'retry') {
      w.used.retry++;
      void storage.retry().then((result) => {
        if (result === true && storage.status().state !== 'ready') fail(`Retry answered true with the status ${storage.status().state}`);
      });
    }
    // Storage's own events settle no promise of the page's, so only the page's need a turn.
    if (PAGE_EVENTS.has(name)) await flush();
  };
  const checkQuiet = () => {
    const { state } = storage.status();
    if (state === 'loading') fail('the status stays loading with nothing on its way');
    if (state === 'ready' && shownAs(shown()) !== shownAs(w.stored.value)) {
      fail(`the status is ready but the page shows ${shownAs(shown())} and storage holds ${shownAs(w.stored.value)}`);
    }
    if (w.loaded && !w.hidden.length && shownAs(shown()) !== shownAs(w.stored.value)) {
      fail(`nothing was hidden, but the page shows ${shownAs(shown())} and storage holds ${shownAs(w.stored.value)}`);
    }
  };

  await flush();
  let asleep = new Set();
  for (let at = 0; ; at++) {
    if (w.violation) return { path, violation: w.violation };
    const list = enabled().filter((event) => !asleep.has(event));
    if (!list.length) {
      // Every way on was already run with its events in another order.
      path.length = at;
      return { path, pruned: true };
    }
    if (at === path.length) path.push({ pick: 0, of: list.length });
    else if (path[at].of !== list.length) {
      return { path, violation: `the run wasn't repeatable at step ${at}\n    ${config.name}: ${w.trace.join(' > ')}` };
    }
    if (at >= maxSteps) {
      path.length = at;
      return { path, truncated: true };
    }
    const event = list[path[at].pick];
    if (event === 'end') break;
    asleep = new Set([...asleep, ...list.slice(0, path[at].pick)].filter((other) => independent(other, event, config.lateReads)));
    w.step = at + 1;
    await perform(event);
    if (quietNow()) checkQuiet();
  }
  path.length = Math.min(path.length, w.trace.length + 1);

  // Nothing fails any more: Retry until the status is ready.
  w.recovering = true;
  w.trace.push('|');
  for (let round = 0; round < 3 && storage.status().state === 'error'; round++) {
    w.trace.push('retry');
    void storage.retry().then((result) => {
      if (result === true && storage.status().state !== 'ready') fail(`Retry answered true with the status ${storage.status().state}`);
    });
    await flush();
    for (let list = enabled(); list.length; list = enabled()) {
      w.step++;
      await perform(list.find((event) => SYSTEM_EVENTS.has(event.split(':')[0])));
    }
  }
  if (storage.status().state !== 'ready') fail(`after Retry the status is ${storage.status().state}`);
  if (shownAs(shown()) !== shownAs(w.stored.value)) {
    fail(`after Retry the page shows ${shownAs(shown())} and storage holds ${shownAs(w.stored.value)}`);
  }
  if (!w.used.other && !w.hidden.length && config.actions.length) {
    const [kind, text] = config.actions.at(-1).split(':');
    const wish = kind === 'remove' ? undefined : Number(text);
    if (shownAs(w.stored.value) !== shownAs(wish)) {
      fail(`no other tab and nothing hidden, but storage holds ${shownAs(w.stored.value)}, not this tab's latest ${shownAs(wish)}`);
    }
  }
  return { path, violation: w.violation };
}

// Every ordering, depth first: each run takes the next untried choice at its last step that has
// one, and the first choice after it.
async function explore(config, maxSteps = config.maxSteps ?? 26) {
  let path = [];
  let runs = 0;
  let truncated = 0;
  for (;;) {
    const result = await runSchedule(config, path, maxSteps);
    if (!result.pruned) runs++;
    if (result.violation) return { runs, truncated, violation: result.violation };
    if (result.truncated) truncated++;
    ({ path } = result);
    while (path.length && path.at(-1).pick + 1 >= path.at(-1).of) path.pop();
    if (!path.length) return { runs, truncated };
    path.at(-1).pick++;
  }
}

// The default run keeps to a few seconds. HFW_RACES_DEEP=1 adds a second Retry to each and the
// larger cases (about a minute).
const DEEP = process.env.HFW_RACES_DEEP === '1';
const SCENARIOS = [
  // P1: a confirmed write, another tab's save, an unrelated failure and Retry, the write
  // landing or refused.
  { name: 'confirmed write, other tab, unrelated failure', actions: ['confirm:2'], other: 1, fail: 1, unrelated: 1, retry: 1 },
  // P2: a plain save then a confirmed one, either refused, around Retry's read.
  { name: 'two writes, other tab', actions: ['set:5', 'confirm:2'], other: 1, fail: 1, retry: 1 },
  // A failure that hides the key's change, and a removal.
  { name: 'removal, other tab, hidden change', actions: ['remove'], other: 1, fail: 1, forwardFail: 1, retry: 1 },
  // The worker restarting under a read, and a write refused twice.
  { name: 'read fails, refused twice', actions: ['confirm:2'], other: 1, fail: 2, readFail: 1, retry: 2 },
  // Reads whose answers come late.
  { name: 'late reads, confirmed write, other tab', actions: ['confirm:2'], other: 1, fail: 1, unrelated: 1, retry: 1, lateReads: true },
  ...(DEEP ? [
    { name: 'confirmed write, other tab, unrelated failure, two Retries', actions: ['confirm:2'], other: 1, fail: 1, unrelated: 1, retry: 2 },
    { name: 'two writes, unrelated failure', actions: ['set:5', 'confirm:2'], fail: 1, unrelated: 1, retry: 2 },
    { name: 'two writes, other tab, two Retries', actions: ['set:5', 'confirm:2'], other: 1, fail: 1, retry: 2 },
    { name: 'removal, other tab, hidden change, two Retries', actions: ['remove'], other: 1, fail: 1, forwardFail: 1, retry: 2 },
    { name: 'late reads, confirmed write, other tab, two Retries', actions: ['confirm:2'], other: 1, fail: 1, unrelated: 1, retry: 2, lateReads: true },
    { name: 'late reads, two writes', actions: ['set:5', 'confirm:2'], fail: 1, unrelated: 1, retry: 1, lateReads: true },
    // A removal then a write, and the other way round.
    { name: 'removal then write, other tab', actions: ['remove', 'confirm:2'], other: 1, fail: 1, retry: 2 },
    { name: 'write then removal, unrelated failure', actions: ['confirm:2', 'remove'], fail: 1, unrelated: 1, retry: 2 },
    // Two saves from another tab, the second after the first was heard or not.
    { name: 'two saves from another tab', actions: ['confirm:2'], other: 2, fail: 1, unrelated: 1, retry: 1 },
    // Late reads with a hidden change, and with another tab under two writes.
    { name: 'late reads, removal, hidden change', actions: ['remove'], other: 1, fail: 1, forwardFail: 1, retry: 2, lateReads: true },
    { name: 'late reads, two writes, other tab', actions: ['set:5', 'confirm:2'], other: 1, fail: 1, retry: 1, lateReads: true },
    // Three writes, two of them refused.
    { name: 'three writes, two refused', actions: ['set:5', 'confirm:2', 'set:7'], fail: 2, retry: 1, maxSteps: 32 },
  ] : []),
];

for (const scenario of SCENARIOS) {
  test(`every ordering keeps the page on what storage holds: ${scenario.name}`, async (t) => {
    const started = Date.now();
    const { runs, truncated, violation } = await explore(scenario);
    t.diagnostic(`${runs} orderings in ${Date.now() - started} ms`);
    if (violation) t.diagnostic(violation);
    assert.equal(violation, undefined, `after ${runs} orderings`);
    assert.ok(runs > 50, `${runs} orderings`);
    assert.equal(truncated, 0, `${truncated} of ${runs} orderings hit the step bound`);
  });
}
