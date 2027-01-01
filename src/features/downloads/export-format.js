// The files Export lists saves: a .txt with one entry per line, and a .csv with a header row.
//
// Entries come from export-lists.js as plain objects:
//   following, followers, friends: { type, id, name, link, info } (type is Facebook's own
//     __typename, User or Page, or '' when only the drawn card was read)
//   blocked: { id, name, link } (id and link are '' when only the drawn row was read)
//   saved: { title, link }
//
// The CSV follows RFC 4180: CRLF line ends, a field holding a comma, a double quote or a line
// break goes in double quotes, and a double quote inside one is doubled. A spreadsheet runs a
// cell that starts with = + - or @ as a formula, and a name or info line on Facebook can start
// with any of them, so such a field gets a single quote in front (OWASP's CSV injection advice,
// which adds tab and carriage return to the list). It starts with a byte order mark, without
// which Excel reads UTF-8 as the system code page and names outside English come out garbled.

import { fileName } from '../../core/download.js';

export const COLUMNS = Object.freeze({
  following: ['type', 'id', 'name', 'link', 'info'],
  followers: ['type', 'id', 'name', 'link', 'info'],
  friends: ['type', 'id', 'name', 'link', 'info'],
  removed: ['id', 'name', 'link'],
  blocked: ['id', 'name', 'link'],
  saved: ['title', 'link'],
});

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;
const BOM = String.fromCharCode(0xfeff);

// One line of text: control characters and line breaks inside a name become spaces (\s takes
// the Unicode line and paragraph separators too).
const control = (char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f;
const oneLine = (value) => [...String(value ?? '')].map((char) => (control(char) ? ' ' : char)).join('').replace(/\s+/g, ' ').trim();

export function guardFormula(value) {
  const text = String(value ?? '');
  return FORMULA_START.test(text) ? `'${text}` : text;
}

export function csvField(value) {
  const text = guardFormula(value);
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(kind, entries) {
  const columns = COLUMNS[kind];
  if (!columns) throw new TypeError(`No columns for ${kind}`);
  const rows = [columns.join(',')];
  for (const entry of entries) rows.push(columns.map((column) => csvField(oneLine(entry[column]))).join(','));
  return `${BOM}${rows.join('\r\n')}\r\n`;
}

// Saved items are a list of links. Everyone else is a name and a link with a tab between them,
// or the name alone when there's no link (a blocked row read off the page). namesOnly writes
// the names (a saved item's title) without links, one per line (#21).
export function toTxt(kind, entries, { namesOnly = false } = {}) {
  const lines = [];
  for (const entry of entries) {
    const link = oneLine(entry.link);
    const name = oneLine(kind === 'saved' ? entry.title : entry.name);
    const line = namesOnly ? name : kind === 'saved' ? link : [name, link].filter(Boolean).join('\t');
    if (line) lines.push(line);
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

// The local date as YYYY-MM-DD, which sorts by date in a folder.
export function localDate(date) {
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// "Facebook following 2026-11-30.csv"
export const exportFileName = (kind, extension, date) => fileName(['Facebook', kind, localDate(date)], extension);
