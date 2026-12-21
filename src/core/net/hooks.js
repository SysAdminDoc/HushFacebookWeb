// Wraps fetch, XMLHttpRequest and sendBeacon in Facebook's window so features can drop
// requests (story seen, telemetry) and prune responses (ads, suggestions). The chat socket's
// send is wrapped too (websocket.js), for read receipts and typing.
// JSON.parse is wrapped too: the first screen of the feed arrives inline in the HTML as
// <script type="application/json" data-sjs> blocks, never through fetch or XHR.
//
// A failing rule is logged once, and the document it failed on reaches Facebook as it came, with
// none of the other rules' edits either. Facebook always gets a response.

import { FAILED, applyRules, createLineStream, friendlyNameOf, observeRules, rulesFor, transformDocumentLine } from './payload.js';
import { abortReason, bodyBytes, createStartupGate } from './startup-gate.js';
import { patchWebSocket } from './websocket.js';
import { patchXhr } from './xhr.js';

const INSTALLED = Symbol.for('hushfacebook-web.net');
const INLINE_JSON = Object.freeze({ transport: 'json-parse', method: '', url: '', host: '', path: '', friendlyName: '' });
const FORM_MAX_BYTES = 64 * 1024;
const FORM_WAIT_MS = 250;

// Never throws: a request the page made goes on to the browser, which answers anything odd
// in it the way it always does. What can't be read here is left empty for the rules.
const textOf = (value) => {
  try {
    return String(value);
  } catch {
    return '';
  }
};

export function describeRequest({ url, method = 'GET', body, headers, transport, base }) {
  let parsed;
  try {
    parsed = new URL(textOf(url), base);
  } catch {
    parsed = null;
  }
  let friendlyName;
  try {
    friendlyName = textOf(friendlyNameOf(body, headers));
  } catch {
    friendlyName = '';
  }
  return {
    transport,
    method: textOf(method).toUpperCase(),
    url: parsed?.href ?? textOf(url),
    host: parsed?.hostname ?? '',
    path: parsed?.pathname ?? '',
    friendlyName,
    body,
  };
}

// A Request from any window: one made in an iframe isn't an instance of this window's Request.
function isRequestInput(win, input) {
  if (typeof win.Request === 'function' && input instanceof win.Request) return true;
  return Object.prototype.toString.call(input) === '[object Request]' && typeof input.clone === 'function';
}

// A Request can carry its form alone, with no body in init, so its operation name is only in the
// body. Only a url-encoded or multipart form is read, from a clone so the page's Request stays
// unread, and only while it stays under FORM_MAX_BYTES and FORM_WAIT_MS. Anything else (another
// type, a bigger or stalled body, an abort) goes out as it came: rules see its URL, method and
// headers but no operation name, so nothing keyed on the name runs or counts it.
function requestFormType(win, input, init) {
  if (input.bodyUsed || (init && Object.hasOwn(init, 'body'))) return '';
  if (['GET', 'HEAD'].includes(String(init?.method ?? input.method).toUpperCase())) return '';
  let type;
  try {
    type = init && Object.hasOwn(init, 'headers') ? new win.Headers(init.headers).get('content-type') : input.headers.get('content-type');
  } catch {
    return '';
  }
  const kind = String(type ?? '').toLowerCase();
  return kind.startsWith('application/x-www-form-urlencoded') || kind.startsWith('multipart/form-data') ? type : '';
}

