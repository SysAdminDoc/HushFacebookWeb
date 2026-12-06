// Console logging plus a ring buffer that the Diagnostics section shows and copies. Copy report
// takes the message and, for the detail, only its code: an error's name, or the kind of value.
// So a message holds the script's own words, and anything from the page or the person's
// settings (an address, a file name, a filter line) goes in the detail. A message built around
// the script's own names (a rule's id, a feature's title) is a phrase with {names} and its vars.

import { english } from './i18n.js';

const LEVELS = ['debug', 'info', 'warn', 'error'];

export function createLog({ capacity = 400, sink = globalThis.console, now = () => new Date() } = {}) {
  const entries = [];
  const listeners = new Set();

  // vars fills the message's {names}. The entry keeps the English, and the phrase and its vars
  // too, so the error notice can say it in the chosen language.
  function write(level, message, detail, vars) {
    const text = String(message);
    const entry = { time: now().toISOString(), level, message: vars ? english(text, vars) : text };
    if (vars) Object.assign(entry, { phrase: text, vars: { ...vars } });
    if (detail !== undefined) {
      entry.detail = describe(detail);
      entry.code = codeOf(detail);
    }
    entries.push(entry);
    if (entries.length > capacity) entries.shift();
    if (level !== 'debug') sink?.[level]?.(`[HushFacebook Web] ${entry.message}`, ...(detail === undefined ? [] : [detail]));
    // Listeners also get the detail itself, which can say more than the entry keeps (an error's code).
    for (const listener of listeners) listener(entry, detail);
    return entry;
  }

  const log = Object.fromEntries(LEVELS.map((level) => [level, (message, detail, vars) => write(level, message, detail, vars)]));
  log.entries = () => entries.slice();
  log.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return log;
}

// An error's name ('TypeError', 'NotAllowedError'), from any window, else what kind of value it was.
function codeOf(detail) {
  let name;
  try {
    name = detail !== null && typeof detail === 'object' ? detail.name : undefined;
  } catch {
    // A detail whose name can't be read is reported by its kind.
  }
  return typeof name === 'string' && /^[A-Z][A-Za-z]{0,39}$/.test(name) ? name : typeof detail;
}

// Never throws: what the page hands over can have getters that throw, or be a revoked proxy,
// and logging it must not take down whatever was reporting the failure.
function describe(detail) {
  try {
    if (detail instanceof Error) return `${detail.name}: ${detail.message}${detail.stack ? `\n${detail.stack}` : ''}`;
    if (typeof detail === 'string') return detail;
    return JSON.stringify(detail);
  } catch {
    try {
      return String(detail);
    } catch {
      return `an unreadable ${typeof detail}`;
    }
  }
}
