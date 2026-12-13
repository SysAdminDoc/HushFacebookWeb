// Collapsible Marketplace sidebar in a real engine, at 1600x1000 with the row values seen live
// on 2026-12-13: a 56 px top bar, then a flex row of the left navigation column (360 px,
// flex 0 0 auto) and role=main (flex 1 1 0px, padding on each side). Whether hiding the column
// lets the listings take its room, and the button stays clear of the column, is only known here:
// happy-dom lays nothing out.

import { createSettings } from '../../../src/core/settings.js';
import { createMemoryStorage } from '../../../src/core/storage.js';
import { mountFeatureStyles } from '../../../src/core/style.js';
import collapseSidebar, { SIDEBAR_MARK, TOGGLE_MARK } from '../../../src/features/marketplace/collapsible-sidebar.js';
import { check, until } from './helpers.js';

const PAGE = `<style>
  .fb-banner { height: 56px; background: #242526; }
  .fb-row { display: flex; }
  .fb-side { flex: 0 0 auto; width: 360px; height: 900px; background: #202124; padding: 16px; box-sizing: border-box; }
  .fb-side input { width: 100%; box-sizing: border-box; }
  .fb-head { display: flex; align-items: center; gap: 8px; }
  .fb-head h1 { margin: 0; font-size: 24px; }
  .fb-gear { width: 36px; height: 36px; margin-left: auto; border-radius: 50%; background: #3a3b3c; flex: none; }
  .fb-main { flex: 1 1 0px; min-width: 0; padding: 16px 32px; background: #18191a; }
  .fb-main-heading { width: fit-content; margin: 0 0 16px; font-size: 24px; }
  .fb-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
  .fb-card { height: 200px; background: #242526; border-radius: 8px; }
</style>
<div class="fb-banner"></div>
<div class="fb-row">
  <div class="fb-side" role="navigation">
    <div class="fb-head">
      <h1>Marketplace</h1>
      <span id="ghl-mp-settings-label" hidden>Edit Marketplace settings</span>
      <div class="fb-gear" role="button" aria-labelledby="ghl-mp-settings-label"></div>
    </div>
    <input type="search" aria-label="Search Marketplace">
    <a href="/marketplace/">Browse all</a>
    <a href="/marketplace/inbox/">Inbox</a>
  </div>
  <div class="fb-main" role="main">
    <h2 class="fb-main-heading">Today's picks</h2>
    <div class="fb-grid"><div class="fb-card"></div><div class="fb-card"></div><div class="fb-card"></div><div class="fb-card"></div></div>
  </div>
</div>`;

const rect = (el) => el.getBoundingClientRect();
const width = (el) => Math.round(rect(el).width);
const buttonOf = () => document.querySelector(`[${TOGGLE_MARK}]`)?.shadowRoot?.querySelector('button') ?? null;

export async function collapsibleSidebar() {
  document.documentElement.dataset.hfwRoute = 'marketplace';
  const features = [collapseSidebar];
  const settings = createSettings({ storage: createMemoryStorage(), features, migrations: [] });
  mountFeatureStyles({ features, settings, doc: document });
  document.body.insertAdjacentHTML('beforeend', PAGE);
  const sidebar = document.querySelector('.fb-side');
  const main = document.querySelector('[role="main"]');
  check(width(sidebar) === 360 && Math.round(rect(main).x - rect(sidebar).right) === 0, `Facebook's own layout: column ${width(sidebar)} with main at ${Math.round(rect(main).x)}`);

  settings.set('collapseMarketplaceSidebar', true);
  collapseSidebar.setup({ doc: document, router: { current: () => ({ type: 'marketplace' }), subscribe() {} }, settings, enabled: () => settings.enabled('collapseMarketplaceSidebar') });
  await until(() => sidebar.hasAttribute(SIDEBAR_MARK) && buttonOf(), 'the column was not marked or the button did not come up');
  const button = buttonOf();
  const card = document.querySelector('.fb-card');
  const gear = document.querySelector('.fb-gear');
  const heading = document.querySelector('.fb-head h1');
  check(rect(button).right <= rect(gear).x - 4 && rect(button).x > rect(heading).right, `the button is not in the header row by the gear: button ${Math.round(rect(button).x)}..${Math.round(rect(button).right)}, heading to ${Math.round(rect(heading).right)}, gear from ${Math.round(rect(gear).x)}`);
  check(Math.abs((rect(button).y + rect(button).height / 2) - (rect(gear).y + rect(gear).height / 2)) <= 2, `the button is not level with the gear: button centre ${Math.round(rect(button).y + rect(button).height / 2)} against ${Math.round(rect(gear).y + rect(gear).height / 2)}`);
  check(rect(button).right <= rect(card).x + 1, `the button covers the first card: button to ${Math.round(rect(button).right)}, card from ${Math.round(rect(card).x)}`);
  check(button.querySelector('.icon svg'), 'the header button has no panel icon');
  check(button.getAttribute('aria-label') === 'Hide sidebar', 'the header button has no Hide sidebar name');
  const mainBefore = Math.round(rect(main).width);
  const sideX = Math.round(rect(sidebar).x);

  button.click();
  await until(() => width(sidebar) === 0 && Math.round(rect(main).x) === sideX, `the column did not go: ${width(sidebar)} px, main at ${Math.round(rect(main).x)}`);
  check(Math.round(rect(main).width) === mainBefore + 360, `main did not take the room: ${mainBefore} to ${Math.round(rect(main).width)}`);
  check(document.scrollingElement.scrollWidth <= innerWidth, 'the page scrolls sideways with the column hidden');
  check(buttonOf()?.textContent.includes('Show sidebar') ?? false, 'the button did not offer to bring the column back');
  const mainHeading = document.querySelector('.fb-main-heading');
  await until(() => rect(buttonOf()).x >= rect(mainHeading).right + 4 && rect(buttonOf()).width >= 38 && rect(buttonOf()).width <= 42, 'the button did not move beside the main heading while the column is hidden');
  const beside = rect(buttonOf());
  const centre = (r) => r.y + r.height / 2;
  check(Math.abs(centre(beside) - centre(rect(mainHeading))) <= 2, `the hidden button is not level with the heading: ${Math.round(centre(beside))} against ${Math.round(centre(rect(mainHeading)))}`);
  check(buttonOf().querySelector('.icon svg') && buttonOf().getAttribute('aria-label') === 'Show sidebar', 'the hidden button lost its icon or its Show sidebar name');
  check(beside.right <= rect(card).x + 1 || beside.bottom <= rect(card).y, `the hidden button covers the first card: button to ${Math.round(beside.right)}, card from ${Math.round(rect(card).x)}`);

  buttonOf().click();
  await until(() => width(sidebar) === 360 && Math.round(rect(main).x - rect(sidebar).right) === 0, `the column did not come back: ${width(sidebar)} px`);
  check(buttonOf().textContent.includes('Hide sidebar'), 'the button did not offer to hide the column again');
  await until(() => rect(buttonOf()).right <= rect(gear).x - 4, 'the button did not return beside the gear');

  settings.set('collapseMarketplaceSidebar', false);
  await until(() => !buttonOf() && !sidebar.hasAttribute(SIDEBAR_MARK), 'switching off left the button or the mark');
  settings.set('collapseMarketplaceSidebar', true);
  await until(() => buttonOf() && sidebar.hasAttribute(SIDEBAR_MARK) && width(sidebar) === 360, 'switching back on did not bring the button');
  return { shown: true, tookRoom: 360 };
}