// Resolves { body, bytes } with the form, or null when it can't be read in time. Never rejects.
function readRequestForm(win, request, type, signal) {
  return new Promise((resolve) => {
    let reader = null;
    let settled = false;
    const finish = (form) => {
      if (settled) return;
      settled = true;
      (win.clearTimeout ?? clearTimeout)(timer);
      signal?.removeEventListener?.('abort', stop);
      if (!form) reader?.cancel().catch(() => {});
      resolve(form);
    };
    const stop = () => finish(null);
    const timer = (win.setTimeout ?? setTimeout)(stop, FORM_WAIT_MS);
    if (signal?.aborted) return stop();
    signal?.addEventListener?.('abort', stop, { once: true });
    let copy;
    try {
      copy = request.clone();
    } catch {
      return stop();
    }
    const chunks = [];
    let bytes = 0;
    const parse = async () => {
      const all = new Uint8Array(bytes);
      let at = 0;
      for (const chunk of chunks) {
        all.set(chunk, at);
        at += chunk.byteLength;
      }
      const body = type.toLowerCase().startsWith('multipart/form-data')
        ? await new win.Response(all, { headers: { 'content-type': type } }).formData()
        : new URLSearchParams(new TextDecoder().decode(all));
      finish({ body, bytes });
    };
    // Firefox has no Request.body, and its request bodies are never streams, so there a Blob gives
    // the size before anything is read.
    if (!copy.body) {
      copy.blob().then((blob) => {
        if (settled) return undefined;
        if (blob.size > FORM_MAX_BYTES) return stop();
        return blob.arrayBuffer().then((buffer) => {
          chunks.push(new Uint8Array(buffer));
          bytes = buffer.byteLength;
          return parse();
        });
      }).catch(stop);
      return undefined;
    }
    reader = copy.body.getReader();
    const pump = () => reader.read().then(({ done, value }) => {
      if (settled) return undefined;
      if (done) return parse();
      bytes += value.byteLength;
      if (bytes > FORM_MAX_BYTES) return stop();
      chunks.push(value);
      return pump();
    });
    pump().catch(stop);
  });
}

export function installNetworkHooks({ win, log, startup }) {
  if (win[INSTALLED]) return win[INSTALLED];

  const requestRules = [];
  const responseRules = [];
  const failed = new Set();

  const onError = (rule, error) => {
    if (failed.has(rule.id)) return;
    failed.add(rule.id);
    log.error('Network rule "{rule}" failed, so Facebook got its original data', error, { rule: rule.id });
  };

  const matches = (rule, ctx) => {
    try {
      return rule.match(ctx);
    } catch (error) {
      onError(rule, error);
      return false;
    }
  };

  const active = (rules, ctx) =>
    rules.filter((rule) => {
      try {
        return rule.enabled() && matches(rule, ctx);
      } catch (error) {
        onError(rule, error);
        return false;
      }
    });

  const blockingRule = (ctx) => active(requestRules, ctx)[0];
  const startupRule = (ctx) => requestRules.find((rule) => rule.startupPrivacy === true && matches(rule, ctx));
  // The answer a held-back request gets. A rule that fails to make one is logged once and the
  // request stays held back, with an empty answer.
  const fakeAnswer = (rule, ctx) => {
    try {
      return rule.fakeResponse?.(ctx) ?? '{}';
    } catch (error) {
      if (!failed.has(rule.id)) {
        failed.add(rule.id);
        log.error("Network rule \"{rule}\" couldn't make its answer, so the page got an empty one", error, { rule: rule.id });
      }
      return '{}';
    }
  };
  // Taken before patchJsonParse wraps it. See transformDocumentLine.
  const parse = win.JSON?.parse ?? JSON.parse;
  const handled = createHandledLines();
  // Lines too long to read as they arrived (see LINE_LIMIT). They reach the page unread here,
  // and only the page's own JSON.parse of them, judged as inline data, may still edit them.
  const lineStats = { oversized: 0 };
  const lineStream = (rules, ctx) => createLineStream((line) => {
    const out = transformDocumentLine(line, rules, ctx, onError, parse);
    const ran = rulesFor(line, rules);
    // A line that failed counts as handled for all of them too, so the page's own JSON.parse of it
    // doesn't run the rest without the one that failed.
    if (out !== null && ran.length) handled.add(out, ran);
    return out;
  }, {
    onBypass: () => {
      if (!lineStats.oversized++) log.warn("A Facebook answer was too long to filter as it arrived, so it went through as sent. Diagnostics counts them.", ctx.friendlyName || ctx.transport);
    },
  });

  const startupGate = createStartupGate(win, startup, log);
  const nativeStrings = new WeakMap();
  const origToString = win.Function?.prototype?.toString ?? Function.prototype.toString;
  const patch = installationPatches({ nativeStrings, origToString });
  const jsonParseCtx = { active, responseRules, onError, handled };
  let sockets;
  try {
    patchFetch(win, { blockingRule, startupRule, startupGate, fakeAnswer, active, responseRules, lineStream, log, patch });
    patchXhr(win, { describeRequest, blockingRule, startupRule, startupGate, fakeAnswer, active, responseRules, lineStream, log, patch });
    patchBeacon(win, { blockingRule, startupRule, startupGate, fakeAnswer, patch });
    patchJsonParse(win, { ...jsonParseCtx, patch });
    patchBlankIframes(win, { ...jsonParseCtx, nativeStrings, origToString, patch });
    patchFunctionToString(win, { nativeStrings, origToString, patch });
    sockets = patchWebSocket(win, { log, startup: startupGate, replace: patch.set });
  } catch (error) {
    try { startupGate.close(); } finally { patch.rollback(); }
    throw error;
  }

  const api = {
    // The chat socket: see websocket.js. chatStats counts what it sent and couldn't read.
    editChatRequests: sockets.editChatRequests,
    chatStats: sockets.stats,
    // The realtime socket's log batches (realtime.js), and what it sent and couldn't read.
    editLogBatches: sockets.editLogBatches,
    logStats: sockets.logStats,
    lineStats,
    startupPending: startupGate.pending,
    startupState: startupGate.state,
    teardown: startupGate.close,
    // rule: { id, enabled(), match(ctx), fakeResponse?(ctx), startupPrivacy? }
    blockRequests(rule) {
      requestRules.push(rule);
    },
    // rule: { id, enabled(), match(ctx), markers?: string[], observe?, transform(doc, ctx, stage) }
    // ctx.transport is 'fetch', 'xhr' or 'json-parse' (inline page data). Anything a transform
    // keeps past the document goes through stage (see applyRules), so a document that fails
    // leaves no trace. An observe rule only reads, after the others, the data the page gets.
    transformResponses(rule) {
      responseRules.push(rule);
    },
  };
  try {
    patch.define(win, INSTALLED, { value: api });
  } catch (error) {
    try { startupGate.close(); } finally { patch.rollback(); }
    throw error;
  }
  return api;
}

