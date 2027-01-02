<p>
  <img src="https://img.shields.io/badge/version-0.0.80-8ABFFF" alt="Version 0.0.80">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License MIT"></a>
  <img src="https://img.shields.io/badge/platform-userscript%20%7C%20Chrome%20extension-1877F2" alt="Platform userscript or Chrome extension">
  <img src="https://img.shields.io/badge/for-Tampermonkey%20%7C%20Violentmonkey-00485B" alt="For Tampermonkey or Violentmonkey">
</p>

<p>
  <a href="https://ko-fi.com/X8K126YVER">
    <img height="42" src="https://storage.ko-fi.com/cdn/kofi2.png?v=3" alt="Buy me a coffee on Ko-fi" />
  </a>
</p>

# HushFacebook Web

HushFacebook Web removes ads and suggested posts from Facebook in a desktop browser. It also adds downloads, privacy switches and playback controls. Run it as a userscript or a Chrome extension. Both use the same code and follow the features in [Hushfacebook](https://github.com/SysAdminDoc/HushFacebook), the patch bundle for the Android app.

It's still early. The code is at 0.0.80, and [Releases](https://github.com/SysAdminDoc/HushFacebookWeb/releases/latest) has the newest published build, which can be a few versions behind. The [changelog](CHANGELOG.md) lists what changed in each version. [Feature parity](docs/feature-parity.md) explains how each Android patch carries over to the web.

## Install

There are two ways to run it. They share every feature, so pick one, not both.

### As a userscript

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/) in a desktop browser. The bundle targets Chrome or Edge 120 or newer, Firefox 128 or newer, and Safari 17 or newer. Chrome has passed the full live checks. Both managers have passed startup checks on Firefox's signed-out page.
2. In Chrome 138 or newer, open the manager's extension details and turn on **Allow User Scripts**. Chrome won't run any userscript without it.
3. Open [hushfacebook-web.user.js](https://github.com/SysAdminDoc/HushFacebookWeb/releases/latest/download/hushfacebook-web.user.js) and your manager will offer to install it. It checks for updates on its own. If Chrome only downloads the file, copy the link and paste it into the manager's dashboard instead (Tampermonkey: Utilities, Install from URL; Violentmonkey: the + button, Install from URL).

### As a Chrome extension

Works in Chrome, Edge, Brave and other Chromium browsers from version 120, with no userscript manager and no Allow User Scripts switch to find. Older ones won't load it. It's been checked in Chrome 120 itself and in current Chrome.

1. Download `hushfacebook-web-extension.zip` from a release and unzip it somewhere you'll keep it.
2. Open `chrome://extensions` (`edge://extensions` in Edge) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped folder.

0.0.4 is the first release with the extension zip. You can also build it yourself (below) and load `dist/extension`.

### In Firefox

The build also makes a Firefox copy of the extension, for Firefox 128 or newer. Mozilla hasn't signed it yet, so Firefox keeps it only until you close the browser.

1. Build it yourself (below), which gives you `dist/extension-firefox`.
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on**.
3. Pick `manifest.json` in that folder.

A loaded-unpacked extension can't update itself, so once a day it asks GitHub for the latest release. When there's a newer one, the toolbar button shows NEW, Facebook shows a one-time note, and General in the settings says how to update: unzip the new release over the same folder and click Reload on the extensions page. Your settings stay. General also says when a check last worked, and Check now asks GitHub right away. A check that can't reach GitHub tries again in 15 minutes, then less and less often. Without a newer release, the button shows how many posts were hidden in that tab instead (General turns that off). The extension asks for storage (your settings), downloads (saving photos and videos), alarms (the release check) and the tab you click its button on. In Chrome it also asks for offscreen and for fbcdn.net, Facebook's file server, so it can fetch the photos and videos you save by itself, outside Facebook's page. It runs only on facebook.com and in Instant Games frames. Besides Facebook's file server, the only place it contacts is GitHub's release API.

Unzipping over the same folder keeps everything it remembers, down to your video speed. The browser ties an unpacked extension's storage to its folder, though. Load it from another folder, or remove it and load it again, and it starts from scratch. So before you move or remove it, click **Back up settings** in General and then restore that file in the new copy. Moving from the userscript works the same way. Back up in the userscript's settings, turn the userscript off in your manager, and restore the file in the extension. A backup holds your choices only. Seen posts, saved video spots, speed and volume stay behind.

## Settings

<img src="assets/screenshots/top-bar-gear.png" width="320" alt="The gear HushFacebook Web adds to the right end of Facebook's top bar, left of the menu, Messenger and Notifications buttons">

Press and hold the Facebook logo at the top left to open settings. You can also click the gear in Facebook's top bar, next to Messenger and Notifications, or use the HushFacebook Web row in the menu under your profile picture. Your userscript manager's menu has a settings entry too, and in the extension the toolbar button opens them from any tab.

Settings open on Overview, with the Quick setups at the top and a tile for every page. Pages follow what you want done, so every ad switch is on Ads and promotions whether the ad shows up in Home, Reels, search or Marketplace. That page leads the sidebar, followed by Feed, Video, Comments, Privacy, Downloads, Appearance and Around Facebook, with General and Diagnostics at the bottom. The sidebar and each tile show how many of that page's switches are on. A page with more than one group gives each its own labeled box (Video has Playing, Controls, Reels and stories, and After you watch). Changes save as you make them, and every switch explains what it does. Pages skip the big heading and start with their switches. On a narrow screen the pages turn into a row you can scroll sideways, and it keeps the one you're on in view. If you'd rather not have the gear in the top bar, turn it off under Around Facebook or General.

**Find a setting** at the top searches every row as you type, including General, its buttons and nested choices. Page and group names count too, so typing "controls" lists every video control. The controls work in the results, and each result's link (Video › Controls, say) lands on the control you searched for. The switch marked On beside the search pauses the script. If Home or a group's feed is still loading after about 20 seconds, a notice offers to pause it for that tab only, so you can see whether it's the cause, and Turn back on undoes that. Stop these warnings on that notice, or the switch in General, turns the notice off. When a choice needs a reload, a Reload row appears and brings you back to the same settings page afterward.

The Quiet and Privacy Quick setups say how many of their switches are already on before you use them. Reset to defaults sits beside them, the same as the button in General, and says how many settings it would put back. General backs up and restores a settings file up to 1 MB and opens a filled problem report on GitHub. The Ko-fi link is there too. Each Facebook account gets its own set of settings. If the extension can't reach its saved settings, Overview and General keep a Retry notice visible until they load.

Quick setups and a full settings restore offer Undo at the top of Overview, and in General, until another change replaces it. Backups include valid choices still waiting to save. Private windows keep seen posts, video spots, watched history, speed and volume in that tab. A photo or video the extension saves there doesn't stay in the normal window's downloads list. Managers that can't report the window's privacy context use the same temporary activity storage. Saved settings still apply, but a setting you change in a private window may not outlast it (Tampermonkey keeps it only until that window closes).

General offers to move or delete activity saved before accounts were kept apart. Tampermonkey and Violentmonkey retry failed saves automatically, and Undo stays available if recovery still fails. Restoring that activity preserves a newer value saved in another tab.

If tabs import different copies at the same time, both stay saved and a notice explains the conflict. Retry the action in General to use its recovery copy.

The extension waits for the browser to confirm each settings change. If a save fails, the last saved choice keeps running while your new choice stays visible as a draft, and General offers Retry. Changes from two tabs merge by setting. When both tabs change the same setting, the request the extension accepts last wins.

During extension startup, recognized story views, watch reports, usage logs, ad reports, read receipts and typing signals wait briefly for saved privacy choices. If storage can't be confirmed, those operations stay on the device and General shows Retry. Unrelated traffic isn't delayed.

Settings are available in English, Russian, Arabic and Traditional Chinese (Taiwan). Pick one under General, Language. Arabic turns the panel right to left. The translations haven't been reviewed by native speakers yet, so corrections are welcome. The same list has two test layouts. One stretches every phrase so text that gets cut off stands out, and the other mirrors the panel right to left. Facebook's own language doesn't change it, and Reset to defaults keeps it. The log and Copy report stay in English, so a report reads the same whoever gets it.

To help translate, copy [translations/template.json](translations/template.json) and write your language over the English on the right of each line. [translations/ru.json](translations/ru.json) shows a finished one. Keep words in braces like `{count}` exactly as they are. Phrases with a number have a `one` and an `other` form, and you can add the other forms your language uses (`zero`, `two`, `few`, `many`). Then open a pull request, or attach the file to an issue.

<p>
  <img src="assets/screenshots/panel-overview.jpg" width="49%" alt="Settings Overview with the Quick setups and a tile for each page showing how many of its switches are on">
  <img src="assets/screenshots/panel-feed.jpg" width="49%" alt="The Feed page starting with its switches, grouped under labeled headings, while the sidebar counts how many are on">
</p>

### What it can do

Most switches start off. The four Hide sponsored switches start on, and so do Hide suggested posts, Hide People you may know, both link switches, Keep posts you hide hidden and Show progress while posts load. So do the ones that only add a button or a link: photo, reel and story downloads, View profile on Marketplace sellers, and Settings in your account menu.

- **News feed:** Hide sponsored posts, Hide suggested posts, Hide People you may know, Hide reel rows in the feed, Hide Stories tray, Hide Friend requests on Home, Hide the post box on groups and profiles, Hide posts by words, Highlight posts by words or people, Hide seen posts, Hide old posts (page mode), Keep posts you hide hidden, Hide repeats of a post already on the page, Hide AI-detected posts, Show full post dates, Keep your place in the feed, Load more posts ahead, Show progress while posts load, Hide Follow and Join buttons, Hide counts, Expand long posts.
- **Reels:** Hide sponsored reels, Don't send watch history, Clean up Reels, Stop reels from looping (pause at the end, or go on to the next reel), Hold a reel for 2x (or 1.5x, 2.5x or 3x).
- **Search and Marketplace:** Hide sponsored search results, Don't save search history, Hide sponsored Marketplace listings, Filter Marketplace listings (Ships to you, age, placeholder prices, price range, places, shared or Marketplace-only word lists, ones you've opened), View profile on Marketplace sellers, Marketplace only.
- **Messages and privacy:** Hide read receipts, Hide typing indicator, Freeze last active, Hide that you're writing a comment, View stories anonymously, Hold back usage logs, Block ad telemetry, Sanitize sharing links, Skip Facebook's link redirect, Trim the share menu, Copy clean link in post menus, Open Messenger as a full page, Select all chats (with Archive for the chats you tick). (The typing switch can't reach end-to-end encrypted chats, and on those Hide read receipts holds back only what it can see.)
- **Comments:** Default comment order, Show every reply, Keep your place in comments, Go to the comment a link points to, Hide GIF and sticker buttons, Hide the video comment box, Tag suggestions only after @, Show comments as written, Hide when others are writing a comment.
- **Notifications and navigation:** Hide kinds of notifications, Keep your Notifications filter, Following feed on Home, Open on a chosen tab, Hide tabs, Pin tabs (page mode), Hide tab badges, Hide the New message button.
- **Downloads:** Download any photo, video, reel or story, or just a video's sound as an .m4a file. Download in post menus adds Download to the top of a post's three-dot menu too. Download beside Share puts a Download button after Share under posts. Export lists saves the people and Pages you follow, your friends, followers, blocked list or saved items as a .txt or .csv file. A video Facebook only streams gets put together from its picture and sound right in the browser. Saved photos leave out the ID Facebook writes into its photos (a code starting with FBMD), and the picture itself isn't touched. Tampermonkey opens a tab of its own the first time you save a video (or a photo it couldn't fetch first), asking to allow downloads. If you close it instead of clicking Ok, the file still saves.
- **Playback:** Tap to play, Pause feed videos after they leave view, Turn off HDR brightness, Resume long videos, Keep your video speed, Remember your volume, Picture-in-picture button, Frame step buttons, Remember what you watch, Hide suggested videos under a video, Keep video controls on screen, Default video quality, Stop stories moving on.
- **Appearance:** Force dark mode, Calm theme (softer light and dark colors, four palettes), AMOLED black theme, Accent color, Use the system font, Use your computer's emoji, Turn off screen transitions, Hide active status dots, Plainer pages (colored posts as plain text, no story rings, no line under names on friends lists), Hide parts of the page (point at a box outside the feed and it stays hidden on that kind of page, with Show again for each one), Wider feed on Home (up to full width), Hide the footer links, Screenshot mode, Custom CSS.
- **Meta's other products:** Hide Menu promotions, Hide Meta upsells, Hide Facebook's own cards and tips, Block Instant Games ads (experimental: it answers supported ad requests with the game's usual no-ad response, so rewards that need an ad won't be earned, and it needs manager storage and page mode).
- **Menu:** Settings in your account menu.

