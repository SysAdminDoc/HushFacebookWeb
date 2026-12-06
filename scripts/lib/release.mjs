// Pure pieces of the release script: stage order, the state it keeps between stages,
// the CHANGELOG section that becomes the release notes, SHA-256 sum files, and the check
// of what a published release serves.

import { createHash } from 'node:crypto';
import { unzipFile } from '../zip.mjs';

// Each stage needs every stage before it, recorded for the same version and commit.
export const STAGES = ['preflight', 'build', 'notes', 'publish'];
// Stages off that line, each with the one stage it needs.
export const EXTRA_STAGES = { live: 'build' };
// Nothing goes public until the whole script has been walked on Facebook with this build, so
// publish needs the live check too.
export const PUBLISH_NEEDS = ['live'];

export const NODE_BASELINE = '24.22.3';
// This project builds on the Node 24 and Node 26 LTS lines, each from its November 2026
// security release up. Odd lines like 25 never become LTS and are refused. NODE_BASELINE is
// the oldest and is what .nvmrc pins.
export const NODE_MINIMUMS = [NODE_BASELINE, '26.13.1'];
export function nodeVersionProblem(version = process.versions.node) {
  const parts = String(version).match(/^v?(\d+)\.(\d+)\.(\d+)$/)?.slice(1).map(Number);
  const floor = parts && NODE_MINIMUMS.map((minimum) => minimum.split('.').map(Number)).find(([major]) => major === parts[0]);
  if (floor && parts.every(Number.isSafeInteger) && (parts[1] > floor[1] || (parts[1] === floor[1] && parts[2] >= floor[2]))) return null;
  const lines = NODE_MINIMUMS.map((minimum) => `Node ${minimum} or a newer ${minimum.split('.')[0]}.x`).join(', or ');
  return `${lines} is required. Found ${version}. Install a patched Node LTS build and rerun preflight.`;
}

// The live stage's walk, as scenario labels of .claude/live-review/inject.py: Home, groups,
// Marketplace, Reels, Watch, Messenger and a profile with every switch on and with every switch
// off, Home in content mode, every settings panel section, ads on search, the twenty-switch loads
// React #418 was chased on, Keep your place on Feeds, sponsored and suggested posts, chat privacy
// and the Messenger button. Each ends PASS or FAIL and the walk takes about ten minutes, where
// every scenario (--full) takes over an hour.
export const RELEASE_WALK = [
  ...['home', 'groups', 'marketplace', 'reels', 'watch', 'messages', 'profile'].flatMap((page) => [`walk-on-${page}`, `walk-off-${page}`]),
  'walk-content-home', 'walk-panel', 'walk-search',
  'r418-user-feeds-0', 'r418-user-feeds-1', 'r418-user-groups-0', 'r418-user-groups-1', 'r418-user-groups-2', 'r418-user-groups-3',
  'kfix-early-feeds', 'late-kfix-feeds-0', 'cleanup-on', 'cleanup-content', 'chat-on', 'chat-off', 'messenger-on',
];
export const LIVE_BUDGET_MS = 15 * 60_000;

// The PowerShell line the live stage hands the build queue. It runs the release walk, or the
// scenarios HFW_ONLY already names, or with full every scenario there is.
export function liveCommand({ script, out, userAgent, only = '', full = false }) {
  if (only && !/^[\w-]+(,[\w-]+)*$/.test(only)) throw new Error(`HFW_ONLY should be scenario labels split by commas, not "${only}"`);
  const pick = full ? '$env:HFW_ONLY = $null' : `$env:HFW_ONLY = '${only || RELEASE_WALK.join(',')}'`;
  return `${pick}; & py -3.13 '${script}' '${out}' '${userAgent}'; exit $LASTEXITCODE`;
}

export const ASSETS = ['hushfacebook-web.user.js', 'hushfacebook-web.meta.js'];
// The Chrome extension, built from the same source. Its version is in its manifest.
export const EXTENSION_ZIP = 'hushfacebook-web-extension.zip';
// Everything a release carries besides the sums.
export const PUBLISHED = [...ASSETS, EXTENSION_ZIP];
export const SUMS_FILE = 'SHA256SUMS.txt';
export const NOTES_FILE = 'release-notes.txt';

export function isStage(name) {
  return STAGES.includes(name) || Object.hasOwn(EXTRA_STAGES, name);
}

const sameHead = (state, head) => state?.version === head.version && state?.commit === head.commit;

// Returns why a stage can't run yet, or null when it can.
export function refusal(stage, state, head) {
  if (!isStage(stage)) return `There's no "${stage}" stage. Stages: ${[...STAGES, ...Object.keys(EXTRA_STAGES)].join(', ')}.`;
  const needed = Object.hasOwn(EXTRA_STAGES, stage)
    ? [EXTRA_STAGES[stage]]
    : [...STAGES.slice(0, STAGES.indexOf(stage)), ...(stage === 'publish' ? PUBLISH_NEEDS : [])];
  if (!needed.length) return null;
  const done = sameHead(state, head) ? state.stages ?? {} : {};
  const missing = needed.filter((name) => !done[name]);
  if (!missing.length) return null;
  const why = state && !sameHead(state, head) ? ` The last run was for v${state.version} at ${String(state.commit).slice(0, 7)}.` : '';
  return `Run ${missing.map((name) => `--stage ${name}`).join(', then ')} for v${head.version} at ${head.commit.slice(0, 7)} first.${why}`;
}

