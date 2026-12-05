// The Chrome extension's offscreen document (extension/offscreen.js), with a stand-in for the
// chrome APIs and fetch.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { FACEBOOK_ID, ascii, iptc, jpeg, photoshop, resource, segment } from './helpers/jpeg.js';

const TARGET = 'hushfacebook-web:offscreen';
const JOB = '5d3e1c2b-8a4f-4b6e-9c0d-1e2f3a4b5c6d';
const OTHER_JOB = '0f8e2a52-6a51-4c39-9d3b-0e9c3b0d6a11';
const PHOTO = 'https://scontent.xx.fbcdn.net/v/a.jpg';
// The worker, as Chrome describes the sender of its messages.
const workerSender = { id: 'hfw', url: 'chrome-extension://hfw/background.js', origin: 'chrome-extension://hfw' };
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

const restore = [];
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

let loads = 0;
// fetch: what the document's fetch does. Returns how to talk to it and what it said.
async function offscreen(fetch) {
  const listeners = [];
  const reports = [];
  const made = new Map();
  const revoked = [];
  const saved = {
    chrome: globalThis.chrome, fetch: globalThis.fetch, create: URL.createObjectURL, revoke: URL.revokeObjectURL,
  };
  globalThis.chrome = {
    runtime: {
      id: 'hfw',
      getURL: (path) => `chrome-extension://hfw/${path}`,
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (message) => void reports.push(message),
    },
  };
  globalThis.fetch = fetch;
  URL.createObjectURL = (blob) => {
    const href = `blob:chrome-extension://hfw/${made.size}`;
    made.set(href, blob);
    return href;
  };
  URL.revokeObjectURL = (href) => void revoked.push(href);
  restore.push(() => {
    globalThis.chrome = saved.chrome;
    globalThis.fetch = saved.fetch;
    URL.createObjectURL = saved.create;
    URL.revokeObjectURL = saved.revoke;
  });
  await import(`../extension/offscreen.js?run=${loads++}`);
  // One message through its listener. Null means it never answered.
  const ask = (message, sender = workerSender) => new Promise((resolve) => {
    let answered = false;
    const kept = listeners[0](message, sender, (answer) => {
      answered = true;
      resolve(answer);
    });
    if (!kept && !answered) resolve(null);
  });
  return { ask, reports, made, revoked, listeners };
}

test('the offscreen document answers only its own worker, never a page or another extension', async () => {
  let fetches = 0;
  const document = await offscreen(async () => (fetches++, new Response(new Uint8Array(8))));
  assert.equal(document.listeners.length, 1);
  const start = { target: TARGET, type: 'start', job: JOB, url: PHOTO, byteLimit: 750e6 };
  for (const sender of [
    // A content script on Facebook: every extension page hears its runtime messages.
    { id: 'hfw', url: 'https://www.facebook.com/', origin: 'https://www.facebook.com', tab: { id: 1 }, frameId: 0 },
    { ...workerSender, tab: { id: 1 } },
    { id: 'another', url: 'chrome-extension://another/background.js' },
    { id: 'hfw', url: 'chrome-extension://another/background.js' },
    { id: 'hfw' },
  ]) {
    assert.equal(await document.ask(start, sender), null, JSON.stringify(sender));
  }
  assert.equal(await document.ask({ ...start, target: undefined }), null, 'a message for the worker');
  assert.equal(await document.ask({ ...start, type: 'download' }), null);
  for (const bad of [
    { ...start, job: 'not-a-job' },
    { ...start, url: '' },
    { ...start, url: 'x'.repeat(8193) },
    { target: TARGET, type: 'start', job: JOB, parts: [PHOTO, PHOTO, PHOTO], byteLimit: 750e6 },
    { ...start, byteLimit: 750e6 + 1 },
  ]) {
    assert.deepEqual(await document.ask(bad), { ok: false }, JSON.stringify(bad).slice(0, 80));
  }
  await settle();
  assert.equal(fetches, 0);
  assert.deepEqual(document.reports, []);
});

test("the offscreen document fetches a save, hands back a blob: address, and lets go of it when it's stopped", async () => {
  const app13 = segment(0xed, photoshop(resource(0x0404, [...iptc(2, 40, FACEBOOK_ID), 0])));
  const served = jpeg(segment(0xe0, ascii('JFIF\0')), app13);
  const signals = [];
  let answer = () => new Response(served.slice());
  const document = await offscreen(async (url, options) => (signals.push(options.signal), answer(url)));
  assert.deepEqual(await document.ask({ target: TARGET, type: 'start', job: JOB, url: PHOTO, byteLimit: 750e6 }), { ok: true });
  assert.deepEqual(await document.ask({ target: TARGET, type: 'start', job: JOB, url: PHOTO, byteLimit: 750e6 }), { ok: true }, 'the same job again starts nothing');
  await settle();
  assert.equal(signals.length, 1);
  assert.deepEqual(document.reports, [{ type: 'offscreen:done', job: JOB, href: 'blob:chrome-extension://hfw/0' }]);
  const file = document.made.get('blob:chrome-extension://hfw/0');
  assert.equal(file.type, 'image/jpeg');
  assert.equal(Buffer.from(await file.arrayBuffer()).includes('FBMD'), false);

  // A video whose parts don't fit together fails for good, and a stop while one is fetched
  // aborts it with no report.
  answer = () => new Response(new Uint8Array(64));
  assert.deepEqual(await document.ask({ target: TARGET, type: 'start', job: OTHER_JOB, parts: [PHOTO, PHOTO], byteLimit: 750e6 }), { ok: true });
  await settle();
  assert.deepEqual(document.reports[1], { type: 'offscreen:failed', job: OTHER_JOB, error: "the video and its sound didn't fit together", final: true });
  answer = () => new Promise(() => {});
  const third = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
  await document.ask({ target: TARGET, type: 'start', job: third, url: PHOTO, byteLimit: 750e6 });
  assert.deepEqual(await document.ask({ target: TARGET, type: 'stop', job: third }), { ok: true, remaining: 1 });
  assert.equal(signals.at(-1).aborted, true);

  // The worker says the download ended: the file goes, and nothing is left.
  assert.deepEqual(await document.ask({ target: TARGET, type: 'stop', job: JOB }), { ok: true, remaining: 0 });
  assert.deepEqual(document.revoked, ['blob:chrome-extension://hfw/0']);
  assert.deepEqual(await document.ask({ target: TARGET, type: 'stop', job: null }), { ok: true, remaining: 0 });
  await settle();
  assert.equal(document.reports.length, 2);
});
