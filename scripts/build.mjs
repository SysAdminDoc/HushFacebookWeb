// Bundles src/ into one readable userscript plus a small .meta.js for update checks, and the
// same source into a Chrome extension: dist/extension/ to load unpacked, and a zip of it.
// dist/extension-firefox/ holds the same files with Firefox's manifest.
// Greasy Fork and reviewers need readable code, so nothing is minified.

import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LOCALE_FILES } from '../src/core/i18n-catalogs.js';
import { assertUserscriptBudget, renderPackedCatalogsModule, tabIndent } from './lib/i18n-pack.mjs';
import { EXTENSION_ZIP } from './lib/release.mjs';
import { BUNDLE_TARGET, extensionManifest } from './manifest.mjs';
import { fileName, renderMetaBlock } from './meta.mjs';
import { zip } from './zip.mjs';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
const unpacked = new URL('extension/', dist);
const firefox = new URL('extension-firefox/', dist);
const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const meta = renderMetaBlock(pkg.version);
const kib = (text) => `${(Buffer.byteLength(text, 'utf8') / 1024).toFixed(1)} KiB`;

const templateCatalog = JSON.parse(await readFile(new URL('translations/template.json', root), 'utf8'));
const localeCatalogs = Object.fromEntries(
  await Promise.all(
    Object.entries(LOCALE_FILES).map(async ([locale, file]) => [
      locale,
      JSON.parse(await readFile(new URL(`translations/${file}`, root), 'utf8')),
    ]),
  ),
);
const packedCatalogsSource = renderPackedCatalogsModule(templateCatalog, localeCatalogs);

const compactTranslationsPlugin = {
  name: 'hfw-compact-translations',
  setup(buildApi) {
    buildApi.onLoad({ filter: /src[\\/]core[\\/]i18n-catalogs\.js$/ }, () => ({
      contents: packedCatalogsSource,
      loader: 'js',
    }));
  },
};

// The userscript target never uses the MV3 extension bridge; stub it out so bridge.js (~35 KiB)
// is not shipped in dist/hushfacebook-web.user.js.
const userscriptStubsPlugin = {
  name: 'hfw-userscript-stubs',
  setup(buildApi) {
    buildApi.onLoad({ filter: /src[\\/]core[\\/]extension\.js$/ }, () => ({
      contents: [
        "export const UPDATE_KEY = 'extensionUpdate';",
        "export const UPDATE_TOLD_KEY = 'extensionUpdate.told';",
        'export const extensionHost = () => null;',
        'export const availableUpdate = () => null;',
        'export const updateStatus = () => null;',
      ].join('\n'),
      loader: 'js',
    }));
    buildApi.onLoad({ filter: /src[\\/]core[\\/]bridge\.js$/ }, () => ({
      contents: [
        "export const EXTENSION_RELOADED = 'EXTENSION_RELOADED';",
        'export const extensionReloaded = () => false;',
      ].join('\n'),
      loader: 'js',
    }));
  },
};

await rm(dist, { recursive: true, force: true });
await mkdir(new URL('icons/', unpacked), { recursive: true });
await mkdir(new URL('icons/', firefox), { recursive: true });

const bundle = async (entry, { banner, target = 'userscript', globalName, compact = false } = {}) => {
  const plugins = [];
  if (compact) plugins.push(compactTranslationsPlugin);
  if (compact && target === 'userscript') plugins.push(userscriptStubsPlugin);
  return (await build({
    entryPoints: [fileURLToPath(new URL(entry, root))],
    bundle: true,
    format: 'iife',
    globalName,
    target: BUNDLE_TARGET,
    minify: false,
    charset: 'utf8',
    // /*! */ notices (third-party MIT code) go to the end of the script, once each.
    legalComments: 'eof',
    write: false,
    banner: banner ? { js: banner } : undefined,
    define: { __HFW_VERSION__: JSON.stringify(pkg.version), __HFW_TARGET__: JSON.stringify(target) },
    plugins,
  })).outputFiles[0].text;
};

const script = tabIndent(await bundle('src/main.js', { banner: meta, compact: true }));
const scriptBytes = assertUserscriptBudget(script);
await writeFile(new URL(`${fileName}.user.js`, dist), script);
await writeFile(new URL(`${fileName}.meta.js`, dist), meta);
console.log(`Built ${fileName}.user.js v${pkg.version} (${kib(script)}, ${scriptBytes} bytes)`);

const notice = `// HushFacebook Web v${pkg.version}. Source: https://github.com/SysAdminDoc/HushFacebookWeb\n`;
const parts = {
  'main.js': await bundle('src/main.js', { banner: notice, target: 'extension', compact: true }),
  'games-main.js': await bundle('src/games-main.js', { banner: notice, target: 'extension' }),
  'isolated.js': await bundle('extension/isolated.js', { banner: notice, target: 'extension' }),
  // Shared schema and history preludes, then the classic worker whose globals live checks call.
  'background.js': notice
    + await bundle('src/core/storage-schema.js', { globalName: 'HfwSchema' })
    + await bundle('src/core/watched.js', { globalName: 'HfwWatched' })
    + await bundle('src/core/seen.js', { globalName: 'HfwSeen' })
    + await readFile(new URL('extension/background.js', root), 'utf8'),
  'manifest.json': `${JSON.stringify(extensionManifest(pkg), null, 2)}\n`,
};
// Chrome alone fetches saves outside the page, in an offscreen document (Firefox has none).
const firefoxParts = { ...parts, 'manifest.json': `${JSON.stringify(extensionManifest(pkg, { browser: 'firefox' }), null, 2)}\n` };
parts['offscreen.js'] = await bundle('extension/offscreen.js', { banner: notice, target: 'extension' });
parts['offscreen.html'] = await readFile(new URL('extension/offscreen.html', root), 'utf8');
for (const [dir, files] of [[unpacked, parts], [firefox, firefoxParts]]) {
  for (const [name, text] of Object.entries(files)) await writeFile(new URL(name, dir), text);
  for (const icon of await readdir(new URL('assets/icons/', root))) {
    if (/^icon-(16|32|48|128)\.png$/.test(icon)) await copyFile(new URL(`assets/icons/${icon}`, root), new URL(`icons/${icon}`, dir));
  }
}

const files = [];
const walk = async (dir, prefix = '') => {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) await walk(new URL(`${entry.name}/`, dir), `${prefix}${entry.name}/`);
    else files.push({ name: `${prefix}${entry.name}`, data: await readFile(new URL(entry.name, dir)) });
  }
};
await walk(unpacked);
const packed = zip(files);
await writeFile(new URL(EXTENSION_ZIP, dist), packed);
console.log(`Built extension/, extension-firefox/ and ${EXTENSION_ZIP} v${pkg.version} (main.js ${kib(parts['main.js'])}, zip ${(packed.length / 1024).toFixed(1)} KiB)`);
