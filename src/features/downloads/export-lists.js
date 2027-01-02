// Export lists (issue #21): save the people and Pages you follow, your followers and friends,
// your blocked list and your saved items as a .txt or .csv file (export-format.js).
//
// What Facebook draws (live 2026-11-30):
// - /me/following goes to /profile.php?id=<you>&sk=following, and sk=followers and sk=friends*
//   are the Friends tab's other lists (a profile with a vanity address puts the same word after
//   its path instead). Each person or Page is a card: a picture link (aria-hidden, tabindex -1,
//   an 80x80 img) and a name link with the same href, the info line ("Founder at ...") in the
//   block after the name's block, then a "More options for <name>" button. The first screen
//   comes drawn with the page, more cards as the window scrolls
//   (ProfileCometAppSectionFeedPaginationQuery). In the data each card is a
//   TimelineAppCollectionItem: node.node is the person or Page {__typename User|Page, id, url},
//   title.text the name and subtitle_text.text the info line ("" when there's none), inline in
//   the page's first screen and in every pagination answer.
// - Settings > Blocking (/settings/?tab=blocking): Edit next to Block profiles and Pages opens a
//   dialog, and See your blocked list swaps its body for rows of a name and an Unblock button,
//   with no profile links. More rows come as the dialog's own box scrolls. In the data
//   (BlockingSettingsDialogQuery, BlockingSettingsBlockingListPaginationQuery) each row is a
//   BlockedUser node {id, name} in an XFBUserBlockSettingBlockeesEdge.
// - /saved/: items come through CometSaveDashboardAllItemsPaginationQuery, but the test account
//   has none, so nothing here reads that data, whose shape is unknown. Saved is read off the
//   page: each item's card in role=main, its picture link to the saved post, video or page, and
//   the title link beside it to the same address.
//
// With the script in the page, the lists come from Facebook's data as it's parsed (an observe
// rule, which changes nothing). The people on a list are the items that came in while that list
// was on screen, plus any card drawn on it that the data had already brought, since Facebook can
// fetch a list just before the address changes to it. Then a card the data never sent (a
// suggestion box drawn beside the list) stays out. Without the page's data (content mode) the
// drawn cards are read instead: name, link and info line for people, names only for the blocked
// list, whose rows carry no links.
//
// Nothing is written into Facebook's markup: the bar (export-bar.js) is its own box at the end
// of <body>, appended once the body is there, like the settings panel, so it can't upset React's
// hydration of the server-drawn list (#418, CLAUDE.md).
//
// Every page label is found without reading words: the list is known by its address, cards by
// their link pairs, the blocked list by names from the data or, without data, by rows whose
// buttons all read the same (Unblock in any language).

import { accountFromCookie } from '../../core/account-keys.js';
import { saveThroughLink } from '../../core/download.js';
import { whenBodyReady } from '../../core/env.js';
import { plural, t } from '../../core/i18n.js';
import { SKIP, walk } from '../../core/json-walk.js';
import { shown } from '../../core/load-watchdog.js';
import { parseRoute } from '../../core/route.js';
import { cleanUrl, isFacebookHost } from '../../core/url.js';
import { createListBar, createLoader } from './export-bar.js';
import { exportFileName, toCsv, toTxt } from './export-format.js';

const FACEBOOK = 'https://www.facebook.com';
export const LIST_MARKERS = ['"TimelineAppCollectionItem"', '"BlockedUser"'];
const PERSON_TYPES = new Set(['User', 'Page']);
export const PEOPLE_KINDS = new Set(['following', 'followers', 'friends']);
const KINDS = ['following', 'followers', 'friends', 'blocked', 'saved'];
// How far up from a picture link its card's name link is looked for (2 levels live).
const CARD_LEVELS = 5;
// People from Facebook's data kept this visit, to match against cards drawn later.
const MAX_KNOWN = 20000;
export const FRIENDS_SNAPSHOT_KEY = 'exportLists.friendsSnapshot';
export const MAX_SNAPSHOT_FRIENDS = 5000;
export const MAX_SNAPSHOT_BYTES = 393_216;
const FULL_FRIENDS_KEY = /^friends:([^:]+):(?:friends|friends_all)$/;
const UTF8_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;
const utf8Bytes = (text) => (UTF8_ENCODER ? UTF8_ENCODER.encode(text).length : text.length * 3);

export function isOwnFriendsKey(key, doc, collection = '', expectedAccount = undefined) {
  const match = FULL_FRIENDS_KEY.exec(String(key ?? ''));
  if (!match) return false;
  const liveAccount = accountFromCookie(doc?.cookie);
  const account = expectedAccount === undefined ? liveAccount : expectedAccount;
  if (!account || (expectedAccount !== undefined && liveAccount !== expectedAccount)) return false;
  // A Friends tab that drew followed Pages (no friends, #21) is no friends list to snapshot.
  if (typeof collection === 'string' && collection && !collection.endsWith(`:${FRIENDS_NUMBER}`)) return false;
  const owner = match[1];
  if (owner === 'me' || owner === account) return true;
  if (/^\d+$/.test(owner)) return false;
  if (typeof collection === 'string' && collection) return collection.startsWith(`${account}:`);
  // Content mode on a vanity URL has no Relay collection id; Facebook renders /friends/requests
  // only in the header of the signed-in user's own Friends tab.
  return Boolean(doc?.querySelector?.('[role="main"] a[href*="/friends/requests"]'));
}

