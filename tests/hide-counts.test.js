// Hide counts, against posts and comments shaped like Facebook's (live 2026-10-22 on Home and a
// post page).

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { testWindow } from './helpers/dom.js';
import hideCounts, { BUTTONS, MARK, countsCss, createCountHider, markCounts, markReactionButtons } from '../src/features/feed/hide-counts.js';
import { features } from '../src/features/index.js';
import { createDiagnostics } from '../src/core/diagnostics.js';

const windows = [];
afterEach(async () => {
  for (const win of windows.splice(0)) await win.happyDOM.close();
});

function page(body) {
  const win = testWindow('https://www.facebook.com/');
  windows.push(win);
  win.document.body.innerHTML = body;
  return win;
}

const icon = '<span><i data-visualcompletion="css-img"></i></span><div></div>';
// One of the post's buttons, with its count beside the icon when it has one.
const action = (label, count) => `<div role="button" aria-label="${label}" tabindex="0"><div><div>${icon}</div>${count ? `<div><span>${count}</span></div>` : ''}</div><div role="none" data-visualcompletion="ignore"></div></div>`;
const react = '<div role="button" aria-label="React" tabindex="0"><svg></svg></div>';
// Facebook's reaction pictures are small svg data pictures, people's come from its photo servers.
const picture = (size, src = 'data:image/svg+xml,%3Csvg%3E') => `<img height="${size}" role="presentation" src="${src}" width="${size}">`;
const photo = (name) => `<img src="https://scontent.xx.fbcdn.net/v/${name}.jpg" alt="">`;
const reaction = (label) => `<span><span><span><span><div role="button" aria-label="${label}" tabindex="0">${picture(18)}</div></span></span></span></span>`;
const preview = (...labels) => `<div><span role="toolbar" aria-label="See who reacted to this">${labels.map(reaction).join('')}</span></div>`;
const row = ({ like, comment, share, reactions = [] } = {}) => `<div data-visualcompletion="ignore-dynamic"><div><div><div><div><div><div>
  <div>${action('Like', like)}${react}</div>
  <div>${action('Leave a comment', comment)}</div>
  <div>${action('Share, send this to friends or post it on your profile.', share)}</div>
  ${reactions.length ? preview(...reactions) : '<div></div>'}
</div></div></div></div></div></div></div>`;
const post = (n, counts, rest = '') => `<div aria-posinset="${n}"><h4><a href="/page">A Page</a></h4><a href="/page/posts/${n}">2h</a><div>Garden photos</div>${row(counts)}${rest}</div>`;
const bubble = (label, pictures = 2, src = undefined) => `<div><span><div role="button" aria-label="${label}" tabindex="0"><div><div>${`<span>${picture(16, src)}</span>`.repeat(pictures)}</div></div><div role="none"></div></div></span></div>`;
const comment = (extra) => `<div role="article" aria-label="Comment by Pat Lee a week ago" tabindex="-1"><a href="/pat">Pat Lee</a><div>Lovely</div>${extra}
  <div role="button" tabindex="0">Like</div><div role="button" tabindex="0">Reply</div><a href="/x?comment_id=1">1w</a></div>`;

