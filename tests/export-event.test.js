// Export event to .ics: RFC 5545 serializer, Relay/DOM metadata extraction, clean URL,
// floating button lifecycle on /events/<id>, and theme/cleanup checks.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { SECTIONS } from '../src/features/sections.js';
import exportEventIcs, {
  buildEventIcs, escapeIcsText, eventCanonicalUrl, eventIdFromHref,
  foldIcsLine, formatIcsDate, readEventData, readEventFromDom, startExportEvent,
} from '../src/features/downloads/export-event.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

test('feature metadata is web-only, off by default, and in downloads section', () => {
  assert.equal(exportEventIcs.id, 'exportEventIcs');
  assert.equal(exportEventIcs.webOnly, true);
  assert.equal(exportEventIcs.default, false);
  assert.equal(exportEventIcs.section, 'downloads');
  assert.ok(SECTIONS.some((s) => s.id === exportEventIcs.section));
});

test('eventIdFromHref recognizes numeric /events/<id> pages and ignores non-event subpages', () => {
  assert.equal(eventIdFromHref('https://www.facebook.com/events/1234567890/?acontext=%7B%7D'), '1234567890');
  assert.equal(eventIdFromHref('https://web.facebook.com/events/987654321'), '987654321');
  assert.equal(eventIdFromHref('https://www.facebook.com/events/birthdays/'), null);
  assert.equal(eventIdFromHref('https://www.facebook.com/events/'), null);
  assert.equal(eventIdFromHref('https://example.com/events/1234567890'), null);
  assert.equal(eventCanonicalUrl('1234567890'), 'https://www.facebook.com/events/1234567890/');
});

test('RFC 5545 escaping, UTC formatting, UTF-8 75-octet line folding, and VEVENT generation', () => {
  assert.equal(formatIcsDate(Date.UTC(2026, 11, 21, 18, 30, 0)), '20261221T183000Z');
  assert.equal(escapeIcsText('A, B; C\\D\nLine 2\r\nLine 3'), 'A\\, B\\; C\\\\D\\nLine 2\\nLine 3');

  // UTF-8 multi-byte line folding never exceeds 75 octets and never splits a multi-byte char.
  const longLine = `SUMMARY:${'é'.repeat(50)}`;
  const folded = foldIcsLine(longLine);
  const parts = folded.split('\r\n');
  assert.ok(parts.length >= 2);
  for (const part of parts) {
    assert.ok(Buffer.byteLength(part, 'utf8') <= 75, `line exceeded 75 octets: ${Buffer.byteLength(part, 'utf8')}`);
    assert.equal(part.includes('\uFFFD'), false);
  }
  // Unfolding restores the original line identically.
  assert.equal(folded.replace(/\r\n /g, ''), longLine);

  const ics = buildEventIcs({
    id: '123456789',
    title: 'Coffee, Tea; & Code',
    start: Date.UTC(2026, 11, 25, 15, 0, 0),
    end: Date.UTC(2026, 11, 25, 17, 30, 0),
    location: 'Main Hall, Room 2',
    description: 'Bring laptops\nSee you there!',
    url: 'https://www.facebook.com/events/123456789/',
  }, { now: () => new Date(Date.UTC(2026, 11, 21, 12, 0, 0)) });

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(ics, /UID:facebook-event-123456789@hushfacebook-web\r\n/);
  assert.match(ics, /DTSTAMP:20261221T120000Z\r\n/);
  assert.match(ics, /DTSTART:20261225T150000Z\r\n/);
  assert.match(ics, /DTEND:20261225T173000Z\r\n/);
  assert.match(ics, /SUMMARY:Coffee\\, Tea\\; & Code\r\n/);
  assert.match(ics, /LOCATION:Main Hall\\, Room 2\r\n/);
  assert.match(ics, /DESCRIPTION:Bring laptops\\nSee you there!\r\n/);
  assert.match(ics, /URL:https:\/\/www\.facebook\.com\/events\/123456789\/\r\n/);

  // Missing end defaults to +1 hour; missing or out-of-range start returns null.
  const noEnd = buildEventIcs({ id: '999999', title: 'Quick Sync', start: Date.UTC(2026, 11, 25, 15, 0, 0) });
  assert.match(noEnd, /DTEND:20261225T160000Z\r\n/);
  assert.equal(buildEventIcs({ id: '999999', title: 'No Date', start: null }), null);
  assert.equal(buildEventIcs({ id: '999999', title: 'Invalid Date', start: 1e20 }), null);

  // CR/LF injection in URL or id is stripped so no forged VEVENT property can be injected.
  const injected = buildEventIcs({
    id: '999999\r\nATTENDEE:mailto:evil@example.com',
    title: 'Safe Event',
    start: Date.UTC(2026, 11, 25, 15, 0, 0),
    url: 'https://www.facebook.com/events/999999/\r\nX-EVIL:1',
  });
  assert.doesNotMatch(injected, /\r\nATTENDEE:/);
  assert.doesNotMatch(injected, /\r\nX-EVIL:/);
});

