// Story video seekbar: adds an accessible scrubbable progress bar with elapsed/total time
// readout on /stories/ video cards. Mounted in its own closed shadow root at the end of <body>
// (never inside Facebook's React-hydrated tree) and clamped just short of the end so scrubbing
// never trips Facebook's Story auto-advance. Works in content mode.

import { followActive } from '../../core/env.js';
import { language, t } from '../../core/i18n.js';
import { watchPageTheme } from '../../ui/page-theme.js';
import { uiLightTokens, uiTokens } from '../../ui/styles.js';
import { inStoryViewer } from './stop-advance.js';

export const SEEK_END_MARGIN = 0.15;
const MIN_DURATION = 1;
const MIN_VIDEO_PX = 100;
const BOTTOM_INSET = 76;
const SIDE_INSET = 12;
const KEPT_IN = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'touchstart', 'touchend', 'keydown', 'keypress', 'keyup'];

const CSS = `
:host { all: initial; ${uiTokens} color-scheme: dark; }
:host([data-theme="light"]) { ${uiLightTokens} color-scheme: light; }
.bar {
  position: fixed; z-index: 2147483000; box-sizing: border-box;
  display: flex; align-items: center; gap: 10px; padding: 7px 12px;
  border: 1px solid var(--surface1); border-radius: 10px;
  background: var(--base); color: var(--text);
  font: 600 12px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 6px 20px var(--shadow-md);
}
.bar[hidden] { display: none; }
input[type="range"] {
  flex: 1 1 auto; min-width: 80px; margin: 0; accent-color: var(--accent); cursor: pointer;
}
input[type="range"]:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
.time {
  flex: none; color: var(--subtext); font-variant-numeric: tabular-nums; white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) { .bar, input[type="range"] { transition: none; } }
@media (forced-colors: active) {
  .bar { border: 1px solid CanvasText; }
  input[type="range"]:focus-visible { outline: 2px solid Highlight; }
}
`;

export function formatStoryTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export function clampSeekTime(seconds, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const raw = Number.isFinite(seconds) ? seconds : 0;
  const max = duration > SEEK_END_MARGIN ? duration - SEEK_END_MARGIN : Math.max(0, duration - 0.01);
  return Math.min(Math.max(raw, 0), max);
}

export function findStoryVideo(doc) {
  const videos = [...(doc?.querySelectorAll?.('video') ?? [])].filter((video) => video.isConnected);
  if (!videos.length) return null;
  const view = doc?.defaultView;
  const vw = view?.innerWidth || 1280;
  const vh = view?.innerHeight || 720;
  const measured = videos.map((video) => {
    const rect = video.getBoundingClientRect?.() ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const onScreen = rect.width >= MIN_VIDEO_PX && rect.height >= MIN_VIDEO_PX
      && rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
    return { video, rect, onScreen, area: (rect.width || 0) * (rect.height || 0) };
  });
  const visible = measured.filter(({ onScreen }) => onScreen);
  const pool = visible.length ? visible : measured;
  const playing = pool.find(({ video }) => !video.paused && !video.ended && Number.isFinite(video.duration) && video.duration >= MIN_DURATION);
  if (playing) return playing.video;
  const ready = pool.find(({ video }) => Number.isFinite(video.duration) && video.duration >= MIN_DURATION);
  if (ready) return ready.video;
  pool.sort((a, b) => b.area - a.area);
  return pool[0]?.video ?? null;
}