// The reel viewer, as live 2026-10-22: a column beside the player of svg buttons, each count in its
// own box under the icon (Like shares a box with React, which has an <i>), and seven levels above
// the column the box holding it and the reel's one video.
const svgIcon = '<div><svg viewBox="0 0 20 20"><path d="M1 1"></path></svg></div>';
const side = (label, count) => `<div role="button" aria-label="${label}" tabindex="0"><div><div>${svgIcon}${count ? `<div><div><span><span>${count}</span></span></div></div>` : ''}</div></div><div role="none" data-visualcompletion="ignore"></div></div>`;
const reelReact = '<div role="button" aria-label="React" tabindex="0"><i data-visualcompletion="css-img"></i></div>';
const nest = (levels, inner) => `${'<div>'.repeat(levels)}${inner}${'</div>'.repeat(levels)}`;
const column = ({ like, comment, share, extra = '' } = {}) => `<div>
  <div><div><div>${side('Like', like)}</div><div>${reelReact}</div></div></div>
  <div><span>${side('Comment', comment)}</span></div>
  <div><span>${side(share ? `Share, ${share} shares` : 'Share', share)}</span></div>
  <div>${side('Menu')}</div>${extra}
</div>`;
const player = (heading = true, videos = 1) => `<div><div><div role="group">${heading ? '<h2><a href="/p">A Page</a></h2>' : ''}</div>${'<video></video>'.repeat(videos)}</div></div>`;
const reel = (counts, { heading, videos, levels = 6 } = {}) => `<div>${player(heading, videos)}${nest(levels, column(counts))}</div>`;

const kinds = (doc) => [...doc.querySelectorAll(`[${MARK}]`)].map((node) => `${node.getAttribute(MARK)}:${node.textContent.trim() || node.querySelector('[aria-label]')?.getAttribute('aria-label')}`);

test("a post's counts, its reaction preview and a comment's reactions are each marked, and the buttons stay", () => {
  const win = page(post(1, { like: '47.8K', comment: '1.1K', share: '22K', reactions: ['Like: 31K people', 'Love: 14K people'] }, comment(bubble('151 reactions; see who reacted to this'))));
  assert.deepEqual(markCounts(win.document), { post: 3, preview: 1, comment: 1, reel: 0 });
  assert.deepEqual(kinds(win.document), ['post:47.8K', 'post:1.1K', 'post:22K', 'preview:See who reacted to this', 'comment:151 reactions; see who reacted to this']);
  const like = win.document.querySelector('[aria-label="Like"]');
  assert.ok(!like.hasAttribute(MARK) && like.querySelector('i'), 'the button and its icon stay');
  const count = like.querySelector(`[${MARK}]`);
  assert.ok(count.textContent === '47.8K' && !count.querySelector('i') && count.parentElement.querySelector('i'), 'only the count beside the icon is marked');
  assert.ok(win.document.querySelector('[role="toolbar"]').parentElement.hasAttribute(MARK), "the preview takes its wrapper with it");
  const before = kinds(win.document);
  assert.deepEqual(markCounts(win.document), { post: 3, preview: 1, comment: 1, reel: 0 }, 'a second pass changes nothing');
  assert.deepEqual(kinds(win.document), before);
});

test('any language: counts are digits with a short word after or before them', () => {
  const win = page(post(1, { like: '1,2 mil', comment: '2,3 tys.', share: '1.2万', reactions: ['Me gusta: 31 mil personas'] })
    + post(2, { like: '١٢', comment: '3\u00a0k', share: '1\u202f234' }, comment(bubble('151 reacciones; ver quién reaccionó a esto', 3)))
    + post(3, { like: '١٫٢ ألف', comment: '١٬٢٣٤', share: '\u200f12' })
    + post(4, { like: '\u20681.2K\u2069', comment: 'elfu 1.2' }, comment(bubble('12 reactions', 1, 'https://static.xx.fbcdn.net/rsrc.php/v3/like.png'))));
  assert.deepEqual(markCounts(win.document), { post: 11, preview: 1, comment: 2, reel: 0 });
});

