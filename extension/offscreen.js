// The Chrome extension's offscreen document. The worker (background.js) opens it for a save it
// fetches outside Facebook's page: a JPEG, cleaned of Facebook's ID, or a video's picture and
// sound, joined (media-fetch.js fetchForSave). It holds the result at a blob: address, which the
// worker hands to chrome.downloads, and lets go of it when the worker says the download ended.
//
// Every extension page hears every runtime message, content scripts' included, so this answers
// only the worker, and only messages addressed to it.

import { fetchForSave } from '../src/core/media-fetch.js';

const TARGET = 'hushfacebook-web:offscreen';
const JOB = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// A file the worker never asked back about (it was stopped, say) goes after this.
const HOLD_AT_MOST = 10 * 60 * 1000;
// job -> { abort } while it's fetched, then { href, timer } while the browser saves it.
const jobs = new Map();

const own = chrome.runtime.getURL('');
const fromWorker = (sender) => !sender?.tab
  && sender?.id === chrome.runtime.id
  && typeof sender.url === 'string'
  && sender.url.startsWith(own);

const report = (message) => chrome.runtime.sendMessage(message).catch(() => {});

const address = (url) => typeof url === 'string' && url.length > 0 && url.length <= 8192;
const validStart = (message) => JOB.test(message.job)
  && (Array.isArray(message.parts)
    ? message.parts.length >= 1 && message.parts.length <= 2 && message.parts.every(address)
    : address(message.url));

function drop(job) {
  const held = jobs.get(job);
  if (!held) return;
  jobs.delete(job);
  if (held.href) {
    clearTimeout(held.timer);
    URL.revokeObjectURL(held.href);
  } else {
    held.abort();
  }
}

function start({ job, url, parts, byteLimit }) {
  if (jobs.has(job)) return;
  const save = fetchForSave(Array.isArray(parts) ? { parts, byteLimit } : { url, byteLimit });
  jobs.set(job, { abort: save.abort });
  save.done.then((blob) => {
    // Stopped while it was fetched.
    if (!jobs.has(job)) return;
    const href = URL.createObjectURL(blob);
    const timer = setTimeout(() => {
      drop(job);
      if (!jobs.size) report({ type: 'offscreen:idle' });
    }, HOLD_AT_MOST);
    jobs.set(job, { href, timer });
    report({ type: 'offscreen:done', job, href });
  }, (error) => {
    if (!jobs.has(job)) return;
    jobs.delete(job);
    report({
      type: 'offscreen:failed',
      job,
      error: String(error?.message || 'the download stopped'),
      ...(error?.final === true ? { final: true } : {}),
    });
  });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== TARGET || !fromWorker(sender)) return false;
  if (message.type === 'start') {
    if (!validStart(message)) {
      respond({ ok: false });
      return false;
    }
    try {
      start(message);
      respond({ ok: true });
    } catch {
      // A limit fetchForSave refuses.
      respond({ ok: false });
    }
    return false;
  }
  if (message.type === 'stop') {
    if (typeof message.job === 'string') drop(message.job);
    respond({ ok: true, remaining: jobs.size });
    return false;
  }
  return false;
});