// Every installation write records its own descriptor. If a later hook is refused, restore
// these writes in reverse order, leaving inherited properties and earlier wrappers intact.
function installationPatches({ nativeStrings, origToString } = {}) {
  const writes = [];
  const recordMask = (replacement, previous) => {
    if (!nativeStrings || typeof replacement !== 'function' || typeof previous !== 'function') return;
    try {
      const text = nativeStrings.get(previous) ?? Reflect.apply(origToString, previous, []);
      nativeStrings.set(replacement, text);
    } catch { /* Non-function or cross-realm callable: leave unmasked. */ }
  };
  const define = (object, key, descriptor) => {
    const previous = Object.getOwnPropertyDescriptor(object, key);
    if (nativeStrings) {
      if ('value' in descriptor && typeof descriptor.value === 'function') {
        let prevFn = previous && 'value' in previous ? previous.value : undefined;
        if (prevFn === undefined) {
          try { prevFn = object[key]; } catch { prevFn = undefined; }
        }
        recordMask(descriptor.value, prevFn);
      }
      if (typeof descriptor.get === 'function') recordMask(descriptor.get, previous?.get);
      if (typeof descriptor.set === 'function') recordMask(descriptor.set, previous?.set);
    }
    Object.defineProperty(object, key, { ...descriptor, configurable: previous?.configurable === false ? false : true });
    writes.push({ object, key, previous, installed: Object.getOwnPropertyDescriptor(object, key) });
  };
  return {
    define,
    set(object, key, value) {
      const current = Object.getOwnPropertyDescriptor(object, key);
      define(object, key, {
        configurable: current?.configurable ?? true,
        enumerable: current?.enumerable ?? true,
        writable: current && 'writable' in current ? current.writable : true,
        value,
      });
    },
    rollback() {
      for (const { object, key, previous, installed } of writes.reverse()) {
        const current = Object.getOwnPropertyDescriptor(object, key);
        if (current?.value !== installed.value || current?.get !== installed.get || current?.set !== installed.set) continue;
        if (previous) Object.defineProperty(object, key, previous);
        else Reflect.deleteProperty(object, key);
      }
    },
  };
}