export function createStorySeekbar({ doc, win = doc.defaultView, active }) {
  let host = null;
  let shadow = null;
  let bar = null;
  let slider = null;
  let readout = null;
  let stopTheme = null;
  let observer = null;
  let current = null;
  let scrubbing = false;
  let wasPlaying = false;
  let running = false;

  function mount() {
    if (host?.isConnected) return;
    if (!doc.body) return;
    if (!host) {
      host = doc.createElement('div');
      host.setAttribute('data-hushfacebook-web', 'story-seekbar');
      host.setAttribute('style', 'all: initial !important');
      for (const type of KEPT_IN) host.addEventListener(type, (event) => event.stopPropagation());
      shadow = host.attachShadow({ mode: 'closed' });
      const style = doc.createElement('style');
      style.textContent = CSS;
      bar = doc.createElement('div');
      bar.className = 'bar';
      bar.setAttribute('role', 'group');
      bar.hidden = true;
      slider = doc.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '0';
      slider.step = '0.1';
      slider.value = '0';
      slider.addEventListener('pointerdown', beginScrub);
      slider.addEventListener('mousedown', beginScrub);
      slider.addEventListener('input', onScrub);
      readout = doc.createElement('span');
      readout.className = 'time';
      bar.append(slider, readout);
      shadow.append(style, bar);
      stopTheme = watchPageTheme(doc, (theme) => {
        if (theme === 'light') host.dataset.theme = 'light';
        else delete host.dataset.theme;
      });
    }
    doc.body.append(host);
  }

  function applyLabels() {
    if (!bar || !slider) return;
    const shown = language();
    bar.setAttribute('lang', shown.lang);
    bar.setAttribute('dir', shown.dir);
    slider.setAttribute('aria-label', t('Story playback position'));
  }

  function place(video) {
    if (!bar || !video) return;
    const rect = video.getBoundingClientRect?.() ?? { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
    const vw = win?.innerWidth || 1280;
    const vh = win?.innerHeight || 720;
    if (rect.width >= MIN_VIDEO_PX && rect.height >= MIN_VIDEO_PX) {
      const width = Math.max(180, Math.min(rect.width - SIDE_INSET * 2, vw - 24));
      const left = Math.max(12, Math.min(rect.left + (rect.width - width) / 2, vw - width - 12));
      const top = Math.max(12, Math.min(rect.bottom - BOTTOM_INSET, vh - 56));
      bar.style.left = `${Math.round(left)}px`;
      bar.style.top = `${Math.round(top)}px`;
      bar.style.bottom = '';
      bar.style.width = `${Math.round(width)}px`;
      bar.style.transform = '';
    } else {
      bar.style.left = '50%';
      bar.style.top = '';
      bar.style.bottom = '76px';
      bar.style.width = 'min(360px, calc(100vw - 32px))';
      bar.style.transform = 'translateX(-50%)';
    }
  }

  function updateReadout(time, duration) {
    if (!slider || !readout) return;
    const max = duration > SEEK_END_MARGIN ? duration - SEEK_END_MARGIN : Math.max(0, duration);
    const clamped = Math.min(Math.max(time, 0), max);
    const text = `${formatStoryTime(clamped)} / ${formatStoryTime(duration)}`;
    slider.max = String(Number(max.toFixed(2)));
    if (!scrubbing) slider.value = String(Number(clamped.toFixed(2)));
    slider.setAttribute('aria-valuetext', text);
    readout.textContent = text;
  }

  function sync() {
    if (!running || !active()) {
      hide();
      return;
    }
    // Keep the scrubbed video pinned and readout untouched while the user is dragging.
    if (scrubbing && current?.isConnected) return;
    const video = findStoryVideo(doc);
    if (!video || !Number.isFinite(video.duration) || video.duration < MIN_DURATION) {
      current = null;
      hide();
      return;
    }
    current = video;
    mount();
    if (!bar) return;
    applyLabels();
    updateReadout(video.currentTime || 0, video.duration);
    bar.hidden = false;
    place(video);
  }

  function hide() {
    if (bar) bar.hidden = true;
    scrubbing = false;
    wasPlaying = false;
  }

  function beginScrub() {
    if (!current || scrubbing) return;
    scrubbing = true;
    wasPlaying = !current.paused && !current.ended;
    if (wasPlaying) current.pause?.();
  }

  function endScrub() {
    if (!scrubbing) return;
    scrubbing = false;
    if (wasPlaying && current?.isConnected) {
      wasPlaying = false;
      current.play?.()?.catch?.(() => {});
    } else {
      wasPlaying = false;
    }
  }

  function onScrub() {
    if (!current || !Number.isFinite(current.duration) || current.duration < MIN_DURATION) return;
    const target = clampSeekTime(Number(slider.value), current.duration);
    current.currentTime = target;
    updateReadout(target, current.duration);
  }

  const onMedia = (event) => {
    if (event.target?.tagName !== 'VIDEO') return;
    sync();
  };
  const onLayout = () => {
    if (current && bar && !bar.hidden) place(current);
  };

  function start() {
    if (running) return;
    running = true;
    for (const type of ['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'pause', 'ended']) {
      doc.addEventListener(type, onMedia, true);
    }
    win?.addEventListener('pointerup', endScrub, true);
    win?.addEventListener('pointercancel', endScrub, true);
    win?.addEventListener('mouseup', endScrub, true);
    win?.addEventListener('resize', onLayout, { passive: true });
    win?.addEventListener('scroll', onLayout, { capture: true, passive: true });
    const Observer = win?.MutationObserver ?? globalThis.MutationObserver;
    if (Observer && doc.body) {
      observer = new Observer(sync);
      observer.observe(doc.body, { childList: true, subtree: true });
    }
    sync();
  }

  function stop() {
    if (!running && !host) return;
    running = false;
    scrubbing = false;
    wasPlaying = false;
    current = null;
    for (const type of ['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'pause', 'ended']) {
      doc.removeEventListener(type, onMedia, true);
    }
    win?.removeEventListener('pointerup', endScrub, true);
    win?.removeEventListener('pointercancel', endScrub, true);
    win?.removeEventListener('mouseup', endScrub, true);
    win?.removeEventListener('resize', onLayout);
    win?.removeEventListener('scroll', onLayout, { capture: true });
    observer?.disconnect();
    observer = null;
    stopTheme?.();
    stopTheme = null;
    host?.remove();
    host = null;
    shadow = null;
    bar = null;
    slider = null;
    readout = null;
  }

  return {
    start,
    stop,
    sync,
    state: () => ({
      mounted: Boolean(host?.isConnected),
      shown: Boolean(bar && !bar.hidden),
      value: slider?.value ?? '',
      max: slider?.max ?? '',
      time: readout?.textContent ?? '',
      ariaLabel: slider?.getAttribute('aria-label') ?? '',
      theme: host?.dataset.theme ?? 'dark',
    }),
    scrub(value) {
      if (!slider) return;
      slider.value = String(value);
      slider.dispatchEvent(new (win?.Event ?? Event)('input', { bubbles: true }));
    },
    drag(value) {
      if (!slider) return;
      const Ev = win?.Event ?? Event;
      slider.dispatchEvent(new Ev('pointerdown', { bubbles: true }));
      slider.value = String(value);
      slider.dispatchEvent(new Ev('input', { bubbles: true }));
      win?.dispatchEvent(new Ev('pointerup', { bubbles: true }));
    },
  };
}

export default {
  id: 'storySeekbar',
  section: 'reels',
  webOnly: true,
  title: 'Story video seekbar',
  description: 'Shows a scrubbable progress bar with elapsed and total time on video stories. Drag or use arrow keys on the slider to jump to any moment without advancing the story.',
  default: false,

  setup({ doc, win, router, settings, enabled }) {
    const isOn = () => enabled() && inStoryViewer({ location: { pathname: router?.current()?.path ?? doc.location?.pathname ?? '' } });
    const seekbar = createStorySeekbar({ doc, win: win ?? doc.defaultView, active: isOn });
    followActive({
      doc,
      active: isOn,
      start: () => seekbar.start(),
      stop: () => seekbar.stop(),
      update: () => seekbar.sync(),
      router,
      settings,
    });
  },
};
