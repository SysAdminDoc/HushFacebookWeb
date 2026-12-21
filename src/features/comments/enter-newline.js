// Enter inserts a new line in comments: stops unmodified Enter from posting a half-written
// comment early, sending Shift+Enter (newline in Facebook's Lexical comment editor, or '\n' in a
// textarea) instead. Ctrl+Enter, Cmd+Enter, and clicking the send button still submit. Mention
// popups (aria-expanded="true" / aria-activedescendant) and Messenger chat boxes are left alone.
// Works in content mode.

import { parseRoute } from '../../core/route.js';

const COMPOSER = '[contenteditable="true"][role="textbox"], textarea';
const EXCLUDED = '[data-hushfacebook-web], [role="banner"], [role="search"], [data-pagelet*="MW"], [data-pagelet*="Chat"]';
const COMMENT_CONTEXT = '[role="article"], [aria-posinset]';
const MEDIA_ROUTES = new Set(['post', 'photo', 'watch', 'reel']);
const VIDEO_PATH = /\/videos\/\d+/;

function isShown(el) {
  if (!el || el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  const view = el.ownerDocument?.defaultView;
  if (view?.getComputedStyle) {
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function popupOpen(composer, doc) {
  const expanded = composer.getAttribute('aria-expanded');
  if (expanded === 'true') return true;
  if (composer.getAttribute('aria-activedescendant')) return true;
  if (expanded === 'false') return false;
  const controls = composer.getAttribute('aria-controls');
  if (controls && doc) {
    for (const id of controls.trim().split(/\s+/)) {
      const popup = doc.getElementById?.(id);
      if (popup && (popup.getAttribute('role') === 'listbox' || popup.getAttribute('role') === 'menu') && isShown(popup)) return true;
    }
  }
  return false;
}

function inViewerSideColumn(form) {
  const side = form.closest('[role="complementary"]');
  if (!side) return false;
  const main = [...(side.parentElement?.children ?? [])].find((sibling) => sibling.matches?.('[role="main"]'));
  return Boolean(main && !main.querySelector('[aria-posinset]') && main.querySelector('video, img'));
}

export function commentComposerFor(target, doc, href) {
  if (!target || target.nodeType !== 1) return null;
  const composer = target.closest?.(COMPOSER);
  if (!composer || composer.closest(EXCLUDED)) return null;
  let route;
  try {
    route = parseRoute(href);
  } catch {
    route = null;
  }
  const routeType = route?.type ?? '';
  if (routeType === 'messages') return null;
  if (popupOpen(composer, doc)) return null;
  const form = composer.closest('form');
  if (!form) return null;
  if (form.closest(COMMENT_CONTEXT)) return composer;
  // Outside an article/feed item, Facebook's comment boxes use form[role="presentation"]
  // (unlike post composers, Share dialogs, and search/filter forms).
  if (form.getAttribute('role') !== 'presentation') return null;
  const dialog = form.closest('[role="dialog"]');
  if (dialog) {
    if (dialog.querySelector('a[href*="/messages/"]')) return null;
    if (dialog.querySelector(COMMENT_CONTEXT)) return composer;
  }
  if (inViewerSideColumn(form)) return composer;
  const isMediaOrPermalink = Boolean(route?.permalink) || MEDIA_ROUTES.has(routeType) || VIDEO_PATH.test(route?.path ?? '');
  if (isMediaOrPermalink && form.closest('[role="main"]')) return composer;
  return null;
}

function insertTextareaNewline(win, textarea) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const next = `${textarea.value.slice(0, start)}\n${textarea.value.slice(end)}`;
  // Use the prototype value setter so React's instance-level value tracker still sees the change.
  const proto = win.HTMLTextAreaElement?.prototype ?? globalThis.HTMLTextAreaElement?.prototype;
  const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
  if (typeof setter === 'function') setter.call(textarea, next);
  else textarea.value = next;
  textarea.selectionStart = start + 1;
  textarea.selectionEnd = start + 1;
  textarea.dispatchEvent(new win.Event('input', { bubbles: true }));
}

export default {
  id: 'enterNewlineInComments',
  section: 'comments',
  webOnly: true,
  title: 'Enter inserts a new line in comments',
  description: 'Pressing Enter in a comment box adds a new line instead of posting it. Press Ctrl+Enter, Cmd+Enter or the send button to post. Messenger chats and @mention menus work as usual.',
  default: false,

  setup({ win, doc, enabled }) {
    if (!win) return;
    const synthetic = new WeakSet();
    win.addEventListener('keydown', (event) => {
      if (!enabled() || synthetic.has(event)) return;
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      if (event.altKey || event.shiftKey) return;
      const composer = commentComposerFor(event.target, doc ?? win.document, win.location?.href ?? '');
      if (!composer) return;

      const Keyboard = win.KeyboardEvent ?? globalThis.KeyboardEvent;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const submit = new Keyboard('keydown', {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
          bubbles: true, cancelable: true, composed: true,
        });
        synthetic.add(submit);
        composer.dispatchEvent(submit);
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      if (composer.tagName === 'TEXTAREA') {
        insertTextareaNewline(win, composer);
        return;
      }
      const newline = new Keyboard('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
        shiftKey: true, bubbles: true, cancelable: true, composed: true,
      });
      synthetic.add(newline);
      composer.dispatchEvent(newline);
      if (!newline.defaultPrevented) {
        const Input = win.InputEvent ?? globalThis.InputEvent;
        if (typeof Input === 'function') {
          composer.dispatchEvent(new Input('beforeinput', {
            inputType: 'insertLineBreak',
            bubbles: true, cancelable: true, composed: true,
          }));
        }
      }
    }, true);
  },
};