## How it works

Facebook loads its feed as data, both inline with the page and in the background as you scroll. Hush removes recognized ads and suggestions from that data before Facebook renders them. Page checks cover server-rendered units too.

Some things can only be done on the page itself, like download buttons or hiding a menu item. Those use the parts of Facebook's markup that change least.

Downloads request only the photo or video you choose to save. The userscript leaves updates to your userscript manager, which checks the release on GitHub on its own schedule. The extension asks GitHub once a day whether a newer release is out and only tells you. It never installs anything itself. If a manager has no storage of its own, the script falls back to the page's storage, where Facebook can see the key names and clear them.

Copy report in Diagnostics copies your versions, browser name, which switches are on, the choices you changed, counts, rule names and error names. It leaves out your filter words and other text settings, text from Facebook, addresses, ids and log details, and posts get new labels in every report. A settings backup is a separate file with everything in it, filter words included, so keep that one to yourself.

Watched history merges additions from other tabs and keeps older entries during a slow startup. If a history save fails, Playback offers Retry saving the watched list. Clear keeps older pending entries from coming back. Streamed video downloads stop when picture and sound exceed 750 MB combined. Choose a lower quality if a video doesn't fit.

Seen posts also merge across tabs. If a save fails, News feed offers Retry saving seen posts. Forget all seen posts keeps an older pending save from bringing the list back.

