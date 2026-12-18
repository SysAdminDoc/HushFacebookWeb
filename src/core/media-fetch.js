// Fetching a photo or video's file and making it ready to save, shared by the page's own save
// (download.js) and the extension's offscreen document (extension/offscreen.js), which does the
// same fetch outside Facebook's page.
//
// Each fetch hands back { done, abort }: done settles with the file, and abort() stops the
// transfer (the manager's handle, or the fetch's AbortController).

import { withoutFacebookId } from './jpeg-meta.js';
import { mergeTracks } from './mp4-merge.js';

export const MAX_JOIN_BYTES = 750e6;

export const cancelledError = (cause) => Object.assign(new Error('you cancelled it', cause ? { cause } : undefined), { cancelled: true });

// type: 'blob', or 'arraybuffer' for a part to be joined, so it isn't held as a Blob and a
// copy of it at once. cache: the fetch's cache mode, left to the browser when there's none.
export function fetchBlob(url, { request, win, timeout, type = 'blob', budget, part = 0, cache }) {
  if (request) {
    let handle = null;
    let stopped = false;
    let aborted = false;
    let stopWhenStarted = false;
    let rejectAborted;
    const abort = () => {
      if (aborted) return;
      aborted = true;
      if (!stopped) rejectAborted?.(cancelledError());
      stopped = true;
      stopWhenStarted = true;
      handle?.abort?.();
    };
    const done = new Promise((resolve, reject) => {
      rejectAborted = reject;
      const fail = (error) => {
        if (stopped) return;
        reject(error);
        try { abort(); } catch { /* The other part must still be stopped. */ }
      };
      const observe = (size) => {
        if (!budget || stopped) return !stopped;
        try {
          budget.observe(part, size);
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      };
      handle = request({
        method: 'GET', url, responseType: type, timeout, anonymous: true,
        ...(budget ? { onprogress: (event) => observe(event.loaded) } : {}),
        onload: (response) => {
          if (stopped) return;
          if (!(response.status >= 200 && response.status < 300 && response.response)) {
            fail(new Error(`the server answered ${response.status}`));
            return;
          }
          if (!observe(response.response.byteLength ?? response.response.size)) return;
          stopped = true;
          resolve(response.response);
        },
        onerror: () => fail(new Error("the file couldn't be fetched")),
        ontimeout: () => fail(new Error('it took too long')),
        onabort: () => { if (!stopped) { stopped = true; reject(cancelledError()); } },
      });
      if (stopWhenStarted) {
        try { handle?.abort?.(); } catch { /* A failed start remains failed. */ }
      }
    });
    return { done, abort };
  }
  const controller = new (win.AbortController ?? AbortController)();
  let reader = null;
  let timedOut = false;
  let timer = null;
  const abort = () => {
    clearTimeout(timer);
    controller.abort();
    try { reader?.cancel().catch(() => {}); } catch { /* The body may already be released. */ }
  };
  const pending = Promise.resolve(win.fetch(url, { credentials: 'omit', signal: controller.signal, ...(cache ? { cache } : {}) }));
  if (Number.isFinite(timeout) && timeout > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeout);
  }
  const done = pending.then(async (response) => {
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    if (budget) {
      if (typeof response.body?.getReader !== 'function') throw new Error("this browser can't read the video as a stream");
      const length = Number(response.headers?.get('content-length'));
      if (Number.isFinite(length) && length > budget.limit) throw budget.tooLarge();
      reader = response.body.getReader();
      const chunks = [];
      let bytes = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          if (!ArrayBuffer.isView(next.value)) throw new Error("the video stream sent something that isn't bytes");
          bytes += next.value.byteLength;
          budget.observe(part, bytes);
          chunks.push(next.value);
        }
        if (type !== 'arraybuffer') return new (win.Blob ?? Blob)(chunks);
        const result = new Uint8Array(bytes);
        let offset = 0;
        for (const chunk of chunks) {
          result.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), offset);
          offset += chunk.byteLength;
        }
        return result.buffer;
      } catch (error) {
        abort();
        throw error;
      } finally {
        reader.releaseLock?.();
        reader = null;
      }
    }
    return type === 'arraybuffer' ? response.arrayBuffer() : response.blob();
  }).catch((error) => {
    abort();
    if (timedOut) throw new Error('it took too long', { cause: error });
    throw error;
  }).finally(() => {
    clearTimeout(timer);
  });
  return { done, abort };
}

