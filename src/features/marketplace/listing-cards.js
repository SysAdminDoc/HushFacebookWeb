// Hides Marketplace listings and ads on the page, for the ones Facebook drew on the server. Those
// stay in the page's own data, since React hydrates them from it and throws #418 when one is
// missing (live 2026-11-03 on search, and on categories for ads), so their cards are marked here
// and hidden by CSS instead.

import { whenRootReady } from '../../core/env.js';

export const LISTING_MARK = 'data-hfw-filtered-listing';
export const LISTING_CSS = `html[data-hfw-route="marketplace"] [${LISTING_MARK}] { display: none !important; }`;
export const AD_MARK = 'data-hfw-sponsored-listing';
export const AD_CSS = `html[data-hfw-route="marketplace"] [${AD_MARK}] { display: none !important; }`;

const LISTING_LINK = 'a[href*="/marketplace/item/"]';
const LINKS = `[role="main"] ${LISTING_LINK}`;
// Live 2026-11-03, a drawn ad's card links to its advertiser through l.facebook.com and to
// /ads/about/, has no listing link, and has no Sponsored text.
const AD_LINKS = '[role="main"] a[href*="/ads/about/"]';
const ITEM = /\/marketplace\/item\/(\d+)/;

export const itemId = (link) => link.getAttribute('href')?.match(ITEM)?.[1] ?? null;

const SEVERAL = Symbol('several listings');

// The card each listing link sits in, for links, all of a page's: the largest box around the link
// that holds no other listing. Null when there's nothing else to tell it from before the main
// column. A link with no id counts as another listing to every card.
//
// One walk up from each link leaves every box with the listing under it, or SEVERAL. Every box
// above one that's been seen has been seen too, holding the same listing or SEVERAL, so a walk
// stops at a box that already says its listing or SEVERAL, and turns every other box it passes
// SEVERAL. Each box changes at most twice, so all the walks take about two steps a box. Asking
// each box around each hidden card for its listings, as this did before, went through the whole
// grid once for every hidden card. These walks go past a main column to the top of the page, since
// a box above a main column drawn inside another holds that column's listings too.
export function listingCards(links) {
  const under = new Map();
  for (const link of links) {
    const id = itemId(link);
    for (let box = link.parentElement; box; box = box.parentElement) {
      const seen = under.get(box);
      if (seen === SEVERAL || seen === id) break;
      under.set(box, seen === undefined ? id : SEVERAL);
    }
  }
  return (link) => {
    let card = link;
    for (let box = link.parentElement; box && box.getAttribute('role') !== 'main'; box = box.parentElement) {
      if (under.get(box) === SEVERAL) return card;
      card = box;
    }
    return null;
  };
}

// The card an ad's /ads/about/ link sits in: the largest box around it that holds no listing, no
// seller and no page title. On the results that's a cell of the grid. On a listing's own page
// (live 2026-11-03, four listings) it's the ad box under the listing's details, whose column
// holds the h1 and the seller's profile links. The seller stops it too, should a layout put the
// details in a box of their own under the h1. Null when nothing bounds it before the main column.
export function adCard(link) {
  let card = link;
  for (let parent = card.parentElement; parent && parent.getAttribute('role') !== 'main'; parent = parent.parentElement) {
    if (parent.querySelector(`${LISTING_LINK}, a[href*="/marketplace/profile/"], h1`)) return card;
    card = parent;
  }
  return null;
}

// Marketplace's home, search and categories. A listing's own page shows its seller's other
// listings, and the one you opened isn't a card there.
export const listingPage = (route) => route?.type === 'marketplace' && !/^\/marketplace\/item\//.test(route.path ?? '');
const marketplacePage = (route) => route?.type === 'marketplace';