export function friendIdentity(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.id) return `id:${entry.id}`;
  if (entry.link) return `link:${String(entry.link).toLowerCase()}`;
  return entry.name ? `name:${String(entry.name).toLowerCase()}` : '';
}

const hydrateFriend = (entry) => ({
  id: entry.id ?? '',
  name: entry.name ?? '',
  link: entry.link || (entry.id ? profileLink(entry.id) : ''),
});

export function buildFriendsSnapshot(entries, at, { maxFriends = MAX_SNAPSHOT_FRIENDS, maxBytes = MAX_SNAPSHOT_BYTES } = {}) {
  const seen = new Set();
  const list = [];
  let bytes = utf8Bytes(JSON.stringify({ at, list: [] }));
  for (const entry of entries) {
    const key = friendIdentity(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const id = String(entry.id ?? '').slice(0, 32);
    const name = String(entry.name ?? '').slice(0, 120);
    const rawLink = String(entry.link ?? '').slice(0, 200);
    const link = id && rawLink === profileLink(id) ? '' : rawLink;
    const item = { id, name, link };
    const itemBytes = utf8Bytes(JSON.stringify(item)) + (list.length ? 1 : 0);
    if (bytes + itemBytes > maxBytes) break;
    bytes += itemBytes;
    list.push(item);
    if (list.length >= maxFriends) break;
  }
  return { at, list };
}

export function diffFriendsSnapshot(previous, currentEntries) {
  if (!previous || !Array.isArray(previous.list) || !previous.list.length) return [];
  const currentIds = new Set();
  const currentLinks = new Set();
  const currentKeys = new Set();
  for (const entry of currentEntries) {
    if (entry.id) currentIds.add(String(entry.id));
    const link = entry.link || (entry.id ? profileLink(entry.id) : '');
    if (link) currentLinks.add(String(link).toLowerCase());
    const key = friendIdentity(entry);
    if (key) currentKeys.add(key);
  }
  const removed = [];
  for (const raw of previous.list) {
    const old = hydrateFriend(raw);
    if (old.id && currentIds.has(String(old.id))) continue;
    if (old.link && currentLinks.has(String(old.link).toLowerCase())) continue;
    const key = friendIdentity(old);
    if (key && !currentKeys.has(key)) removed.push(old);
  }
  return removed;
}

// Page changes are gathered for this long before the bar is brought up to date.
export const REFRESH_MS = 300;
const TIMERS = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };
const BUTTONS = '[role="button"], button';
const FIELD = 'input:not([type="hidden"]), textarea, [role="textbox"], [contenteditable="true"]';
const TABBABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';
// Saved items whose address is one word long but is the item, not who saved it.
const CONTENT_ROOTS = new Set(['watch', 'photo', 'photo.php', 'permalink.php', 'story.php', 'video.php', 'reel', 'events', 'marketplace', 'share', 'notes', 'media']);

const text = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const idText = (value) => {
  const id = typeof value === 'number' ? String(value) : value;
  return typeof id === 'string' && /^\d{1,25}$/.test(id) ? id : '';
};
export const profileLink = (id) => `${FACEBOOK}/profile.php?id=${id}`;