function patchFetch(win, { blockingRule, startupRule, startupGate, fakeAnswer, active, responseRules, lineStream, log, patch }) {
  const original = win.fetch;
  if (typeof original !== 'function') return;

  patch.set(win, 'fetch', function fetch(input, init) {
    const receiver = this;
    const args = arguments;
    const isRequest = isRequestInput(win, input);
    let ctx;
    let formType;
    try {
      ctx = describeRequest({
        transport: 'fetch',
        url: isRequest ? input.url : input,
        method: init?.method ?? (isRequest ? input.method : 'GET'),
        body: init?.body,
        headers: init?.headers ?? (isRequest ? input.headers : undefined),
        base: win.location.href,
      });
      formType = isRequest && !ctx.friendlyName ? requestFormType(win, input, init) : '';
    } catch {
      // An init whose fields throw when read. The browser reads them too and answers with a
      // rejected promise, so it gets the call as it came.
      return original.apply(receiver, args);
    }
    const route = (form) => routeFetch(win, {
      input, init, isRequest, form, startupRule, startupGate,
      original, receiver, args, ctx, blockingRule, fakeAnswer, active, responseRules, lineStream, log,
    });
    if (!formType) return route(null);
    return new win.Promise((resolve, reject) => {
      readRequestForm(win, input, formType, init?.signal ?? input.signal).then((form) => {
        if (form) {
          ctx.body = form.body;
          ctx.friendlyName = friendlyNameOf(form.body);
        }
        try {
          resolve(route(form));
        } catch (error) {
          reject(error);
        }
      });
    });
  });
}

// send: what sendFetch takes. A recognized privacy fetch made before the saved choices are in
// waits for them, or gets a held-back answer when it can't wait.
function routeFetch(win, { input, init, isRequest, form, startupRule, startupGate, ...send }) {
  const { ctx } = send;
  if (startupGate.state() === 'ready') return sendFetch(win, send);
  const pending = startupRule(ctx);
  if (!pending) return sendFetch(win, send);
  const queuedBody = init && Object.hasOwn(init, 'body') ? init.body : isRequest && input.body ? input.body : undefined;
  // A form read off a Request has a known size, so it can wait like any other body.
  const bytes = form ? form.bytes : bodyBytes(queuedBody);
  let request = null;
  if (bytes !== null && typeof win.Request === 'function') {
    try {
      request = new win.Request(isRequest ? input : ctx.url, init);
    } catch (error) {
      return win.Promise.reject(error);
    }
  }
  const signal = request?.signal ?? init?.signal ?? (isRequest ? input.signal : null);
  const deferredCtx = { ...ctx, body: undefined };
  if (!request) {
    if (signal?.aborted) return win.Promise.reject(abortReason(win, signal));
    return win.Promise.resolve(new win.Response(send.fakeAnswer(pending, deferredCtx), { status: 200 }));
  }
  return deferFetch(win, { ...send, request, bytes, signal, ctx: deferredCtx, pending, startupGate });
}

function sendFetch(win, { original, receiver, args, ctx, blockingRule, fakeAnswer, active, responseRules, lineStream, log }) {
  const blocker = blockingRule(ctx);
  if (blocker) return win.Promise.resolve(new win.Response(fakeAnswer(blocker, ctx), { status: 200 }));

  const promise = original.apply(receiver, args);
  const rules = active(responseRules, ctx);
  if (!rules.length) return promise;
  return promise.then((response) => {
    try {
      return rewriteFetchResponse(win, response, lineStream(rules, ctx));
    } catch (error) {
      log.error("Couldn't rewrite a fetch response, so it went through unchanged", error);
      return response;
    }
  });
}

