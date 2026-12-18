// Show every reply, part of Hushfacebook's Comment sheet options on Android. Facebook folds
// replies behind "View 3 replies" and "View more replies" buttons; each one fetches its replies
// on its own (Depth1CommentsListPaginationQuery, seen live 2026-10-11), so the script clicks
// them as they appear. It works in rounds a moment apart and rests after five rounds in a row
// with nothing to open, until the page changes again.
//
// A button is clicked again when it says something new. "View more replies" is also tried
// again a few rounds later if it still says that, since Facebook can keep it on one element
// while it loads the next page; a counted one like "12 Replies" isn't, as a second click could
// fold the thread back up. Five times at most. Each post, meaning a dialog or the page at one
// address, gets its own budget of clicks, so a long visit never runs dry. Facebook reuses a
// dialog, and the buttons in it, for the next post or photo, so that post starts with nothing
// spent and nothing clicked, and going back to a post picks up where it left off.
//
// Same reach as Default comment order: a post's own page, a photo's page and a post opened
// over the feed. A reply button is found by the curved arrow Facebook draws in front of its
// words, which is the same in every language (live 2026-10-11: div[role=button] outside the
// comment, holding a span with that svg and a span of text), or by its English words. Under a
// reply Facebook draws the next one's button without the arrow (live in Italian 2026-12-12,
// "Visualizza 2 risposte" in a bare span), so the wording of each arrow button seen, with its
// count taken out, is kept, and a button outside the comments that says the same with another
// count is a reply button too.
//
// Facebook also folds comments it ranks low behind "View hidden comments" (seen live
// 2026-12-08 on posts that offer no All comments): the same kind of button, with a crossed-out
// eye in front of its words. That fold is opened once per post, since it isn't known whether a
// second click folds it back up.

import { normalizeText } from '../../core/dom/visible-text.js';
import { whenBodyReady } from '../../core/env.js';
import { dialogOpen } from './post-dialog.js';

export const REPLY_BUTTON = /^(?:view (?:all )?[\d.,]+k? (?:more )?repl(?:y|ies)|view more repl(?:y|ies)|[\d.,]+k? repl(?:y|ies))$/i;
// The start of the reply arrow's svg path.
export const REPLY_ICON = 'M6.94 10.354';
export const HIDDEN_BUTTON = /^view (?:[\d.,]+k? )?hidden (?:comments?|repl(?:y|ies))$/i;
// The start of the crossed-out eye's svg path.
export const HIDDEN_ICON = 'M2.28 1.22a.75.75 0 0 0-1.06 1.06l12.5 12.5';
const PER_ROUND = 3;
const PER_BUTTON = 5;
const RETRY_ROUNDS = 3;
// "View more replies" carries no count in any language, unlike "View 3 replies". Counts can come
// in a language's own digits (Persian, Arabic, Bengali), so any digit counts.
const morePages = (text) => !/\p{Nd}/u.test(text);
// A reply button's words with the count taken out, "1.234" and "12 345" included (\s
// takes the no-break spaces some languages group digits with).
export const wordingOf = (text) => text.replace(/\p{Nd}+(?:[.,\s]\p{Nd}+)*/gu, '#');
const WORDINGS_KEPT = 24;

// A button with words, outside any comment, drawn with the icon.
const drawnWith = (button, text, icon) => Boolean(text) && !button.closest('[role="article"]')
  && Boolean(button.querySelector('svg path')?.getAttribute('d')?.startsWith(icon));

export function isReplyButton(button, text, wordings) {
  return REPLY_BUTTON.test(text) || drawnWith(button, text, REPLY_ICON)
    || (Boolean(wordings?.has(wordingOf(text))) && Boolean(text) && !button.closest('[role="article"]'));
}

export function isHiddenFold(button, text) {
  return HIDDEN_BUTTON.test(text) || drawnWith(button, text, HIDDEN_ICON);
}

