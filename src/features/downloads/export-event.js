// Export event to .ics: adds a floating "Export .ics" button on Facebook Event pages
// (/events/<id>) that generates and downloads a local RFC 5545 VCALENDAR/VEVENT file from
// Relay data already parsed by Facebook or DOM/JSON-LD metadata on the page. Zero OAuth or
// external network requests; works in content mode too.

import { fileName, saveThroughLink } from '../../core/download.js';
import { followActive } from '../../core/env.js';
import { language, t } from '../../core/i18n.js';
import { walk } from '../../core/json-walk.js';
import { isFacebookHost } from '../../core/url.js';
import { watchPageTheme } from '../../ui/page-theme.js';
import { uiLightTokens, uiTokens } from '../../ui/styles.js';

const FACEBOOK = 'https://www.facebook.com';
const MAX_EVENTS = 100;
const DEFAULT_DURATION_MS = 60 * 60 * 1000;
const ICS_MAX_OCTETS = 75;
const UTF8 = typeof TextEncoder === 'function' ? new TextEncoder() : null;
export const EVENT_MARKERS = ['"start_timestamp"', '"event_place"', '"__typename":"Event"'];

const KEPT_IN = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'touchstart', 'touchend', 'keydown', 'keypress', 'keyup'];

const CSS = `
:host { all: initial; ${uiTokens} color-scheme: dark; }
:host([data-theme="light"]) { ${uiLightTokens} color-scheme: light; }
.bar {
  position: fixed; z-index: 2147483000; top: 72px; inset-inline-end: 16px;
  display: inline-flex; align-items: center; padding: 6px;
  border: 1px solid var(--surface1); border-radius: 10px;
  background: var(--base); color: var(--text);
  font: 600 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  backdrop-filter: blur(8px); box-shadow: 0 6px 20px var(--shadow-md);
}
.bar[hidden] { display: none; }
button {
  min-height: 32px; padding: 7px 12px; border: 1px solid var(--surface1); border-radius: 6px;
  background: var(--surface0); color: var(--text); font: inherit; cursor: pointer;
  transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease;
}
button:hover { background: var(--selected); border-color: var(--tile-hover-border); transform: translateY(-1px); }
button:active { background: var(--surface1); transform: none; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { button { transition: none; } button:hover { transform: none; } }
@media (forced-colors: active) { .bar, button { border: 1px solid CanvasText; } }
`;

const cleanText = (value) => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '');
const stripControls = (value) => [...value].filter((ch) => {
  const code = ch.codePointAt(0);
  return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
}).join('');
const stripSingleLine = (value) => [...String(value ?? '')].filter((ch) => {
  const code = ch.codePointAt(0);
  return code >= 32 && code !== 127;
}).join('');

export function eventIdFromHref(href) {
  let url;
  try {
    url = new URL(href, FACEBOOK);
  } catch {
    return null;
  }
  if (!isFacebookHost(url.hostname)) return null;
  const match = /^\/events\/(\d{6,})(?:\/|$)/.exec(url.pathname);
  return match ? match[1] : null;
}

export const eventCanonicalUrl = (id) => `${FACEBOOK}/events/${id}/`;

function parseEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Facebook Relay timestamps are Unix seconds; guard against ms values too.
    return value > 1e11 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === 'string' && value.trim()) {
    if (/^\d{9,13}$/.test(value.trim())) return parseEpochMs(Number(value.trim()));
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function readPlace(place) {
  if (!place) return '';
  if (typeof place === 'string') return cleanText(place);
  if (typeof place !== 'object') return '';
  const name = cleanText(place.contextual_name ?? place.name);
  const addr = place.address;
  const street = cleanText(typeof addr === 'string' ? addr : addr?.streetAddress ?? addr?.street);
  const city = cleanText(typeof addr === 'object' ? (addr?.addressLocality ?? addr?.city) : '');
  const parts = [];
  for (const part of [name, street, city]) {
    if (part && !parts.some((existing) => existing.toLowerCase().includes(part.toLowerCase()))) parts.push(part);
  }
  return parts.join(', ');
}

export function readEventData(data) {
  const found = new Map();
  walk(data, (value) => {
    const id = typeof value.id === 'string' && /^\d{6,}$/.test(value.id) ? value.id : null;
    if (!id) return undefined;
    const isEvent = value.__typename === 'Event' || typeof value.start_timestamp === 'number';
    if (!isEvent) return undefined;
    const start = parseEpochMs(value.start_timestamp);
    const end = parseEpochMs(value.end_timestamp);
    const title = cleanText(value.name ?? value.title?.text);
    const location = readPlace(value.event_place ?? value.location);
    const description = cleanText(value.event_description?.text ?? value.description?.text ?? (typeof value.description === 'string' ? value.description : ''));
    if (!start && !title && !location && !description) return undefined;
    const prev = found.get(id) ?? { id, title: '', start: null, end: null, location: '', description: '' };
    found.set(id, {
      id,
      title: title || prev.title,
      start: start ?? prev.start,
      end: end ?? prev.end,
      location: location || prev.location,
      description: description || prev.description,
    });
    return undefined;
  });
  return [...found.values()];
}

export function readEventFromDom(doc, id) {
  const result = { id, title: '', start: null, end: null, location: '', description: '' };
  if (!doc) return result;
  const ogUrl = doc.querySelector?.('meta[property="og:url"]')?.getAttribute('content') ?? '';
  const ogId = ogUrl ? eventIdFromHref(ogUrl) : null;
  // On Facebook's SPA, <head> tags from an earlier event persist after client-side navigation.
  // Only trust head metadata when og:url matches this event id (or is absent).
  const headMatches = !ogUrl || ogId === id;
  for (const script of doc.querySelectorAll?.('script[type="application/ld+json"]') ?? []) {
    let parsed;
    try {
      parsed = JSON.parse(script.textContent || '');
    } catch {
      continue;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const type = Array.isArray(item['@type']) ? item['@type'] : [item['@type']];
      if (!type.some((entry) => typeof entry === 'string' && /Event$/i.test(entry))) continue;
      const itemRef = typeof item.url === 'string' ? item.url : typeof item['@id'] === 'string' ? item['@id'] : '';
      const itemId = itemRef ? eventIdFromHref(itemRef) : null;
      if (itemId && itemId !== id) continue;
      if (!itemId && !headMatches) continue;
      if (!result.title) result.title = cleanText(item.name);
      if (!result.start) result.start = parseEpochMs(item.startDate);
      if (!result.end) result.end = parseEpochMs(item.endDate);
      if (!result.location) result.location = readPlace(item.location);
      if (!result.description) result.description = cleanText(item.description);
    }
  }
  if (!result.title) {
    const h1 = doc.querySelector?.('[role="main"] h1');
    const ogTitle = headMatches ? doc.querySelector?.('meta[property="og:title"]')?.getAttribute('content') : '';
    const pageTitle = headMatches ? cleanText(doc.title).replace(/\s*[|\-–]\s*Facebook$/i, '') : '';
    result.title = cleanText(h1?.textContent) || cleanText(ogTitle) || pageTitle;
  }
  if (!result.description && headMatches) {
    result.description = cleanText(doc.querySelector?.('meta[property="og:description"]')?.getAttribute('content'));
  }
  if (!result.start) {
    const times = [...(doc.querySelectorAll?.('[role="main"] time[datetime]') ?? [])]
      .map((el) => parseEpochMs(el.getAttribute('datetime')))
      .filter(Boolean);
    if (times[0]) result.start = times[0];
    if (!result.end && times[1] && times[1] > result.start) result.end = times[1];
  }
  return result;
}

export function formatIcsDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

export function escapeIcsText(value) {
  return stripControls(String(value ?? ''))
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

const octetLen = (text) => (UTF8 ? UTF8.encode(text).length : text.length);

// RFC 5545 §3.1: fold lines longer than 75 UTF-8 octets with CRLF + single space,
// never splitting a multi-byte UTF-8 character or surrogate pair.
export function foldIcsLine(line) {
  if (octetLen(line) <= ICS_MAX_OCTETS) return line;
  const chunks = [];
  let current = '';
  let currentBytes = 0;
  let limit = ICS_MAX_OCTETS;
  for (const ch of line) {
    const chBytes = octetLen(ch);
    if (current && currentBytes + chBytes > limit) {
      chunks.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = ICS_MAX_OCTETS;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n');
}

export function buildEventIcs(event, { now = () => new Date() } = {}) {
  const safeId = stripSingleLine(event?.id ?? '').replace(/[^A-Za-z0-9._-]/g, '');
  if (!safeId || !Number.isFinite(event.start) || event.start <= 0) return null;
  const start = event.start;
  const end = Number.isFinite(event.end) && event.end > start ? event.end : start + DEFAULT_DURATION_MS;
  const dtStart = formatIcsDate(start);
  const dtEnd = formatIcsDate(end);
  const dtStamp = formatIcsDate(now().getTime()) || dtStart;
  if (!dtStart || !dtEnd) return null;
  const summary = cleanText(event.title) || `Facebook Event ${safeId}`;
  const url = stripSingleLine(event.url || eventCanonicalUrl(safeId));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HushFacebook Web//Event Export//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:facebook-event-${safeId}@hushfacebook-web`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(summary)}`,
  ];
  if (cleanText(event.location)) lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  if (cleanText(event.description)) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  lines.push(`URL:${url}`);
  lines.push('END:VEVENT');
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

export function startExportEvent({ win, doc, net, router, settings, log, toast, enabled, now = () => new Date(), save = null }) {
  const known = new Map(); // event id -> merged Relay metadata
  let host = null;
  let shadow = null;
  let bar = null;
  let button = null;
  let stopTheme = null;

  const remember = (event) => {
    const prev = known.get(event.id) ?? { id: event.id, title: '', start: null, end: null, location: '', description: '' };
    known.delete(event.id);
    known.set(event.id, {
      id: event.id,
      title: event.title || prev.title,
      start: event.start ?? prev.start,
      end: event.end ?? prev.end,
      location: event.location || prev.location,
      description: event.description || prev.description,
    });
    if (known.size > MAX_EVENTS) known.delete(known.keys().next().value);
  };

  net?.transformResponses({
    id: 'exportEventIcs',
    enabled,
    markers: EVENT_MARKERS,
    match: (ctx) => ctx.transport === 'json-parse',
    observe: true,
    transform(data) {
      for (const event of readEventData(data)) remember(event);
      return false;
    },
  });

  const currentHref = () => router?.current()?.href ?? win.location?.href ?? '';
  const currentId = () => eventIdFromHref(currentHref());
  const isActive = () => enabled() && Boolean(currentId());
  const saveBlob = save ?? ((blob, name) => saveThroughLink(blob, name, doc, shadow));

  function resolve(id) {
    const relay = known.get(id);
    const dom = readEventFromDom(doc, id);
    return {
      id,
      title: relay?.title || dom.title,
      start: relay?.start ?? dom.start,
      end: relay?.end ?? dom.end,
      location: relay?.location || dom.location,
      description: relay?.description || dom.description,
      url: eventCanonicalUrl(id),
    };
  }

  function exportCurrent() {
    const id = currentId();
    if (!id) return false;
    const event = resolve(id);
    const ics = buildEventIcs(event, { now });
    if (!ics) {
      toast?.(t("Couldn't find this event's date and time yet. Wait a moment and try again."), { tone: 'error' });
      return false;
    }
    const name = fileName([event.title || `event ${id}`], 'ics');
    try {
      saveBlob(new Blob([ics], { type: 'text/calendar;charset=utf-8' }), name);
      toast?.(t('Saved {name}', { name }));
      return true;
    } catch (error) {
      log?.warn("Couldn't save the event file", error);
      toast?.(t("Couldn't save the event file. Try again."), { tone: 'error' });
      return false;
    }
  }

  function mount() {
    if (host?.isConnected) return;
    if (!doc.body) return;
    if (!host) {
      host = doc.createElement('div');
      host.setAttribute('data-hushfacebook-web', 'export-event');
      host.setAttribute('style', 'all: initial !important');
      for (const type of KEPT_IN) host.addEventListener(type, (event) => event.stopPropagation());
      shadow = host.attachShadow({ mode: 'closed' });
      const style = doc.createElement('style');
      style.textContent = CSS;
      bar = doc.createElement('div');
      bar.className = 'bar';
      bar.setAttribute('role', 'group');
      button = doc.createElement('button');
      button.type = 'button';
      button.addEventListener('click', (event) => {
        event.preventDefault();
        exportCurrent();
      });
      bar.append(button);
      shadow.append(style, bar);
      stopTheme = watchPageTheme(doc, (theme) => {
        if (theme === 'light') host.dataset.theme = 'light';
        else delete host.dataset.theme;
      });
    }
    doc.body.append(host);
  }

  function render() {
    if (!isActive()) {
      unmount();
      return;
    }
    mount();
    if (!bar || !button) return;
    const shown = language();
    bar.setAttribute('lang', shown.lang);
    bar.setAttribute('dir', shown.dir);
    button.textContent = t('Export .ics');
    bar.hidden = false;
  }

  function unmount() {
    stopTheme?.();
    stopTheme = null;
    host?.remove();
    host = null;
    shadow = null;
    bar = null;
    button = null;
  }

  followActive({
    doc,
    active: isActive,
    start: render,
    stop: unmount,
    update: render,
    router,
    settings,
  });

  return {
    exportCurrent,
    resolve,
    known: () => known.size,
    state: () => ({
      mounted: Boolean(host?.isConnected),
      shown: Boolean(bar && !bar.hidden),
      label: button?.textContent ?? '',
      theme: host?.dataset.theme ?? 'dark',
    }),
    press: () => button?.click(),
  };
}

export default {
  id: 'exportEventIcs',
  section: 'downloads',
  webOnly: true,
  title: 'Export event to .ics',
  description: 'Adds an Export .ics button on Facebook event pages so you can save an event to your calendar app. Reads event details already on the page with no account access or external servers.',
  default: false,

  setup(ctx) {
    startExportEvent(ctx);
  },
};
