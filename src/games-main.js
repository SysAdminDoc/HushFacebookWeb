// Dedicated MAIN-world entry for Instant Games frames in the browser extension, so game
// iframes don't parse Facebook's full feed/UI bundle just to hook FBInstant.

import { pageAccess, pageWindow } from './core/env.js';
import { createLog } from './core/log.js';
import { createGmStorage } from './core/storage.js';
import { executionTarget, startGameFrame } from './features/games/frame.js';

if (executionTarget(pageWindow) === 'game') {
  if (pageAccess === 'page') {
    const log = createLog();
    startGameFrame({ win: pageWindow, storage: createGmStorage({ log }), log });
  } else {
    console.warn('[HushFacebook Web] Instant Games ad blocking needs the script to run in the page.');
  }
}