// Sets mark on every card that cardsOf() gives as [card, id, reason], once per frame of changes,
// and takes it off the ones it no longer gives, on the pages page(route) says yes to. active()
// says there may be something to hide. onHidden(id, reason, card) runs each time a card gets
// its mark, or keeps it for another id.
function watchCards({ doc, route, page, active, mark, cardsOf, onHidden }) {
  let frameId = null;
  let observer = null;
  let waitingRoot = false;
  let stopped = false;
  // The id each marked card was hidden for: a reused card can show another listing that's
  // hidden for the same reason.
  const ids = new WeakMap();
  const view = doc.defaultView;
  const requestFrame = view?.requestAnimationFrame ? (fn) => view.requestAnimationFrame(fn) : (fn) => setTimeout(fn, 16);
  const cancelFrame = view?.cancelAnimationFrame ? (id) => view.cancelAnimationFrame(id) : (id) => clearTimeout(id);
  const Observer = view?.MutationObserver ?? globalThis.MutationObserver;

  const cancelPending = () => {
    if (frameId !== null) {
      cancelFrame(frameId);
      frameId = null;
    }
  };

  const attachObserver = () => {
    if (stopped || observer || !doc.documentElement) return;
    observer = new Observer(() => {
      if (frameId !== null || !page(route()) || !active()) return;
      frameId = requestFrame(check);
    });
    // A card Facebook reuses for another listing keeps its element and gets a new link.
    observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  };

  const syncObserver = (want) => {
    if (!want || stopped) {
      observer?.disconnect();
      observer = null;
      cancelPending();
      return;
    }
    if (observer) return;
    if (doc.documentElement) {
      attachObserver();
    } else if (!waitingRoot) {
      waitingRoot = true;
      whenRootReady(() => {
        waitingRoot = false;
        if (!stopped && !observer && page(route()) && active()) {
          attachObserver();
          check();
        }
      }, doc);
    }
  };

  const check = () => {
    cancelPending();
    const onPage = page(route());
    const live = onPage && active();
    syncObserver(live);
    if (!onPage) return;
    const wanted = new Set();
    if (live) {
      for (const [card, id, reason] of cardsOf()) {
        if (!card || wanted.has(card)) continue;
        wanted.add(card);
        if (card.getAttribute(mark) === reason && ids.get(card) === id) continue;
        card.setAttribute(mark, reason);
        ids.set(card, id);
        onHidden?.(id, reason, card);
      }
    }
    for (const marked of doc.querySelectorAll(`[${mark}]`)) {
      if (!wanted.has(marked)) marked.removeAttribute(mark);
    }
  };

  if (page(route()) && active()) {
    if (doc.documentElement) {
      attachObserver();
      check();
    } else {
      syncObserver(true);
    }
  }

  return {
    check,
    stop: () => {
      stopped = true;
      observer?.disconnect();
      observer = null;
      cancelPending();
    },
  };
}

// Marks the card of every listing that reasonOf(id) names a reason for. onHidden(id, reason).
export function watchListingCards({ doc, route, active, reasonOf, onHidden }) {
  return watchCards({
    doc,
    route,
    page: listingPage,
    active,
    onHidden,
    mark: LISTING_MARK,
    cardsOf: () => {
      const links = [...doc.querySelectorAll(LINKS)];
      const hidden = links.flatMap((link) => {
        const id = itemId(link);
        const reason = id && reasonOf(id);
        return reason ? [[link, id, reason]] : [];
      });
      if (!hidden.length) return [];
      const cardOf = listingCards(links);
      return hidden.map(([link, id, reason]) => [cardOf(link), id, reason]);
    },
  });
}

// Marks the card of every ad on Marketplace, a listing's own page included. onHidden(key), where
// key is the ad's /ads/about/ link. It carries a token from the ad's data that differs for each
// ad (live 2026-11-03), so the same ad drawn again gives the same key.
export function watchAdCards({ doc, route, active, onHidden }) {
  return watchCards({
    doc,
    route,
    page: marketplacePage,
    active,
    onHidden,
    mark: AD_MARK,
    cardsOf: () => [...doc.querySelectorAll(AD_LINKS)].map((link) => [adCard(link), link.getAttribute('href'), 'sponsored']),
  });
}