export function createReplyExpander({ doc, win = globalThis, inPage, enabled, onClick, idleLimit = 5, delay = 800, maxClicks = 300 }) {
  // Both by the address the dialog or page shows.
  const clicked = new WeakMap(); // button -> Map(address -> { text, times, round })
  const spentIn = new WeakMap(); // dialog or body -> Map(address -> clicks)
  // Arrow buttons' wordings, kept across posts: by the time a reused dialog shows the next
  // post, its arrow buttons may be gone already.
  const wordings = new Set();
  let idle = 0;
  let timer = null;
  let rounds = 0;
  let total = 0;

  const address = () => doc.location?.href ?? '';
  const under = (map, key) => map.get(key) ?? map.set(key, new Map()).get(key);
  const spent = (scope) => spentIn.get(scope)?.get(address()) ?? 0;
  const spend = (scope) => under(spentIn, scope).set(address(), spent(scope) + 1);
  const record = (button) => clicked.get(button)?.get(address());
  const note = (button) => under(clicked, button).set(address(), { text: normalizeText(button.textContent), times: (record(button)?.times ?? 0) + 1, round: rounds });

  function ready(button, text, once = false) {
    const before = record(button);
    if (!before) return true;
    if (once || before.times >= PER_BUTTON) return false;
    return before.text !== text || (morePages(text) && rounds - before.round >= RETRY_ROUNDS);
  }

  // Reply buttons to click, each with the post it belongs to. The page behind an open dialog
  // is left alone (see post-dialog.js).
  function candidates() {
    const scopes = [...doc.querySelectorAll('[role="dialog"]')];
    if (inPage() && doc.body && !dialogOpen(doc)) scopes.push(doc.body);
    const found = new Map();
    for (const scope of scopes) {
      if (spent(scope) >= maxClicks) continue;
      const buttons = [...scope.querySelectorAll('[role="button"]')].map((button) => [button, normalizeText(button.textContent)]);
      for (const [button, text] of buttons) {
        if (wordings.size < WORDINGS_KEPT && drawnWith(button, text, REPLY_ICON)) wordings.add(wordingOf(text));
      }
      for (const [button, text] of buttons) {
        if (found.has(button)) continue;
        if (isReplyButton(button, text, wordings) ? ready(button, text) : isHiddenFold(button, text) && ready(button, text, true)) found.set(button, scope);
      }
    }
    return [...found];
  }

  function schedule() {
    if (!timer) timer = win.setTimeout(round, delay);
  }

  function round() {
    timer = null;
    if (!enabled()) return;
    rounds++;
    const buttons = candidates();
    if (!buttons.length) {
      idle++;
      if (idle < idleLimit) schedule();
      return;
    }
    idle = 0;
    let now = 0;
    for (const [button, scope] of buttons) {
      if (now >= PER_ROUND) break;
      if (spent(scope) >= maxClicks) continue;
      note(button);
      spend(scope);
      button.click();
      now++;
      total++;
      onClick?.();
    }
    schedule();
  }

  return {
    // The page changed: start the rounds again if they were resting.
    wake() {
      if (timer || !enabled()) return;
      idle = 0;
      schedule();
    },
    state: () => ({ idle, total, rounds, running: Boolean(timer) }),
    stop() {
      win.clearTimeout(timer);
      timer = null;
    },
  };
}

export default {
  id: 'showAllReplies',
  section: 'comments',
  android: 'Comment sheet options',
  title: 'Show every reply',
  description: "Opens every folded reply and Facebook's hidden comments, so you don't have to click View replies. It works on a post's own page and when you open a post's comments from the feed.",
  default: false,

  setup({ doc, win, router, settings, diagnostics, enabled }) {
    let opened = 0;
    const expander = createReplyExpander({
      doc, win: win ?? globalThis, enabled,
      inPage: () => {
        const route = router?.current();
        return Boolean(route && (route.permalink || route.type === 'photo'));
      },
      onClick: () => {
        opened++;
        diagnostics?.changed();
      },
    });
    diagnostics?.add('Reply threads opened', () => String(opened));
    let observer = null;
    const start = () => {
      if (observer || !doc.body) return;
      const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      observer = new Observer(() => expander.wake());
      observer.observe(doc.body, { childList: true, subtree: true });
      expander.wake();
    };
    const stop = () => {
      observer?.disconnect();
      observer = null;
      expander.stop();
    };
    const follow = () => {
      if (enabled()) whenBodyReady(() => { if (enabled()) start(); }, doc);
      else stop();
    };
    follow();
    settings?.subscribe(follow);
  },
};