function parse(href) {
  try {
    const url = new URL(href, FACEBOOK);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

// The list an address shows: { kind, key }, or null. key tells one list from another, so the
// friends of two profiles, or two of the Friends tab's lists, are kept apart.
export function listRoute(href) {
  const url = parse(href);
  if (!url || !isFacebookHost(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] === 'saved') return { kind: 'saved', key: `saved:${url.searchParams.get('list_id') ?? ''}` };
  if (parts[0] === 'settings') return { kind: 'blocked', key: 'blocked' };
  if (parseRoute(url.href).type !== 'profile') return null;
  let owner;
  let sk;
  if (parts[0] === 'profile.php') [owner, sk] = [url.searchParams.get('id'), url.searchParams.get('sk')];
  else if (parts[0] === 'people') [owner, sk] = [parts[2], parts[3] ?? url.searchParams.get('sk')];
  else [owner, sk] = [parts[0], parts[1] ?? url.searchParams.get('sk')];
  // #21's reporter has their Following list at sk=followings. The test account gets "This Page
  // Isn't Available" there (live 2026-12-05), so Facebook serves it to some accounts only. It's
  // the same list as sk=following.
  if (sk === 'followings') sk = 'following';
  const kind = sk === 'following' || sk === 'followers' ? sk : /^friends(?:_|$)/.test(sk ?? '') ? 'friends' : null;
  return kind && owner ? { kind, key: `${kind}:${owner.toLowerCase()}:${sk}` } : null;
}

// A person's or Page's own address, without tracking or the tab it opened on: the vanity
// address, or profile.php with only its id. '' for anything else.
export function personLink(href) {
  const url = href ? parse(href) : null;
  if (!url || !isFacebookHost(url.hostname) || parseRoute(url.href).type !== 'profile') return '';
  const parts = url.pathname.split('/').filter(Boolean);
  if (!parts.length) return '';
  if (parts[0] === 'profile.php') {
    const id = idText(url.searchParams.get('id'));
    return id ? profileLink(id) : '';
  }
  // /people/<name>/<id> and the older /pages/<name>/<id>.
  if (parts[0] === 'people' || parts[0] === 'pages') return parts.length >= 3 ? `${FACEBOOK}/${parts.slice(0, 3).join('/')}` : '';
  return `${FACEBOOK}/${parts[0]}`;
}

// The id in a profile address, when it has one.
export function idFromLink(link) {
  const url = link ? parse(link) : null;
  if (!url) return '';
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] === 'profile.php') return idText(url.searchParams.get('id'));
  return parts[0] === 'people' || parts[0] === 'pages' ? idText(parts[2]) : '';
}

// Which collection an item is on, from its id: base64 of "app_item:<owner>:<app>:<collection>::<profile>".
// Live 2026-11-30, a Following item was app_item:<you>:2356318349:33::<their id>. A profile page
// fetches its other tabs' collections (friends, places) in the background, so on the Following
// list the data also brings friends and places, which only this tells apart. '' when the id
// isn't one of these.
// The collection numbers each Friends tab list can be, live 2026-11-30 (app 2356318349). The
// Friends tab's other lists (Recently added, Hometown) learn theirs from the cards drawn. An
// account with no friends gets the Pages it follows (33) drawn on its Friends tab instead (#21).
const FRIENDS_NUMBER = '2';
const SK_COLLECTIONS = { following: ['33'], followers: ['32'], friends: [FRIENDS_NUMBER, '33'], friends_all: [FRIENDS_NUMBER, '33'] };

export function collectionOf(itemId) {
  if (typeof itemId !== 'string' || !itemId) return '';
  let decoded;
  try {
    decoded = atob(itemId);
  } catch {
    return '';
  }
  const match = /^app_item:(\d+):(\d+):(\d+):/.exec(decoded);
  return match ? `${match[1]}:${match[2]}:${match[3]}` : '';
}

function collectionPerson(item) {
  const entity = item.node;
  if (!entity || typeof entity !== 'object' || !PERSON_TYPES.has(entity.__typename)) return null;
  const id = idText(entity.id);
  const link = personLink(text(entity.url)) || personLink(text(item.url)) || (id ? profileLink(id) : '');
  const name = text(item.title?.text) || text(entity.name);
  if (!name || !link) return null;
  return { type: entity.__typename, id, name, link, info: text(item.subtitle_text?.text), collection: collectionOf(item.id) };
}

// The people and Pages (TimelineAppCollectionItem) and the blocked profiles (BlockedUser) in one
// JSON document. An item's insides aren't searched again, so one copy nested in another counts
// once here, and the list itself drops the same person sent twice.
export function readLists(data) {
  const people = [];
  const blocked = [];
  walk(data, (value) => {
    const type = value.__typename;
    if (type === 'TimelineAppCollectionItem') {
      const person = collectionPerson(value);
      if (person) people.push(person);
      return SKIP;
    }
    if (type === 'BlockedUser') {
      const id = idText(value.id);
      const name = text(value.name);
      if (id && name) blocked.push({ id, name, link: profileLink(id) });
      return SKIP;
    }
    return undefined;
  });
  return { people, blocked };
}

// What tells two entries apart: the link, then the id, then the name.
const entryKey = (entry) => (entry.link ? `link:${entry.link.toLowerCase()}` : entry.id ? `id:${entry.id}` : `name:${entry.name ?? entry.title ?? ''}`);

// b's fields win where they say something.
function merge(a, b) {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) if (value !== '' && value !== null && value !== undefined) out[key] = value;
  return out;
}

