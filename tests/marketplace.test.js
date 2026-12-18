// View profile on Marketplace sellers against a listing's seller box as drawn live on 2026-10-11
// (shape from captures/2026-10-11-run4 seller, name and ids made up): a Seller details link, the
// seller's picture labelled with their name, and their name, all to /marketplace/profile/<id>/.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import { setLanguage } from '../src/core/i18n.js';
import sellerProfileLink, {
  HOST_MARK, LABEL, MARK, MAX_ADDS, SELLER_PROFILE_CSS, addProfileLink, createSellerLinks, isListing, nameLinks, sellerId, shownLink,
} from '../src/features/marketplace/seller-profile.js';

const FB = 'https://www.facebook.com';
const LISTING = `${FB}/marketplace/item/1234567890123/`;
const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

const sellerBox = (id = '100000000000001', name = 'Pat Example') => `
<div role="dialog" aria-label="Marketplace listing">
  <h2><span>Seller information</span></h2>
  <div><div><a href="/marketplace/profile/${id}/?product_id=1234567890123" role="link"><span>Seller details</span></a></div></div>
  <div class="seller">
    <div><a aria-label="${name}" href="/marketplace/profile/${id}/?product_id=1234567890123&amp;__tn__=%3C" role="link"><svg aria-hidden="true"><image href="x.jpg"></image></svg></a></div>
    <span><span><div><span><div><a href="/marketplace/profile/${id}/?product_id=1234567890123" role="link"><span>${name}</span></a></div></span></div></span></span>
  </div>
</div>`;

function page(html = sellerBox(), href = LISTING) {
  const win = testWindow(href);
  windows.push(win);
  win.document.body.innerHTML = html;
  return win;
}

// The View profile links shown, each in the shadow root on its name's box.
const added = (doc) => [...doc.querySelectorAll(`[${HOST_MARK}]`)].map(shownLink).filter(Boolean);
const boxOf = (view) => view.getRootNode().host;

test('a Marketplace profile link gives the seller id, and nothing else does', () => {
  assert.equal(sellerId('/marketplace/profile/100000000000001/?product_id=5', LISTING), '100000000000001');
  assert.equal(sellerId(`${FB}/marketplace/profile/42`, LISTING), '42');
  assert.equal(sellerId('https://web.facebook.com/marketplace/profile/42/', LISTING), '42');
  assert.equal(sellerId('https://evil.example/marketplace/profile/42/', LISTING), null);
  assert.equal(sellerId('/marketplace/profile/pat.example/', LISTING), null);
  assert.equal(sellerId('/marketplace/item/42/', LISTING), null);
  assert.equal(sellerId('http://[bad', LISTING), null);
  assert.ok(isListing(LISTING));
  assert.ok(!isListing(`${FB}/marketplace/`));
  assert.ok(!isListing(`${FB}/marketplace/profile/42/`));
});

test('the link reads in the chosen language', () => {
  setLanguage('ru');
  try {
    const doc = page().document;
    createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => fn() }).sync();
    assert.equal(added(doc)[0].textContent, 'Посмотреть профиль');
  } finally {
    setLanguage('en');
  }
});

test("the link goes after the seller's name, not after the picture or Seller details", () => {
  const win = page();
  const doc = win.document;
  const found = nameLinks(doc, LISTING);
  assert.equal(found.length, 1);
  assert.equal(found[0].id, '100000000000001');
  assert.equal(found[0].link.textContent, 'Pat Example');

  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => fn() });
  links.sync();
  const [view] = added(doc);
  assert.equal(added(doc).length, 1);
  assert.equal(view.textContent, LABEL);
  assert.equal(view.getAttribute('href'), '/profile.php?id=100000000000001');
  assert.equal(boxOf(view) === found[0].link.parentElement, true, "on the name's own box");
  assert.equal(view.previousElementSibling.localName, 'slot', 'after the slot that shows the name');
  assert.equal(view.getAttribute('data-hushfacebook-web'), 'seller-profile', "marked as the script's own, so Hide parts won't take it for Facebook's");
  assert.equal(links.added(), 1);
  // Facebook's own links are left as they were.
  assert.equal(doc.querySelectorAll('a[href*="/marketplace/profile/"]').length, 3);
});

