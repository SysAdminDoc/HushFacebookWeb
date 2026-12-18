// Photos and videos Facebook's data describes, by id, with the files that can be saved.
//
// It reads what Facebook's own JSON.parse returns, so nothing is parsed twice (live
// 2026-10-11):
//   Video  videoDeliveryResponseFragment.videoDeliveryResponseResult holds progressive_urls,
//          [{progressive_url, failure_reason, metadata: {quality: 'SD' | 'HD'}}], beside its
//          DASH manifests. All 48 full videos in captured feed answers had both an SD and an HD
//          file, and stories carry the same. Older answers had playable_url_quality_hd and
//          friends on the video itself, which are still read. A video with no file keeps what
//          its manifest offers instead (dash.js), so it can be put together from its pieces.
//   Photo  viewer_image, image or photo_image, each {uri, width, height}. viewer_image is the
//          largest and had a uri on 258 of 418 photos. The rest only had the smaller copies.
//   Story  a card is {id: 'UzpfSVNDOj...', story_card_info, attachments: [{media}]}, and its id
//          is the last part of the story viewer's address. The cards sit in their bucket's
//          unified_stories_with_notes.edges, and the bucket's story_bucket_owner.name is whose
//          story it is (a card's own actors only carry an id).
//   Owner  a video's owner is {__typename, id} on its own page, with no name. The name comes
//          in another answer in the same load (currentVideo.owner, {id, name}), so names are
//          kept by owner id from any owner that has both (live 2026-10-22).

import { readManifest } from './dash.js';
import { walk } from './json-walk.js';

const MAX_ITEMS = 4000;
const PHOTO_IMAGES = ['viewer_image', 'image', 'photo_image', 'previewImage', 'large_image'];
const LEGACY_VIDEO = [
  ['playable_url_quality_hd', 'HD'],
  ['browser_native_hd_url', 'HD'],
  ['playable_url', 'SD'],
  ['browser_native_sd_url', 'SD'],
];

