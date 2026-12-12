// The runaway guard's switch side (createFeedGuard in ad-markers.js). One guard per tab, shared
// by the switches whose rows should only ever take a few of a feed's posts (ads, AI labels,
// People you may know, Facebook's own cards), so the stories are counted once. When
// one of a switch's rows stands down, the log names the row and a notice names the switch, with
// Keep hiding, which puts the row back here and keeps it from standing down again. Storage keeps
// those rows by id, never a post. Hide suggested posts has a check of its own
// (createSuggestionGuard) with the same notice, Keep hiding and kept list.

import { createFeedGuard, createSuggestionGuard } from './ad-markers.js';
import { t } from '../../core/i18n.js';

const KEPT_KEY = 'feedGuard.kept';
const KEPT_LIMIT = 50;
const guards = new WeakMap();

const keptRows = (storage) => {
  const saved = storage?.get(KEPT_KEY, []);
  return Array.isArray(saved) ? saved : [];
};

// Gives a guard keep(id): the row is stored and put back on this page.
function keeping(guard, storage) {
  guard.keep = (id) => {
    storage?.set(KEPT_KEY, [...keptRows(storage).filter((saved) => saved !== id), id].slice(-KEPT_LIMIT));
    guard.resume(id);
  };
  return guard;
}

function sharedGuard({ net, router, storage }) {
  let guard = guards.get(net);
  if (guard) return guard;
  guard = keeping(createFeedGuard({ route: () => router?.current(), kept: (id) => keptRows(storage).includes(id) }), storage);
  guards.set(net, guard);
  net.transformResponses(guard.rule);
  return guard;
}

// One notice for the rows that stood down on the same answer, with Keep hiding for all of them.
function notify(toast, guard, fresh, message) {
  toast?.(message, {
    tone: 'error',
    duration: 15000,
    actions: [{ label: 'Keep hiding', run: () => { for (const [id] of fresh) guard.keep(id); } }],
  });
}

// For a switch the guard leaves out (Hide suggested posts): takes(stories) returns the ones it
// takes, so they come off the count even before that switch reads the answer.
export function guardTakes({ net, router, storage }, takes) {
  sharedGuard({ net, router, storage }).alsoTakes(takes);
}

// adRule's guard and onStandDown for one switch. Call it before the switch's adRule, so the
// guard's own rule runs first.
export function feedGuard({ net, router, storage, log, toast, title }) {
  const guard = sharedGuard({ net, router, storage });
  return {
    guard,
    // Rows that stand down on the same answer (two fields Facebook put on the same stories) get
    // one notice, with the most any of them matched, and Keep hiding keeps them all.
    onStandDown(fresh) {
      for (const [id, { dropped, checked }] of fresh) {
        log?.warn(`Data row ${id} of ${title} matched ${dropped} of ${checked} posts on this page, so it's paused here`);
      }
      if (!fresh.length) return;
      const dropped = Math.max(...fresh.map(([, counts]) => counts.dropped));
      const { checked } = fresh[0][1];
      notify(toast, guard, fresh, t("{feature} was about to hide {dropped} of the {checked} posts here. That looks like a change on Facebook's side, so part of it is paused on this page.", { feature: t(title), dropped, checked }));
    },
  };
}

// Hide suggested posts' guard and onStandDown, for its adRule.
export function suggestionGuard({ router, storage, log, toast, title }) {
  const guard = keeping(createSuggestionGuard({ route: () => router?.current(), kept: (id) => keptRows(storage).includes(id) }), storage);
  return {
    guard,
    onStandDown(fresh) {
      // The detail says what those posts hold where the button would be, in Facebook's type
      // names. Those are the page's words, so they stay out of the message Copy report shares.
      for (const [id, { dropped, checked, shapes }] of fresh) {
        log?.warn(`Data row ${id} of ${title} read ${checked} suggested posts on this page and ${dropped} had no Follow or Join button, so it's paused here`, shapes ? `Their titles hold: ${shapes}` : undefined);
      }
      if (!fresh.length) return;
      const [[, { dropped }]] = fresh;
      notify(toast, guard, fresh, t("{feature} was about to hide {dropped} posts here with no Follow or Join button. That looks like a change on Facebook's side, so part of it is paused on this page.", { feature: t(title), dropped }));
    },
  };
}
