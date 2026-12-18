// Startup privacy gate and request-body sizing/snapshotting shared by fetch and XHR hooks.

const STARTUP_WAIT_MS = 16000;
const STARTUP_MAX_PENDING = 32;
const STARTUP_MAX_BYTES = 256 * 1024;
const UTF8 = new TextEncoder();

export function bodyBytes(body) {
  if (body === undefined || body === null) return 0;
  if (typeof body === 'string') return UTF8.encode(body).byteLength;
  const tag = Object.prototype.toString.call(body);
  if (tag === '[object URLSearchParams]') return UTF8.encode(String(body)).byteLength;
  if (tag === '[object ArrayBuffer]') return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (tag === '[object Blob]' || tag === '[object File]') return body.size;
  if (tag !== '[object FormData]' || typeof body.entries !== 'function') return null;
  // This deliberately overcounts multipart syntax. Browsers choose their own boundary and
  // escape field metadata, so payload bytes alone are not a safe retention bound.
  let bytes = 1024;
  for (const [name, value] of body.entries()) {
    const size = typeof value === 'string'
      ? UTF8.encode(value).byteLength
      : Number.isFinite(value?.size) ? value.size : null;
    if (size === null) return null;
    const filename = typeof value === 'string' ? '' : String(value?.name ?? 'blob');
    const type = typeof value === 'string' ? '' : String(value?.type ?? '');
    bytes += 1024 + size
      + UTF8.encode(String(name)).byteLength * 3
      + UTF8.encode(filename).byteLength * 3
      + UTF8.encode(type).byteLength;
  }
  return bytes;
}

export function snapshotXhrBody(body) {
  const tag = Object.prototype.toString.call(body);
  if (tag === '[object URLSearchParams]') return new body.constructor(String(body));
  if (tag === '[object ArrayBuffer]') return body.slice(0);
  if (ArrayBuffer.isView(body)) return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  if (tag !== '[object FormData]') return body;
  const copy = new body.constructor();
  for (const [name, value] of body.entries()) copy.append(name, value);
  return copy;
}

export function abortReason(win, signal) {
  if (signal?.reason !== undefined) return signal.reason;
  if (typeof win.DOMException === 'function') return new win.DOMException('The operation was aborted.', 'AbortError');
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

export function createStartupGate(win, startup, log) {
  const waiting = new Set();
  const waitMs = startup?.waitMs ?? STARTUP_WAIT_MS;
  const maxPending = startup?.maxPending ?? STARTUP_MAX_PENDING;
  const maxBytes = startup?.maxBytes ?? STARTUP_MAX_BYTES;
  let retainedBytes = 0;
  let closed = false;
  let accountConfirmed = false;
  let statusErrorLogged = false;

  const state = () => {
    if (closed) return 'error';
    let phase = 'ready';
    try {
      const reported = startup?.status?.();
      const value = typeof reported === 'string' ? reported : reported?.state;
      if (value === 'loading' || value === 'error' || value === 'ready') phase = value;
      if (!accountConfirmed && startup?.accountMatches?.() === false) return 'error';
      if (phase === 'ready') accountConfirmed = true;
      return phase;
    } catch (error) {
      if (!statusErrorLogged) {
        statusErrorLogged = true;
        log?.error('Saved privacy choices could not be checked, so recognized requests are held back', error);
      }
      return 'error';
    }
  };

  const finish = (entry, outcome) => {
    if (!waiting.delete(entry)) return;
    retainedBytes -= entry.bytes;
    (win.clearTimeout ?? clearTimeout)(entry.timer);
    entry.signal?.removeEventListener?.('abort', entry.abort);
    if (outcome === 'ready') entry.onReady();
    else if (outcome === 'closed') entry.onClosed();
    else entry.onCancel?.();
  };
  const settle = () => {
    const phase = state();
    if (phase === 'loading') return;
    for (const entry of [...waiting]) finish(entry, phase === 'ready' ? 'ready' : 'closed');
  };

  let unsubscribe = () => {};
  try {
    unsubscribe = startup?.onStatus?.(settle) ?? unsubscribe;
  } catch (error) {
    log?.error('Saved privacy choice updates could not be watched, so recognized requests are held back', error);
    closed = true;
  }

  let disposed = false;
  const close = () => {
    if (disposed) return;
    disposed = true;
    closed = true;
    for (const entry of [...waiting]) finish(entry, 'closed');
    try {
      unsubscribe();
    } finally {
      win.removeEventListener?.('pagehide', onPageHide);
    }
  };
  const onPageHide = (event) => {
    if (!event.persisted) close();
  };
  win.addEventListener?.('pagehide', onPageHide);

  return {
    state,
    defer({ bytes, signal, onReady, onClosed, onCancel }) {
      if (signal?.aborted) {
        onCancel?.();
        return null;
      }
      const phase = state();
      if (phase === 'ready') {
        onReady();
        return null;
      }
      if (
        phase === 'error'
        || bytes === null
        || bytes > maxBytes
        || waiting.size >= maxPending
        || retainedBytes + bytes > maxBytes
      ) {
        onClosed();
        return null;
      }
      const entry = { bytes, signal, onReady, onClosed, onCancel, timer: null, abort: null };
      entry.abort = () => finish(entry, 'cancel');
      entry.timer = (win.setTimeout ?? setTimeout)(() => finish(entry, 'closed'), waitMs);
      signal?.addEventListener?.('abort', entry.abort, { once: true });
      waiting.add(entry);
      retainedBytes += bytes;
      return { cancel: entry.abort };
    },
    close,
    pending: () => waiting.size,
  };
}