// A video's parts, fetched at once. One failing stops the rest, since the save is over then.
export function fetchParts(parts, options) {
  const tries = [];
  const abort = () => {
    for (const step of tries) {
      try { step.abort(); } catch { /* One manager's abort must not leave another request running. */ }
    }
  };
  try {
    for (const [part, url] of parts.entries()) tries.push(fetchBlob(url, { ...options, part, type: 'arraybuffer' }));
  } catch (error) {
    abort();
    for (const step of tries) step.done.catch(() => {});
    throw error;
  }
  const done = Promise.all(tries.map((step) => step.done));
  done.catch(abort);
  return { done, abort };
}

export function transferBudget(limit) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_JOIN_BYTES) throw new TypeError('Invalid video transfer limit');
  const seen = new Map();
  // Shown as "Couldn't save it: {reason}.", like every other reason here.
  const tooLarge = () => new Error('it went past the transfer limit. Try a lower quality');
  return {
    limit, tooLarge,
    observe(part, bytes) {
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("the transfer couldn't be measured");
      seen.set(part, Math.max(seen.get(part) ?? 0, bytes));
      if ([...seen.values()].reduce((total, value) => total + value, 0) > limit) throw tooLarge();
    },
  };
}

// Any fault in the parts (a file cut short reads past its end too) gets the reason a save's
// notice shows, with the merger's own kept for the log.
export function joinParts(picture, sound) {
  try {
    return mergeTracks(new Uint8Array(picture), sound ? new Uint8Array(sound) : null);
  } catch (error) {
    throw new Error("the video and its sound didn't fit together", { cause: error });
  }
}

// The offscreen document's whole job for one save: a JPEG at url, fetched and without Facebook's
// ID, or a video's parts fetched within the budget and joined. Nothing comes from the cache or
// goes into it (a private window's save would otherwise leave the file in the normal profile's).
// Returns { done, abort }. done resolves with the Blob to save, or rejects: error.cancelled after
// abort(), and error.final when the same bytes would fail the same way on the page (over the
// limit, or parts that don't fit together), so trying the page's own fetch would only repeat it.
export function fetchForSave({ url, parts = null, byteLimit = MAX_JOIN_BYTES, win = globalThis, timeout = 600000 }) {
  const budget = transferBudget(byteLimit);
  let overLimit = false;
  const watched = {
    limit: budget.limit,
    tooLarge: () => {
      overLimit = true;
      return budget.tooLarge();
    },
    observe(part, bytes) {
      try {
        budget.observe(part, bytes);
      } catch (error) {
        overLimit = true;
        throw error;
      }
    },
  };
  const options = { win, budget: watched, timeout, cache: 'no-store' };
  const step = parts ? fetchParts(parts, options) : fetchBlob(url, { ...options, type: 'arraybuffer' });
  let stopped = false;
  let rejectNow;
  const stop = (error) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    rejectNow(error);
    try { step.abort(); } catch { /* The transfer may already be over. */ }
  };
  const timer = setTimeout(() => stop(new Error('it took too long')), timeout);
  const done = new Promise((resolve, reject) => {
    rejectNow = reject;
    step.done.then((fetched) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      try {
        if (parts) {
          const [picture, sound] = fetched;
          resolve(new (win.Blob ?? Blob)(joinParts(picture, sound), { type: 'video/mp4' }));
        } else {
          resolve(new (win.Blob ?? Blob)([withoutFacebookId(new Uint8Array(fetched))], { type: 'image/jpeg' }));
        }
      } catch (error) {
        reject(Object.assign(error, { final: true }));
      }
    }, (error) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      reject(overLimit ? Object.assign(error, { final: true }) : error);
    });
  });
  // The transfer's own rejection after a stop is already answered by done.
  step.done.catch(() => {});
  return { done, abort: () => stop(cancelledError()) };
}