function deferFetch(win, options) {
  const {
    original, receiver, request, bytes, signal, ctx, pending,
    startupGate, blockingRule, fakeAnswer, active, responseRules, lineStream, log,
  } = options;
  const fake = (rule) => new win.Response(fakeAnswer(rule, ctx), { status: 200 });
  return new win.Promise((resolve, reject) => {
    startupGate.defer({
      bytes,
      signal,
      onReady: () => {
        try {
          resolve(sendFetch(win, {
            original, receiver, args: [request], ctx, blockingRule, fakeAnswer,
            active, responseRules, lineStream, log,
          }));
        } catch (error) {
          reject(error);
        }
      },
      onClosed: () => resolve(fake(pending)),
      onCancel: () => reject(abortReason(win, signal)),
    });
  });
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

function rewriteFetchResponse(win, response, stream) {
  if (!response.body || response.type === 'opaque' || NULL_BODY_STATUS.has(response.status)) return response;
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();

    // pull() must enqueue or close before it returns: the stream doesn't call it again after a
    // pull that produced nothing, so a chunk that finishes no line (or only a dropped one)
    // would stall the body forever. Keep reading until there's output or the source ends.
    const body = new win.ReadableStream({
      async pull(controller) {
        for (;;) {
          const { done, value } = await reader.read();
          const text = done ? stream.push(decoder.decode()) + stream.flush() : stream.push(decoder.decode(value, { stream: true }));
          if (text) controller.enqueue(encoder.encode(text));
          if (done) {
            controller.close();
            return;
          }
          if (text) return;
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });

    const headers = new win.Headers(response.headers);
    headers.delete('content-length');
    const rewritten = new win.Response(body, { status: response.status, statusText: response.statusText, headers });
    return keepResponseFacts(win, rewritten, { url: response.url, redirected: response.redirected, type: response.type });
  } catch (error) {
    try { reader.releaseLock(); } catch { /* Best effort so fallback returns an unlocked body. */ }
    throw error;
  }
}

// A Response built here would say it came from nowhere: no URL, no redirect, type "default". It
// keeps the original's instead, and so does every clone made of it.
function keepResponseFacts(win, response, facts) {
  const nativeClone = win.Response.prototype.clone;
  for (const [key, value] of Object.entries(facts)) Object.defineProperty(response, key, { value, configurable: true });
  Object.defineProperty(response, 'clone', {
    configurable: true,
    writable: true,
    value: function clone() {
      return keepResponseFacts(win, nativeClone.call(this), facts);
    },
  });
  return response;
}

function wrapJsonParse(parse, { active, responseRules, onError, handled }) {
  return function parseJson(text, reviver) {
    const result = parse.apply(this, arguments);
    if (typeof reviver === 'function') return result;
    if (typeof text !== 'string' || result === null || typeof result !== 'object') return result;
    const inlineActive = active(responseRules, INLINE_JSON);
    if (!inlineActive.length) return result;
    let rules = rulesFor(text, inlineActive);
    if (!rules.length) return result;
    // A line of a fetch or XHR answer already went through the rules that were on for it,
    // judged by its query.
    const done = handled?.get(text);
    if (done) rules = rules.filter((rule) => !done.has(rule));
    if (!rules.length) return result;
    // The rules edit in place, so a failed pass parses again for an unedited copy. Only then:
    // a pass that works costs no copy. DROP means nothing here, since the page asked for a
    // value, so a dropped document comes back as edited.
    const accepted = applyRules(result, rules, INLINE_JSON, onError) === FAILED ? parse.apply(this, arguments) : result;
    observeRules(accepted, rules, INLINE_JSON, onError);
    return accepted;
  };
}

// Facebook calls JSON.parse constantly, so only the rules that are on for inline JSON get the
// marker check (a substring search), and most calls return untouched. A call with a reviver is left alone:
// the reviver has already seen every value as it was built, and editing after it would hand
// back what it never saw.
function patchJsonParse(win, { active, responseRules, onError, handled, patch }) {
  const json = win.JSON;
  const parse = json?.parse;
  if (typeof parse !== 'function') return;
  patch.set(json, 'parse', wrapJsonParse(parse, { active, responseRules, onError, handled }));
}

// Facebook's anti-adblock checks Function.prototype.toString on hooked globals. Any wrapper
// installed through patch.set reports the original native function's source string.
function patchFunctionToString(win, { nativeStrings, origToString, patch }) {
  const proto = win.Function?.prototype;
  const original = proto?.toString;
  if (typeof original !== 'function') return;
  const wrapped = function toString() {
    if (nativeStrings.has(this)) return nativeStrings.get(this);
    return Reflect.apply(original, this, arguments);
  };
  try {
    nativeStrings.set(wrapped, nativeStrings.get(original) ?? Reflect.apply(origToString, original, []));
  } catch { /* Best effort. */ }
  patch.set(proto, 'toString', wrapped);
}

const NODE_INSERT_METHODS = ['appendChild', 'insertBefore', 'replaceChild'];
const ELEMENT_INSERT_METHODS = ['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren', 'insertAdjacentElement'];
const RANGE_INSERT_METHODS = ['insertNode'];

function isBlankIframe(win, node) {
  if (!node || typeof node !== 'object') return false;
  const isFrame = (typeof win.HTMLIFrameElement === 'function' && node instanceof win.HTMLIFrameElement)
    || (node.nodeType === 1 && String(node.tagName).toUpperCase() === 'IFRAME');
  if (!isFrame) return false;
  try {
    const src = node.getAttribute?.('src') ?? node.src ?? '';
    const trimmed = String(src).trim().toLowerCase();
    return (trimmed === '' || trimmed.startsWith('about:blank')) && Boolean(node.contentWindow);
  } catch {
    return false;
  }
}

function collectFrames(win, values) {
  const frames = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.nodeType === 1) {
      if (String(node.tagName).toUpperCase() === 'IFRAME') {
        frames.push(node);
        return;
      }
      if (node.firstElementChild) {
        if (typeof node.getElementsByTagName === 'function') {
          for (const frame of node.getElementsByTagName('iframe')) frames.push(frame);
          return;
        }
        if (typeof node.querySelectorAll === 'function') {
          for (const frame of node.querySelectorAll('iframe')) frames.push(frame);
          return;
        }
      }
    }
    if (node.nodeType === 11) {
      if (typeof node.querySelectorAll === 'function') {
        for (const frame of node.querySelectorAll('iframe')) frames.push(frame);
        return;
      }
      if (node.childNodes) for (const child of node.childNodes) visit(child);
    }
  };
  for (const value of values) visit(value);
  return frames;
}