test("a post without counts, the top bar and left column, a grid of buttons, a video's controls, links, and comments' own buttons stay", () => {
  const win = page(`<div role="banner"><div>${action('Notifications', '3')}${action('Messenger', '2')}${action('Menu', '9+')}</div></div>
    <div role="navigation"><div>${action('Groups', '5')}${action('Feeds', '12')}${action('Events', '1')}</div></div>
    ${post(1, {})}
    <div aria-posinset="2">${action('Actions for this post')}<div><div><div>${action('Go live', '3')}</div><div>${action('Photo', '')}</div></div></div><a href="/p/2"><span>2h</span></a></div>
    ${post(4, { like: '3 friends liked this', comment: '2 shared it' })}
    ${post(3, { like: 'Like' }, comment(`${bubble('Reply to Pat')}<div role="button" aria-label="See 3 replies" tabindex="0"><svg></svg>3 replies</div>
      <a role="link" aria-label="Photo 3 of 5" href="/photo"><img src="p.png"></a><div role="button" aria-label="4 photos"><img src="a.png"><img src="b.png"><img src="c.png"><img src="d.png"></div>
      <div role="button" aria-label="2 photos" tabindex="0"><a href="/photo/1"><img src="a.png"></a><a href="/photo/2"><img src="b.png"></a></div>
      <div role="button" aria-label="3 replies" tabindex="0">${photo('pat')}</div><div role="button" aria-label="Photo 1 of 2" tabindex="0">${photo('garden')}</div>
      <div role="button" aria-label="Play GIF, 3 seconds" tabindex="0">${picture(16, 'data:image/gif;base64,R0lG')}<svg></svg></div>`))}
    <div role="dialog"><div>${['Groups', 'Pages', 'Events', 'Saved', 'Memories', 'Feeds'].map((label) => action(label, '2')).join('')}</div></div>
    ${comment('<div role="button" aria-label="Pat Lee replied · 3 Replies" tabindex="0"><img src="pat.png"><span>Pat Lee replied · 3 Replies</span></div>')}
    <div role="article" aria-label="Comment by Pat"><span role="toolbar"><div role="button" aria-label="Bold"><svg></svg></div></span></div>`);
  assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 0, reel: 0 });
  assert.equal(win.document.querySelectorAll(`[${MARK}]`).length, 0);
  const player = page(`<div aria-posinset="5"><div><video></video><div>${action('Play')}${action('Quality', '720p')}${action('Volume')}</div></div></div>`);
  assert.deepEqual(markCounts(player.document), { post: 0, preview: 0, comment: 0, reel: 0 }, "a video player's controls");
});

test("a comment's reactions never take the words written beside them", () => {
  const win = page(`<div role="article" aria-label="Comment by Pat Lee"><div><div>Lovely garden<span><div role="button" aria-label="4 reactions; see who reacted to this" tabindex="0">${picture(16)}</div></span></div></div></div>`);
  assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 1, reel: 0 });
  const marked = win.document.querySelector(`[${MARK}]`);
  assert.equal(marked.tagName, 'SPAN');
  assert.ok(!marked.textContent.includes('Lovely'));
});

test('a picture drawn beside a count stays out of the mark', () => {
  const like = `<div role="button" aria-label="Like" tabindex="0"><div><div>${icon}</div><div><div style="background-image: url(love.png)"></div><span>12</span></div></div></div>`;
  const win = page(`<div><div>${like}${react}</div><div>${action('Leave a comment')}</div><div>${action('Share')}</div></div>`);
  assert.deepEqual(markCounts(win.document), { post: 1, preview: 0, comment: 0, reel: 0 });
  assert.equal(win.document.querySelector(`[${MARK}]`).tagName, 'SPAN');
});

test('a mark comes off when Facebook redraws the node with something else in it', () => {
  const win = page(post(1, { like: '12', comment: '3' }) + '<div id="other" data-hfw-count="post">Your story</div>');
  assert.deepEqual(markCounts(win.document), { post: 2, preview: 0, comment: 0, reel: 0 });
  assert.ok(!win.document.querySelector('#other').hasAttribute(MARK), 'a mark on something that holds no count comes off');
  [...win.document.querySelectorAll('[aria-label="Like"] span')].find((span) => span.textContent === '12').textContent = 'Like';
  assert.deepEqual(markCounts(win.document), { post: 1, preview: 0, comment: 0, reel: 0 });
  assert.deepEqual(kinds(win.document), ['post:3']);
});

