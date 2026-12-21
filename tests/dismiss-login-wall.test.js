// Dismiss signed-out login wall: hides full-page sign-in modals and bottom banners when signed
// out on public Facebook pages, unlocks scrolling/aria-hidden on main content, and leaves
// signed-in sessions, normal dialogs, and /login alone.

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import dismissLoginWall, {
  ACTIVE_MARK, WALL_MARK, clearLoginWallMarks, isLoginWallDialog, isSignedOutPublicRoute, markLoginWalls,
} from '../src/features/meta/dismiss-login-wall.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

test('isSignedOutPublicRoute runs only when signed out and off login/home auth routes', () => {
  const signedOut = { cookie: 'datr=abc; sb=xyz' };
  const signedIn = { cookie: 'datr=abc; c_user=100001234567890; xs=tok' };

  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/NASA/posts/123'), true);
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/loginova'), true, 'public Page starting with login');
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/marketplace/item/456/'), true);
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/'), false, 'signed-out Home is the login page');
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/login/'), false);
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/login.php?next=%2FNASA'), false);
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/signup/'), false);
  assert.equal(isSignedOutPublicRoute(signedOut, 'https://www.facebook.com/checkpoint/123'), false);
  assert.equal(isSignedOutPublicRoute(signedIn, 'https://www.facebook.com/NASA/posts/123'), false, 'never runs signed in');
});

test('marks signed-out login dialog, form-based and form-less fixed banners, and restores aria-hidden and inert', () => {
  const win = testWindow('https://www.facebook.com/NASA');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div id="app" aria-hidden="true" inert>
      <div role="banner"><a href="/login/">Log in</a></div>
      <div role="main"><article>Public NASA post</article></div>
    </div>
    <div id="backdrop" role="presentation">
      <div id="login-modal" role="dialog">
        <form action="/login/device-based/regular/login/"><input type="password" name="pass"></form>
      </div>
    </div>
    <div id="photo-dialog" role="dialog">
      <img src="https://cdn.example.invalid/photo.jpg" alt="Nebula">
    </div>
    <div id="sticky-cta" style="position: fixed; bottom: 0;">
      <form id="login_popup_cta_form" action="/login/"><input name="email"></form>
    </div>
    <div id="link-banner" style="position: fixed; bottom: 0;">
      <a href="/login/">Log in</a><a href="/r.php">Create account</a>
    </div>
    <div id="js-form-banner" style="position: sticky; bottom: 0;">
      <form><input type="password" name="pass"></form>
    </div>
  `;

  assert.equal(isLoginWallDialog(doc.getElementById('login-modal')), true);
  assert.equal(isLoginWallDialog(doc.getElementById('photo-dialog')), false);

  const count = markLoginWalls(doc, (el) => el.style);
  assert.equal(count, 4);
  assert.equal(doc.getElementById('backdrop').getAttribute(WALL_MARK), 'dialog');
  assert.equal(doc.getElementById('sticky-cta').getAttribute(WALL_MARK), 'banner');
  assert.equal(doc.getElementById('link-banner').getAttribute(WALL_MARK), 'banner');
  assert.equal(doc.getElementById('js-form-banner').getAttribute(WALL_MARK), 'banner');
  assert.equal(doc.getElementById('photo-dialog').hasAttribute(WALL_MARK), false);
  assert.equal(doc.documentElement.hasAttribute(ACTIVE_MARK), true);
  assert.equal(doc.getElementById('app').hasAttribute('aria-hidden'), false, 'main wrapper unlocked');
  assert.equal(doc.getElementById('app').hasAttribute('inert'), false, 'inert unlocked');

  clearLoginWallMarks(doc);
  assert.equal(doc.documentElement.hasAttribute(ACTIVE_MARK), false);
  assert.equal(doc.getElementById('backdrop').hasAttribute(WALL_MARK), false);
  assert.equal(doc.getElementById('app').getAttribute('aria-hidden'), 'true', 'restores aria-hidden on disable');
  assert.equal(doc.getElementById('app').hasAttribute('inert'), true, 'restores inert on disable');
});

test('setup activates only when enabled and signed out, and clears marks when toggled off', () => {
  const win = testWindow('https://www.facebook.com/marketplace/item/123');
  windows.push(win);
  const doc = win.document;
  doc.body.innerHTML = `
    <div role="main">Listing</div>
    <div id="wall" role="dialog"><a href="/login/">Log in</a><a href="/r.php">Create account</a></div>
  `;
  let on = true;
  const subs = [];
  const rows = new Map();
  dismissLoginWall.setup({
    doc,
    win,
    settings: { subscribe: (fn) => subs.push(fn) },
    enabled: () => on,
    diagnostics: { add: (label, fn) => rows.set(label, fn) },
  });
  assert.equal(doc.getElementById('wall').getAttribute(WALL_MARK), 'dialog');
  assert.equal(rows.get('Login walls dismissed')(), '1');

  on = false;
  for (const fn of subs) fn();
  assert.equal(doc.getElementById('wall').hasAttribute(WALL_MARK), false);
  assert.equal(doc.documentElement.hasAttribute(ACTIVE_MARK), false);
});
