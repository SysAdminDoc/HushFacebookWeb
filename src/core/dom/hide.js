// Hides posts for features, with a reason, without touching the feed's own children.
//
// Attributes written on the feed's direct children have been measured to stall infinite
// scroll (the MIT fb-sponsored-ad-post-blocker), so the mark goes one level inside the post,
// on its first child, and a :has() rule hides the post from there. On facebook.com that
// child is a display:contents wrapper holding the whole post (live 2026-10-11), so it has no
// box of its own. With "Leave a note" on, the post shrinks to one line ("Hidden: Sponsored.
// Show") drawn by the mark's ::before, which still gets a box, and a click on that line
// brings the post back for the rest of the visit. Nothing is ever inserted into Facebook's
// markup. A live scroll past 100 posts with every other one hidden kept paging.
//
// Blocks between posts that aren't posts (a row of reels) are hidden the same way, so the
// rules apply to whatever holds a mark. Only hide() ever sets one.
//
// A post can be hidden for more than one reason at once (a word filter and Hide seen posts).
// The mark lists them all, space-separated, and the note names the first. Showing one
// reason's posts again leaves a post hidden while any other reason still holds.
//
// While the note is on screen the mark is also a button, named by the note, so Tab reaches it
// and Enter or Space shows the post like a click does. Focus then moves to the first control
// the post brings back, or stays on the wrapper, given a box, when there's none. Those
// attributes go again with the note (or the focus), so a paused script or a note switched off
// leaves Facebook's element as it was.
//
// The note line has a second button at its end, Show hidden, which shows every post hidden on
// the page the way its own note would. It's Facebook's first element inside the mark, hidden
// with the rest of the post anyway: the rules clear its look, hide what's in it and draw the
// label in its ::before. Being an element of its own, a click on it has its own target, and it
// becomes a button the same way the mark does, after it in Tab order. A first element that
// can't draw a ::before (REPLACED) leaves the note with no second button.

import { t } from '../i18n.js';
import { NOTE_COLORS } from './note-colors.js';
import { inDialog, isComment, postIdOf, sameStory } from './posts.js';

export const MARK = 'data-hfw-hide';
export const NOTE = 'data-hfw-note';
// On a shown post's wrapper while it keeps focus because nothing in the post can take it.
const HELD = 'data-hfw-held';
const HOLDER = `:has(> [${MARK}])`;
// ::before doesn't draw on these, so they can't carry the note. SVG tag names keep their
// case in an HTML page.
const REPLACED = new Set(['IMG', 'VIDEO', 'IFRAME', 'CANVAS', 'INPUT', 'TEXTAREA', 'SELECT', 'OBJECT', 'EMBED', 'svg', 'STYLE', 'SCRIPT', 'TEMPLATE', 'LINK', 'META']);
// What makes the mark a button while its note shows. The page's own values come back after.
const BUTTON = ['role', 'tabindex', 'aria-label'];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
// In English. It's shown, and read out, in the chosen language.
export const SHOW_ALL = 'Show hidden';
// What the note calls the reasons features give, in English, shown in the chosen language. A
// reason that isn't here reads as the feature wrote it.
const NOTE_WORDS = {
  Sponsored: 'Sponsored',
  Suggested: 'Suggested',
  Filter: 'Filter',
  Dismissed: 'Dismissed',
  Seen: 'Seen',
  Repeat: 'Repeat',
  Reels: 'Reels',
  Promotion: 'Promotion',
  'AI-labeled': 'AI-labeled',
};
// A feature with words of its own for the note hands over a function, asked each time the note is
// written, so the note follows the language.
const wordsFor = (name) => (typeof name === 'function' ? name() : Object.hasOwn(NOTE_WORDS, name) ? t(NOTE_WORDS[name]) : name);
// The note line for a mark's first reason. What narrows it is the person's own word, name or site,
// so it stays as written, or a function for words of the script's own ("photo posts").
const noteText = ({ name, detail }) => {
  const narrow = typeof detail === 'function' ? detail() : detail;
  return t('Hidden: {reason}. Show', { reason: narrow ? `${wordsFor(name)}: ${narrow}` : wordsFor(name) });
};
// The note's Show hidden button: the mark's first element, unless it's one ::before can't draw on
// or a mark of its own (hideCss).
const allOf = (marker) => {
  const child = marker.firstElementChild;
  return child && !REPLACED.has(child.tagName) && !child.hasAttribute(MARK) ? child : null;
};

