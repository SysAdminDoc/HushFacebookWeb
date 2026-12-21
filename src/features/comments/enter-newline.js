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

function popupOpen(composer, doc) {
  if (composer.getAttribute('aria-expanded') === 'true') return true;
  if (composer.getAttribute('aria-activedescendant')) return true;
  const controls = composer.getAttribute('aria-controls');
  if (controls && doc) {
    for (const id of controls.trim().split(/\s+/)) {
      const popup = doc.getElementById?.(id);
      if (popup && (popup.getAttribute('role') === 'listbox' || popup.getAttribute('role') === 'menu')) return true;
    }
  }
  return false;
}

export function commentComposerFor(target, doc, href) {
  if (!target || target.nodeType !== 1) return null;
  const composer = target.closest?.(COMPOSER);
  if (!composer || composer.closest(EXCLUDED)) return null;
  let routeType;
  try {
    routeType = parseRoute(href).type;
  } catch {
    routeType = '';
  }
  if (routeType === 'messages') return null;
  if (popupOpen(composer, doc)) return null;
  const form = composer.closest('form');
  if (!form) return null;
  if (form.closest(COMMENT_CONTEXT)) return composer;
  const dialog = form.closest('[role="dialog"]');
  if (dialog && dialog.querySelector(COMMENT_CONTEXT)) return composer;
  if (MEDIA_ROUTES.has(routeType) && form.closest('[role="main"]')) return composer;
  return null;
}

function insertTextareaNewline(win, textarea) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  textarea.value = `${textarea.value.slice(0, start)}\n${textarea.value.slice(end)}`;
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
    }, true);
  },
};