test("Facebook's nodes stay just as the server drew them, so React finds what it expects", () => {
  const win = page();
  const doc = win.document;
  const before = doc.body.innerHTML.replace(/ data-hfw-seller-host=""/g, '');
  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => fn() });
  links.sync();
  assert.equal(added(doc).length, 1);
  // Only an attribute, which React's check doesn't compare. Not a node or a word more.
  assert.equal(doc.body.innerHTML.replace(/ data-hfw-seller-host=""/g, ''), before);
  const [found] = nameLinks(doc, LISTING);
  assert.equal(found.link.nextSibling, null);
  assert.equal(found.link.parentElement.childNodes.length, 1);
});

test("a box that can't take a shadow root, or holds someone else's, gets no link and keeps its own", () => {
  const win = page();
  const doc = win.document;
  const [found] = nameLinks(doc, LISTING);
  const box = found.link.parentElement;
  box.attachShadow({ mode: 'open' }).append(doc.createElement('slot'));
  assert.equal(addProfileLink(doc, found), false);
  assert.equal(box.shadowRoot.childNodes.length, 1, "someone else's root is left alone");
  assert.equal(box.hasAttribute(HOST_MARK), false);

  const other = page();
  const [refused] = nameLinks(other.document, LISTING);
  refused.link.parentElement.attachShadow = () => {
    throw new other.DOMException('Not supported', 'NotSupportedError');
  };
  const links = createSellerLinks({ doc: other.document, enabled: () => true, setTimer: (fn) => fn() });
  links.sync();
  assert.equal(added(other.document).length, 0);
  assert.equal(links.added(), 0);
});

test('running again adds nothing, and a reused name points the link at the new seller', () => {
  const win = page();
  const doc = win.document;
  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => fn() });
  links.sync();
  links.sync();
  assert.equal(added(doc).length, 1);
  // Facebook moved to the next listing and reused the elements.
  for (const link of doc.querySelectorAll('a[href*="/marketplace/profile/"]')) {
    link.setAttribute('href', link.getAttribute('href').replace('100000000000001', '100000000000002'));
  }
  links.sync();
  assert.equal(added(doc).length, 1);
  assert.equal(added(doc)[0].getAttribute('href'), '/profile.php?id=100000000000002');
  assert.equal(links.added(), 1);
});

test('nothing is guessed when no picture link carries the name', () => {
  const win = page(sellerBox().replace(/ aria-label="Pat Example"/, ''));
  const links = createSellerLinks({ doc: win.document, enabled: () => true, setTimer: (fn) => fn() });
  links.sync();
  assert.equal(added(win.document).length, 0);
});

test('only listings get the link, and it goes when you leave or switch it off', () => {
  const win = page(sellerBox(), `${FB}/marketplace/`);
  const doc = win.document;
  let on = true;
  const links = createSellerLinks({ doc, enabled: () => on, setTimer: (fn) => fn() });
  links.sync();
  assert.equal(added(doc).length, 0, 'the Marketplace front page is left alone');
  win.happyDOM.setURL(LISTING);
  links.sync();
  assert.equal(added(doc).length, 1);
  const box = boxOf(added(doc)[0]);
  on = false;
  links.sync();
  assert.equal(added(doc).length, 0);
  assert.equal(box.hasAttribute(HOST_MARK), false);
  assert.equal(box.shadowRoot.querySelectorAll('slot').length, 1, 'the slot stays and shows the box as before');
  on = true;
  links.sync();
  assert.equal(added(doc).length, 1);
  assert.equal(boxOf(added(doc)[0]) === box, true, 'the same root takes the link back');
  win.happyDOM.setURL(`${FB}/marketplace/`);
  links.sync();
  assert.equal(added(doc).length, 0);
});

test('the link comes back after Facebook draws the seller box again', async () => {
  const win = page();
  const doc = win.document;
  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => win.setTimeout(fn, 0) });
  links.start();
  assert.equal(added(doc).length, 1);
  doc.querySelector('.seller').outerHTML = sellerBox().match(/<div class="seller">[\s\S]*?<\/span><\/span>\s*<\/div>/)[0];
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(added(doc).length, 1);
  assert.equal(links.added(), 2);
});

test('a picture link that also carries the name as text gets no link of its own', () => {
  const win = page(sellerBox().replace('<svg aria-hidden="true">', '<span class="hidden">Pat Example</span><svg aria-hidden="true">'));
  const doc = win.document;
  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => fn() });
  links.sync();
  assert.equal(added(doc).length, 1);
  assert.equal(boxOf(added(doc)[0]).querySelector('a').getAttribute('aria-label'), null, 'after the name, not the picture');
});