test("a reel's counts beside its Like, Comment and Share icons are marked, on the card you watch and the one after it, and the icons stay", () => {
  const win = page(`<div role="main">${reel({ like: '209K', comment: '1K', share: '13K' })}${reel({ like: '28,5 mil', comment: '١٧٥', share: '490' }, { heading: false })}</div>`);
  assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 0, reel: 6 });
  assert.deepEqual(kinds(win.document), ['reel:209K', 'reel:1K', 'reel:13K', 'reel:28,5 mil', 'reel:١٧٥', 'reel:490']);
  for (const button of win.document.querySelectorAll('[role="button"]')) {
    assert.ok(!button.hasAttribute(MARK) && !button.querySelector(`[${MARK}] svg, [${MARK}] i`), `${button.getAttribute('aria-label')} and its icon stay`);
  }
  const like = win.document.querySelector('[aria-label="Like"]');
  assert.ok(like.querySelector(`[${MARK}]`).parentElement.querySelector('svg'), 'the count goes from beside the icon');
  assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 0, reel: 6 }, 'a second pass changes nothing');
  const share = win.document.querySelector('[aria-label="Share, 13K shares"]');
  share.querySelector('span span').textContent = 'Share';
  assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 0, reel: 5 }, 'a mark comes off when the count goes');
});

test("svg buttons with numbers that aren't a reel's column stay: the top bar, side columns and chat heads on a page with one video, buttons in the video's own box, a column of three or seven, a column far from its video or beside two", () => {
  const badges = `<div><div>${['Menu', 'Messenger', 'Notifications', 'Account'].map((label, n) => side(label, String(n + 1))).join('')}</div></div>`;
  const heads = `<div><div>${['Pat Lee', 'Sam Roe', 'Kim Wu', 'Lou Fay'].map((name) => `<div>${side(name, '2')}</div>`).join('')}</div></div>`;
  const video = '<div><div><video></video></div></div>';
  const cases = {
    'the top bar': `<div><div role="banner">${badges}</div>${video}</div>`,
    'the left column': `<div><div role="navigation">${badges}</div>${video}</div>`,
    'the right column': `<div><div role="complementary">${heads}</div>${video}</div>`,
    'chat heads beside the feed': `<div>${nest(3, heads)}<div role="main">${video}</div></div>`,
    'chat heads beside a post': `<div>${nest(3, heads)}<div aria-posinset="1">${video}</div></div>`,
    "buttons in the video's own box": `<div>${nest(4, `<div><video></video>${['Like', 'Comment', 'Share', 'Menu'].map((label) => `<div>${side(label, '7')}</div>`).join('')}</div>`)}</div>`,
    'buttons spread too far apart': `<div>${player()}${nest(6, `<div>${['Like', 'Comment', 'Share', 'Menu'].map((label) => nest(4, side(label, '7'))).join('')}</div>`)}</div>`,
    'a number with words beside it': reel({ like: '12</span><span>Pat Lee', comment: '3</span><span>Sam Roe', share: '' }),
    'a column of three': `<div>${player()}${nest(6, `<div><div>${side('Like', '12')}</div><div>${side('Comment', '3')}</div><div>${side('Share', '4')}</div></div>`)}</div>`,
    'a column of seven': reel({ like: '12', comment: '3', share: '4', extra: `<div>${side('Save')}</div><div>${side('Remix')}</div><div>${side('More')}</div>` }),
    'a column far from its video': reel({ like: '12', comment: '3', share: '4' }, { levels: 8 }),
    'a column beside two videos': reel({ like: '12', comment: '3', share: '4' }, { videos: 2 }),
    'words, not numbers': reel({ like: '12 people', comment: 'Comment', share: '4 shares' }),
  };
  for (const [name, body] of Object.entries(cases)) {
    const win = page(body);
    assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 0, reel: 0 }, name);
  }
  const near = page(reel({ like: '12', comment: '3', share: '4' }, { levels: 7 }));
  assert.equal(markCounts(near.document).reel, 3, 'a column seven levels in, with the box above it holding the video, still counts');
  const six = page(reel({ like: '12', comment: '3', share: '4', extra: `<div>${side('Save')}</div><div>${side('Remix')}</div>` }));
  assert.equal(markCounts(six.document).reel, 3, 'a column with two more buttons still counts');
});

