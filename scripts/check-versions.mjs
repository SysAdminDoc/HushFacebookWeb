// Fails when package-lock.json, README.md, CHANGELOG.md, or third-party notices disagree with package.json.

import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');
const pkg = JSON.parse(await read('package.json'));
const { version } = pkg;
const problems = [];

const lock = JSON.parse(await read('package-lock.json'));
if (lock.version !== version) problems.push(`package-lock.json says ${lock.version}, package.json says ${version}`);
if (lock.packages?.['']?.version !== version) {
  problems.push(`package-lock.json packages[""] says ${lock.packages?.['']?.version}, package.json says ${version}`);
}

const readme = await read('README.md');
const badge = readme.match(/img\.shields\.io\/badge\/version-([\d.]+)-/);
if (!badge) problems.push('README.md has no version badge');
else if (badge[1] !== version) problems.push(`README.md badge says ${badge[1]}, package.json says ${version}`);

const codeAt = readme.match(/The code is at ([\d.]+),/);
if (!codeAt) problems.push('README.md has no "The code is at <version>," line');
else if (codeAt[1] !== version) problems.push(`README.md "The code is at" says ${codeAt[1]}, package.json says ${version}`);

const changelog = await read('CHANGELOG.md');
// The heading has to end at the version, or v0.0.1 would pass on a v0.0.10 section.
const heading = new RegExp(`^## v${version.replaceAll('.', '\\.')}(?:\\s|$)`, 'm');
if (!heading.test(changelog) && !changelog.includes('## Unreleased')) {
  problems.push(`CHANGELOG.md has neither "## v${version}" nor "## Unreleased"`);
}

const re2jsVersion = pkg.dependencies?.re2js?.replace(/^[^\d]*/, '');
if (re2jsVersion) {
  for (const file of ['THIRD_PARTY_NOTICES.txt', 'src/core/filters/engine.js']) {
    const text = await read(file);
    const match = text.match(/RE2JS ([\d.]+)/);
    if (!match) problems.push(`${file} does not list an RE2JS version`);
    else if (match[1] !== re2jsVersion) problems.push(`${file} says RE2JS ${match[1]}, package.json says ${re2jsVersion}`);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`version check: ${problem}`);
  process.exit(1);
}
console.log(`version check: ${version} matches package-lock.json, README.md, CHANGELOG.md and notices`);
