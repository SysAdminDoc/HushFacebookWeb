// What the four download switches share: one index of the photos and videos in Facebook's
// data, one Download button, and the save. Each switch adds itself, and the button only offers
// what a switch that's on covers.

import { createDownloadButton } from './button.js';
import { findMedia, findPostPhotos, planSave } from './find.js';
import { EXTENSION_RELOADED } from '../../core/bridge.js';
import { startSave } from '../../core/download.js';
import { gmApi } from '../../core/env.js';
import { plural, t } from '../../core/i18n.js';
import { createMediaIndex, MEDIA_MARKERS } from '../../core/media-index.js';
import { TARGET } from '../../core/target.js';

const IS_EXTENSION = TARGET === 'extension';

const instances = new WeakMap();
const NOTICE_AFTER = 1500;
export const BATCH_PACE_MS = 350;
// Match extension bridge quota (8 downloads per 10s in storage-schema.js) with margin so
// 9+ photo batches never hit rate-limit errors.
export const EXTENSION_WINDOW_MS = 10_500;
export const EXTENSION_WINDOW_LIMIT = 7;
// An error from another realm (a manager's sandbox, say) fails instanceof, so its tag counts too.
const isError = (value) => value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
// A reason that names an address could carry the poster's name, whatever threw it.
const ADDRESS = /[a-z][a-z\d+.-]*:\/\/|www\.|\.(?:com|net|org)\b/i;
// The file fetch's own reason (core/media-fetch.js), which names the status Facebook's file
// server answered with, so it's translated around the number.
const SERVER_ANSWER = /^the server answered (\d{3})$/;
// Its own full stop and anything unseen after it (spaces, zero-width marks) go, since the
// sentence it goes into has one. Empty when there's nothing safe to show.
const reasonOf = (error) => {
  const message = isError(error) && typeof error.message === 'string' ? error.message : '';
  if (!message || ADDRESS.test(message)) return '';
  const status = SERVER_ANSWER.exec(message)?.[1];
  return (status ? t('the server answered {status}', { status }) : t(message)).replace(/[.\s\p{Cf}]+$/u, '');
};

export const QUALITY_OPTION = {
  key: 'quality', type: 'select', label: 'Video quality', default: 'best',
  choices: [
    { value: 'best', label: 'Best (HD when there is one)' },
    { value: 'sd', label: 'Smaller file (SD)' },
    // Facebook's sharpest copy is mostly AV1 (2026-10-22), which older players can't open.
    { value: 'sharpest', label: 'Sharpest (often AV1)' },
    { value: 'audio', label: 'Audio only (.m4a)' },
  ],
};