test('each choice hides its own kind through the style', () => {
  const values = { 'hideCounts.posts': true, 'hideCounts.preview': false, 'hideCounts.comments': true, 'hideCounts.reels': true };
  const css = countsCss((key) => values[key]);
  assert.match(css, /\[data-hfw-count="post"\],\n\[data-hfw-count="comment"\],\n\[data-hfw-count="reel"\] \{ display: none !important; \}/);
  assert.equal(countsCss((key) => key === 'hideCounts.reels'), '[data-hfw-count="reel"] { display: none !important; }', 'reels alone');
  assert.ok(!css.includes('preview'));
  assert.equal(countsCss(() => false), '', 'nothing when every choice is off');
  assert.deepEqual(hideCounts.options.map(({ key, default: on }) => [key, on]),
    [['posts', true], ['preview', true], ['comments', true], ['reels', true], ['likePosts', false], ['likeComments', false]],
    'the count choices start on, the Like and React choices off');
  assert.equal(countsCss((key) => key === 'hideCounts.likePosts'), '[data-hfw-react="post"] { display: none !important; }', 'Like and React on posts alone');
  assert.equal(countsCss((key) => key === 'hideCounts.likeComments'), '[data-hfw-react="comment"] { display: none !important; }', 'Like and React on comments alone');
  assert.ok(!countsCss((key) => values[key]).includes(BUTTONS), 'the count choices never hide a button');
});

