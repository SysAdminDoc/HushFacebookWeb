// Keep your place in comments. Pressing View replies or View more comments under a comment could
// leave the comment list scrolled back up to the top of the post, so the comment you were
// reading was lost (reported 2027-01-01, in a post opened over the feed). You didn't scroll, so
// for a few seconds after a click on a button among the comments, a jump back up of more than
// half a screen, with no wheel, touch, key or press of yours in between, is undone: the comment
// at the top of the list goes back to where it was on the screen, or, while Facebook is still
// drawing the list again, the list goes back to where it was as soon as it's long enough.
// Scrolling yourself ends the watch at once, and three undos end it too, so the page is never
// fought over.
//
// Same reach as Show every reply: a post opened over the page, and a post's or photo's own page.
// A click counts only on a button whose list holds comments ([role=article]), never on one that
// opens a menu or sits in one, so picking another comment order still starts the list over.
// Clicks from the script itself (Show every reply's) count too, since they open replies the same
// way. Only the click listener stays on; the rest is there only while a watch runs.

import { followActive } from '../../core/env.js';
import { dialogOpen } from './post-dialog.js';

const WATCH_MS = 4000;
const RETRY_MS = 100;
const MAX_UNDOS = 3;
const JUMP_SHARE = 0.5;
const MIN_JUMP = 200;
const COMMENT = '[role="article"]';
const MENUS = '[role="menu"], [role="menubar"], [role="listbox"], [aria-haspopup]:not([aria-haspopup="false"])';
const INPUTS = ['wheel', 'touchmove', 'keydown', 'pointerdown'];

// The box that scrolls the list an element sits in, or null when the page itself scrolls it.
export function scrollerOf(element, win) {
  const doc = element.ownerDocument;
  for (let node = element.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
    if (/(auto|scroll|overlay)/.test(win.getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

// Reading and setting one scroller's place, a box or the page.
function viewOf(box, win, doc) {
  if (box) {
    return {
      box,
      target: box,
      top: () => box.scrollTop,
      set: (top) => { box.scrollTop = top; },
      height: () => box.clientHeight,
      room: () => box.scrollHeight - box.clientHeight,
      edge: () => box.getBoundingClientRect().top,
      live: () => box.isConnected,
    };
  }
  const root = doc.scrollingElement ?? doc.documentElement;
  return {
    box: null,
    target: win,
    top: () => win.scrollY,
    set: (top) => win.scrollTo(win.scrollX, top),
    height: () => win.innerHeight,
    room: () => root.scrollHeight - win.innerHeight,
    edge: () => 0,
    live: () => true,
  };
}

// The comment at the top of the list, the one being read, and how far below the list's top it sits.
function topComment(view, doc) {
  const edge = view.edge();
  for (const comment of (view.box ?? doc).querySelectorAll(COMMENT)) {
    const rect = comment.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > edge) return { comment, offset: rect.top - edge };
  }
  return null;
}

export function createPlaceKeeper({ doc, win, inPage, onUndo, watchMs = WATCH_MS }) {
  let watch = null;

  function end() {
    if (!watch) return;
    const { view, onScroll, timer } = watch;
    view.target.removeEventListener('scroll', onScroll);
    for (const type of INPUTS) doc.removeEventListener(type, end, true);
    win.clearTimeout(timer);
    win.clearTimeout(watch.retry);
    watch = null;
  }

  // Back to the comment that was at the top, or to the old place once the list is long enough.
  function undo() {
    const current = watch;
    if (!current) return;
    current.retry = null;
    if (!current.view.live() || doc.location?.href !== current.href) {
      end();
      return;
    }
    const { view, anchor } = current;
    let top = null;
    if (anchor?.comment.isConnected) {
      const rect = anchor.comment.getBoundingClientRect();
      if (rect.height > 0) top = view.top() + (rect.top - view.edge()) - anchor.offset;
    }
    if (top === null && view.room() >= current.start) top = current.start;
    if (top === null) {
      current.retry = win.setTimeout(undo, RETRY_MS);
      return;
    }
    current.undos++;
    view.set(top);
    onUndo?.();
    if (current.undos >= MAX_UNDOS) end();
  }

  function arm(event) {
    const button = event.target?.closest?.('[role="button"]');
    if (!button || button.closest(MENUS)) return;
    const inDialog = Boolean(button.closest('[role="dialog"]'));
    if (!inDialog && (!inPage() || dialogOpen(doc))) return;
    const view = viewOf(scrollerOf(button, win), win, doc);
    if (!(view.box ?? doc).querySelector(COMMENT)) return;
    end();
    const start = view.top();
    const onScroll = () => {
      if (!watch || watch.retry) return;
      if (start - view.top() > Math.max(MIN_JUMP, view.height() * JUMP_SHARE)) undo();
    };
    watch = { view, start, anchor: topComment(view, doc), href: doc.location?.href, undos: 0, retry: null, onScroll, timer: win.setTimeout(end, watchMs) };
    view.target.addEventListener('scroll', onScroll, { passive: true });
    for (const type of INPUTS) doc.addEventListener(type, end, { capture: true, passive: true });
  }

  return {
    start: () => doc.addEventListener('click', arm, true),
    stop: () => {
      doc.removeEventListener('click', arm, true);
      end();
    },
    watching: () => Boolean(watch),
  };
}

export default {
  id: 'keepCommentPlace',
  section: 'comments',
  title: 'Keep your place in comments',
  description: 'Opening replies or more comments keeps the list on the comment you were reading, instead of jumping back to the top. Your own scrolling is never undone.',
  default: true,
  webOnly: true,

  setup({ doc, win, router, settings, diagnostics, enabled }) {
    if (!doc || !win) return;
    let undone = 0;
    const keeper = createPlaceKeeper({
      doc, win,
      inPage: () => {
        const route = router?.current();
        return Boolean(route && (route.permalink || route.type === 'photo'));
      },
      onUndo: () => {
        undone++;
        diagnostics?.changed();
      },
    });
    diagnostics?.add('Comment list jumps undone', () => String(undone));
    followActive({ doc, active: enabled, start: keeper.start, stop: keeper.stop, settings });
  },
};