// Records a stage and forgets every stage after it, since they ran against older output.
export function record(state, stage, head, data = {}) {
  const base = sameHead(state, head) ? state : { version: head.version, commit: head.commit, stages: {} };
  const stages = { ...base.stages, [stage]: { at: new Date().toISOString(), ...data } };
  const index = STAGES.indexOf(stage);
  if (index !== -1) {
    for (const later of STAGES.slice(index + 1)) delete stages[later];
    for (const [extra, after] of Object.entries(EXTRA_STAGES)) if (STAGES.indexOf(after) >= index) delete stages[extra];
  }
  return { version: base.version, commit: base.commit, stages };
}

// The body under "## v<version>" up to the next "## " heading, without the heading itself.
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const heading = new RegExp(`^## v${version.replaceAll('.', '\\.')}(?:\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) throw new Error(`CHANGELOG.md has no "## v${version}" section`);
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  if (end === -1) end = lines.length;
  const body = lines.slice(start + 1, end).join('\n').trim();
  if (!/^\s*[*-] /m.test(body)) throw new Error(`The "## v${version}" section of CHANGELOG.md has no entries`);
  return `${body}\n`;
}

// The GitHub release notes: the section without its **Tooling:** and **Docs:** bullets. Those stay
// in CHANGELOG.md, and the notes list only what changed for people using the script.
export function releaseNotes(section) {
  const kept = section.split('\n').filter((line) => !/^[*-] \*\*(Tooling|Docs):\*\*/.test(line));
  return `${kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// The preflight's test run as [command, args]. When NODE_CAPPED_SCRIPT names a PowerShell runner
// that holds node under a hard memory ceiling and a time limit, the suite goes through it, since a
// looping test with no cap once ran a PC out of memory. Without one it's plain `npm test` in a shell.
export function testCommand(env, root) {
  const capped = env.NODE_CAPPED_SCRIPT;
  if (!capped) return ['npm test'];
  return ['pwsh', ['-NoProfile', '-File', capped, '-Repo', root, '-Suite', '-MemoryMB', '1536', '-Seconds', '300', '-Tail', '40']];
}

// sha256sum's format, so `sha256sum -c SHA256SUMS.txt` checks a download.
export function sumsText(entries) {
  return entries.map(({ name, hash }) => `${hash}  ${name}`).join('\n') + '\n';
}

export function parseSums(text) {
  const sums = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (match) sums[match[2]] = match[1];
  }
  return sums;
}

// The @version line of a built userscript's metadata block.
export function bannerVersion(script) {
  const block = script.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
  return block?.[1].match(/^\/\/ @version\s+(\S+)/m)?.[1] ?? null;
}

// The version in the manifest of an extension zip, or why it couldn't be read.
function zippedVersion(packed) {
  try {
    const manifest = unzipFile(packed, 'manifest.json');
    if (!manifest) return { why: 'has no manifest.json' };
    return { version: JSON.parse(manifest.toString('utf8')).version };
  } catch (error) {
    return { why: `can't be read (${error.message})` };
  }
}

// The commit refs/tags/<tag> points at in `git ls-remote` output asked for the tag and its ^{}
// line, or null. An annotated tag's own line names the tag object, so its ^{} line wins.
export function remoteTagCommit(lines, tag) {
  let commit = null;
  for (const line of lines.split(/\r?\n/)) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (ref === `refs/tags/${tag}^{}`) return sha;
    if (ref === `refs/tags/${tag}`) commit = sha;
  }
  return commit;
}

// What the publish stage does about the version's tag: { action: 'create' or 'verify' }, or
// { refuse: why }. here and origin are the commits the tag points at in this clone and on origin,
// or null. released says GitHub has a release on the tag. A tag at this commit with a release on
// it is an earlier run of this stage that got as far as gh release create and then failed a
// check, so this run checks what GitHub serves again. A tag anywhere else means the version is out.
export function publishAction(head, { here, origin, released }) {
  for (const commit of [here, origin]) {
    if (commit && commit !== head.commit) return { refuse: `v${head.version} is already tagged at ${commit.slice(0, 7)}, not at this commit. Bump the version first.` };
  }
  return { action: (here || origin) && released ? 'verify' : 'create' };
}

// What's wrong with the files a published release serves, against the sums and version the
// build stage recorded. served maps each asset name to the bytes downloaded back, or to
// undefined when nothing came down. An empty list means GitHub serves exactly the build.
export function servedProblems(served, { sums, version }) {
  const problems = [];
  for (const name of [...PUBLISHED, SUMS_FILE]) {
    if (!served[name]) problems.push(`GitHub doesn't serve ${name}.`);
    else if (sha256(served[name]) !== sums[name]) problems.push(`The ${name} GitHub serves doesn't match the build.`);
  }
  for (const name of ASSETS) {
    if (!served[name]) continue;
    const found = bannerVersion(served[name].toString('utf8'));
    if (found !== version) problems.push(`The served ${name} says @version ${found}, not ${version}.`);
  }
  if (served[EXTENSION_ZIP]) {
    const zipped = zippedVersion(served[EXTENSION_ZIP]);
    if (zipped.why) problems.push(`The served ${EXTENSION_ZIP} ${zipped.why}.`);
    else if (zipped.version !== version) problems.push(`The manifest in the served ${EXTENSION_ZIP} says version ${zipped.version}, not ${version}.`);
  }
  if (served[SUMS_FILE]) {
    const listed = parseSums(served[SUMS_FILE].toString('utf8'));
    for (const name of PUBLISHED) {
      if (!listed[name]) problems.push(`The served ${SUMS_FILE} doesn't list ${name}.`);
      else if (served[name] && listed[name] !== sha256(served[name])) problems.push(`The served ${SUMS_FILE} gives a different sum for ${name} than the file GitHub serves.`);
    }
  }
  return problems;
}