// Every list seen this visit, and the people Facebook's data brought, to match drawn cards to.
export function createListBook({ max = MAX_KNOWN } = {}) {
  const known = new Map(); // entry key -> a person from the data, the longest unseen first
  const knownIds = new Map(); // id -> entry key
  const lists = new Map(); // list key -> { kind, entries: Map(entry key -> entry), ids: Map(id -> entry key) }

  const listFor = (key, kind) => {
    let list = lists.get(key);
    if (!list) {
      list = { kind, entries: new Map(), ids: new Map(), collection: '', numbers: SK_COLLECTIONS[key.split(':')[2]] ?? [] };
      lists.set(key, list);
    }
    return list;
  };

  // 1 when the entry is new to the list, 0 when it filled in one already there. The collection
  // only matters for matching, so it stays off the list's entries.
  function put(list, given) {
    const entry = { ...given };
    delete entry.collection;
    const own = entryKey(entry);
    const key = list.entries.has(own) ? own : (entry.id && list.ids.get(entry.id)) || own;
    const before = list.entries.get(key);
    list.entries.set(key, before ? merge(before, entry) : { ...entry });
    if (entry.id) list.ids.set(entry.id, key);
    return before ? 0 : 1;
  }

  function remember(person) {
    const key = entryKey(person);
    known.delete(key);
    known.set(key, person);
    if (person.id) knownIds.set(person.id, key);
    if (known.size <= max) return;
    const [oldest, gone] = known.entries().next().value;
    known.delete(oldest);
    if (gone.id && knownIds.get(gone.id) === oldest) knownIds.delete(gone.id);
  }

  const lookup = (card) => known.get(entryKey(card)) ?? (card.id && knownIds.has(card.id) ? known.get(knownIds.get(card.id)) : undefined);
  const values = (key) => [...(lists.get(key)?.entries.values() ?? [])];

  return {
    // What one JSON document held (readLists). here: the people list on screen, or null.
    // Returns how many entries were new.
    // A person whose collection is known goes on the list only once a card drawn on the list has
    // shown which collection the list is, and only when it's that one.
    learn({ people = [], blocked = [] }, here) {
      let added = 0;
      for (const person of people) {
        remember(person);
        if (!here) continue;
        const list = listFor(here.key, here.kind);
        if (!person.collection || person.collection === list.collection) added += put(list, person);
      }
      for (const entry of blocked) added += put(listFor('blocked', 'blocked'), entry);
      return added;
    },
    // A card drawn on a people list. While Facebook's data is coming in, only a card it sent
    // counts. With none at all (content mode), every card does.
    // The first card matched to the data names the list's collection, and everyone the data
    // brought from it so far joins the list.
    drawnPerson(here, card) {
      const data = lookup(card);
      const list = listFor(here.key, here.kind);
      if (!data) return known.size ? 0 : put(list, card);
      if (data.collection && list.collection && data.collection !== list.collection) return 0;
      // A card from another collection drawn on the same page (Check-ins under Following) can't
      // name the list when the list's own numbers are known.
      if (data.collection && !list.collection && list.numbers.length && !list.numbers.some((number) => data.collection.endsWith(`:${number}`))) return 0;
      let added = 0;
      if (data.collection && !list.collection) {
        list.collection = data.collection;
        for (const person of known.values()) if (person.collection === list.collection) added += put(list, person);
      }
      return added + put(list, merge(card, data));
    },
    add: (key, kind, entry) => put(listFor(key, kind), entry),
    reset: (key) => { lists.delete(key); },
    entries: values,
    collection: (key) => lists.get(key)?.collection ?? '',
    count: (key) => lists.get(key)?.entries.size ?? 0,
    // Names on a list that came with an id, which only Facebook's data gives.
    dataNames: (key) => new Set(values(key).filter((entry) => entry.id).map((entry) => entry.name)),
    totals() {
      const totals = new Map();
      for (const { kind, entries } of lists.values()) totals.set(kind, (totals.get(kind) ?? 0) + entries.size);
      return totals;
    },
    known: () => known.size,
  };
}

// The text after the name's block in the card's text column: the info line.
function infoLine(card, nameLink) {
  let column = nameLink;
  while (column.parentElement && column.parentElement !== card) column = column.parentElement;
  if (column === nameLink || column.parentElement !== card) return '';
  let block = nameLink;
  while (block.parentElement !== column) block = block.parentElement;
  const parts = [];
  for (let next = block.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.matches(BUTTONS) || next.querySelector(BUTTONS)) continue;
    const words = text(next.textContent);
    if (words) parts.push(words);
  }
  return parts.join(' · ');
}

const holdsPicture = (link) => Boolean(link.querySelector('img, image'));

// The person and Page cards drawn in root: a picture link and a name link to the same profile.
// seen (a WeakMap) skips picture links already read with the same address.
// onCard(card) hears each card read, in the order drawn.
export function drawnPeople(root, seen = null, onCard = null) {
  const found = [];
  const cards = new Set();
  for (const picture of root.querySelectorAll('a[href]')) {
    if (!holdsPicture(picture)) continue;
    const href = picture.getAttribute('href');
    if (seen?.get(picture) === href) continue;
    const link = personLink(href);
    if (!link) continue;
    let card = picture.parentElement;
    let nameLink = null;
    for (let level = 0; card && card !== root.parentElement && level < CARD_LEVELS; level++, card = card.parentElement) {
      nameLink = [...card.querySelectorAll('a[href]')].find((other) => other !== picture && !holdsPicture(other)
        && text(other.textContent) && personLink(other.getAttribute('href')) === link) ?? null;
      if (nameLink) break;
    }
    // The name may not be drawn yet, so the picture is read again next time.
    if (!nameLink || cards.has(card)) continue;
    cards.add(card);
    seen?.set(picture, href);
    onCard?.(card);
    found.push({ type: '', id: idFromLink(link), name: text(nameLink.textContent), link, info: infoLine(card, nameLink) });
  }
  return found;
}