// "Leave a note" set to Only for your own filters: a note for a post hidden by what the person
// set up (the words, people and sites lists, and Keep posts you hide hidden) and nothing else,
// so one of those that caught the wrong post can be seen. Ads and suggestions go completely.
export const OWN = 'own';
export const OWN_REASONS = Object.freeze(['Filter', 'Dismissed']);
// Every mark of own reasons alone, spelled as write() spells it: the reasons in the order they
// came, one space apart.
const orders = (reasons) => reasons.flatMap((reason) => {
  const rest = reasons.filter((other) => other !== reason);
  return [[reason], ...orders(rest).map((tail) => [reason, ...tail])];
});
const OWN_MARKS = new Set(orders(OWN_REASONS).map((reasons) => reasons.join(' ')));

// notes: true for a note on every hidden post, OWN for those of the person's own filters, or
// false for none.
export function hideCss({ notes }) {
  if (notes !== true && notes !== OWN) return `${HOLDER} { display: none !important; }`;
  // The marks that carry a note.
  const mark = notes === OWN ? `:is(${[...OWN_MARKS].map((value) => `[${MARK}="${value}"]`).join(', ')})` : `[${MARK}]`;
  const all = `${mark} > :first-child:not(${[...REPLACED].map((tag) => tag.toLowerCase()).join(', ')}, [${MARK}])`;
  return [
    // With own filters only, every other post goes as it does with no note.
    ...(notes === OWN ? [`:has(> [${MARK}]:not(${mark})) { display: none !important; }`] : []),
    `:has(> ${mark}) > :not([${MARK}]) { display: none !important; }`,
    `${mark} > * { display: none !important; }`,
    // Loose text right inside the mark has no element to hide, so it shrinks to nothing.
    `${mark} { font-size: 0 !important; }`,
    // Facebook's mark is a display:contents wrapper, which can't take focus.
    `${mark} { display: flex !important; gap: 8px; border-radius: 8px; }`,
    `${mark}::before { content: attr(${NOTE}); display: block; flex: 1 1 auto; padding: 12px 16px; border: 1px solid var(--hfw-note-border); border-radius: 8px; background: var(--hfw-note-bg); font: 600 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--hfw-note-text); cursor: pointer; transition: background 0.12s ease; }`,
    `${mark}:hover:not(:has(> :hover))::before { text-decoration: underline; background: var(--hfw-note-bg-strong); }`,
    // The ring sits on Facebook's page, so a halo in the note's own background fills the gap and
    // runs under it, keeping the ring clear of whatever the page has there.
    `${mark}:focus-visible { outline: 2px solid var(--hfw-note-text) !important; outline-offset: 2px; box-shadow: 0 0 0 4px var(--hfw-note-bg) !important; }`,
    // Facebook's own element, so its classes' look goes first.
    `${all} { all: unset !important; display: block !important; flex: none !important; border-radius: 8px !important; cursor: pointer !important; font-size: 0 !important; }`,
    `${all} > * { display: none !important; }`,
    `${all}::before { all: unset !important; content: ${JSON.stringify(t(SHOW_ALL))} !important; display: block !important; padding: 12px 16px !important; border: 1px solid var(--hfw-note-border) !important; border-radius: 8px !important; background: var(--hfw-note-bg-strong) !important; font: 600 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important; color: var(--hfw-note-text) !important; white-space: nowrap !important; }`,
    `${all}::after { content: none !important; }`,
    `${all}:hover::before { text-decoration: underline !important; }`,
    // Important, or the all: unset above puts the ring back on the edge, outside its halo.
    `${all}:focus-visible { outline: 2px solid var(--hfw-note-text) !important; outline-offset: 2px !important; box-shadow: 0 0 0 4px var(--hfw-note-bg) !important; }`,
    `@media (prefers-reduced-motion: reduce) { ${mark}::before { transition: none; } }`,
    `[${HELD}] { display: block !important; }`,
    // What each of Facebook's modes sets the colors above to (note-colors.js).
    NOTE_COLORS,
  ].join('\n');
}

