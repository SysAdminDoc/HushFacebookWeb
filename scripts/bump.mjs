// Bumps the patch version (or a requested x.y.z version) across package.json, package-lock.json,
// README.md, and CHANGELOG.md's top unreleased heading.
//   npm run bump              bumps patch (e.g. 0.0.64 -> 0.0.65)
//   npm run bump -- 0.1.0     sets an explicit version
//   npm run bump -- --dry-run prints the planned version without writing files

import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');
const write = (name, text) => writeFile(new URL(name, root), text, 'utf8');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const explicit = args.find((arg) => !arg.startsWith('-'));

const pkgText = await read('package.json');
const pkg = JSON.parse(pkgText);
const current = pkg.version;

function nextPatch(version) {
  const parts = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!parts) throw new Error(`Unsupported version format: ${version}`);
  return `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}`;
}

const next = explicit ?? nextPatch(current);
if (!/^\d+\.\d+\.\d+$/.test(next)) {
  console.error(`bump: version must be x.y.z, got "${next}"`);
  process.exit(1);
}

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const nextPkg = pkgText.replace(`"version": "${current}"`, `"version": "${next}"`);

const lockText = await read('package-lock.json');
const lock = JSON.parse(lockText);
lock.version = next;
if (lock.packages?.['']) lock.packages[''].version = next;
const nextLock = `${JSON.stringify(lock, null, 2)}\n`;

const readmeText = await read('README.md');
const nextReadme = readmeText
  .replace(/img\.shields\.io\/badge\/version-[\d.]+-/, `img.shields.io/badge/version-${next}-`)
  .replace(/alt="Version [\d.]+"/, `alt="Version ${next}"`)
  .replace(/The code is at [\d.]+,/, `The code is at ${next},`);

const changelogText = await read('CHANGELOG.md');
let nextChangelog;
if (/^## Unreleased$/m.test(changelogText)) {
  nextChangelog = changelogText.replace(/^## Unreleased$/m, `## v${next} (${today}, unreleased)`);
} else if (/^## v[\d.]+ \([^)]*unreleased\)$/m.test(changelogText)) {
  nextChangelog = changelogText.replace(/^## v[\d.]+ \([^)]*unreleased\)$/m, `## v${next} (${today}, unreleased)`);
} else {
  nextChangelog = changelogText.replace(/^# Changelog\r?\n\r?\n/, `$&## v${next} (${today}, unreleased)\n\n`);
}

if (dryRun) {
  console.log(`bump (dry-run): ${current} -> ${next} (${today})`);
  process.exit(0);
}

await write('package.json', nextPkg);
await write('package-lock.json', nextLock);
await write('README.md', nextReadme);
await write('CHANGELOG.md', nextChangelog);
console.log(`bump: ${current} -> ${next} (${today})`);