// Elements in a dialog whose whole text is a name the data says is blocked.
function namedRows(dialog, names) {
  const rows = [];
  const walker = dialog.ownerDocument.createTreeWalker(dialog, 4); // NodeFilter.SHOW_TEXT
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const name = text(node.data);
    if (name && names.has(name) && node.parentElement) rows.push({ name, element: node.parentElement });
  }
  return rows;
}

function rowName(row, button) {
  const parts = [];
  const walker = row.ownerDocument.createTreeWalker(row, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (button.contains(node)) continue;
    const words = text(node.data);
    if (words) parts.push(words);
  }
  return text(parts.join(' '));
}

// Without the data: rows that each hold one button reading the same as the others' (Unblock, in
// whatever language) and a name, at least two different names. A dialog with a text field is
// the search for someone new to block, whose results look the same, so it never counts.
export function sameLabelRows(dialog) {
  if (dialog.querySelector(FIELD)) return [];
  const groups = new Map();
  for (const button of dialog.querySelectorAll(BUTTONS)) {
    const label = text(button.textContent);
    if (!label) continue;
    const group = groups.get(label) ?? [];
    group.push(button);
    groups.set(label, group);
  }
  let best = [];
  for (const group of groups.values()) if (group.length > best.length) best = group;
  if (best.length < 2) return [];
  const rows = [];
  best.forEach((button, index) => {
    const neighbors = [best[index - 1], best[index + 1]].filter(Boolean);
    let row = button;
    while (row.parentElement && row.parentElement !== dialog && !neighbors.some((other) => row.parentElement.contains(other))) row = row.parentElement;
    const name = rowName(row, button);
    if (name) rows.push({ name, element: row });
  });
  return new Set(rows.map((row) => row.name)).size >= 2 ? rows : [];
}

// The dialog showing the blocked list: { dialog, rows, fromData }, or null. names: blocked names
// from Facebook's data. While there are some, only a dialog showing one counts, so another
// list of people with the same kind of buttons (Block messages) never gets the bar.
export function findBlockedList(doc, names) {
  for (const dialog of doc.querySelectorAll('[role="dialog"]')) {
    if (!shown(dialog)) continue;
    if (names.size) {
      const rows = namedRows(dialog, names);
      if (rows.length) return { dialog, rows, fromData: true };
      continue;
    }
    const rows = sameLabelRows(dialog);
    if (rows.length) return { dialog, rows, fromData: false };
  }
  return null;
}

// The box that scrolls element's list, up to and including stop, or null.
export function scrollerOf(element, stop, win) {
  for (let node = element; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflow = win.getComputedStyle(node).overflowY;
      if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return node;
    }
    if (node === stop) break;
  }
  return null;
}

// A saved item's own address: outside links come out of Facebook's redirect, tracking comes
// off, and the Saved page's own links (collections) and links to whoever posted it give ''.
export function savedLink(href) {
  const url = href ? parse(cleanUrl(href, { base: FACEBOOK })) : null;
  if (!url) return '';
  url.hash = '';
  if (!isFacebookHost(url.hostname)) return url.href;
  const parts = url.pathname.split('/').filter(Boolean);
  if (!parts.length || parts[0] === 'saved') return '';
  if (parts[0] === 'profile.php' && !['story_fbid', 'fbid', 'v'].some((key) => url.searchParams.has(key))) return '';
  if (parts[0] === 'people' && parts.length <= 3) return '';
  if ((parts[0] === 'groups' && parts.length <= 2) || (parts[0] === 'pages' && parts.length <= 3)) return '';
  if (parts.length === 1 && parts[0] !== 'profile.php' && !CONTENT_ROOTS.has(parts[0])) return '';
  url.hostname = 'www.facebook.com';
  return url.href;
}