test('two picture links that both carry the name as text never stand in for the name', () => {
  const picture = (id) => `<div><a aria-label="Pat Example" href="/marketplace/profile/${id}/?__tn__=%3C" role="link"><span class="hidden">Pat Example</span><svg aria-hidden="true"></svg></a></div>`;
  const id = '100000000000001';
  const win = page(`<div role="dialog">${picture(id)}${picture(id)}</div>`);
  const doc = win.document;
  assert.deepEqual(nameLinks(doc, LISTING), []);
  // With the real name link there too, that's the one.
  doc.querySelector('[role="dialog"]').insertAdjacentHTML('beforeend', `<a href="/marketplace/profile/${id}/" role="link"><span>Pat Example</span></a>`);
  const [found] = nameLinks(doc, LISTING);
  assert.equal(found.link.getAttribute('aria-label'), null);
});

test('a page that keeps taking the link away gets it back only so many times', () => {
  const win = page();
  const doc = win.document;
  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => fn() });
  for (let i = 0; i < MAX_ADDS + 10; i++) {
    links.sync();
    for (const link of added(doc)) link.remove();
  }
  assert.equal(links.added(), MAX_ADDS);
  // A new listing starts its own count.
  win.happyDOM.setURL(`${FB}/marketplace/item/2234567890123/`);
  links.sync();
  assert.equal(added(doc).length, 1);
});

test('off a listing, page changes schedule no work', async () => {
  const win = page('<div id="feed"></div>', `${FB}/marketplace/`);
  const doc = win.document;
  let scheduled = 0;
  const links = createSellerLinks({ doc, enabled: () => true, setTimer: (fn) => { scheduled++; return win.setTimeout(fn, 0); } });
  links.start();
  for (let i = 0; i < 5; i++) doc.getElementById('feed').append(doc.createElement('div'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(scheduled, 0);
  win.happyDOM.setURL(LISTING);
  doc.body.insertAdjacentHTML('beforeend', sellerBox());
  await new Promise((resolve) => setTimeout(resolve, 20));
  // One for the seller box. The script's own link is in a shadow root, which the observer never sees.
  assert.equal(scheduled, 1);
  assert.equal(added(doc).length, 1);
});

test('the feature registers a diagnostics row and styles only its own link', () => {
  const win = page();
  const rows = [];
  sellerProfileLink.setup({ doc: win.document, enabled: () => true, diagnostics: { add: (label, read) => rows.push([label, read]) } });
  assert.equal(rows[0][0], 'Seller profile links added');
  assert.equal(rows[0][1](), '1');
  assert.equal(sellerProfileLink.default, true);
  assert.equal(sellerProfileLink.section, 'marketplace');
  // Page CSS can't reach the link, so its styles go in its shadow root, not the page.
  assert.equal(sellerProfileLink.css, undefined);
  const style = added(win.document)[0].getRootNode().querySelector('style');
  assert.equal(style.textContent, SELLER_PROFILE_CSS);
  assert.ok(SELLER_PROFILE_CSS.includes(`a[${MARK}]`));
  assert.ok(!/(^|\n)\s*a\s*\{/.test(SELLER_PROFILE_CSS));
});

test("a link is added once, on the name's box", () => {
  const win = page();
  const doc = win.document;
  const [found] = nameLinks(doc, LISTING);
  assert.equal(addProfileLink(doc, found), true);
  assert.equal(addProfileLink(doc, found), false);
  assert.equal(shownLink(found.link.parentElement).getAttribute(MARK), '100000000000001');
  assert.equal(found.link.parentElement.shadowRoot.querySelectorAll(`a[${MARK}]`).length, 1);

  // A link an earlier version added without the script's mark gets it when it's found again.
  const shown = shownLink(found.link.parentElement);
  shown.removeAttribute('data-hushfacebook-web');
  assert.equal(addProfileLink(doc, found), false);
  assert.equal(shown.getAttribute('data-hushfacebook-web'), 'seller-profile');
});

test('mounted View profile link refreshes its text after a language change', async (t) => {
  const { setLanguage } = await import('../src/core/i18n.js');
  t.after(() => setLanguage('en'));
  const win = page();
  const doc = win.document;
  const [found] = nameLinks(doc, LISTING);
  addProfileLink(doc, found);
  const shown = shownLink(found.link.parentElement);
  assert.equal(shown.textContent, 'View profile');
  setLanguage('ru');
  addProfileLink(doc, found);
  assert.notEqual(shown.textContent, 'View profile');
});
