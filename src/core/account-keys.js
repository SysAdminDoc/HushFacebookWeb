// Account-scoped storage key helpers derived from Facebook's c_user cookie. Kept in a leaf
// module so the extension's isolated script doesn't pull in settings.js or i18n.js.

import { sha256Hex } from './sha256.js';

const STORAGE_KEY = 'settings';

// Two different c_user values mean a page set one of its own on a deeper path, which
// document.cookie lists first. Neither is trusted then, so the shared signed-out record is used.
export function accountFromCookie(cookie) {
  const found = new Set([...String(cookie ?? '').matchAll(/(?:^|;\s*)c_user=(\d+)(?=;|$)/g)].map((match) => match[1]));
  return found.size === 1 ? [...found][0] : null;
}

// The first 128 bits of a SHA-256, so two accounts never end up with one tag and the ids
// aren't written down as they are. Lowercase hex only, so a tag can't look like anything else
// kept beside it. Anyone who can read the browser's storage could still test ids against it.
export function accountTag(account) {
  return sha256Hex(`HushFacebook Web account ${account}`).slice(0, 32);
}

// v0.0.2 used a 32-bit FNV-1a tag, which two accounts can share. It's kept only to find the
// settings saved under it (accountSource in createSettings).
export function legacyAccountTag(account) {
  let hash = 0x811c9dc5;
  for (const char of String(account)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export function storageKeyFor(account) {
  return account ? `${STORAGE_KEY}@${accountTag(account)}` : STORAGE_KEY;
}

export function legacyStorageKeyFor(account) {
  return account ? `${STORAGE_KEY}@${legacyAccountTag(account)}` : null;
}

// What an account writes into the v0.0.2 record's receipt once it has copied that record, so a
// second account with the same old tag knows it belongs to someone else. It has the shape of
// a migration id, which v0.0.2 and the extension's checks already accept and ignore.
export const CLAIM_PREFIX = 'claimed-by-';
export const claimFor = (account) => `${CLAIM_PREFIX}${accountTag(account)}`;
