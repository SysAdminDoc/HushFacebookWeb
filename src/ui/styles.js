// Shared colors also keep floating media controls in step with settings. Those float over photos
// and videos, so they keep this dark set on either theme, as Facebook's own video controls do.
export const uiTokens = `
  --base: #15191f; --mantle: #101419; --crust: #0d1117; --field: #0d1117; --toast: #262f3c; --toast-border: #3d4a5c;
  --surface0: #1a2029; --surface1: #303b4b;
  --text: #edf2f8; --subtext: #a6afbd; --accent: #8abfff; --accent-ink: #12263e; --placeholder: #8f97a4;
  --border: #2b333f; --selected: #1c3048; --control: #768599;
  --green: #a6e3a1; --red: #f38ba8; --peach: #fab387;
  --selected-border: #29415c; --rail: #2f4a66; --knob: #f4f9ff; --knob-border: #264e7f;
  --green-glow: #a6e3a126; --peach-glow: #fab38726; --peach-border: #6b4f33;
  --focus-ring: #8abfff40; --red-tint: #f38ba816; --peach-tint: #fab38714;
  --tile-top: #1c2633; --tile-hover: #1d2632; --tile-hover-border: #3b5674;
  --shadow-sm: #0004; --shadow: #0005; --shadow-md: #0006; --shadow-lg: #0008; --backdrop: #0b0e13cc;
`;

// The panel on Facebook's light mode (page-theme.js). Text on every surface it sits on reads at
// 4.5:1 or better, and the controls' edges at 3:1 (tests/styles.test.js checks both).
export const uiLightTokens = `
  --base: #ffffff; --mantle: #f5f6f8; --crust: #eef0f3; --field: #ffffff; --toast: #ffffff; --toast-border: #cdd3db;
  --surface0: #f7f8fa; --surface1: #dde2e8;
  --text: #1c1e21; --subtext: #59616d; --accent: #0b5cd6; --accent-ink: #ffffff; --placeholder: #626a76;
  --border: #d9dde3; --selected: #e6effc; --control: #7d8794;
  --green: #1f8a3e; --red: #b5223f; --peach: #9a5200;
  --selected-border: #b8cff0; --rail: #b8cff0; --knob: #ffffff; --knob-border: #0a4fb8;
  --green-glow: #1f8a3e26; --peach-glow: #9a520026; --peach-border: #e0b98a;
  --focus-ring: #0b5cd633; --red-tint: #b5223f0d; --peach-tint: #9a52000a;
  --tile-top: #eef4fd; --tile-hover: #f0f5fc; --tile-hover-border: #a9c4ec;
  --shadow-sm: #0000001f; --shadow: #00000024; --shadow-md: #00000029; --shadow-lg: #0000002e; --backdrop: #f0f2f5cc;
`;

export const panelCss = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.root {
  ${uiTokens}
  color-scheme: dark;
  font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--text);
  --flip: 1;
}
.root[data-theme="light"] { ${uiLightTokens} }
.root[data-theme="light"], .root[data-theme="light"] .dialog { color-scheme: light; }
/* Right to left: start and end swap sides, and a switch's knob slides the other way. The gear
   follows Facebook's top bar, which mirrors on its own. */