// The saved items drawn in root, in order: { title, link }. Each card is the box around one
// picture link holding no other picture link. Its item is the picture's address, or the first
// item address in the card when the picture goes to the poster. Its title is the text of a link
// to the same address. With no pictures at all, every text link to an item counts.
export function savedItems(root) {
  const items = new Map();
  const add = (link, title) => {
    const item = items.get(link) ?? { title: '', link };
    if (!item.title && title) item.title = title;
    items.set(link, item);
  };
  const links = [...root.querySelectorAll('a[href]')];
  const pictures = links.filter(holdsPicture);
  if (!pictures.length) {
    for (const link of links) {
      const address = savedLink(link.getAttribute('href'));
      const words = text(link.textContent);
      if (address && words) add(address, words);
    }
    return [...items.values()];
  }
  pictures.forEach((picture, index) => {
    const neighbors = [pictures[index - 1], pictures[index + 1]].filter(Boolean);
    let card = picture;
    while (card.parentElement && card.parentElement !== root && !neighbors.some((other) => card.parentElement.contains(other))) card = card.parentElement;
    const inCard = [card, ...card.querySelectorAll('a[href]')].filter((node) => node.matches('a[href]'));
    const address = savedLink(picture.getAttribute('href')) || inCard.map((link) => savedLink(link.getAttribute('href'))).find(Boolean);
    if (!address) return;
    const title = inCard.filter((link) => !holdsPicture(link) && savedLink(link.getAttribute('href')) === address).map((link) => text(link.textContent)).find(Boolean) ?? '';
    add(address, title);
  });
  return [...items.values()];
}

// What Tab can reach inside a dialog, in page order. Where the page has a layout, only what has
// a size, so a focus trap's empty edge markers don't count.
export function tabStops(root) {
  const size = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  };
  const laidOut = size(root);
  return [...root.querySelectorAll(TABBABLE)].filter((element) => {
    const index = element.getAttribute('tabindex');
    if (index !== null && Number(index) < 0) return false;
    if (element.disabled || element.matches('input[type="hidden"]') || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (!element.matches('a[href], button, input, select, textarea') && index === null && element.getAttribute('contenteditable') !== 'true') return false;
    return !laidOut || size(element);
  });
}

// The list on screen and its bar. Exported for tests, which hand in timers, now and save.
// The number on each card, drawn by CSS from this attribute (the option #21 asked for). It takes
// Facebook's own button colors, so it matches the page and follows Accent color.
export const NUMBER_ATTR = 'data-hfw-list-n';
const NUMBER_CSS = `[${NUMBER_ATTR}] { position: relative; }
[${NUMBER_ATTR}]::before {
  content: attr(${NUMBER_ATTR}); position: absolute; z-index: 1; top: 2px; inset-inline-start: 2px; pointer-events: none;
  min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border-radius: 6px;
  background: var(--primary-button-background, #0866ff); color: var(--primary-button-text, #fff);
  font: 600 11px/20px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-variant-numeric: tabular-nums; text-align: center;
  box-shadow: 0 0 0 2px var(--card-background, #fff);
}`;