// Prefilter for the JSON.parse rule: a line without any of these has nothing to index.
export const MEDIA_MARKERS = ['"progressive_url"', '"playable_url', '"browser_native_', '"dash_manifest', '"viewer_image"', '"photo_image"', '"image":{"uri"', '"story_card_info"'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUrl = (value) => typeof value === 'string' && /^https:\/\//.test(value);

// The short side of a progressive file, in pixels. Its address's efg parameter is base64 JSON
// whose vencode_tag names the width it was coded at ("...C2.720.dash_h264-basic-gen2_720p"),
// on 88 of 88 files in captured feed answers (2026-10-22), and the video's own size gives the
// height. HD kept the short side at 720 and SD at 360, which is the answer without a tag.
export function fileSide(file, width, height) {
  const cap = file.quality === 'HD' ? 720 : 360;
  const coded = codedWidth(file.url);
  if (coded && width && height) return Math.min(coded, Math.round((coded * height) / width));
  if (coded) return Math.min(coded, cap);
  return cap;
}

function codedWidth(url) {
  try {
    const efg = new URL(url).searchParams.get('efg').replace(/ /g, '+');
    return Number(JSON.parse(atob(efg)).vencode_tag.match(/\.C\d+\.(\d+)\./)[1]) || null;
  } catch {
    return null;
  }
}

// The manifest's picture copies sharper than a video's best file, for saving instead of it.
// The manifest's best copy is mostly a 1080p AV1 one where the HD file is 720p (2026-10-22). A
// copy larger than the video itself was blown up from it, so it doesn't count, and neither do
// copies whose size can't be estimated. Null when none are left.
const SHARPER = 1.05; // a pixel or two over the file is rounding, not more detail
function sharperCopies(manifest, file, width, height, length) {
  if (!manifest || !file) return null;
  const side = fileSide(file, width, height);
  const source = width && height ? Math.min(width, height) : Infinity;
  const sideOf = (copy) => (copy.width && copy.height ? Math.min(copy.width, copy.height) : copy.quality);
  const video = manifest.video.filter((copy) => sideOf(copy) > side * SHARPER && sideOf(copy) <= source);
  const duration = manifest.duration ?? length;
  if (!video.length || !(duration > 0) || !video.every((copy) => copy.bandwidth > 0)) return null;
  return { live: false, duration, video, audio: manifest.audio };
}

// The files a video can be saved from, HD first, whether it also streams as DASH, and what its
// manifest offers: with no file, all of it in stream (null when there's no manifest to read),
// and beside a file, the copies sharper than it in sharper. Its file entries say
// NoProgressiveUrlForLive while it's live.
function readVideo(video) {
  const result = video?.videoDeliveryResponseFragment?.videoDeliveryResponseResult;
  const files = [];
  const seen = new Set();
  const add = (url, quality) => {
    if (!isUrl(url) || seen.has(url)) return;
    seen.add(url);
    files.push({ url, quality });
  };
  for (const entry of Array.isArray(result?.progressive_urls) ? result.progressive_urls : []) {
    if (entry?.failure_reason) continue;
    add(entry?.progressive_url, entry?.metadata?.quality === 'HD' ? 'HD' : 'SD');
  }
  for (const source of [video, video?.videoDeliveryLegacyFields]) {
    for (const [key, quality] of LEGACY_VIDEO) add(source?.[key], quality);
  }
  files.sort((a, b) => (a.quality === b.quality ? 0 : a.quality === 'HD' ? -1 : 1));
  const dash = Boolean(result?.dash_manifests?.length || result?.dash_manifest_urls?.length || result?.hls_playlist_urls?.length
    || video?.dash_manifest || video?.playlist);
  const xml = (Array.isArray(result?.dash_manifests) ? result.dash_manifests : []).find((m) => typeof m?.manifest_xml === 'string')?.manifest_xml ?? video?.dash_manifest;
  const manifest = readManifest(xml);
  // The video's own length when the manifest gives none.
  const length = Number(video?.playable_duration_in_ms) / 1000 || Number(video?.length_in_second) || null;
  let stream = null;
  if (!files.length) {
    const live = Array.isArray(result?.progressive_urls) && result.progressive_urls.some((entry) => /Live/.test(entry?.failure_reason?.type ?? ''));
    if (manifest || live) stream = { video: [], audio: null, ...manifest, duration: manifest?.duration ?? length, live: live || Boolean(manifest?.live) };
  }
  const { width, height } = videoSize(video);
  return { files, dash, stream, sharper: sharperCopies(manifest, files[0], width, height, length), audio: manifest?.audio ?? null, manifest, length, width, height };
}

export function videoFiles(video) {
  const { files, dash, stream, sharper, audio } = readVideo(video);
  return { files, dash, stream, sharper, audio };
}

// The video's own size, as Facebook's data gives it.
function videoSize(video) {
  return { width: Number(video?.original_width ?? video?.width) || null, height: Number(video?.original_height ?? video?.height) || null };
}

// The largest copy of a photo that has an address.
export function photoFile(photo) {
  let best = null;
  for (const key of PHOTO_IMAGES) {
    const image = photo?.[key];
    if (!isObject(image) || !isUrl(image.uri)) continue;
    const width = Number(image.width) || 0;
    const height = Number(image.height) || 0;
    if (!best || width * height > best.width * best.height) best = { url: image.uri, width, height };
  }
  return best;
}

export function createMediaIndex({ max = MAX_ITEMS } = {}) {
  const items = new Map(); // media id -> { kind, id, ... }
  const durations = new Map(); // media id -> playable duration in seconds across split responses
  const cards = new Map(); // story card id -> media id
  const owners = new Map(); // story card id -> whose story it is
  const mediaOwners = new Map(); // photo or video id -> its owner's id
  const names = new Map(); // owner id -> name

  // Newest last, and the oldest go once there are too many.
  const put = (map, key, value) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > max) map.delete(map.keys().next().value);
  };
  // An owner can come as a bare id, with the name on the same id elsewhere: the photo viewer's
  // answers give its photo's owner that way, and name them in the post's owning_profile and its
  // actors (live 2026-11-03).
  const nameOf = (who) => {
    if (typeof who?.id === 'string' && typeof who.name === 'string' && who.name.trim()) put(names, who.id, who.name);
  };

  function record(value) {
    const id = typeof value.id === 'string' ? value.id : null;
    // A video's own page asks for it by id and gets it back as the answer's data with no
    // __typename (live 2026-10-22), so its delivery fragment marks it as a video too.
    if (id && (value.__typename === 'Video' || (value.__typename === undefined && isObject(value.videoDeliveryResponseFragment)))) {
      if (typeof value.owner?.id === 'string') put(mediaOwners, id, value.owner.id);
      const { files, dash, stream, sharper, audio, manifest, length, width, height } = readVideo(value);
      const old = items.get(id);
      // A bare reference to a video ({__typename, id}) carries nothing to save. A stream that
      // offers nothing (no whole copies, not live) doesn't replace one that does.
      const usable = (entry) => Boolean(entry && (entry.live || entry.video.length));
      if (files.length || dash || stream) {
        const keepOldFiles = old?.kind === 'video' && old.files.length > files.length;
        const keepOldStream = old?.kind === 'video' && !files.length && !old.files.length && usable(old.stream) && !usable(stream);
        const bestFiles = keepOldFiles ? old.files : files;
        const bestWidth = keepOldFiles ? (old.width ?? width) : (width ?? (old?.kind === 'video' ? old.width : null));
        const bestHeight = keepOldFiles ? (old.height ?? height) : (height ?? (old?.kind === 'video' ? old.height : null));
        const bestLength = length ?? durations.get(id) ?? (old?.kind === 'video' ? old.stream?.duration ?? null : null);
        if (bestLength > 0) put(durations, id, bestLength);
        const bestDash = dash || Boolean(old?.kind === 'video' && old.dash);
        const bestStream = bestFiles.length ? null : (keepOldStream ? old.stream : stream);
        const bestAudio = audio ?? (old?.kind === 'video' ? old.audio : null);
        const sourceManifest = manifest ?? (old?.kind === 'video' && old.stream && !old.stream.live && old.stream.video?.length ? old.stream : null);
        const bestSharper = (bestFiles.length && sourceManifest
          ? sharperCopies(sourceManifest, bestFiles[0], bestWidth, bestHeight, bestLength)
          : sharper) ?? (old?.kind === 'video' ? old.sharper : null);
        const hasNewMetadata = Boolean(
          (bestDash && !old?.dash)
          || (audio && audio !== old?.audio)
          || (bestSharper && bestSharper !== old?.sharper),
        );
        if (!(keepOldFiles || keepOldStream) || hasNewMetadata) {
          // Preserve progressive files, sharper copies, and DASH audio across split responses in either order.
          put(items, id, {
            kind: 'video',
            id,
            files: bestFiles,
            dash: bestDash,
            stream: bestStream,
            sharper: bestSharper,
            audio: bestAudio,
            width: bestWidth,
            height: bestHeight,
          });
        }
      }
    } else if (id && value.__typename === 'Photo') {
      if (typeof value.owner?.id === 'string') put(mediaOwners, id, value.owner.id);
      const file = photoFile(value);
      const old = items.get(id);
      // A video's still never replaces the video itself. An equally sharp copy refreshes its
      // signed address, while a smaller one leaves the largest copy already found.
      if (file && old?.kind !== 'video' && !(old?.kind === 'photo' && old.width * old.height > file.width * file.height)) {
        put(items, id, { kind: 'photo', id, ...file });
      }
    }
    if (id && 'story_card_info' in value && Array.isArray(value.attachments)) {
      const media = value.attachments.map((attachment) => attachment?.media).find((m) => typeof m?.id === 'string');
      if (media) put(cards, id, media.id);
    }
    nameOf(value.owner);
    nameOf(value.owning_profile);
    if (Array.isArray(value.actors)) value.actors.forEach(nameOf);
    const owner = value.story_bucket_owner?.name;
    if (typeof owner === 'string' && Array.isArray(value.unified_stories_with_notes?.edges)) {
      for (const edge of value.unified_stories_with_notes.edges) {
        if (typeof edge?.node?.id === 'string') put(owners, edge.node.id, owner);
      }
    }
  }

  return {
    // Reads every photo, video and story card in a parsed answer.
    scan(doc) {
      walk(doc, (value) => {
        if (!Array.isArray(value)) record(value);
      });
    },
    get: (id) => (id === null || id === undefined ? null : items.get(String(id)) ?? null),
    // What a story card shows, by the id in the story viewer's address, and whose it is.
    card: (cardId) => {
      const item = items.get(cards.get(cardId));
      return item ? { ...item, author: owners.get(cardId) ?? null } : null;
    },
    // The name of whoever posted a photo or video, when Facebook's data has said it.
    ownerName: (id) => names.get(mediaOwners.get(String(id))) ?? null,
    size: () => items.size,
  };
}
