// Saves a photo or video under a readable name.
//
// The manager's GM_download does it best: the file goes straight to the downloads folder
// under its name. When there's no GM_download, or it fails (Tampermonkey only allows the file
// types on its list, for one), the file is fetched and handed to a download link instead,
// through GM_xmlhttpRequest when the manager has it, since Facebook's servers don't let the
// page itself read their files, and through fetch otherwise.
//
// A JPEG goes the other way round: fetched and saved through the link first, so the ID Facebook
// writes into its photos comes out on the way (jpeg-meta.js). The manager saves it as served
// only when that fetch fails. Facebook's photo server lets facebook.com read its files
// (Access-Control-Allow-Origin, checked 2026-11-15), so the extension's fetch gets them.
//
// A video Facebook only streams comes as two parts, its picture and its sound. Both are
// fetched the same way, joined into one MP4 (mp4-merge.js) and saved through the link.
//
// The Chrome extension does both of those outside the page first (api.fetchSave): its
// offscreen document fetches the file, cleans or joins it, and chrome.downloads saves it, so
// Facebook's scripts never see a second fetch. Any failure there but a cancel or a final one
// falls back to the page's own fetch above.

import { EXTENSION_RELOADED } from './bridge.js';
import { withoutFacebookId } from './jpeg-meta.js';
import { cancelledError, fetchBlob, fetchParts, joinParts, MAX_JOIN_BYTES, transferBudget } from './media-fetch.js';

export { MAX_JOIN_BYTES };

// A long HD video on a slow connection takes minutes, and the limit covers the whole transfer.
const TIMEOUT = 600000;
const JPEG = /\.jpe?g$/i;
// The tilde too: on Windows Chrome's downloads refuse one in a name that could be a short 8.3
// name ("a~b.jpg").
const RESERVED = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*', '~']);

// What Chrome's downloads refuse anywhere in a name (IsFilenameLegal in Chromium's
// base/i18n/file_util_icu.cc): control and format characters, the second taking in zero-width
// marks, soft hyphens, direction marks and overrides (which can hide a name's real ending) and
// the tag characters inside flag emoji, and the noncharacters.
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const invisible = (char) => {
  const code = char.codePointAt(0);
  return CONTROL_OR_FORMAT.test(char) || (code >= 0xfdd0 && code <= 0xfdef) || (code & 0xfffe) === 0xfffe;
};

// "Pat Example video 1234 HD.mp4". Characters Windows or macOS won't take become spaces.
export function fileName(parts, extension) {
  const joined = parts.filter(Boolean).join(' ').normalize('NFC');
  let clean = '';
  for (const char of joined) clean += RESERVED.has(char) || invisible(char) ? ' ' : char;
  // A leading dot would make a hidden file.
  const base = clean.replace(/\s+/g, ' ').trim().replace(/^[. ]+/, '');
  const cut = [...base].slice(0, 100).join('').trim().replace(/[. ]+$/, '');
  // Windows keeps CON, NUL, COM1 and the like for devices, and the downloads refuse them.
  const safe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cut) ? `Facebook ${cut}` : cut;
  return `${safe || 'Facebook'}.${extension}`;
}

// Facebook's image server converts files on the way out, and its stp setting says to what:
// ".../1_n.png?stp=dst-jpg_tt6" is a JPEG. That wins over the address's own ending.
export function extensionOf(url, fallback) {
  try {
    const parsed = new URL(url);
    const found = parsed.searchParams.get('stp')?.match(/(?:^|_)dst-(jpe?g|png|webp|gif)/i)
      ?? parsed.pathname.match(/\.(mp4|m4v|m4a|webm|jpe?g|png|gif|webp|heic)$/i);
    return found ? found[1].toLowerCase().replace('jpeg', 'jpg') : fallback;
  } catch {
    return fallback;
  }
}

// A manager's error fields can be text or an object (the browser's own error, say).
const describe = (value) => (value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''));
// Whatever a try threw, as something that reads as a failure: a thrown '', 0, null or the like
// would otherwise end the save as if it had worked.
const failure = (thrown) => thrown || new Error('the download stopped');

// Each try hands back how to stop it: the abort() of the manager's handle, or of the fetch's
// AbortController. Managers don't all keep to the timeout they're given (an anonymous
// GM_xmlhttpRequest can run on), so the deadline is the save's own and covers every try.

function viaManager(download, url, name, timeout) {
  return handOff(download, { url, name, saveAs: false, timeout });
}

// A save something else carries out and reports on in GM_download's shape: the manager's
// download, or the extension's own fetch (api.fetchSave).
function handOff(start, details) {
  let handle = null;
  const done = new Promise((resolve, reject) => {
    handle = start({
      ...details,
      onload: () => resolve(),
      onerror: (error) => reject(Object.assign(new Error(describe(error?.error) || describe(error?.details) || 'the manager could not save it'), {
        cancelled: /cancel/i.test(`${describe(error?.error)} ${describe(error?.details)}`),
        // The extension's downloads: the browser took the file and then stopped, so another
        // try would only hide why.
        final: error?.final === true,
        // EXTENSION_RELOADED from the extension, kept so the failure shows as the reload.
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      })),
      ontimeout: () => reject(new Error('it took too long')),
    });
  });
  return { done, abort: () => handle?.abort?.() };
}