test('extracts event metadata from Relay JSON and DOM JSON-LD fallback', () => {
  const events = readEventData({
    data: {
      event: {
        __typename: 'Event',
        id: '555666777',
        name: 'Winter Hackathon',
        start_timestamp: 1798041600,
        end_timestamp: 1798056000,
        event_place: { contextual_name: 'Downtown Hub', address: { street: '100 Main St', city: 'Boston' } },
        event_description: { text: 'Build cool things.' },
      },
    },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Winter Hackathon');
  assert.equal(events[0].start, 1798041600 * 1000);
  assert.equal(events[0].end, 1798056000 * 1000);
  assert.equal(events[0].location, 'Downtown Hub, 100 Main St, Boston');
  assert.equal(events[0].description, 'Build cool things.');

  const win = testWindow('https://www.facebook.com/events/555666777/');
  windows.push(win);
  win.document.head.innerHTML = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Event',
    name: 'Community Meetup',
    startDate: '2026-12-26T18:00:00Z',
    endDate: '2026-12-26T20:00:00Z',
    location: { name: 'Library' },
    description: 'Open to all',
  })}</script>`;
  const domEvent = readEventFromDom(win.document, '555666777');
  assert.equal(domEvent.title, 'Community Meetup');
  assert.equal(domEvent.start, Date.UTC(2026, 11, 26, 18, 0, 0));
  assert.equal(domEvent.location, 'Library');

  // Stale <head> metadata from Event A is ignored after SPA navigation to Event B.
  win.document.head.innerHTML = `<meta property="og:url" content="https://www.facebook.com/events/111111/">`
    + `<meta property="og:title" content="Old Event A">`
    + `<meta property="og:description" content="Stale description">`
    + `<script type="application/ld+json">${JSON.stringify({
      '@type': 'Event',
      url: 'https://www.facebook.com/events/111111/',
      name: 'Old Event A',
      startDate: '2026-12-20T10:00:00Z',
      location: { name: 'Old Venue' },
    })}</script>`;
  win.document.body.innerHTML = '<div role="main"><h1>New Event B</h1><time datetime="2026-12-29T19:00:00Z"></time></div>';
  const eventB = readEventFromDom(win.document, '222222');
  assert.equal(eventB.title, 'New Event B');
  assert.equal(eventB.start, Date.UTC(2026, 11, 29, 19, 0, 0));
  assert.equal(eventB.location, '');
  assert.equal(eventB.description, '');
});

test('mounts floating Export .ics button on /events/<id>, downloads .ics, and unmounts on route exit', async () => {
  const href = 'https://www.facebook.com/events/888999000/?ref=newsfeed';
  const win = testWindow(href);
  windows.push(win);
  win.document.documentElement.classList.add('__fb-light-mode');
  win.document.body.innerHTML = '<div role="main"><h1>Park Cleanup</h1></div>';

  const rules = [];
  const saved = [];
  const toasts = [];
  const routeListeners = new Set();
  let currentHref = href;
  const router = {
    current: () => ({ href: currentHref }),
    subscribe: (fn) => { routeListeners.add(fn); return () => routeListeners.delete(fn); },
  };
  let isEnabled = true;

  const ctl = startExportEvent({
    win,
    doc: win.document,
    net: { transformResponses: (rule) => rules.push(rule) },
    router,
    settings: { subscribe: () => () => {} },
    log: { warn() {}, error() {} },
    toast: (message, options) => toasts.push({ message, options }),
    enabled: () => isEnabled,
    now: () => new Date(Date.UTC(2026, 11, 21, 12, 0, 0)),
    save: (blob, name) => saved.push({ blob, name }),
  });

  assert.equal(ctl.state().mounted, true);
  assert.equal(ctl.state().label, 'Export .ics');
  assert.equal(ctl.state().theme, 'light');

  // Feed Relay event data via observe rule and press Export .ics.
  rules[0].transform({
    data: {
      event: {
        __typename: 'Event',
        id: '888999000',
        name: 'Park Cleanup',
        start_timestamp: 1798200000,
        event_place: { name: 'Central Park' },
      },
    },
  });
  ctl.press();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Park Cleanup.ics');
  const body = await saved[0].blob.text();
  assert.match(body, /SUMMARY:Park Cleanup\r\n/);
  assert.match(body, /LOCATION:Central Park\r\n/);
  assert.match(body, /URL:https:\/\/www\.facebook\.com\/events\/888999000\/\r\n/);
  assert.doesNotMatch(body, /ref=newsfeed/);

  // Leaving /events/<id> unmounts the button cleanly.
  currentHref = 'https://www.facebook.com/';
  for (const fn of routeListeners) fn();
  assert.equal(ctl.state().mounted, false);
  assert.equal(win.document.querySelector('[data-hushfacebook-web="export-event"]'), null);
});