test('the switch starts off, and marks counts drawn later and counts that show up on a post', async () => {
  assert.equal(hideCounts.default, false);
  assert.equal(hideCounts.section, 'reading');
  assert.ok(features.includes(hideCounts));
  assert.ok(!hideCounts.needsPage, 'works in content mode');
  const win = page('');
  let on = false;
  const timers = [];
  const hider = createCountHider({ doc: win.document, enabled: () => on, setTimer: (fn) => timers.push(fn) });
  hider.start();
  win.document.body.innerHTML = post(1, { like: '12', comment: '3', share: '1' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(timers.length, 0, 'nothing while off');
  hider.sync();
  assert.deepEqual(hider.marked(), { post: 0, preview: 0, comment: 0, reel: 0 }, 'a sync while off marks nothing');
  on = true;
  win.document.body.insertAdjacentHTML('beforeend', post(2, { reactions: ['Like: 1 person'] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  timers.splice(0).forEach((run) => run());
  assert.deepEqual(hider.marked(), { post: 3, preview: 1, comment: 0, reel: 0 });
  // Your Like on a post with none: Facebook adds the count beside the icon.
  win.document.querySelectorAll('[aria-label="Like"]')[1].firstElementChild.insertAdjacentHTML('beforeend', '<div><span>1</span></div>');
  await new Promise((resolve) => setTimeout(resolve, 0));
  timers.splice(0).forEach((run) => run());
  assert.deepEqual(hider.marked(), { post: 4, preview: 1, comment: 0, reel: 0 });
});

test('Diagnostics counts what is hidden on the page now, by kind', () => {
  const win = page(post(1, { like: '5', comment: '2' }, comment(bubble('4 reactions; see who reacted to this'))) + post(2, { like: '7' }));
  const diagnostics = createDiagnostics();
  hideCounts.setup({ doc: win.document, diagnostics, enabled: () => true });
  const value = () => diagnostics.rows().find(({ label }) => label === 'Post and reel counts hidden');
  assert.deepEqual({ value: value().value, shareable: value().shareable }, { value: 'posts 3, previews 0, comments 1, reels 0', shareable: true });
  win.document.querySelector('[aria-posinset="1"]').remove();
  assert.equal(value().value, 'posts 1, previews 0, comments 0, reels 0', 'a post scrolled away takes its counts with it');
});

// The row and comment as Facebook drew them live on 2026-11-30 (Home and a Page post), icon paths
// shortened. Like and React share a box, Comment and Share have one each, and the preview's
// buttons are labelled with the reaction's name alone.
const LIVE_LIKE = (count = '') => `<div aria-label="React with Like to Matt Matthews's post" role="button" tabindex="0"><div><div><span><i data-visualcompletion="css-img"></i></span><div data-ad-rendering-role="like_button">${count}</div></div></div><div role="none" data-visualcompletion="ignore"></div></div>`;
const LIVE_REACT = `<div aria-label="React to Matt Matthews's post" role="button" tabindex="0"><svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4.708 6c-1.114"></path></svg><div role="none" data-visualcompletion="ignore"></div></div>`;
const liveAction = (label, role, count = '') => `<div><div aria-label="${label}" role="button" tabindex="0"><div><div><i data-visualcompletion="css-img"></i><div data-ad-rendering-role="${role}"></div></div>${count}</div><div role="none" data-visualcompletion="ignore"></div></div></div>`;
const LIVE_PREVIEW = `<div><span aria-label="See who reacted to this" role="toolbar"><span><span><span><span><div aria-label="Like" role="button" tabindex="0">${picture(18)}</div></span></span></span></span></span></div>`;
const liveRow = ({ like = '', comment = '', share = '' } = {}) => `<div><div>${LIVE_LIKE(like)}${LIVE_REACT}</div>
  ${liveAction("Comment on Matt Matthews's post", 'comment_button', comment)}
  ${liveAction("Share Matt Matthews's post", 'share_button', share)}
  ${LIVE_PREVIEW}</div>`;
const livePost = (n, counts) => `<div aria-posinset="${n}"><h4><a href="/mattmatthews">Matt Matthews</a></h4><a href="/mattmatthews/posts/${n}">2h</a>
  <div data-ad-rendering-role="story_message"><div dir="auto">Hello</div></div><div><div><div>${liveRow(counts)}</div></div></div></div>`;
const LIVE_COMMENT = `<div aria-label="Comment by Ronald Rice 18 hours ago" role="article" tabindex="-1">
  <a href="/ronald.rice"><svg><image></image></svg></a><a href="/ronald.rice">Ronald Rice</a><div dir="auto" lang="en">Well said</div>
  <div aria-expanded="false" aria-haspopup="menu" aria-label="Hide or report this" role="button"><svg><path d="M1"></path></svg></div>
  <div><div><div><span><div><span><div>
    <div aria-label="Like" role="button" tabindex="0"><div><span></span><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" role="img" title="Like"><title>Like</title><path d="M10.999.5a2.5 2."></path></svg></div></div>
   </div>
   <div aria-label="React" role="button" tabindex="0"><i data-visualcompletion="css-img"></i><div role="none" data-visualcompletion="ignore"></div></div></span></div></span></div>
   <div><span><div aria-label="Downvote comment" role="button" tabindex="0"><svg viewBox="0 0 24 24"><path d="M14.239 22.203A2"></path></svg></div></span></div>
   <div><li role="presentation"><div><div role="button" tabindex="0">Reply</div></div></li></div>
   <div><div><div><span><div aria-label="20 reactions; see who reacted to this" role="button" tabindex="0"><div><div>${`<span>${picture(16)}</span>`.repeat(3)}</div></div><div role="none" data-visualcompletion="ignore"></div></div></span></div></div></div>
  </div></div>
  <a href="/mattmatthews/posts/1?comment_id=77">18h</a></div>`;

test("live 2026-11-30: a post's counts, its preview labelled without numbers and a comment's 20 reactions are each marked", () => {
  const win = page(livePost(1, { like: '<span>47.8K</span>', comment: '<div><span>1,2 mil</span></div>' }) + LIVE_COMMENT);
  assert.deepEqual(markCounts(win.document), { post: 2, preview: 1, comment: 1, reel: 0 });
  assert.deepEqual(kinds(win.document), ['post:47.8K', 'post:1,2 mil', 'preview:See who reacted to this', 'comment:20 reactions; see who reacted to this']);
  const preview = win.document.querySelector('[role="toolbar"]').parentElement;
  assert.equal(preview.getAttribute(MARK), 'preview', 'the preview takes its wrapper, not the row');
  assert.ok(!win.document.querySelector('[aria-label^="React with Like"]').hasAttribute(MARK), 'the Like button stays');
  const bare = page(livePost(2, {}));
  assert.deepEqual(markCounts(bare.document), { post: 0, preview: 1, comment: 0, reel: 0 }, 'a row with no numbers still loses its preview');
});

test("a toolbar of reaction pictures with no numbers away from a post's row stays: a reaction picker over the page, a loose one", () => {
  const picker = `<div role="dialog"><span role="toolbar" aria-label="Reactions">${['Like', 'Love', 'Care'].map((name) => `<div role="button" aria-label="${name}">${picture(39)}</div>`).join('')}</span></div>`;
  const loose = `<div><div><div><span role="toolbar"><div role="button" aria-label="Love">${picture(18)}</div></span></div></div></div>`;
  const win = page(picker + loose + LIVE_COMMENT.replace('20 reactions; see who reacted to this', 'Love'));
  assert.deepEqual(markCounts(win.document), { post: 0, preview: 0, comment: 0, reel: 0 });
  const beside = page(`<div role="feed">${livePost(1, {}).replace(LIVE_PREVIEW, '<div></div>')}${picker}</div>`);
  assert.deepEqual(markCounts(beside.document), { post: 0, preview: 0, comment: 0, reel: 0 }, "a picker drawn next to a post's row, in the same feed");
});

test("Like and React: a post's pair goes as one box and Comment, Share and the preview stay in the row", () => {
  const win = page(livePost(1, { like: '<span>12</span>' }));
  assert.deepEqual(markReactionButtons(win.document), { post: 1, comment: 0 });
  const box = win.document.querySelector(`[${BUTTONS}]`);
  assert.equal(box.getAttribute(BUTTONS), 'post');
  assert.equal(box.querySelectorAll('[role="button"]').length, 2, 'the box holds Like and React');
  assert.ok(box.querySelector('[data-ad-rendering-role="like_button"]') && box.querySelector('svg'));
  const row = box.parentElement;
  assert.ok(row.querySelector('[data-ad-rendering-role="comment_button"]') && row.querySelector('[data-ad-rendering-role="share_button"]') && row.querySelector('[role="toolbar"]'), 'the box is one item of the row, so the rest close up');
  assert.equal([...row.children].filter((child) => child.hasAttribute(BUTTONS)).length, 1);
  assert.deepEqual(markReactionButtons(win.document), { post: 1, comment: 0 }, 'a second pass changes nothing');
});

test("Like and React: the 2026-10-22 row without Facebook's marker pairs the same way, and a Like drawn alone with the marker still goes", () => {
  const win = page(post(1, { like: '47.8K', comment: '3' }));
  assert.deepEqual(markReactionButtons(win.document), { post: 1, comment: 0 });
  assert.equal(win.document.querySelector(`[${BUTTONS}]`).querySelectorAll('[role="button"]').length, 2);
  const alone = page(`<div aria-posinset="1"><div><div>${LIVE_LIKE()}</div>${liveAction('Comment', 'comment_button')}${liveAction('Share', 'share_button')}</div></div>`);
  assert.deepEqual(markReactionButtons(alone.document), { post: 1, comment: 0 });
  assert.ok(alone.document.querySelector(`[${BUTTONS}] [data-ad-rendering-role="like_button"]`));
});

test("Like and React: a comment's pair goes as one box, and Downvote, Reply, the reactions and the menu stay", () => {
  const win = page(livePost(1, {}) + LIVE_COMMENT);
  assert.deepEqual(markReactionButtons(win.document), { post: 1, comment: 1 });
  const box = win.document.querySelector(`[${BUTTONS}="comment"]`);
  assert.deepEqual([...box.querySelectorAll('[role="button"]')].map((button) => button.getAttribute('aria-label')), ['Like', 'React']);
  const line = box.parentElement;
  for (const label of ['Downvote comment', '20 reactions; see who reacted to this']) {
    const button = line.querySelector(`[aria-label="${label}"]`);
    assert.ok(button && !button.closest(`[${BUTTONS}]`), `${label} stays`);
  }
  assert.ok(!line.querySelector('li [role="button"]').closest(`[${BUTTONS}]`), 'Reply stays');
  assert.ok(!win.document.querySelector('[aria-label="Hide or report this"]').closest(`[${BUTTONS}]`));
});

test("Like and React: a reel's column, a post's header buttons, comments drawn with words, and the top bar stay", () => {
  const header = '<div><div role="button" aria-label="Hide post"><i data-visualcompletion="css-img"></i></div><div role="button" aria-label="Actions for this post"><svg></svg></div></div>';
  const cases = {
    "a reel's column": reel({ like: '209K', comment: '1K', share: '13K' }),
    'a post drawn as an article': `<div role="article"><h4><a href="/p">A Page</a></h4>${header}<a href="/p/posts/1">2h</a></div>`,
    'the same buttons in a comment, with a menu behind one': LIVE_COMMENT.replace('aria-label="Like" role="button"', 'aria-label="Like" aria-haspopup="menu" role="button"'),
    'a comment with words for buttons': comment(''),
    'a React button with words in it': LIVE_COMMENT.replace('<i data-visualcompletion="css-img"></i>', '<i data-visualcompletion="css-img"></i><span>React</span>'),
    'something else beside them': LIVE_COMMENT.replace('<div aria-label="Like" role="button"', '<img src="x.png"><div aria-label="Like" role="button"'),
    'the top bar': `<div role="banner"><div><div>${LIVE_LIKE()}${LIVE_REACT}</div>${liveAction('Comment', 'comment_button')}${liveAction('Share', 'share_button')}</div></div>`,
  };
  for (const [name, body] of Object.entries(cases)) {
    const win = page(body);
    assert.deepEqual(markReactionButtons(win.document), { post: 0, comment: 0 }, name);
  }
});

test('Like and React: nothing is looked for while both choices are off, and their marks come off', () => {
  const win = page(livePost(1, {}) + LIVE_COMMENT);
  let wanted = true;
  const hider = createCountHider({ doc: win.document, enabled: () => true, buttons: () => wanted, setTimer: () => {} });
  hider.sync();
  assert.deepEqual(hider.buttonsMarked(), { post: 1, comment: 1 });
  wanted = false;
  hider.sync();
  assert.deepEqual(hider.buttonsMarked(), { post: 0, comment: 0 });
  assert.equal(win.document.querySelectorAll(`[${BUTTONS}]`).length, 0);
  assert.deepEqual(hider.marked(), { post: 0, preview: 1, comment: 1, reel: 0 }, 'the counts go on regardless');
});

test('Diagnostics counts the Like and React buttons hidden, by kind', () => {
  const win = page(livePost(1, {}) + LIVE_COMMENT);
  const diagnostics = createDiagnostics();
  const on = { likePosts: true, likeComments: false };
  hideCounts.setup({ doc: win.document, diagnostics, enabled: () => true, option: (key) => on[key] });
  const row = diagnostics.rows().find(({ label }) => label === 'Like and React buttons hidden');
  assert.deepEqual({ value: row.value, shareable: row.shareable }, { value: 'posts 1, comments 1', shareable: true });
});