function defineFrameProp(object, key, value) {
  const prev = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, {
    value,
    configurable: prev?.configurable ?? true,
    writable: prev && 'writable' in prev ? prev.writable : true,
    enumerable: prev?.enumerable ?? false,
  });
}

// Facebook's anti-adblock appends an about:blank iframe to pull an unhooked contentWindow.JSON.parse.
// Patch same-origin blank iframes on insertion so their JSON.parse and Function.prototype.toString
// match the main window. Cross-origin iframes fail quietly inside try/catch.
function patchBlankIframes(win, { active, responseRules, onError, handled, nativeStrings, origToString, patch }) {
  const patchedRealms = new WeakSet();
  const patchRealm = (frameWin) => {
    if (!frameWin || patchedRealms.has(frameWin)) return;
    patchedRealms.add(frameWin);
    try {
      const json = frameWin.JSON;
      if (typeof json?.parse === 'function') {
        const original = json.parse;
        const wrapped = wrapJsonParse(original, { active, responseRules, onError, handled });
        try {
          nativeStrings.set(wrapped, Reflect.apply(frameWin.Function?.prototype?.toString ?? origToString, original, []));
        } catch { /* Best effort. */ }
        defineFrameProp(json, 'parse', wrapped);
      }
      const frameToString = frameWin.Function?.prototype?.toString;
      if (typeof frameToString === 'function' && frameToString !== win.Function?.prototype?.toString) {
        const wrappedToString = function toString() {
          if (nativeStrings.has(this)) return nativeStrings.get(this);
          return Reflect.apply(frameToString, this, arguments);
        };
        try {
          nativeStrings.set(wrappedToString, Reflect.apply(frameToString, frameToString, []));
        } catch { /* Best effort. */ }
        defineFrameProp(frameWin.Function.prototype, 'toString', wrappedToString);
      }
    } catch { /* Cross-origin or locked realm: leave alone. */ }
  };

  const wrapMethod = (proto, name) => {
    const original = proto?.[name];
    if (typeof original !== 'function') return;
    patch.set(proto, name, function insertHook() {
      const candidates = collectFrames(win, arguments);
      const result = Reflect.apply(original, this, arguments);
      try {
        if (isBlankIframe(win, result)) patchRealm(result.contentWindow);
        for (const frame of candidates) if (isBlankIframe(win, frame)) patchRealm(frame.contentWindow);
      } catch { /* Never break page DOM mutations. */ }
      return result;
    });
  };

  for (const name of NODE_INSERT_METHODS) wrapMethod(win.Node?.prototype, name);
  for (const name of ELEMENT_INSERT_METHODS) wrapMethod(win.Element?.prototype, name);
  for (const name of RANGE_INSERT_METHODS) wrapMethod(win.Range?.prototype, name);
}

