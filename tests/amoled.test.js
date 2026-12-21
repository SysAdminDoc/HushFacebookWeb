// AMOLED black theme: pure black cards/borders and raised Messenger incoming bubbles with
// accessible contrast for primary text.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contrast } from '../src/features/appearance/accent.js';
import amoledTheme, { AMOLED_VARS, amoledCss, BLACK, LINE, RAISED } from '../src/features/appearance/amoled.js';
import { THEMES } from '../src/features/appearance/theme-palettes.js';

test('AMOLED_VARS sets pure black media borders and raised Messenger incoming message bubbles', () => {
  assert.equal(AMOLED_VARS['--media-outer-border'], BLACK);
  assert.equal(AMOLED_VARS['--chat-incoming-message-bubble-background-color'], RAISED);
  assert.equal(AMOLED_VARS['--messenger-card-background'], BLACK);
  assert.equal(AMOLED_VARS['--messenger-reply-background'], RAISED);

  // Facebook dark mode primary text (#E4E6EB) and every Calm theme dark text meet WCAG AA on RAISED.
  assert.ok(contrast('#E4E6EB', RAISED) >= 4.5, 'Facebook dark primary text on RAISED');
  for (const theme of THEMES) {
    assert.ok(contrast(theme.dark.text, RAISED) >= 4.5, `${theme.value} dark text on RAISED`);
  }
});

test('amoledCss includes all AMOLED_VARS and optionally adds post divider lines', () => {
  const base = amoledCss(() => false);
  assert.match(base, /--chat-incoming-message-bubble-background-color: #121212 !important;/);
  assert.match(base, /--media-outer-border: #000000 !important;/);
  assert.doesNotMatch(base, /::after/);

  const lined = amoledCss((key) => key === 'amoledTheme.lines');
  assert.match(lined, new RegExp(LINE));
  assert.equal(amoledTheme.id, 'amoledTheme');
});