export function saveThroughLink(blob, name, doc, container) {
  const href = URL.createObjectURL(blob);
  let link;
  let handedOff = false;
  try {
    link = doc.createElement('a');
    link.href = href;
    link.download = name;
    link.rel = 'noopener';
    link.style.display = 'none';
    (container ?? doc.body ?? doc.documentElement).append(link);
    link.click();
    handedOff = true;
  } finally {
    try { link?.remove(); } finally {
      // Failed handoffs have no browser download holding the URL.
      if (!handedOff) URL.revokeObjectURL(href);
      else setTimeout(() => URL.revokeObjectURL(href), 60000).unref?.();
    }
  }
}

// api: { download, request } from the manager (env.js gmApi), either may be null, and the
// Chrome extension's fetchSave.
// parts: in place of url, a picture and a sound address to fetch together and join.
// container: where the temporary link goes, so nothing is added to Facebook's markup.
// Returns { done, cancel }. done resolves 'extension', 'manager' or 'link', the way it was saved, or rejects
// (error.cancelled when the person cancelled, here or in the browser). It settles once, and
// whatever ends it first (the save, an error, cancel() or the deadline) stops the try that's
// running. A cancel or the deadline never starts the next try.
export function startSave({ url, parts = null, name, api = {}, doc = globalThis.document, win = globalThis, container = null, deadline = TIMEOUT, byteLimit = MAX_JOIN_BYTES }) {
  let over = false;
  let running = null;
  let settle;
  const done = new Promise((resolve, reject) => {
    settle = (error, how) => {
      if (over) return false;
      over = true;
      clearTimeout(timer);
      const stop = running;
      running = null;
      if (error) {
        reject(error);
        try {
          stop?.abort();
        } catch {
          // The manager's own abort failing changes nothing here: the save is over.
        }
      } else resolve(how);
      return true;
    };
  });
  const timer = setTimeout(() => settle(new Error('it took too long')), deadline);
  const attempt = async (step) => {
    running = step;
    try {
      return await step.done;
    } finally {
      if (running === step) running = null;
    }
  };

  // The extension's own fetch: 'extension' once the browser has the whole file, null to go on
  // to the page's fetch, and undefined when the save is already over.
  const outsidePage = async (source) => {
    try {
      await attempt(handOff(api.fetchSave, { ...source, name, byteLimit, timeout: deadline }));
      return 'extension';
    } catch (thrown) {
      if (over) return undefined;
      const error = failure(thrown);
      if (error.cancelled) throw cancelledError(error);
      if (error.final) throw error;
      return null;
    }
  };

  const run = async () => {
    if (parts) {
      const budget = transferBudget(byteLimit);
      if (api.fetchSave) {
        const how = await outsidePage({ parts });
        if (how !== null) return how;
      }
      const request = api.requestProgress === false ? null : api.request;
      const [picture, sound] = await attempt(fetchParts(parts, { request, win, timeout: deadline, budget }));
      if (over) return undefined;
      const pieces = joinParts(picture, sound);
      saveThroughLink(new (win.Blob ?? Blob)(pieces, { type: 'video/mp4' }), name, doc, container);
      return 'link';
    }
    // A JPEG is fetched and saved through the link first, so Facebook's ID can come out of it
    // on the way (jpeg-meta.js). If the fetch fails, the manager saves it as served.
    let fetchFailed = null;
    let managerFailed = null;
    if (JPEG.test(name)) {
      if (api.fetchSave) {
        const how = await outsidePage({ url });
        if (how !== null) return how;
      }
      try {
        return await fetchAndLink(true);
      } catch (thrown) {
        if (over) return undefined;
        const error = failure(thrown);
        if (error.cancelled || !api.download) throw error;
        fetchFailed = error;
      }
    }
    if (api.download) {
      try {
        await attempt(viaManager(api.download, url, name, deadline));
        return 'manager';
      } catch (thrown) {
        if (over) return undefined;
        const error = failure(thrown);
        // Cancelled in the browser means no, and a final error stands. Anything else, fetch it
        // instead, unless that's what already failed: then its reason, which reads plainer than
        // a manager's code, is the one to show.
        if (error.cancelled) throw cancelledError(error);
        if (error.final) throw error;
        // A manager that's gone because the extension was reloaded says why a fetch that fails
        // too failed: a reload of the page fixes both.
        if (error.code === EXTENSION_RELOADED) managerFailed = error;
        if (fetchFailed) throw managerFailed ?? fetchFailed;
      }
    }
    if (!managerFailed) return fetchAndLink(false);
    try {
      return await fetchAndLink(false);
    } catch (thrown) {
      const error = failure(thrown);
      if (over || error.cancelled) throw error;
      throw managerFailed;
    }
  };
  // The transfer limit holds here too, so a long video served whole can't fill the tab's memory.
  const fetchAndLink = async (clean) => {
    const budget = transferBudget(byteLimit);
    const request = api.requestProgress === false ? null : api.request;
    const served = await attempt(fetchBlob(url, { request, win, timeout: deadline, type: clean ? 'arraybuffer' : 'blob', budget }));
    if (over) return undefined;
    let file = served;
    if (clean) {
      // A manager may hand back a Blob whatever type was asked for.
      const buffer = typeof served?.arrayBuffer === 'function' ? await served.arrayBuffer() : served;
      if (over) return undefined;
      file = new (win.Blob ?? Blob)([withoutFacebookId(new Uint8Array(buffer))], { type: 'image/jpeg' });
    }
    saveThroughLink(file, name, doc, container);
    return 'link';
  };
  run().then((how) => settle(null, how), (error) => settle(failure(error)));
  return { done, cancel: () => settle(cancelledError()) };
}

export function saveFile(options) {
  return startSave(options).done;
}