// The last lines of fetch and XHR answers that rules looked at, with the rules that did.
// Facebook parses GraphQL answers with JSON.parse, and without this the JSON.parse pass would
// judge them a second time as inline page data, by the page you're on instead of by the
// query they answer. A rule that was off for the request still gets its turn there.
//
// Feed lines can run to megabytes, so each is remembered by a short stand-in: its length, its
// two ends and characters sampled along it. Facebook strips the for (;;); guard and may
// leave whitespace around a line before it parses it, so neither counts.
const GUARD = 'for (;;);';
const SAMPLES = 64;
const ENDS = 160;

export function lineKey(line) {
  let text = line.trim();
  if (text.startsWith(GUARD)) text = text.slice(GUARD.length).trimStart();
  const n = text.length;
  if (n <= 2 * ENDS + SAMPLES) return text;
  let sample = '';
  for (let i = 1; i < SAMPLES; i++) sample += text[Math.floor((i * n) / SAMPLES)];
  return `${n}:${text.slice(0, ENDS)}${sample}${text.slice(-ENDS)}`;
}

// Facebook parses a line it fetched a second time inside a one-key box, {"q7z": line}, with
// a key of its own choosing (live 2026-10-22, ghlParseRelayResponse), so a pruner keyed on
// data.viewer misses it. The line inside, or null.
const BOX = /^\{"[^"\\]{1,32}":/;
function unboxed(line) {
  const text = line.trim();
  const head = BOX.exec(text);
  return head && text.endsWith('}') ? text.slice(head[0].length, -1) : null;
}

export function createHandledLines(limit = 64) {
  const lines = new Map(); // key -> Set of rules
  const find = (line) => {
    const key = lineKey(line);
    if (lines.has(key)) return key;
    const inner = unboxed(line);
    const boxed = inner === null ? null : lineKey(inner);
    return boxed !== null && lines.has(boxed) ? boxed : undefined;
  };
  return {
    add(line, rules = []) {
      const key = lineKey(line);
      const done = lines.get(key) ?? new Set();
      for (const rule of rules) done.add(rule);
      lines.delete(key);
      lines.set(key, done);
      if (lines.size > limit) lines.delete(lines.keys().next().value);
    },
    // The rules that already looked at this line, or at the line inside its box, or undefined.
    get: (line) => {
      const key = find(line);
      return key === undefined ? undefined : lines.get(key);
    },
    has: (line) => find(line) !== undefined,
  };
}

function patchBeacon(win, { blockingRule, startupRule, startupGate, fakeAnswer, patch }) {
  const nav = win.navigator;
  const original = nav?.sendBeacon;
  if (typeof original !== 'function') return;
  patch.set(nav, 'sendBeacon', function sendBeacon(url, data) {
    const ctx = describeRequest({ transport: 'beacon', url, method: 'POST', body: data, base: win.location.href });
    const blocker = startupGate.state() === 'ready' ? blockingRule(ctx) : startupRule(ctx);
    if (blocker) {
      // A beacon gets no answer, but the rule still hears that it held one back.
      fakeAnswer(blocker, ctx);
      return true;
    }
    return original.apply(this, arguments);
  });
}