.root[dir="rtl"] { --flip: -1; }
button, input, select, textarea { font: inherit; color: inherit; -webkit-tap-highlight-color: transparent; }
button { cursor: pointer; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
svg { flex: none; }
/* The gear sits with the round buttons in Facebook's top bar: their size, and their colors through
   Facebook's own variables, which reach in here (themes included), with the panel's 12 px corners
   instead of a circle. The fallbacks are for a page that doesn't set them. launcher-place.js puts
   it beside them. */
.launcher {
  position: fixed; z-index: 2147483000; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 12px;
  display: grid; place-items: center; color: var(--primary-icon, var(--text));
  background: var(--secondary-button-background, var(--surface1));
}
.launcher:hover { background-image: linear-gradient(var(--hover-overlay, #ffffff1a), var(--hover-overlay, #ffffff1a)); }
.launcher:active { background-image: linear-gradient(var(--press-overlay, #ffffff33), var(--press-overlay, #ffffff33)); }
/* 22 px, since the gear leaves more margin in its box than Facebook's icons do in their 20. */
.launcher svg { width: 22px; height: 22px; fill: currentColor; fill-rule: evenodd; }
/* Unseen while a fresh page draws its bar, so it doesn't flash in the corner first. */
.launcher[data-place="wait"] { visibility: hidden; }
/* A page without the bar: floating over the bottom-left corner, like Facebook's own floating
   buttons. */
.launcher[data-place="corner"] { left: 12px; bottom: 12px; background-color: var(--secondary-button-background-floating, var(--base)); box-shadow: 0 2px 12px var(--shadow-md); }
.launcher[hidden] { display: none; }
/* The ring sits on Facebook's bar, so a halo in the field color fills the gap between them. */
.launcher:focus-visible { outline-offset: 2px; box-shadow: 0 0 0 2px var(--crust); }
.launcher[data-place="corner"]:focus-visible { box-shadow: 0 0 0 2px var(--crust), 0 2px 12px var(--shadow-md); }
.dialog {
  width: min(1180px, calc(100vw - 48px)); height: min(900px, calc(100dvh - 64px));
  max-width: none; max-height: none; padding: 0; margin: auto; overflow: hidden;
  display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
  font: inherit; color: inherit; color-scheme: dark;
  background: var(--base); border: 1px solid var(--border); border-radius: 12px;
  box-shadow: 0 24px 80px var(--shadow-lg);
}
.dialog[open] { animation: dialog-in 0.16s ease-out; }
.dialog:not([open]) { display: none; }
/* Chrome before 122 and Safari before 17.4 don't pass variables down to ::backdrop. */
.dialog::backdrop { background: var(--backdrop, #0b0e13cc); backdrop-filter: blur(6px); }
header { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding-block: 12px; padding-inline: 20px 16px; border-bottom: 1px solid var(--border); background: var(--mantle); }
.brand { min-width: 0; display: flex; align-items: center; gap: 12px; }
.brand-icon { width: 40px; height: 40px; flex: none; display: grid; place-items: center; border-radius: 10px; background: var(--selected); border: 1px solid var(--selected-border); }
.brand-icon svg { width: 22px; height: 22px; fill: var(--accent); }
.brand-copy { min-width: 0; display: grid; }
header h2 { margin: 0; font-size: 18px; line-height: 22px; font-weight: 650; letter-spacing: -0.2px; white-space: nowrap; }
.brand-subtitle { color: var(--subtext); font-size: 12px; line-height: 16px; }
.header-actions { flex: none; display: flex; align-items: center; gap: 10px; }
/* The power switch and its state share one control: green dot and On, or a peach dot and Paused. */
.power { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding-block: 4px; padding-inline: 12px 6px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface0); cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease; }
.power:hover { border-color: var(--tile-hover-border); background: var(--tile-hover); }
.power-dot { flex: none; width: 8px; height: 8px; border-radius: 4px; background: var(--green); box-shadow: 0 0 0 3px var(--green-glow); }
.power[data-state="paused"] { border-color: var(--peach-border); }
.power[data-state="paused"]:hover { border-color: var(--peach); }
.power[data-state="paused"] .power-dot { background: var(--peach); box-shadow: 0 0 0 3px var(--peach-glow); }
.power-state { font-size: 13px; font-weight: 600; white-space: nowrap; }
.power .switch { margin: 0; }
.icon-button { border: 1px solid var(--border); background: transparent; width: 40px; height: 40px; border-radius: 10px; display: grid; place-items: center; transition: background 0.15s ease, border-color 0.15s ease; }
.icon-button:hover { background: var(--surface0); border-color: var(--control); }
.icon-button:active { background: var(--surface1); }
.icon-button:focus-visible { outline-offset: 2px; }
.icon-button svg { width: 20px; height: 20px; color: var(--subtext); transition: color 0.15s ease; }
.icon-button:hover svg { color: var(--text); }
.body { display: grid; grid-template-columns: 252px minmax(0, 1fr); min-height: 0; }
nav { padding: 16px 10px; background: var(--mantle); border-inline-end: 1px solid var(--border); overflow: auto; overscroll-behavior: contain; }
.nav-label { margin: 4px 12px 8px; color: var(--subtext); font-size: 11px; font-weight: 650; letter-spacing: 1.4px; text-transform: uppercase; }
.nav-icon { width: 20px; height: 20px; }
nav button {
  position: relative; display: flex; align-items: center; gap: 12px; width: 100%; min-height: 40px; text-align: start;
  border: 1px solid transparent; background: transparent; padding-block: 7px; padding-inline: 11px 10px; margin-block: 1px;
  border-radius: 8px; color: var(--subtext); font-size: 15px; line-height: 20px;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
nav button:hover { background: var(--surface0); color: var(--text); }
nav button:active { background: var(--surface1); }
nav button[aria-current="page"] { background: var(--selected); border-color: var(--selected-border); color: var(--text); font-weight: 600; }
nav button[aria-current="page"] .nav-icon { color: var(--accent); }
nav button[aria-current="page"]::before { content: ""; position: absolute; inset-block: 8px; inset-inline: -11px auto; width: 3px; border-radius: 4px; background: var(--accent); }
nav button:focus-visible { outline-offset: -3px; }
.nav-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* How many of the page's switches are on. */
.nav-count { flex: none; min-width: 24px; padding: 0 7px; border-radius: 6px; background: var(--surface1); color: var(--text); font-size: 12px; line-height: 20px; font-weight: 600; text-align: center; font-variant-numeric: tabular-nums; }
nav button[aria-current="page"] .nav-count { background: var(--accent); color: var(--accent-ink); }
nav hr { border: 0; border-top: 1px solid var(--border); margin: 12px 12px; }
.search-field { position: relative; flex: 1 1 300px; max-width: 460px; min-width: 120px; }
.search-field .nav-icon { position: absolute; inset-inline-start: 12px; top: 10px; pointer-events: none; color: var(--subtext); width: 20px; height: 20px; transition: color 0.15s ease; }
.search-field:focus-within .nav-icon { color: var(--accent); }
.search {
  display: block; box-sizing: border-box; width: 100%; margin: 0; padding-block: 9px; padding-inline: 42px 40px;
  background: var(--field); border: 1px solid var(--control); border-radius: 10px; font-size: 14px; line-height: 20px;
  text-overflow: ellipsis; transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.search:hover { border-color: var(--tile-hover-border); }
/* The panel's own clear button replaces the browser's, which Chrome shows only on focus. */
.search::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; display: none; }
.search-clear { position: absolute; inset-inline-end: 6px; top: 50%; transform: translateY(-50%); width: 28px; height: 28px; display: grid; place-items: center; margin: 0; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--subtext); cursor: pointer; transition: background 0.15s ease, color 0.15s ease; }
.search-clear:hover { background: var(--surface0); color: var(--text); }
.search-clear:focus-visible { outline-offset: -2px; }
.search-clear[hidden] { display: none; }
.search-field .search-clear .nav-icon { position: static; width: 16px; height: 16px; color: inherit; }
.search:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus-ring); }
.search::placeholder { color: var(--placeholder); opacity: 1; text-overflow: ellipsis; }
.result { padding: 14px 0; border-top: 1px solid var(--border); }
.result:first-child { border-top: 0; }
.result > .card { border: 0; padding: 8px 0 0; }
.result-section {
  display: block; margin: 0; padding: 0; min-height: 24px; border: 0; background: none; cursor: pointer; text-align: start;
  color: var(--accent); font-size: 12px; font-weight: 600; letter-spacing: 0.4px; text-transform: uppercase;
}
.result-section:hover { text-decoration: underline; }
main { min-width: 0; overflow: auto; overscroll-behavior: contain; padding: 24px 32px 40px; scrollbar-gutter: stable; overflow-wrap: anywhere; }
/* The page title is for screen readers only, so whatever follows it starts at the top. */
main > .visually-hidden:first-child + * { margin-top: 0; }
.search-count { margin: 0 0 10px; padding-inline: 4px; color: var(--subtext); font-size: 13px; line-height: 20px; font-variant-numeric: tabular-nums; }
.reload-card + .search-count, .reload-card + .empty { margin-top: 20px; }
.reload-card { display: flex; align-items: center; justify-content: space-between; gap: 20px; margin: 20px 0 0; padding: 12px 16px; background: var(--selected); border: 1px solid var(--accent); border-radius: 12px; }
.reload-card .text { min-width: 0; }
.reload-card .button { flex: none; }
/* A page's groups: a small heading over a box of rows. */
.group { margin-top: 24px; }
.group-title { margin: 0 0 8px; padding-inline: 4px; color: var(--subtext); font-size: 12px; line-height: 16px; font-weight: 650; letter-spacing: 0.8px; text-transform: uppercase; }
.group-desc { margin: -2px 0 12px; padding-inline: 4px; color: var(--subtext); font-size: 14px; line-height: 21px; }
.settings-group { padding: 0 20px; background: var(--surface0); border: 1px solid var(--border); border-radius: 12px; }
.settings-group:has(> .save-recovery), .settings-group:has(> [data-key="storage-recovery"]) { border-color: var(--red); box-shadow: inset calc(var(--flip) * 3px) 0 0 var(--red); }
.settings-group:has(> .reset-undo), .settings-group:has(> .hidden-count.has-hidden) { border-color: var(--selected-border); box-shadow: inset calc(var(--flip) * 3px) 0 0 var(--accent); }
.settings-group:has(> .hidden-count) { padding: 0; }
.card { padding: 16px 0; border-top: 1px solid var(--border); }
.card:first-child { border-top: 0; }
.card:last-child { border-bottom: 0; }
.hidden-count { display: flex; align-items: center; justify-content: space-between; gap: 14px 24px; flex-wrap: wrap; padding: 16px 20px; border-radius: 12px; }
.hidden-count:focus-visible { outline-offset: 2px; border-radius: 12px; }
.hidden-copy { flex: 1 1 240px; min-width: 0; }
.hidden-count .actions { margin-top: 0; flex: none; }
a.card { display: flex; align-items: center; justify-content: space-between; gap: 16px; color: inherit; text-decoration: none; }
a.card .text { flex: 1; min-width: 0; }
.link-external { flex: none; width: 16px; height: 16px; color: var(--subtext); transition: color 0.15s ease, transform 0.15s ease; }
.link-card:hover .title { color: var(--accent); text-decoration: underline; }
.link-card:hover .link-external { color: var(--accent); transform: translateX(calc(var(--flip) * 2px)); }
.row { display: flex; align-items: flex-start; gap: 24px; }
.row .text { flex: 1; min-width: 0; }
.title { font-size: 15px; line-height: 22px; font-weight: 600; }
.desc { color: var(--subtext); font-size: 13px; line-height: 20px; margin-top: 3px; max-width: 72ch; }
/* More and Less read as a link at the end of a row's help. */
.more { display: inline; margin: 0; padding: 0 2px; border: 0; border-radius: 4px; background: none; color: var(--accent); font-weight: 600; white-space: nowrap; }
.more:hover { text-decoration: underline; }
.more:focus-visible { outline-offset: 1px; }
.note { color: var(--peach); font-size: 13px; line-height: 19px; margin-top: 6px; }
.unavailable .title { color: var(--subtext); }
.options { margin: 14px 0 2px; padding-block: 2px; padding-inline: 14px 0; border-inline-start: 2px solid var(--rail); display: grid; gap: 12px; }
.options-note { margin: 0; color: var(--subtext); font-size: 13px; line-height: 19px; }
.options label { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; min-width: 0; color: var(--subtext); font-size: 14px; line-height: 21px; }
.options .option-toggle { flex-wrap: nowrap; justify-content: space-between; gap: 14px; }
.option-toggle .switch { order: 1; }
.option-toggle span { min-width: 0; }
.field { min-width: 0; }
.field-error { color: var(--red); font-size: 13px; line-height: 19px; margin: 6px 0 0; }
.options [aria-invalid="true"] { border-color: var(--red); background: var(--red-tint); }
.options select, .options input[type="text"], .options input[type="number"], .options textarea {
  min-width: 0; max-width: 100%; background: var(--field); border: 1px solid var(--control); border-radius: 8px; padding: 8px 12px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.options select:hover:not(:disabled), .options input[type="text"]:hover:not(:disabled), .options input[type="number"]:hover:not(:disabled), .options textarea:hover:not(:disabled) { border-color: var(--tile-hover-border); }
.options select:focus:not(:disabled), .options input[type="text"]:focus:not(:disabled), .options input[type="number"]:focus:not(:disabled), .options textarea:focus:not(:disabled) { border-color: var(--accent); box-shadow: 0 0 0 3px var(--focus-ring); }
.options select { flex: 0 1 auto; width: auto; min-width: min(180px, 100%); max-width: min(360px, 100%); text-overflow: ellipsis; }
.options input[type="text"] { width: min(100%, 260px); }
.options input[type="text"][maxlength="7"] { width: min(100%, 128px); }
.options input[type="number"] { width: 110px; }
.options label:has(> textarea) { flex-direction: column; align-items: stretch; gap: 8px; }
.options textarea { display: block; width: 100%; resize: vertical; min-height: 88px; line-height: 1.5; }
/* Example lines lean, so they don't pass for entries already saved. Arabic and Chinese have no
   italic of their own, so they keep upright letters. */
.options textarea::placeholder, .options input::placeholder { color: var(--placeholder); opacity: 1; font-style: italic; }
.options :is(textarea, input):is(:lang(ar), :lang(zh))::placeholder { font-style: normal; }
.options textarea.code { font-family: ui-monospace, Consolas, Menlo, monospace; font-size: 13px; white-space: pre; tab-size: 2; }
/* Toggle switch: a squared track and knob on the panel's radius scale (no pill). The knob's dark outline keeps a 3:1
   boundary against the blue track. */
.switch { appearance: none; flex: none; width: 44px; height: 24px; margin: 0; border: 1px solid var(--control); border-radius: 6px; background: var(--surface1); position: relative; cursor: pointer; transition: background 0.15s ease, border-color 0.15s ease, filter 0.15s ease; }
.switch:hover:not(:disabled):not([aria-disabled="true"]) { border-color: var(--accent); }
.row > .switch { margin-top: 1px; }
.switch::after { content: ""; position: absolute; top: 2px; inset-inline-start: 2px; width: 18px; height: 18px; border-radius: 4px; background: var(--subtext); border: 1px solid transparent; transition: transform 0.15s ease, background 0.15s ease; }
.switch:checked { background: var(--accent); border-color: var(--accent); }
.switch:checked:hover:not(:disabled):not([aria-disabled="true"]) { filter: brightness(1.06); }
.switch:checked::after { transform: translateX(calc(var(--flip) * 20px)); background: var(--knob); border-color: var(--knob-border); }
.switch:disabled, .switch[aria-disabled="true"] { opacity: 0.55; cursor: not-allowed; }
/* Overview's tiles: Quick setups across the top, then one per page. */
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
.setup-tiles { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.card > .setup-tiles { margin-top: 14px; }
.tile { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface0); color: inherit; font: inherit; text-align: start; }
.tile-title { display: flex; align-items: center; font-size: 15px; line-height: 21px; font-weight: 600; }
.tile-desc { color: var(--subtext); font-size: 13px; line-height: 19px; }
.tile-count { color: var(--subtext); font-size: 12px; line-height: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
.tile-count.some { color: var(--accent); }
.setup-tile { background: linear-gradient(180deg, var(--tile-top), var(--surface0)); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.setup-tile:hover { border-color: var(--tile-hover-border); box-shadow: 0 4px 12px var(--shadow-sm); }
.setup-tile.reset { background: var(--surface0); }
.setup-tile .tile-desc { flex: 1; }
.tile-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin-top: 6px; }
.tile-foot .button { min-height: 36px; min-width: 0; padding: 6px 16px; }
.page-tile { flex-direction: row; align-items: stretch; gap: 14px; cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease; }
.page-tile:hover { border-color: var(--tile-hover-border); background: var(--tile-hover); transform: translateY(-1px); box-shadow: 0 4px 12px var(--shadow-sm); }
.page-tile:active { transform: none; box-shadow: none; }
.tile-icon { flex: none; width: 40px; height: 40px; display: grid; place-items: center; border-radius: 10px; background: var(--selected); border: 1px solid var(--selected-border); color: var(--accent); }
.tile-copy { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.page-tile .tile-count { margin-top: auto; padding-top: 4px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.new-dot { position: relative; display: inline-block; flex: none; width: 8px; height: 8px; margin-inline-start: 8px; border-radius: 4px; background: var(--accent); vertical-align: middle; }
nav button .new-dot { margin-inline-start: 0; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
.actions:empty { display: none; }
.links { list-style: none; margin: 16px 0 0; padding-block: 0; padding-inline: 0 4px; max-height: 320px; overflow-y: auto; border-top: 1px solid var(--border); }
.links li { display: flex; flex-direction: column; padding: 8px 8px; border-bottom: 1px solid var(--border); min-width: 0; border-radius: 6px; transition: background 0.12s ease; }
.links li:hover { background: var(--mantle); }
.links a { color: var(--accent); text-decoration: none; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.links a:hover { text-decoration: underline; }
.links .detail { color: var(--subtext); font-size: 13px; line-height: 20px; }
.links .link-label { font-weight: 600; overflow-wrap: anywhere; }
.links li.with-action { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; align-items: center; }
.links li.with-action > .link-action { grid-column: 2; grid-row: 1 / span 2; min-height: 34px; min-width: 0; padding: 4px 12px; font-size: 13px; }
.links-empty { margin-top: 12px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--mantle); color: var(--subtext); font-size: 13px; line-height: 20px; }
.button { min-height: 40px; min-width: min(96px, 100%); max-width: 100%; border: 1px solid var(--control); background: transparent; padding: 8px 18px; border-radius: 8px; font-size: 14px; font-weight: 500; transition: background 0.15s ease, border-color 0.15s ease, filter 0.15s ease, transform 0.1s ease; }
.button:hover { background: var(--surface1); border-color: var(--tile-hover-border); }
.button:active:not(:disabled) { transform: translateY(1px); }
a.button { display: inline-flex; align-items: center; text-decoration: none; color: inherit; }
.button.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
.button.primary:hover { filter: brightness(1.08); border-color: var(--accent); }
.button:disabled, .options select:disabled, .options input:disabled, .options textarea:disabled { opacity: 0.55; cursor: not-allowed; }
.button:not(.primary):disabled:hover { background: transparent; border-color: var(--control); }
.button.primary:disabled:hover { filter: none; }
/* After :disabled, so a busy button that's also off shows it's working. */
.button[aria-busy="true"] { cursor: progress; }
footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 40px; padding: 8px 20px; border-top: 1px solid var(--border); color: var(--subtext); background: var(--mantle); font-size: 12px; }
.footer-version { font-variant-numeric: tabular-nums; }
.save-state[data-state="saving"] { color: var(--peach); }
.save-state[data-state="error"] { color: var(--red); font-weight: 600; }
.save-recovery .title { color: var(--red); }
.reset-undo { border-color: var(--accent); }
.diagnostic-summary { margin-top: 0; }
.diagnostic-card { padding: 16px 20px; background: var(--surface0); border: 1px solid var(--border); border-radius: 12px; }
.diagnostic-card .actions { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border); }
.summary-title, .subheading { margin: 0 0 8px; padding-inline: 4px; color: var(--subtext); font-size: 12px; line-height: 16px; font-weight: 650; letter-spacing: 0.8px; text-transform: uppercase; }
dl { display: grid; grid-template-columns: minmax(160px, 0.8fr) minmax(0, 1.2fr); gap: 0; margin: 0; font-size: 14px; line-height: 21px; }
dt, dd { padding: 9px 0; }
dt { padding-inline-end: 24px; color: var(--subtext); font-weight: 500; }
dt:first-of-type, dd:first-of-type { padding-top: 0; }
dt:last-of-type, dd:last-of-type { padding-bottom: 0; }
dt:not(:first-of-type), dd:not(:first-of-type) { border-top: 1px solid var(--border); }
dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.diagnostic-group { margin-top: 24px; }
.diagnostic-group .desc { margin: -2px 0 10px; padding-inline: 4px; }
.diagnostic-group .empty { margin-top: 10px; }
.log { font: 12px/1.6 ui-monospace, "Cascadia Code", Consolas, monospace; background: var(--crust); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; max-height: 300px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.log > div { padding: 3px 8px 3px calc(2ch + 8px); text-indent: -2ch; border-radius: 4px; border-inline-start: 2px solid transparent; }
.log .warn { color: var(--peach); background: var(--peach-tint); border-inline-start-color: var(--peach); }
.log .error { color: var(--red); background: var(--red-tint); border-inline-start-color: var(--red); }
.empty { margin: 12px 0 0; padding: 18px 20px; border: 1px solid var(--border); border-radius: 12px; color: var(--subtext); background: var(--surface0); font-size: 14px; }
.toasts { --toast-gap: 8px; position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 32px); z-index: 2147483002; display: grid; justify-items: center; }
.dialog > .toasts { position: absolute; bottom: 52px; max-width: calc(100% - 32px); }
/* A stack's two live regions (errors last) and its silent box read as one list: the gap sits between notices, never
   under an empty region. */
.toast-live, .toast-wait { display: grid; gap: var(--toast-gap); justify-items: inherit; min-width: 0; max-width: 100%; }
:is(.toast-live, .toast-wait):not(:empty) ~ :is(.toast-live, .toast-wait):not(:empty) { margin-top: var(--toast-gap); }
.toast { display: flex; align-items: center; gap: 8px 16px; max-width: 100%; padding: 12px 16px; border-radius: 10px; background: var(--toast); border: 1px solid var(--toast-border); box-shadow: 0 10px 30px var(--shadow-md); font-size: 14px; overflow-wrap: anywhere; flex-wrap: wrap; animation: rise 0.18s ease-out; }
.toast span { min-width: 0; flex: 1 1 auto; }
.toast span.with-icon { display: flex; align-items: flex-start; gap: 10px; }
.toast-icon { width: 18px; height: 18px; margin-top: 1px; fill: var(--red); fill-rule: evenodd; }
.toast.small .toast-icon { width: 16px; height: 16px; margin-top: 2px; }
.toast .actions { display: flex; flex-wrap: wrap; gap: 4px 6px; margin: 0; margin-inline-start: auto; }
.toast.error { border-color: var(--red); box-shadow: inset calc(var(--flip) * 3px) 0 0 var(--red), 0 10px 30px var(--shadow-md); }
.toast button { flex: none; min-height: 32px; border: 0; border-radius: 6px; background: transparent; color: var(--accent); font-weight: 600; padding: 4px 8px; transition: background 0.15s ease; }
.toast button:hover { background: var(--selected); }
.toast button:active { background: var(--surface1); }
/* The corner notices sit in the bottom-left corner, off the feed, one short line each, and make
   room for the gear when it's down there too. */
.toasts.corner { --toast-gap: 6px; left: 12px; bottom: 14px; transform: none; max-width: calc(100vw - 24px); justify-items: left; }
.dialog > .toasts.corner { position: absolute; left: 16px; bottom: 52px; max-width: calc(100% - 32px); }
.root:has(> .launcher[data-place="corner"]:not([hidden])) .toasts.corner { left: 60px; max-width: calc(100vw - 72px); }
/* In the open panel the stacks cover the bottom of the page, so while a notice is up a control Tab
   scrolls to stops above them, by as much as they cover (--notice-room, measured in panel.js). */
.dialog:has(> .toasts .toast) main { scroll-padding-bottom: var(--notice-room, 120px); }
.toast.small { gap: 4px 10px; padding-block: 5px; padding-inline: 12px 8px; border-radius: 8px; font-size: 13px; box-shadow: 0 4px 14px var(--shadow-sm); }
.toast.small span { flex: 0 1 auto; }
.toast.small button { min-height: 24px; padding: 2px 8px; }
/* Hide parts of the page: the bar at the top while picking, and the outline around what a click would pick. */
.picker { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100vw - 32px); z-index: 2147483003; display: grid; gap: 4px; padding: 14px 18px; border-radius: 12px; background: var(--surface0); border: 1px solid var(--surface1); box-shadow: 0 12px 32px var(--shadow-md); font-size: 14px; overflow-wrap: anywhere; animation: rise 0.18s ease-out; }
.picker.low { top: auto; bottom: 12px; }
.picker:focus { outline: none; }
.picker:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.picker [hidden] { display: none; }
.picker-title { font-weight: 600; max-width: 60ch; }
.picker-hint { color: var(--subtext); font-size: 13px; max-width: 60ch; }
.picker-hint:empty { display: none; }
.picker .actions { margin-top: 8px; }
.picker .button { min-height: 36px; min-width: 80px; padding: 6px 14px; }
.picker .button:disabled { opacity: 0.55; cursor: not-allowed; }
.picker .button:disabled:hover { background: transparent; border-color: var(--control); }
.picker-outline { position: fixed; z-index: 2147483002; pointer-events: none; box-sizing: border-box; border: 2px solid var(--accent); border-radius: 4px; background: color-mix(in srgb, var(--accent) 14%, transparent); }
.picker-outline.refused { border-color: var(--red); background: color-mix(in srgb, var(--red) 14%, transparent); }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes dialog-in { from { opacity: 0; transform: translateY(6px) scale(0.99); } to { opacity: 1; transform: none; } }
nav, main, .log, textarea { scrollbar-width: thin; scrollbar-color: var(--surface1) transparent; }
@media (max-width: 1100px) {
  header { gap: 16px; }
  .body { grid-template-columns: 224px minmax(0, 1fr); }
  main { padding-inline: 24px; }
}
@media (max-width: 900px) {
  header { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px 16px; }
  header .search-field { grid-column: 1 / -1; grid-row: 2; width: 100%; max-width: none; }
  .header-actions { grid-column: 2; grid-row: 1; }
  .body { grid-template-columns: 216px minmax(0, 1fr); }
  nav button { gap: 10px; font-size: 14px; }
  main { padding: 20px 20px 32px; }
  .tiles { grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); }
}
@media (max-width: 640px) {
  .dialog { width: calc(100vw - 16px); height: calc(100dvh - 16px); border-radius: 12px; }
  header { padding: 10px 12px; gap: 10px; }
  header h2 { font-size: 16px; line-height: 20px; }
  .brand { gap: 10px; }
  .brand-icon { width: 34px; height: 34px; border-radius: 8px; }
  .brand-icon svg { width: 20px; height: 20px; }
  .brand-subtitle { display: none; }
  .header-actions { gap: 8px; }
  .power { min-height: 36px; padding-inline-start: 10px; }
  .power-state { display: none; }
  .icon-button { width: 36px; height: 36px; }
  .body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  nav { display: flex; align-items: center; gap: 4px; padding: 8px; overflow-x: auto; scroll-padding-inline: 32px; border-inline-end: 0; border-bottom: 1px solid var(--border); }
  .nav-label, .nav-count { display: none; }
  .search-field { min-width: 0; }
  .search-field .nav-icon { top: 10px; width: 18px; height: 18px; }
  .search { width: 100%; padding-inline: 38px 36px; font-size: 13px; }
  nav button { flex: none; gap: 8px; white-space: nowrap; width: auto; min-height: 38px; padding: 6px 12px; font-size: 13px; }
  nav button[aria-current="page"]::before { inset: auto 10px -1px; width: auto; height: 2px; border-radius: 4px 4px 0 0; }
  nav hr { display: none; }
  nav[data-more-left] { --fade-left: 28px; }
  nav[data-more-right] { --fade-right: 28px; }
  nav[data-more-left], nav[data-more-right] {
    -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--fade-left, 0px), #000 calc(100% - var(--fade-right, 0px)), transparent);
    mask-image: linear-gradient(to right, transparent, #000 var(--fade-left, 0px), #000 calc(100% - var(--fade-right, 0px)), transparent);
  }
  main { padding: 16px 12px 24px; }
  .reload-card { gap: 12px; flex-wrap: wrap; }
  .group { margin-top: 20px; }
  .settings-group { padding: 0 14px; }
  .settings-group:has(> .hidden-count) { padding: 0; }
  .diagnostic-card { padding: 14px; }
  .card { padding-block: 14px; }
  .hidden-count { padding: 14px; gap: 12px; }
  .result { padding-block: 12px; }
  .row { gap: 14px; }
  .title { font-size: 14px; line-height: 20px; }
  .desc { font-size: 13px; line-height: 19px; }
  .options { padding-inline-start: 12px; }
  .options label { font-size: 13px; }
  .options select, .options input[type="text"] { width: 100%; }
  .tiles, .setup-tiles { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .tile { padding: 14px; }
  .actions { gap: 8px; }
  .button { font-size: 13px; }
  dl { grid-template-columns: minmax(0, 1fr); gap: 0; }
  dt { padding: 10px 0 2px; }
  dd { padding: 0 0 10px; }
  dd:not(:first-of-type) { border-top: 0; }
  footer { padding: 8px 14px; }
  .footer-version { display: none; }
}
@media (max-width: 380px) { .brand-icon { display: none; } }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; } }
@media (forced-colors: active) {
  .switch { appearance: auto; }
  .switch::after { display: none; }
  .launcher { border: 1px solid ButtonText; }
  .picker-outline { border-color: Highlight; }
  .picker-outline.refused { border-color: CanvasText; border-style: dashed; }
  nav button[aria-current="page"], .tile, .settings-group, .diagnostic-card, .empty, .links-empty, .power, .toast, .picker { border: 1px solid CanvasText; }
  nav button[aria-current="page"], .toast.error { border-color: Highlight; }
  nav button:not([aria-current="page"]) { border-color: Canvas; }
  nav button[aria-current="page"]::before { forced-color-adjust: none; background: Highlight; }
  .toast-icon { forced-color-adjust: none; fill: CanvasText; }
  /* An svg keeps a color set on itself (the browser's preserve-parent-color), so the pastel icon colors
     would stay on a white Canvas. System colors put them back in the theme. */
  .brand-icon svg { fill: CanvasText; }
  .nav-icon, .search-field .nav-icon, .icon-button svg, .link-external { color: CanvasText; }
  nav button[aria-current="page"] .nav-icon, .search-field:focus-within .nav-icon { color: Highlight; }
  /* Borderless text buttons get the look of a link or a button back. */
  .more, .result-section { color: LinkText; text-decoration: underline; }
  .toast button { border: 1px solid ButtonText; }
  .power-dot { forced-color-adjust: none; background: CanvasText; }
  .new-dot { forced-color-adjust: none; background: Highlight; }
}
`;