function create({ win, doc, net, router, diagnostics, log, toast, api = gmApi() }) {
  const index = createMediaIndex();
  const switches = new Map(); // feature id -> { enabled(), quality() } (quality only on switches with that option)
  const anyOn = () => [...switches.values()].some((s) => s.enabled());
  const photosOn = () => Boolean(switches.get('downloadPhotos')?.enabled());
  let saved = 0;
  let failed = 0;
  let batchActive = false;

  // Read off Facebook's own JSON.parse, which every GraphQL answer and inline page blob goes
  // through, so the answers aren't parsed a second time. Nothing is changed, and it reads what
  // the page gets, after the other rules.
  net?.transformResponses({
    id: 'mediaIndex',
    enabled: anyOn,
    markers: MEDIA_MARKERS,
    match: (ctx) => ctx.transport === 'json-parse',
    observe: true,
    transform(data) {
      index.scan(data);
      return false;
    },
  });

  diagnostics?.add('Downloads', () => {
    const known = net ? `${index.size()} photos and videos known` : 'Photos only: the script can\'t reach the page\'s data';
    return `${known}, ${saved} saved, ${failed} failed this visit`;
  });

  async function run(found, container) {
    const settings = switches.get(found.feature);
    const plan = planSave(found, { quality: settings?.quality?.() });
    if (plan.error) {
      toast?.(t(plan.error, plan.params), { tone: 'error' });
      return;
    }
    const save = startSave({ url: plan.url, parts: plan.parts, name: plan.name, api, doc, win, container });
    // A quick save needs no notice. One still going after a moment gets one with Cancel,
    // which stays until the save ends.
    let notice = null;
    const later = setTimeout(() => {
      notice = toast?.(t('Saving {name}', { name: plan.name }), { action: { label: 'Cancel', run: () => save.cancel() }, duration: Infinity });
    }, NOTICE_AFTER);
    try {
      await save.done;
      saved++;
      toast?.(t('Saved {name}', { name: plan.name }));
    } catch (error) {
      if (error?.cancelled) {
        toast?.(t('Cancelled {name}', { name: plan.name }));
        return;
      }
      failed++;
      // The file name carries the poster's name, so it stays out of the message. One the reload
      // stopped is the panel's one reload notice with Reload on it, put back even if it was
      // dismissed, since this click needed it. The error is logged after, so the panel doesn't
      // raise that notice twice.
      if (error?.code === EXTENSION_RELOADED) {
        toast?.(null, { reload: true, tone: 'error' });
        log?.error("Couldn't save a photo or video", error);
        return;
      }
      // A warning, since the panel gives every error a notice of its own and this one already
      // says why. Only a real error's own message is shown, and never one with an address in
      // it (reasonOf).
      log?.warn("Couldn't save a photo or video", error);
      toast?.(t("Couldn't save it: {reason}.", { reason: reasonOf(error) || t('the download stopped') }), { tone: 'error' });
    } finally {
      clearTimeout(later);
      notice?.dismiss?.();
      diagnostics?.changed();
    }
  }

  async function runBatch(items, container, {
    paceMs = BATCH_PACE_MS,
    windowMs = IS_EXTENSION ? EXTENSION_WINDOW_MS : 0,
    windowLimit = IS_EXTENSION ? EXTENSION_WINDOW_LIMIT : 0,
    now = () => Date.now(),
  } = {}) {
    if (batchActive) return { saved: 0, failed: 0, cancelled: false };
    const plans = (Array.isArray(items) ? items : [])
      .map((item) => planSave(item))
      .filter((plan) => !plan.error);
    if (!plans.length) {
      toast?.(t("Couldn't find this photo's file."), { tone: 'error' });
      return { saved: 0, failed: 0, cancelled: false };
    }
    batchActive = true;
    let cancelled = false;
    let doneCount = 0;
    let failedCount = 0;
    let activeSave = null;
    let paceTimer = null;
    let paceWake = null;
    let notice = null;
    const sentAt = [];
    const cancel = () => {
      cancelled = true;
      activeSave?.cancel?.();
      if (paceTimer !== null) {
        clearTimeout(paceTimer);
        paceTimer = null;
      }
      paceWake?.();
      paceWake = null;
    };
    const waitMs = (ms) => new Promise((resolve) => {
      paceWake = resolve;
      paceTimer = setTimeout(() => {
        paceTimer = null;
        paceWake = null;
        resolve();
      }, ms);
    });
    const showProgress = (index) => {
      notice?.dismiss?.();
      notice = toast?.(t('Saving photo {current} of {total}', { current: index + 1, total: plans.length }), {
        action: { label: 'Cancel', run: cancel },
        duration: Infinity,
      });
    };
    try {
      for (let i = 0; i < plans.length; i++) {
        if (cancelled) break;
        if (windowMs > 0 && windowLimit > 0) {
          const ts = now();
          while (sentAt.length && ts - sentAt[0] >= windowMs) sentAt.shift();
          if (sentAt.length >= windowLimit) {
            const wait = Math.max(1, windowMs - (ts - sentAt[0]));
            await waitMs(wait);
            if (cancelled) break;
            const after = now();
            while (sentAt.length && after - sentAt[0] >= windowMs) sentAt.shift();
          }
          sentAt.push(now());
        }
        const plan = plans[i];
        showProgress(i);
        activeSave = startSave({ url: plan.url, name: plan.name, api, doc, win, container });
        try {
          await activeSave.done;
          saved++;
          doneCount++;
        } catch (error) {
          if (error?.cancelled || cancelled) {
            cancelled = true;
            break;
          }
          failed++;
          failedCount++;
          if (error?.code === EXTENSION_RELOADED) {
            toast?.(null, { reload: true, tone: 'error' });
            log?.error("Couldn't save a photo or video", error);
            return { saved: doneCount, failed: failedCount, cancelled: false };
          }
          log?.warn("Couldn't save a photo or video", error);
        } finally {
          activeSave = null;
        }
        if (!cancelled && i + 1 < plans.length && paceMs > 0) {
          await waitMs(paceMs);
        }
      }
      if (cancelled) {
        toast?.(t('Cancelled after saving {saved} of {total} photos.', { saved: doneCount, total: plans.length }));
      } else if (failedCount === 0) {
        toast?.(plural(doneCount, 'Saved {count} photo.', 'Saved {count} photos.'));
      } else {
        toast?.(t('Saved {saved} of {total} photos ({failed} failed).', { saved: doneCount, total: plans.length, failed: failedCount }), { tone: 'error' });
      }
      return { saved: doneCount, failed: failedCount, cancelled };
    } finally {
      notice?.dismiss?.();
      batchActive = false;
      diagnostics?.changed();
    }
  }

  // What the button would save for a photo or video, when a switch that's on covers it.
  function find(element) {
    const found = findMedia(element, { href: router?.current()?.href ?? win.location.href, index });
    return found && switches.get(found.feature)?.enabled() ? found : null;
  }
  function findBatch(element) {
    if (!photosOn()) return null;
    const photos = findPostPhotos(element, { href: router?.current()?.href ?? win.location.href, index });
    return photos.length >= 2 ? photos : null;
  }
  const missing = () => toast?.(t("There's nothing to save there now. Go back to the photo or video and try again."));

  const button = createDownloadButton({ doc, win, log, run, active: anyOn, onMissing: missing, find });
  const batchButton = createDownloadButton({
    doc, win, log,
    name: 'download-all',
    text: 'Save all photos',
    busyText: 'Saving',
    row: 1,
    active: photosOn,
    onMissing: missing,
    find: (element) => (element?.tagName === 'IMG' && find(element)?.feature === 'downloadPhotos' ? findBatch(element) : null),
    run: (items, container) => runBatch(items, container),
  });

  return {
    index,
    button,
    batchButton,
    run,
    runBatch,
    find,
    findBatch,
    missing,
    add(featureId, { enabled, quality = null }) {
      switches.set(featureId, { enabled, quality });
    },
  };
}

// The shared part for this page, made by whichever switch sets up first.
export function downloads(ctx) {
  const key = ctx.doc ?? globalThis.document;
  let shared = instances.get(key);
  if (!shared) {
    shared = create(ctx);
    instances.set(key, shared);
  }
  return shared;
}