Pause feed videos after they leave view is off by default in Playback. On Home and group feeds, it pauses a video after it stays fully out of view for a second. Scrolling back doesn't start it. Opened posts, Reels and stories keep their usual playback, as do fullscreen and picture-in-picture players.

If Facebook stays on loading skeletons, open General and choose Open problem report. Include the full console stack, the Hush version, your browser and userscript manager versions, and the other Facebook tools you have enabled.

If another tool prevents the network hooks from starting, settings and page cleanup still open. Diagnostics names the protection that's unavailable, and features that need those hooks stay off.

## Building it yourself

You need Node 24.24.0 or a newer 24.x, or Node 26.15.1 or a newer 26.x. Those are the [patched Node 24](https://nodejs.org/en/blog/release/v24.24.0) and [Node 26](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability) releases from December 2026, and either line builds the same files. `.nvmrc` pins 24.24.0 for version managers.

```
npm ci
npm run build
```

That writes `dist/hushfacebook-web.user.js`, which you open in your userscript manager to install, plus the extension unpacked in `dist/extension` and zipped as `dist/hushfacebook-web-extension.zip`, and its Firefox copy in `dist/extension-firefox`. `npm test` runs the tests and `npm run check` runs the lint and version checks. [CONTRIBUTING.md](CONTRIBUTING.md) explains how the code is laid out.

For local browser regression checks, run `npx playwright install chromium firefox` once, then `npm run test:browser`. It checks synthetic fixtures in both browsers without a Facebook login or outbound requests. Signed-in release checks remain separate.

## Thanks

These projects showed what works on Facebook's site and what doesn't: [FB Clean my feeds](https://github.com/Artificial-Sweetener/facebook-clean-my-feeds), [Social Fixer](https://www.socialfixer.com/), [F.B. Purity](https://www.fbpurity.com/), uBlock Origin's Facebook filters, [Privacy Badger](https://github.com/EFForg/privacybadger) and [ClearURLs](https://github.com/ClearURLs/Rules). Some ad-label checks are adapted from FB Feed Filter under MIT. The Traditional Chinese (Taiwan) translation is by [xup61069](https://github.com/xup61069), and [AnonBOTpl](https://github.com/AnonBOTpl) taught Hide suggested posts the "Suggested for you" label. [Third-party notices](THIRD_PARTY_NOTICES.txt) list the included code and licenses. Settings navigation uses [Tabler Icons](https://github.com/tabler/tabler-icons) under MIT, and the re: lines in Hide posts by words run on [RE2JS](https://github.com/le0pard/re2js), also MIT. Two of Calm theme's palettes start from [Catppuccin](https://github.com/catppuccin/catppuccin) and [Nord](https://github.com/nordtheme/nord), both MIT.

## License

[MIT](LICENSE)