// Whether an element takes up room on screen, so focus can land on it.
const drawn = (element) => element.getClientRects().length > 0;

// notesShown: whether the note line is on screen (not paused, "Leave a note" on): true, false,
// or OWN for the marks of the person's own filters alone. Clicks on a mark are only taken while
// its note shows, so a paused script never swallows one.
// onHide({ element, reason, detail, signal }): told each time a reason goes on a post, not
// when the same reason is applied again, for the Diagnostics decision list.
export function createHider({ doc = globalThis.document, posts, log, notesShown = () => true, onHide } = {}) {
  const counts = new Map();
  // The same count without comments, for the line above the feed's loading cards.
  let postsHidden = 0;
  // A post counts once, under the first reason it was hidden for. By id, so a post Facebook
  // draws again counts once, and by element, for posts whose id isn't known yet. An element maps
  // to the story it counted as, or null while nothing has said (and for a comment).
  const countedIds = new Set();
  const countedElements = new WeakMap();
  // Posts counted while neither their link nor the tracker said which story they show, with the
  // reason they counted under. The story a link names later takes that count (claim()).
  const unsure = new WeakMap();
  // Counted posts Facebook took off the page: { id, had, since }, the id each showed as it first
  // left (null when its link hadn't filled in yet), the reasons it left hidden for, and the ones
  // features gave it since. React can
  // reuse an element it took off, so one it puts back is settled once its link says which story it
  // shows (settle). One back before its link stays the post it was until the link fills in.
  const leftWith = new WeakMap();
  const revealed = new WeakSet();
  // Marked posts Facebook took off the page with the mark still on. One it puts back is hidden on
  // the page again, and nothing else would say so, since it counted already.
  const departed = new WeakSet();
  // Marks this hider set, so a click on anything else carrying the attribute passes through.
  const marks = new WeakSet();
  // mark -> Map(reason -> what its note says, { name, detail }), in the order the reasons came.
  const labels = new WeakMap();
  // element -> the page's own values of BUTTON, while a mark or its Show hidden is a button.
  const prior = new WeakMap();
  // mark -> the element made its Show hidden button.
  const allButtons = new WeakMap();
  const listeners = new Set();
  let watching = false;
  // The mark Space went down on. A button acts when Space comes up, on the same one.
  let pressed = null;

  // The mark normally sits on the first child, but Facebook may put something in front of it.
  const markOf = (element) => [...element.children].find((child) => child.hasAttribute(MARK)) ?? null;
  // Whether a mark's note is on screen, by the same test hideCss draws it by.
  const noted = (marker) => {
    const shown = notesShown();
    return shown === true || (shown === OWN && OWN_MARKS.has(marker.getAttribute(MARK)));
  };

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        log?.error('A hidden-post listener failed', error);
      }
    }
  }

  function makeButton(element, label) {
    if (!prior.has(element)) prior.set(element, BUTTON.map((name) => element.getAttribute(name)));
    element.setAttribute('role', 'button');
    element.setAttribute('tabindex', '0');
    element.setAttribute('aria-label', label);
  }

  function restore(element) {
    const values = prior.get(element);
    if (!values) return;
    prior.delete(element);
    BUTTON.forEach((name, i) => (values[i] === null ? element.removeAttribute(name) : element.setAttribute(name, values[i])));
  }

  function asButton(marker) {
    makeButton(marker, marker.getAttribute(NOTE));
    // Facebook may have swapped the first element since, and the old one goes back as it was.
    const all = allOf(marker);
    const before = allButtons.get(marker);
    if (before && before !== all) restore(before);
    if (all) {
      makeButton(all, t(SHOW_ALL));
      allButtons.set(marker, all);
    } else allButtons.delete(marker);
  }

  function notButton(marker) {
    restore(marker);
    const all = allButtons.get(marker);
    if (!all) return;
    allButtons.delete(marker);
    restore(all);
  }

  // Returns whether a mark came off.
  function clear(element) {
    let cleared = false;
    for (const child of element.children) {
      if (!child.hasAttribute(MARK)) continue;
      notButton(child);
      child.removeAttribute(MARK);
      child.removeAttribute(NOTE);
      labels.delete(child);
      cleared = true;
    }
    return cleared;
  }

  function write(marker, reasons) {
    marker.setAttribute(MARK, [...reasons.keys()].join(' '));
    marker.setAttribute(NOTE, noteText(reasons.values().next().value));
    if (noted(marker)) asButton(marker);
    else notButton(marker);
  }

  // The reasons on a mark, each with what its note says ({ name, detail }). One this hider didn't
  // write still lists them in the attribute.
  function reasonsOf(marker) {
    let reasons = labels.get(marker);
    if (!reasons) {
      reasons = new Map((marker.getAttribute(MARK) ?? '').split(/\s+/).filter(Boolean).map((reason) => [reason, { name: reason }]));
      labels.set(marker, reasons);
    }
    return reasons;
  }

  // Takes one reason off a mark, and the mark off once none is left. Returns whether it came off.
  function unmark(marker, reason) {
    const reasons = reasonsOf(marker);
    if (!reasons.delete(reason)) return false;
    if (reasons.size) {
      write(marker, reasons);
      return false;
    }
    return Boolean(marker.parentElement) && clear(marker.parentElement);
  }

  // Where hide() would put the post's mark, or null when it leaves the post alone: the person
  // chose to see it, or it's open in a dialog (every feature leaves those, though its comments
  // still go by their rules), or there's no element in it to take the mark.
  function markFor(element) {
    if (revealed.has(element)) return null;
    if (inDialog(element) && !isComment(element)) return null;
    const marker = markOf(element) ?? element.firstElementChild;
    return marker && !REPLACED.has(marker.tagName) ? marker : null;
  }

  // A counted post turned out to show this story. One counted before its link said (count()) was
  // that story all along: it's counted now, and the count comes off when it had been already.
  // One counted as a story is this one too when a link still names that (a better link turned
  // up). Another story it shows is Facebook reusing it, and isn't counted by that. Returns
  // whether a count came off.
  function claim(element, story) {
    if (story === null) return false;
    const reason = unsure.get(element);
    if (reason === undefined) {
      const was = countedElements.get(element);
      if (was != null && sameStory(element, was)) countedIds.add(story);
      return false;
    }
    unsure.delete(element);
    countedElements.set(element, story);
    if (!countedIds.has(story)) {
      countedIds.add(story);
      return false;
    }
    const rest = (counts.get(reason) ?? 0) - 1;
    if (rest > 0) counts.set(reason, rest);
    else counts.delete(reason);
    postsHidden--;
    return true;
  }

  // Settles a post Facebook put back, once its link says which story it shows. The post it was
  // keeps everything. Another story counts on its own, and its mark keeps only the reasons
  // features gave it since it left, in the order they came, so one no feature hides is shown and
  // the rest count under the first. Returns whether listeners have news: the mark or a count
  // came off.
  function settle(element) {
    const left = leftWith.get(element);
    if (!left || (left.id !== null && idNow(element) === null)) return false;
    leftWith.delete(element);
    if (sameStory(element, left.id)) return claim(element, left.id ?? storyOf(element));
    countedElements.delete(element);
    const uncounted = claim(element, storyOf(element));
    const marker = markOf(element);
    if (!marker) return uncounted;
    const reasons = reasonsOf(marker);
    const kept = new Map([...left.since].filter((reason) => reasons.has(reason)).map((reason) => [reason, reasons.get(reason)]));
    if (!kept.size) return clear(element);
    if ([...kept.keys()].join(' ') !== [...reasons.keys()].join(' ')) {
      labels.set(marker, kept);
      write(marker, kept);
    }
    return uncounted;
  }

  // A post gone again before its link said which story it showed: what it was hidden for on that
  // visit says nothing about the next, and it goes back to the reasons it first left with. A count
  // from that visit is the story it left as, so another story it comes back as counts on its
  // own. Returns whether a count came off.
  function forget(element, left) {
    const uncounted = claim(element, left.id);
    left.since.clear();
    const marker = markOf(element);
    if (!marker) return uncounted;
    const reasons = reasonsOf(marker);
    const size = reasons.size;
    for (const reason of [...reasons.keys()]) if (!left.had.has(reason)) reasons.delete(reason);
    if (!reasons.size) clear(element);
    else if (reasons.size !== size) write(marker, reasons);
    return uncounted;
  }

  // The story a post's link names, or the one the tracker knows it as while the link is missing:
  // put back before the tracker looked, it's still that story to the tracker until another
  // story's link turns up, and the tracker then reports it reused.
  const idNow = (element) => postIdOf(element).id ?? posts?.idOf?.(element) ?? null;
  // The story a post shows, or null while nothing has said. A comment's links name the post it's
  // on, so a comment has none of its own.
  const storyOf = (element, id = null) => (isComment(element) ? null : id ?? idNow(element));

  // A post settle() left hidden as another story counts as that one, under the first reason a
  // feature gave it since. Returns whether it counted.
  const countAs = (element) => {
    const marker = markOf(element);
    return marker !== null && count(element, reasonsOf(marker).keys().next().value);
  };

  // What the hider does as a post comes back or its link fills in: settles it, counts it as the
  // story it shows, and says whether listeners have news. Back with its mark, the mark is news,
  // since its departure was. Back earlier, a mark coming off or a new count is. Runs from the
  // hider's own listeners and from hide() and show(), since features can hear the tracker first
  // and decide on the post before the hider would.
  function catchUp(element) {
    const back = leftWith.has(element);
    // A count coming off is news even when the mark's return isn't: shown while it was away.
    const hidden = postsHidden;
    const cleared = settle(element);
    const uncounted = postsHidden < hidden;
    const counted = back && countAs(element);
    return (departed.delete(element) ? markOf(element) !== null : cleared) || uncounted || counted;
  }

  // Counts a post the first time it's hidden. Returns whether listeners have news: it counted, or
  // a count came off. A comment's links name the post it's on, so a comment counts by its element
  // alone.
  function count(element, reason) {
    const left = leftWith.get(element);
    // Away, it isn't known which story it shows: it counts once it's back.
    if (left && !element.isConnected) return false;
    const comment = isComment(element);
    const id = storyOf(element);
    // Counted before its link said, the story its link names now settles that count, wherever
    // this hide lands next to the tracker's word on the link (or with no word, for an element the
    // tracker doesn't follow).
    if (countedElements.has(element)) {
      if (unsure.has(element)) return claim(element, id);
      if (!reused(element, id)) return false;
    } else if (stale(element, id)) return false;
    const ids = idsOf(element, id);
    const seen = ids.some((one) => countedIds.has(one));
    countedElements.set(element, id);
    for (const one of ids) countedIds.add(one);
    if (seen) return false;
    // Before its link, it counts as the post on the page, and its link may never fill in.
    // claim() gives the count to the story the link names, if it does.
    if (id === null && !comment) unsure.set(element, reason);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
    if (!comment) postsHidden++;
    return true;
  }

  // Whether a counted post shows another story now, one this hide counts. A better link for the
  // story it counted as is that story still, and the hider learns the link's id is it too.
  // Another story's link is Facebook reusing it. The tracker that never knew it by a story hears
  // the link filling in, so it never says, and the story counts here.
  function reused(element, id) {
    const was = countedElements.get(element);
    if (id === null || was === null || id === was) return false;
    if (sameStory(element, was)) {
      countedIds.add(id);
      return false;
    }
    return !stale(element, id);
  }

  // Whether the tracker knows a post as a story its links no longer name. It reports it reused
  // when it next looks, or gone if it left first, and either takes this hide's mark off. The story
  // it shows counts once a feature hides it there.
  const stale = (element, id) => {
    const known = id === null ? null : posts?.idOf?.(element) ?? null;
    return known !== null && !sameStory(element, known);
  };

  // The ids a story counts under: the one its link names, and the one the tracker knows it by
  // when a better link turned up since. The tracker keeps that one, and the story drawn again
  // elsewhere may show it alone.
  const idsOf = (element, id) => {
    if (id === null) return [];
    const known = posts?.idOf?.(element) ?? null;
    return known !== null && known !== id && sameStory(element, known) ? [id, known] : [id];
  };

  // A recycled element holds a different story, so what was hidden or shown in it before
  // no longer applies. Until the new story's link fills in, the tracker can't tell it was
  // recycled, so the old mark can stay up for that moment.
  function watchRecycling() {
    if (watching || !posts) return;
    watching = true;
    posts.on('post/remove', ({ element, id = null }) => {
      revealed.delete(element);
      // A post that leaves the page takes its mark along, and Overview's Show them hears it.
      const marked = markOf(element) !== null;
      let uncounted = false;
      // Still on the page, it's been reused for another story, or Facebook wrapped it in another
      // post or took it out of the feed for a moment. It keeps the story it counted as: the same
      // post is that story still, and a reused one counts the story it shows at its next hide
      // (reused()). The tracker can't tell a post with no link was reused, so one counted before
      // its link is the same post, and the first story its link names settles that count
      // (claim()). Taken off, it may come back as itself (settle()). Its link can fill in as it
      // goes, too late for the tracker to have heard. Known, that story counted, wherever
      // Facebook draws it next.
      if (element.isConnected) {
        leftWith.delete(element);
        clear(element);
      } else {
        // Gone again while back before its link: a link that filled in as it went settles what it
        // showed. Still unknown, that visit is forgotten. Hidden as it went, before the tracker
        // heard, it's the same departure, and the tracker knows the story it showed.
        const left = leftWith.get(element);
        if (left?.unheard) {
          left.unheard = false;
          left.id = storyOf(element, id);
          uncounted = claim(element, left.id);
        } else {
          if (left) {
            uncounted = settle(element);
            countAs(element);
          }
          const still = leftWith.get(element);
          if (still) uncounted = forget(element, still) || uncounted;
          else if (countedElements.has(element)) {
            const story = storyOf(element, id);
            const marker = markOf(element);
            leftWith.set(element, { id: story, had: new Set(marker ? reasonsOf(marker).keys() : []), since: new Set() });
            uncounted = claim(element, story) || uncounted;
          }
          // Hidden and never counted, it was reused and hidden before the tracker heard (stale()).
          // Its mark comes off as a reuse report would take it, and the story it shows counts once
          // a feature hides it again.
          else clear(element);
        }
        if (marked) departed.add(element);
      }
      if (marked || uncounted) notify();
    });
    // Back already showing another story, it loses the reasons no feature gave it again. Gone
    // that way, its mark's departure was the news. Still hidden, it counts as that story. Counted
    // before its link and drawn on its own again with the link in, it's that story.
    posts.on('post/add', ({ element, id = null }) => {
      const news = catchUp(element);
      if (claim(element, storyOf(element, id)) || news) notify();
    });
    // A post back before its link is settled once the link fills in. Still hidden as another
    // story, it counts as that one, under a reason a feature gave it since. A post counted before
    // its link is that story, wherever Facebook draws it again, unless the link is a comment's.
    posts.on('post/update', ({ element, id = null }) => {
      const news = catchUp(element);
      if (claim(element, storyOf(element, id)) || news) notify();
    });
  }

  const isNote = (target) => Boolean(target?.hasAttribute?.(MARK) && marks.has(target) && noted(target) && target.parentElement);
  // The mark a Show hidden press belongs to, or null.
  const showAllOf = (target) => {
    const marker = target?.parentElement;
    return marker && isNote(marker) && allOf(marker) === target ? marker : null;
  };

  // Shows the post for the rest of the visit. Focus on the note (or its Show hidden) goes to the
  // first control the post brings back, or stays on the mark when there's none, so it never
  // drops to the page.
  function reveal(marker, focused = doc.activeElement === marker) {
    const post = marker.parentElement;
    revealed.add(post);
    clear(post);
    if (!focused) return;
    // A control can be drawn and still refuse focus (visibility:hidden), so the next one is tried.
    for (const control of post.querySelectorAll(FOCUSABLE)) {
      if (!drawn(control)) continue;
      control.focus({ preventScroll: true });
      if (doc.activeElement === control) return;
    }
    // With no mark the wrapper is display:contents again, which browsers won't keep focus on,
    // so it holds a box until focus moves on. The page's own tabindex comes back then.
    const own = marker.getAttribute('tabindex');
    const release = () => {
      marker.removeAttribute(HELD);
      if (own === null) marker.removeAttribute('tabindex');
      else marker.setAttribute('tabindex', own);
    };
    marker.setAttribute(HELD, '');
    marker.setAttribute('tabindex', '-1');
    marker.focus({ preventScroll: true });
    if (doc.activeElement === marker) marker.addEventListener('blur', release, { once: true });
    else release();
  }

  // The marks this hider set that still hide a post on the page.
  const shownMarks = () => [...doc.querySelectorAll(`[${MARK}]`)].filter((marker) => marks.has(marker) && marker.parentElement);

  // Shows every post this hider has hidden on the page, for the rest of the visit, or those of
  // them only() picks. Posts that load later are still hidden. focusOn(mark) says which post focus
  // goes into. Returns how many posts and how many comments came back.
  function revealMarks(focusOn = () => false, only = () => true) {
    const shown = shownMarks().filter(only);
    const comments = shown.filter((marker) => isComment(marker.parentElement)).length;
    for (const marker of shown) reveal(marker, focusOn(marker));
    if (shown.length) notify();
    return { posts: shown.length - comments, comments };
  }

  // Focus on the Show hidden pressed goes into its own post. The posts with a note come back, so
  // an ad hidden completely beside a filter's note stays hidden.
  function revealAll(button) {
    const owner = button.parentElement;
    const focused = doc.activeElement === button;
    revealMarks((marker) => marker === owner && focused, noted);
  }

  function press(target) {
    if (isNote(target)) {
      reveal(target);
      notify();
    } else revealAll(target);
  }

  const isButton = (target) => isNote(target) || showAllOf(target) !== null;

  function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onClick(event) {
    if (!isButton(event.target)) return;
    stop(event);
    press(event.target);
  }

  // Enter acts as it goes down and Space as it comes up, like the browser's own buttons.
  function onKeyDown(event) {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.altKey || event.ctrlKey || event.metaKey || !isButton(event.target)) return;
    stop(event);
    if (event.key === 'Enter') press(event.target);
    else pressed = event.target;
  }

  function onKeyUp(event) {
    if (event.key !== ' ' || pressed === null) return;
    const target = pressed;
    pressed = null;
    if (event.target !== target || !isButton(target)) return;
    stop(event);
    press(target);
  }
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('keyup', onKeyUp, true);

  return {
    // Hides a post found by the post tracker. reason is what Diagnostics counts
    // ("Sponsored", "Filter"); detail narrows it in the note ("Filter: cats"). signal says
    // what matched, for the decision list only, when detail doesn't already say it. name is
    // what the note calls a reason whose one word wouldn't read on its own ("People"): the
    // words, or a function that gives them in the language chosen now. said is what the note
    // shows for detail when that's the script's own words, again a function for the language.
    // Returns false when the post can't be marked, the person chose to see it or opened it in a
    // dialog.
    hide(element, reason, detail, signal, name = reason, said = detail) {
      const marker = markFor(element);
      if (!marker) return false;
      watchRecycling();
      // Off the page, its link can still name the story it showed, so it's settled once it's back.
      const away = !element.isConnected;
      if (!away && catchUp(element)) notify();
      const marked = marker.hasAttribute(MARK);
      // Hidden away with nothing kept for it (shown, or never hidden, or gone before the tracker
      // heard), it counts as the story it shows once it's back, like one that left hidden. The
      // tracker never says when a comment is back, and a comment's links name no story of its
      // own, so a comment counts at once.
      if (away && posts && !isComment(element) && !leftWith.has(element)) {
        const left = { id: storyOf(element), had: new Set(marked ? reasonsOf(marker).keys() : []), since: new Set(), unheard: posts.has?.(element) === true };
        leftWith.set(element, left);
        // Put back before the tracker looked, it never left as far as the tracker knows, and
        // no post/remove will say this departure is over.
        if (left.unheard) {
          queueMicrotask(() => {
            if (!left.unheard || leftWith.get(element) !== left || !element.isConnected) return;
            left.unheard = false;
            if (catchUp(element)) notify();
          });
        }
      }
      // A post back on the page keeps this reason whichever story it turns out to show.
      leftWith.get(element)?.since.add(reason);
      const reasons = marked ? reasonsOf(marker) : new Map();
      const fresh = !reasons.has(reason);
      reasons.set(reason, { name, detail: said });
      labels.set(marker, reasons);
      write(marker, reasons);
      marks.add(marker);
      // Hidden off the page, it's hidden there again once it's back.
      if (away) departed.add(element);
      // A post Facebook drew again counts once, but its new mark still changes what's hidden now.
      if (count(element, reason) || !marked) notify();
      if (fresh && onHide) {
        try {
          onHide({ element, reason, detail, signal });
        } catch (error) {
          log?.error('Noting a hidden post failed', error);
        }
      }
      return true;
    },
    // Shows the post again. With a reason, takes only that one off, for a post that no longer
    // fits it: one still hidden for another reason stays hidden, under that one.
    show(element, reason) {
      if (element.isConnected && catchUp(element)) notify();
      const marker = markOf(element);
      if (!marker) return;
      if (reason === undefined ? clear(element) : unmark(marker, reason)) notify();
    },
    // Takes one reason off every post, for a feature that was just switched off.
    showAll(reason) {
      let cleared = false;
      for (const marker of doc.querySelectorAll(`[${MARK}]`)) cleared = unmark(marker, reason) || cleared;
      if (cleared) notify();
    },
    // Makes each note a button again, or not, after pausing or the note setting changed, and puts
    // its words in the language chosen now.
    refresh() {
      for (const marker of doc.querySelectorAll(`[${MARK}]`)) {
        if (!marks.has(marker)) continue;
        const first = reasonsOf(marker).values().next().value;
        const text = first ? noteText(first) : null;
        if (text !== null && marker.getAttribute(NOTE) !== text) marker.setAttribute(NOTE, text);
        if (noted(marker)) asButton(marker);
        else notButton(marker);
      }
    },
    // Whether hide() would take the post, for a feature that must decide before it asks.
    canHide: (element) => markFor(element) !== null,
    isHidden: (element) => markOf(element) !== null,
    // Whether the person chose to see the post from its note, so hide() leaves it alone.
    isRevealed: (element) => revealed.has(element),
    // Posts hidden since the page loaded, per reason.
    counts: () => Object.fromEntries(counts),
    // Posts hidden since the page loaded, comments left out.
    hiddenPosts: () => postsHidden,
    // Posts and comments hidden on the page right now, and a way to show them all, as Show
    // hidden at the end of a note does, notes on or off. Listeners hear both change, and hear
    // any mark go on or come off.
    hiddenNow: () => shownMarks().length,
    revealEvery: () => revealMarks(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
