// Stop reels from looping: pauses a reel right before it loops, or clicks Next Card to move on
// to the next reel automatically. Modeled on Stop stories moving on (stories/stop-advance.js)
// and reuses reel-skips.js's language-free Next Card lookup. Works in content mode.

import { cardButton } from '../feed/reel-skips.js';
import { inReels } from '../playback/hold-for-speed.js';
import { allowViewerAdvance } from '../playback/tap-to-play.js';

export const END_MARGIN = 0.35; // seconds before the end, ahead of loop wrap
const SHORTEST = 1; // seconds; ignore tiny clips or placeholders
export const INPUT_WINDOW = 1500; // ms after a click or key press that counts as user playback

const isVideo = (node) => node?.tagName === 'VIDEO';
const sameReel = (video, mark) => Boolean(mark) && mark.src === (video.currentSrc || video.getAttribute('src') || '') && mark.duration === video.duration;
const endMarginFor = (video) => {
  const rate = Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
  return Math.min(video.duration / 2, END_MARGIN * Math.max(1, rate));
};
const WRITING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"]';
const MENU = '[role="menu"], [role="menuitem"], [role="menuitemradio"], [role="listbox"], [role="option"]';
const PLAY_KEYS = new Set([' ', 'k', 'K', 'Enter']);

function nextReelButton(doc) {
  const button = cardButton(doc, false);
  if (button) return button;
  const fallback = doc.querySelector('[role="button"][aria-label="Next Card"]');
  return fallback && fallback.getAttribute('aria-disabled') !== 'true' ? fallback : null;
}

function userTriggeredPlay(event) {
  const start = event.composedPath?.()[0] ?? event.target;
  const element = typeof start?.closest === 'function' ? start : start?.parentElement ?? null;
  if (event.type === 'keydown') {
    if (!PLAY_KEYS.has(event.key)) return false;
    return !element?.closest?.(WRITING) && !element?.closest?.(MENU);
  }
  return Boolean(element) && !element.closest(WRITING) && !element.closest(MENU);
}

export function createReelEndControl({
  doc,
  win = doc.defaultView,
  enabled,
  mode,
  inViewer = () => inReels(doc),
  findNext = () => nextReelButton(doc),
  onChange,
  trusted = (event) => event.isTrusted,
  now = () => Date.now(),
}) {
  const held = new WeakMap(); // video -> { src, duration } paused at end
  const advanced = new WeakMap(); // video -> { src, duration } already advanced
  const seenTime = new WeakMap(); // video -> { src, duration, time } for wrap-around detection
  let paused = 0;
  let moved = 0;
  let lastInput = Number.NEGATIVE_INFINITY;

  const markOf = (video) => ({ src: video.currentSrc || video.getAttribute('src') || '', duration: video.duration });

  function handleEnd(event) {
    const video = event.target;
    if (!isVideo(video) || !enabled() || !inViewer()) return;
    const { duration, currentTime } = video;
    if (!Number.isFinite(duration) || duration < SHORTEST) return;
    const mark = markOf(video);
    const margin = endMarginFor(video);
    const prev = seenTime.get(video);
    const wrapped = event.type === 'timeupdate'
      && !video.paused
      && sameReel(video, prev)
      && prev.time >= Math.max(SHORTEST / 2, duration - Math.max(margin * 2, 1.5))
      && currentTime < 0.5
      && now() - lastInput >= INPUT_WINDOW;
    if (event.type === 'timeupdate') seenTime.set(video, { ...mark, time: currentTime });
    if (event.type === 'timeupdate' && currentTime < duration - margin && !wrapped) return;
    if (video.paused && event.type === 'timeupdate') return;

    if (mode() === 'next') {
      if (sameReel(video, advanced.get(video))) return;
      const button = findNext();
      if (button) {
        advanced.set(video, mark);
        seenTime.delete(video);
        video.pause();
        allowViewerAdvance(win, now());
        button.click();
        moved++;
        onChange?.();
        return;
      }
    }

    if (video.paused) return;
    if (!sameReel(video, held.get(video))) paused++;
    held.set(video, mark);
    seenTime.delete(video);
    video.pause();
    onChange?.();
  }

  function onPlay(event) {
    const video = event.target;
    if (!isVideo(video)) return;
    const margin = Number.isFinite(video.duration) && video.duration >= SHORTEST ? endMarginFor(video) : END_MARGIN;
    const atEnd = Number.isFinite(video.duration) && video.duration >= SHORTEST && video.currentTime >= video.duration - margin;
    const wrappedPause = sameReel(video, held.get(video)) && video.currentTime < 0.5;
    if (!atEnd && !wrappedPause) {
      if (!sameReel(video, held.get(video))) held.delete(video);
      if (!sameReel(video, advanced.get(video))) advanced.delete(video);
      return;
    }
    if (sameReel(video, held.get(video)) && now() - lastInput < INPUT_WINDOW) {
      held.delete(video);
      seenTime.delete(video);
      video.currentTime = 0;
    }
  }

  const onInput = (event) => {
    if (!trusted(event) || !enabled() || !inViewer()) return;
    lastInput = userTriggeredPlay(event) ? now() : Number.NEGATIVE_INFINITY;
  };
  const listen = { capture: true, passive: true };

  return {
    start() {
      doc.addEventListener('timeupdate', handleEnd, true);
      doc.addEventListener('ended', handleEnd, true);
      doc.addEventListener('play', onPlay, true);
      win?.addEventListener('pointerdown', onInput, listen);
      win?.addEventListener('keydown', onInput, listen);
    },
    stop() {
      doc.removeEventListener('timeupdate', handleEnd, true);
      doc.removeEventListener('ended', handleEnd, true);
      doc.removeEventListener('play', onPlay, true);
      win?.removeEventListener('pointerdown', onInput, listen);
      win?.removeEventListener('keydown', onInput, listen);
    },
    state: () => ({ paused, moved }),
  };
}

export default {
  id: 'stopReelLoop',
  section: 'reels',
  webOnly: true,
  title: 'Stop reels from looping',
  description: 'Pauses a reel when it finishes instead of looping it over and over, or moves on to the next reel automatically. Pressing Play on a paused reel starts it again from the beginning.',
  default: false,
  options: [
    {
      key: 'atEnd',
      type: 'select',
      label: 'When a reel ends',
      default: 'pause',
      choices: [
        { value: 'pause', label: 'Pause at the end' },
        { value: 'next', label: 'Move to the next reel' },
      ],
    },
  ],

  setup({ doc, win, enabled, option, diagnostics }) {
    const control = createReelEndControl({
      doc,
      win: win ?? doc.defaultView,
      enabled,
      mode: () => option('atEnd'),
      onChange: () => diagnostics?.changed(),
    });
    control.start();
    diagnostics?.add('Reels stopped at the end', () => String(control.state().paused));
    diagnostics?.add('Reels moved to next', () => String(control.state().moved));
  },
};