export function startExportLists({ win, doc, net, router, diagnostics, actions, storage, log, toast, enabled, settings, option = () => false, timers = TIMERS, now = () => new Date(), save = null }) {
  const book = createListBook();
  let seen = new WeakMap();
  let surface = null; // { kind, key, root, scroller }
  let loader = null;
  let loadingKey = null;
  let queued = null;
  let observer = null;
  let total = 0;
  let removedFriends = [];
  let removedForKey = null;
  // card -> its number on the list on screen, while Number the cards is on.
  const numbers = new Map();
  let numbering = false;
  const startAccount = accountFromCookie(doc?.cookie);
  let accountSwitched = false;

  const route = () => listRoute(router?.current()?.href ?? win.location.href);
  const page = () => doc.scrollingElement ?? doc.documentElement;

  const bar = createListBar({ doc, onLoad: () => toggleLoad(), onSave: (format) => saveList(format), onSaveRemoved: () => saveRemoved() });
  const saveBlob = save ?? ((blob, name) => saveThroughLink(blob, name, doc, bar.container()));

  net?.transformResponses({
    id: 'exportLists',
    enabled,
    markers: LIST_MARKERS,
    // Facebook parses its answers and the page's inline data with JSON.parse. It only reads.
    match: (ctx) => ctx.transport === 'json-parse',
    observe: true,
    transform(data) {
      const here = route();
      if (book.learn(readLists(data), here && PEOPLE_KINDS.has(here.kind) ? here : null)) schedule();
      return false;
    },
  });

  function schedule() {
    if (queued === null) queued = timers.set(refresh, REFRESH_MS);
  }

  // Watches the page for cards and dialogs while a list's address is open.
  function watch(on) {
    if (on && !observer && doc.body) {
      observer = new (win.MutationObserver ?? MutationObserver)(schedule);
      observer.observe(doc.body, { childList: true, subtree: true });
    } else if (!on && observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function findSurface(here) {
    if (here.kind !== 'blocked') return { ...here, root: [...doc.querySelectorAll('[role="main"]')].find(shown) ?? null, scroller: null };
    const found = findBlockedList(doc, book.dataNames('blocked'));
    if (!found) return null;
    return { ...here, root: found.dialog, rows: found.fromData ? [] : found.rows, scroller: scrollerOf(found.rows.at(-1).element, found.dialog, win) };
  }

  const numberCard = (card) => {
    if (numbers.has(card)) return;
    numbers.set(card, numbers.size + 1);
    card.setAttribute(NUMBER_ATTR, String(numbers.size));
  };
  function clearNumbers() {
    for (const card of numbers.keys()) card.removeAttribute(NUMBER_ATTR);
    numbers.clear();
  }

  function readDrawn(list) {
    if (PEOPLE_KINDS.has(list.kind)) {
      if (list.root) for (const card of drawnPeople(list.root, seen, numbering ? numberCard : null)) book.drawnPerson(list, card);
    } else if (list.kind === 'saved') {
      if (list.root) for (const item of savedItems(list.root)) book.add(list.key, 'saved', item);
    } else {
      for (const row of list.rows) book.add('blocked', 'blocked', { id: '', name: row.name, link: '' });
    }
  }

  function render() {
    if (!surface) {
      bar.hide();
      return;
    }
    const removed = removedForKey === surface.key ? removedFriends.length : 0;
    bar.show({ count: book.count(surface.key), loading: Boolean(loader?.running()), beside: surface.kind === 'blocked' ? surface.root : null, removed });
  }

  function refresh() {
    if (queued !== null) timers.clear(queued);
    queued = null;
    if (!enabled()) {
      clearNumbers();
      numbering = false;
      loader?.cancel();
      if (surface?.kind === 'friends') {
        book.reset(surface.key);
        seen = new WeakMap();
      }
      surface = null;
      removedFriends = [];
      removedForKey = null;
      watch(false);
      bar.hide();
      return;
    }
    const here = route();
    watch(Boolean(here));
    if (!doc.body) return;
    const previous = surface;
    const next = here ? findSurface(here) : null;
    if (previous?.kind === 'friends' && previous.key !== next?.key) {
      book.reset(previous.key);
      seen = new WeakMap();
    }
    if (loader?.running() && next?.key !== loadingKey) loader.cancel();
    const wantNumbers = Boolean(option('numbers'));
    if (previous?.key !== next?.key || wantNumbers !== numbering) {
      clearNumbers();
      // Cards already read are read again, so the ones on screen get their numbers too.
      if (wantNumbers && !numbering) seen = new WeakMap();
      numbering = wantNumbers;
    }
    surface = next;
    if (surface) readDrawn(surface);
    render();
    const sum = [...book.totals().values()].reduce((a, b) => a + b, 0);
    if (sum !== total) {
      total = sum;
      diagnostics?.changed();
    }
  }

  const heightOf = (list) => (list.scroller ?? page()).scrollHeight;

  function toggleLoad() {
    if (loader?.running()) {
      loader.stop();
      return;
    }
    if (!surface) return;
    const key = surface.key;
    // In content mode, reset the Friends list before Load all so someone unfriended in-place
    // during this tab visit is not retained from an earlier scan.
    if (!net && surface.kind === 'friends') {
      book.reset(key);
      seen = new WeakMap();
      readDrawn(surface);
    }
    loadingKey = key;
    loader = createLoader({
      timers,
      scroll() {
        if (!surface || surface.key !== key) return;
        if (surface.scroller) surface.scroller.scrollTop = surface.scroller.scrollHeight;
        else win.scrollTo(0, page().scrollHeight);
      },
      measure() {
        refresh();
        return surface?.key === key ? { count: book.count(key), height: heightOf(surface) } : null;
      },
      async onDone(reason) {
        loadingKey = null;
        if (reason === 'done' && !accountSwitched && isOwnFriendsKey(key, doc, book.collection(key), startAccount) && storage) {
          const entries = book.entries(key);
          if (entries.length > 0) {
            const previous = storage.get(FRIENDS_SNAPSHOT_KEY, null);
            const removed = diffFriendsSnapshot(previous, entries);
            const snapshot = buildFriendsSnapshot(entries, now().getTime());
            try {
              const saveWrite = storage.setConfirmed
                ? storage.setConfirmed(FRIENDS_SNAPSHOT_KEY, snapshot)
                : storage.set(FRIENDS_SNAPSHOT_KEY, snapshot);
              await saveWrite;
            } catch (error) {
              log?.warn("Couldn't save the friends snapshot", error);
              render();
              toast?.(t("Couldn't save the friends snapshot. Try again."), { tone: 'error' });
              return;
            }
            if (accountSwitched || accountFromCookie(doc?.cookie) !== startAccount) {
              render();
              return;
            }
            removedFriends = removed;
            removedForKey = removed.length ? key : null;
            render();
            if (!previous || !Array.isArray(previous.list)) {
              toast?.(t('Saved friends snapshot ({count}). Run Load all again later to see who left.', { count: entries.length }));
            } else if (removed.length) {
              toast?.(plural(removed.length, '{count} friend is no longer on your list.', '{count} friends are no longer on your list.'));
            } else {
              toast?.(t('No friends left since your last snapshot. {count} on this list.', { count: entries.length }));
            }
            return;
          }
        }
        render();
        if (reason === 'done') toast?.(t('Nothing more to load. {count} on this list.', { count: book.count(key) }));
        else if (reason === 'limit') toast?.(t('Load all stopped after an hour. Press it again to keep going.'));
      },
    });
    loader.start();
    render();
  }

  function saveList(format) {
    if (!surface) return;
    const entries = book.entries(surface.key);
    if (!entries.length) {
      toast?.(t("There's nothing on this list yet."));
      return;
    }
    const name = exportFileName(surface.kind, format, now());
    const body = format === 'csv' ? toCsv(surface.kind, entries) : toTxt(surface.kind, entries, { namesOnly: Boolean(option('namesOnly')) });
    try {
      saveBlob(new Blob([body], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), name);
      toast?.(t('Saved {name}', { name }));
    } catch (error) {
      // A warning: the notice below says what happened, and an error would add the panel's own.
      log?.warn("Couldn't save a list", error);
      toast?.(t("Couldn't save the list. Try again."), { tone: 'error' });
    }
  }

  function saveRemoved() {
    if (!removedFriends.length) return;
    const name = exportFileName('removed-friends', 'csv', now());
    const body = toCsv('removed', removedFriends);
    try {
      saveBlob(new Blob([body], { type: 'text/csv;charset=utf-8' }), name);
      toast?.(t('Saved {name}', { name }));
    } catch (error) {
      log?.warn("Couldn't save a list", error);
      toast?.(t("Couldn't save the list. Try again."), { tone: 'error' });
    }
  }

  // A dialog keeps Tab inside itself, so with the blocked list's bar up, Tab from the dialog's
  // last control goes to the bar, and from the bar's last button back to the dialog's first
  // (Shift+Tab the other way round). Only Tab, the browser's own navigation key.
  function onKey(event) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    if (surface?.kind !== 'blocked' || !surface.root?.isConnected || !bar.shown()) return;
    const stops = tabStops(surface.root);
    if (!stops.length) return;
    const active = doc.activeElement;
    let move = null;
    if (bar.isHost(active)) {
      const at = bar.focused();
      if (!event.shiftKey && at === 'last') move = () => stops[0].focus();
      else if (event.shiftKey && at === 'first') move = () => stops.at(-1).focus();
    } else if (!event.shiftKey && active === stops.at(-1)) move = () => bar.focus('first');
    else if (event.shiftKey && active === stops[0]) move = () => bar.focus('last');
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    move();
  }
  win.addEventListener('keydown', onKey, true);

  router?.subscribe(schedule);
  settings?.subscribe(schedule);
  storage?.onChange?.(FRIENDS_SNAPSHOT_KEY, () => {
    removedFriends = [];
    removedForKey = null;
    render();
  });
  storage?.onAccountChange?.(() => {
    accountSwitched = true;
    removedFriends = [];
    removedForKey = null;
    render();
  });
  whenBodyReady(schedule, doc);

  diagnostics?.add('Lists to export', () => {
    const totals = book.totals();
    const parts = KINDS.filter((kind) => totals.get(kind)).map((kind) => `${kind} ${totals.get(kind)}`);
    return parts.length ? parts.join(', ') : 'none yet';
  }, { shareable: true });

  actions?.add(() => (storage?.get(FRIENDS_SNAPSHOT_KEY, null)?.list?.length ? 'Clear friends snapshot' : ''), async () => {
    await storage?.remove(FRIENDS_SNAPSHOT_KEY);
    removedFriends = [];
    removedForKey = null;
    render();
    toast?.(t('Cleared the saved friends snapshot'));
  });

  actions?.links(() => [
    { label: t('People and Pages you follow'), href: `${FACEBOOK}/me/following` },
    { label: t('Your followers'), href: `${FACEBOOK}/me/followers` },
    { label: t('Your friends'), href: `${FACEBOOK}/me/friends` },
    { label: t('Your blocked list'), href: `${FACEBOOK}/settings/?tab=blocking`, detail: t('Choose Edit next to Block profiles and Pages, then See your blocked list.') },
    { label: t('Your saved items'), href: `${FACEBOOK}/saved/` },
  ]);

  return { book, bar, refresh, surface: () => surface, loading: () => Boolean(loader?.running()), removed: () => [...removedFriends], onKey };
}

export default {
  id: 'exportLists',
  section: 'downloads',
  webOnly: true,
  title: 'Export lists',
  description: "Saves the people and Pages you follow, your friends, followers, blocked list or saved items as a .txt or .csv file. Open one of those lists and a small bar comes up with Load all and Save buttons. The links on this card open each list.",
  default: false,
  options: [
    { key: 'namesOnly', type: 'toggle', label: 'Save .txt with names only, one per line', default: false },
    { key: 'numbers', type: 'toggle', label: 'Number the cards on the list', default: false },
  ],
  css: NUMBER_CSS,

  setup(ctx) {
    startExportLists(ctx);
  },
};
