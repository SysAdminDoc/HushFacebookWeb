import { test } from 'node:test';
import assert from 'node:assert/strict';
import keepFeedPlace, { CONSTANTS, GROUPS_REFRESH, LIMITS, NEVER, ROUTES, holdHomeRefresh, holdLimits, holdRouteCheck, homeRefreshOf } from '../src/features/feed/keep-feed-place.js';
import { testWindow } from './helpers/dom.js';
import { afterModuleRuns, whenModule } from '../src/core/modules.js';
import { english } from '../src/core/i18n.js';

// Facebook's two modules, shaped the way the served code builds them (run 34): plain exports
// set one by one, the limits in milliseconds. The opened-post limit comes from an experiment
// value, read as the module runs.
function fillConstants(exports, require) {
  const pushView = require ? require('qex')._('2712') ?? 1800 : 1800;
  exports.FEED_STALE_TIMEOUT = 600 * 1e3;
  exports.FEED_VISIBILITY_TIMEOUT = 120 * 1e3;
  exports.FEED_STALE_PUSH_VIEW_TIMEOUT = pushView * 1e3;
  exports.FEED_MAX_QUERY_AGE_IN_SEC = 180;
  exports.BADGE_STALE_TIMEOUT = 600 * 1e3;
  exports.STALE_REFRESH_MODE = 'WARM';
}
function constantsModule() {
  const exports = {};
  fillConstants(exports);
  return exports;
}
function fillRoutes(exports) {
  exports.isRouteEligible = (route) => ['comet.group', 'comet.marketplace.home', 'comet.search_results.default_tab'].includes(route);
}

// The decisions Facebook's hooks make with them, read off each module's exports when they fire.
// useCometHomeStaleFeedRefresh, when the page is shown again or you're active again:
const reloadsHome = (limits, idleMs, hiddenMs) => idleMs > limits.FEED_STALE_TIMEOUT || hiddenMs > limits.FEED_VISIBILITY_TIMEOUT;
// useStaleSessionReturnToFeed, half an hour away on one of the routes it covers:
const sendsHome = (routes, route, awayMs) => routes.isRouteEligible(route) && awayMs > 1800 * 1e3;
// useCometFeedPushViewCloseRefresh, when the last post or photo opened over Home closes:
const reloadsOnClose = (limits, openMs) => openMs > limits.FEED_STALE_PUSH_VIEW_TIMEOUT;
const HOUR = 3600 * 1e3;
const WAITING = "Facebook's code isn't loaded yet";

// Facebook's loader the way the served page has it (run 34, run 66). The page starts with a stub
// __d that queues definitions, set in the same inline script as requireLazy, and swaps its loader
// in with a plain assignment. A module's factory runs the first time something asks for the
// module, as factory(global, require, importDefault, importNamespace, requireLazy, module,
// exports), and a factory that throws is kept as a failure. requireLazy asks for the modules it
// names as soon as they're defined. Facebook's experiment values come with the page, and reading
// one that hasn't arrived throws invariant 11799.
function page({ loaderLater = false, stub = false, experimentsLater = false, pushViewSeconds = null } = {}) {
  const factories = new Map();
  const results = new Map();
  const experiments = new Map();
  const queued = [];
  const ran = [];
  const asked = [];
  const caught = [];
  let waiting = [];
  const listeners = new Map();
  const observers = [];
  const listen = (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  const win = { document: { addEventListener: listen }, addEventListener: listen };
  win.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      observers.push(this);
    }
    disconnect() {
      const at = observers.indexOf(this);
      if (at >= 0) observers.splice(at, 1);
    }
  };
  const qex = {
    _: (id) => {
      if (!experiments.has(id)) throw new Error(`Minified invariant #11799; Params: ${id}`);
      return experiments.get(id);
    },
  };
  const require = (name) => {
    if (name === 'qex') return qex;
    if (!results.has(name)) {
      const module = { exports: {} };
      ran.push(name);
      try {
        factories.get(name)(win, require, require, require, requireLazy, module, module.exports);
        results.set(name, { exports: module.exports });
      } catch (error) {
        results.set(name, { error });
      }
    }
    const result = results.get(name);
    if (result.error) throw result.error;
    return result.exports;
  };
  function requireLazy(names, callback) {
    asked.push(...names);
    const run = () => {
      if (!names.every((name) => factories.has(name))) return false;
      try {
        callback(...names.map(require));
      } catch (error) {
        caught.push(error);
      }
      return true;
    };
    if (!run()) waiting.push(run);
  }
  const loader = function (name, deps, factory) {
    factories.set(name, factory);
    waiting = waiting.filter((run) => !run());
  };
  const stubDefiner = function (name, deps, factory, flags) {
    queued.push([name, deps, factory, flags]);
  };
  const setUp = () => {
    win.__d = stub ? stubDefiner : loader;
    win.requireLazy = requireLazy;
  };
  if (!experimentsLater) experiments.set('2712', pushViewSeconds);
  if (!loaderLater) setUp();
  return {
    win,
    asked,
    ran,
    caught,
    factories,
    require,
    // A bundle defining a module calls the global __d.
    define(name, fill) {
      win.__d(name, [], function (t, n, r, o, a, i, l) {
        fill(l, n, i);
      }, 98);
    },
    loaderArrives: setUp,
    // The loader replaces the stub and takes over what it queued.
    loaderSwaps() {
      win.__d = loader;
      for (const [name, deps, factory] of queued.splice(0)) loader(name, deps, factory);
    },
    experimentsArrive() {
      experiments.set('2712', null);
    },
    parse() {
      for (const observer of [...observers]) observer.callback([]);
    },
    fire(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
}

function start({ on = true, ...options } = {}) {
  const fb = page(options);
  const switchState = { on };
  const listeners = [];
  const rows = new Map();
  const shared = new Set();
  const warnings = [];
  let unavailable = 0;
  keepFeedPlace.setup({
    win: fb.win,
    settings: { subscribe: (fn) => listeners.push(fn) },
    enabled: () => switchState.on,
    diagnostics: {
      add: (name, read, { shareable } = {}) => {
        rows.set(name, read);
        if (shareable) shared.add(name);
      },
      changed() {},
    },
    log: { warn: (message) => warnings.push(message), error: (message) => warnings.push(message) },
    markUnavailable: () => unavailable++,
  });
  return {
    fb,
    warnings,
    unavailable: () => unavailable,
    row: (name) => rows.get(name)(),
    shared,
    turn(value) {
      switchState.on = value;
      for (const fn of listeners) fn();
    },
  };
}

test('Home left for an hour stays where it was with the switch on, and reloads with it off', () => {
  const run = start();
  assert.equal(reloadsHome(constantsModule(), HOUR, HOUR), true);
  run.fb.define(CONSTANTS, fillConstants);
  const limits = run.fb.require(CONSTANTS);
  assert.equal(reloadsHome(limits, HOUR, HOUR), false);
  assert.equal(reloadsHome(limits, 30 * 24 * HOUR, 0), true, 'a month idle is still more than the longest a timer takes');
  run.turn(false);
  assert.equal(reloadsHome(limits, HOUR, 0), true);
  assert.equal(reloadsHome(limits, 0, 3 * 60 * 1e3), true);
  assert.equal(reloadsHome(limits, 0, 60 * 1e3), false, "Facebook's own limits are back with the switch off");
  run.turn(true);
  assert.equal(reloadsHome(limits, HOUR, HOUR), false);
  assert.deepEqual([limits.FEED_MAX_QUERY_AGE_IN_SEC, limits.BADGE_STALE_TIMEOUT, limits.STALE_REFRESH_MODE], [180, 600 * 1e3, 'WARM'], 'nothing else in the module changes');
  assert.equal(run.row('Return refresh on Home'), 'held');
});

test("the limits are never asked for, so a page whose experiment values come late still draws", () => {
  const run = start({ experimentsLater: true });
  run.fb.define(CONSTANTS, fillConstants);
  assert.deepEqual(run.fb.ran, [], "the limits wait for Facebook's own code to run them");
  assert.equal(run.row('Return refresh on Home'), WAITING);
  run.fb.experimentsArrive();
  const limits = run.fb.require(CONSTANTS);
  assert.equal(reloadsHome(limits, HOUR, HOUR), false);
  assert.equal(limits.FEED_STALE_PUSH_VIEW_TIMEOUT, NEVER);
  assert.equal(run.row('Return refresh on Home'), 'held');
});

test("asking for the limits before their experiment values arrive breaks them for Facebook too", () => {
  // Why the limits aren't asked for: this is what left Feeds on the splash screen.
  const fb = page({ experimentsLater: true });
  whenModule(fb.win, CONSTANTS, () => {});
  fb.define(CONSTANTS, fillConstants);
  assert.match(String(fb.caught[0]), /invariant #11799/);
  fb.experimentsArrive();
  assert.throws(() => fb.require(CONSTANTS), /invariant #11799/, 'the loader keeps the failure');
});

test('the limit for a post opened over the feed is a timer delay that waits, never one that fires at once', async () => {
  const run = start();
  run.fb.define(CONSTANTS, fillConstants);
  const limits = run.fb.require(CONSTANTS);
  // useCometFeedPushViewCloseRefresh hands this limit to setTimeout. Infinity, or anything over
  // 2^31 - 1, would make that timer fire straight away.
  assert.equal(limits.FEED_STALE_PUSH_VIEW_TIMEOUT, NEVER);
  assert.ok(NEVER <= 2 ** 31 - 1 && NEVER > 24 * HOUR);
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
  }, limits.FEED_STALE_PUSH_VIEW_TIMEOUT);
  await new Promise((resolve) => setTimeout(resolve, 30));
  clearTimeout(timer);
  assert.equal(fired, false);
});

test("Back from a post's comments keeps Home where it was, even on an account Facebook gives a limit of seconds", () => {
  // Live 2026-11-03 with the experiment at 5 s: Back after 7 s reloaded Home at the top without
  // the switch, and stayed at the same post with it on.
  const run = start({ pushViewSeconds: 5 });
  assert.equal(run.row("Facebook's refresh limits on Home"), WAITING);
  run.fb.define(CONSTANTS, fillConstants);
  const limits = run.fb.require(CONSTANTS);
  assert.equal(reloadsOnClose(limits, 7 * 1e3), false);
  assert.equal(reloadsOnClose(limits, 24 * HOUR), false);
  // A copied report shows the account's own limits next to whether they're held.
  assert.equal(run.row("Facebook's refresh limits on Home"), 'away 600 s, hidden 120 s, after a post closes 5 s');
  assert.deepEqual([...run.shared].sort(), ["Facebook's refresh limits on Home", 'Return refresh on Home', 'Return refresh on the groups feed', 'Return to Home from other pages']);
  run.turn(false);
  assert.equal(limits.FEED_STALE_PUSH_VIEW_TIMEOUT, 5 * 1e3, "Facebook's own limit is back with the switch off");
  assert.equal(reloadsOnClose(limits, 7 * 1e3), true);
});

test('a group, Marketplace or search stays put after half an hour away with the switch on', () => {
  const run = start();
  run.fb.define(ROUTES, fillRoutes);
  const routes = run.fb.require(ROUTES);
  for (const route of ['comet.group', 'comet.marketplace.home', 'comet.search_results.default_tab']) {
    assert.equal(sendsHome(routes, route, HOUR), false, route);
  }
  run.turn(false);
  assert.equal(sendsHome(routes, 'comet.group', HOUR), true);
  assert.equal(sendsHome(routes, 'comet.profile', HOUR), false, 'a route Facebook never moves stays that way');
  assert.equal(routes.isRouteEligible.call(routes, 'comet.marketplace.home'), true);
  assert.equal(run.row('Return to Home from other pages'), 'held');
});

// useGroupsCometCrossFeedRefresh as Feed Sanity's live notes describe it (2026-11-21, 12-23): a
// hook that keeps the refreshHandler it mounted with and calls it after an hour of inactivity,
// reloading /groups/feed/ in place.
function groupsFeed(fb) {
  const mounted = [];
  fb.define(GROUPS_REFRESH, (exports) => {
    exports.default = function useGroupsCometCrossFeedRefresh({ refreshHandler }) {
      mounted.push(refreshHandler);
    };
  });
  return {
    mounted,
    draw: (refreshHandler) => fb.require(GROUPS_REFRESH).default({ refreshHandler }),
    hourAway: () => mounted[0](),
  };
}

test('the groups feed stays put after an hour away with the switch on, and refreshes with it off', () => {
  const run = start();
  const feed = groupsFeed(run.fb);
  assert.equal(run.row('Return refresh on the groups feed'), WAITING);
  const refreshes = [];
  const refresh = () => refreshes.push('refresh');
  feed.draw(refresh);
  feed.draw(refresh);
  assert.equal(feed.mounted[0], feed.mounted[1], 'the hook sees the same handler on every draw');
  assert.equal(run.fb.asked.includes(GROUPS_REFRESH), false, 'the module is never asked for');
  feed.hourAway();
  assert.deepEqual(refreshes, []);
  assert.equal(run.row('Return refresh on the groups feed'), 'held, 1 stopped');
  run.turn(false);
  feed.hourAway();
  assert.deepEqual(refreshes, ['refresh'], "the handler it mounted with works again with the switch off");
});

test("Facebook's modules are left alone until the switch is first turned on", () => {
  const run = start({ on: false });
  const definer = run.fb.win.__d;
  run.fb.define(CONSTANTS, fillConstants);
  run.fb.define(ROUTES, fillRoutes);
  const limits = run.fb.require(CONSTANTS);
  const routes = run.fb.require(ROUTES);
  const check = routes.isRouteEligible;
  assert.deepEqual(run.fb.asked, []);
  assert.equal(Object.getOwnPropertyDescriptor(run.fb.win, '__d').value, definer, "Facebook's module definer isn't wrapped");
  assert.equal(Object.getOwnPropertyDescriptor(limits, 'FEED_STALE_TIMEOUT').value, 600 * 1e3);
  assert.equal(routes.isRouteEligible, check);
  assert.equal(run.row('Return refresh on Home'), 'switch off');
  run.turn(true);
  assert.deepEqual(run.fb.asked, [ROUTES], 'the limits are never asked for');
  assert.equal(sendsHome(routes, 'comet.group', HOUR), false);
  assert.equal(reloadsHome(limits, HOUR, HOUR), true, 'limits Facebook already ran are held from the next page load');
  assert.equal(run.row('Return refresh on Home'), WAITING);
  run.turn(false);
  run.turn(true);
  assert.deepEqual(run.fb.asked, [ROUTES], 'asked once, however often the switch moves');
});

test("Facebook's loader is used as soon as the page sets it up when it isn't there at start", () => {
  const run = start({ loaderLater: true });
  assert.deepEqual(run.fb.asked, []);
  assert.equal(run.row('Return refresh on Home'), WAITING);
  run.fb.loaderArrives();
  run.fb.parse();
  run.fb.define(CONSTANTS, fillConstants);
  const limits = run.fb.require(CONSTANTS);
  assert.equal(reloadsHome(limits, HOUR, HOUR), false, 'held before the page finishes parsing');
  run.fb.fire('DOMContentLoaded');
  run.fb.fire('load');
  assert.deepEqual(run.fb.asked, [ROUTES]);
});

test('the loader Facebook swaps in for its stub goes through the same wrapper', () => {
  const queuedFirst = start({ stub: true });
  queuedFirst.fb.define(CONSTANTS, fillConstants);
  queuedFirst.fb.loaderSwaps();
  assert.equal(reloadsHome(queuedFirst.fb.require(CONSTANTS), HOUR, HOUR), false, 'a module the stub queued');
  const swappedFirst = start({ stub: true });
  swappedFirst.fb.loaderSwaps();
  swappedFirst.fb.define(CONSTANTS, fillConstants);
  assert.equal(reloadsHome(swappedFirst.fb.require(CONSTANTS), HOUR, HOUR), false, 'a module defined after the swap');
});

test('a replacement that wraps the current module definer delegates without recursion', () => {
  const fb = page();
  const callbacks = [];
  afterModuleRuns(fb.win, CONSTANTS, (exports) => callbacks.push(exports));
  const previous = fb.win.__d;
  const definitions = [];
  fb.win.__d = function () {
    definitions.push(arguments[0]);
    return previous.apply(this, arguments);
  };
  assert.doesNotThrow(() => fb.define(CONSTANTS, fillConstants));
  const limits = fb.require(CONSTANTS);
  assert.deepEqual(definitions, [CONSTANTS]);
  assert.deepEqual(callbacks, [limits], 'a delegated factory is observed once');
  fb.define('Unrelated', (exports) => { exports.value = 7; });
  assert.deepEqual(fb.require('Unrelated'), { value: 7 });
});

test('several delegating wrappers and an independent loader replacement keep one factory callback', () => {
  const fb = page({ stub: true });
  let callbacks = 0;
  afterModuleRuns(fb.win, CONSTANTS, () => { callbacks++; });
  fb.loaderSwaps();
  const definitions = [];
  for (let index = 0; index < 3; index++) {
    const previous = fb.win.__d;
    fb.win.__d = function () {
      definitions.push(index);
      return previous.apply(this, arguments);
    };
  }
  // Assigning the current loader back must not wrap it again.
  const same = fb.win.__d;
  fb.win.__d = same;
  assert.doesNotThrow(() => fb.define(CONSTANTS, fillConstants));
  assert.equal(fb.factories.get(CONSTANTS).length, 7);
  assert.equal(fb.require(CONSTANTS).FEED_STALE_TIMEOUT, 600 * 1e3);
  assert.deepEqual(definitions, [2, 1, 0]);
  assert.equal(callbacks, 1);
});

test('a delegating loader can define another watched module while defining the first', () => {
  const fb = page();
  const callbacks = [];
  afterModuleRuns(fb.win, CONSTANTS, () => callbacks.push(CONSTANTS));
  afterModuleRuns(fb.win, 'Nested', () => callbacks.push('Nested'));
  const previous = fb.win.__d;
  fb.win.__d = function (name) {
    if (name === CONSTANTS) fb.define('Nested', (exports) => { exports.value = 9; });
    return previous.apply(this, arguments);
  };
  assert.doesNotThrow(() => fb.define(CONSTANTS, fillConstants));
  assert.deepEqual(fb.require('Nested'), { value: 9 });
  assert.equal(fb.require(CONSTANTS).FEED_STALE_TIMEOUT, 600 * 1e3);
  assert.deepEqual(callbacks, ['Nested', CONSTANTS]);
});

test('every other module passes through untouched, and the wrapped one keeps its shape', () => {
  const fb = page();
  afterModuleRuns(fb.win, CONSTANTS, () => {});
  const other = function (t, n, r, o, a, i, l) {
    l.value = 1;
  };
  fb.win.__d('SomethingElse', [], other, 66);
  assert.equal(fb.factories.get('SomethingElse'), other);
  assert.deepEqual(fb.require('SomethingElse'), { value: 1 });
  fb.define(CONSTANTS, fillConstants);
  assert.notEqual(fb.factories.get(CONSTANTS), undefined);
  assert.equal(fb.factories.get(CONSTANTS).length, 7, 'the loader may read how many arguments a factory takes');
  assert.equal(fb.require(CONSTANTS).FEED_STALE_TIMEOUT, 600 * 1e3);
});

test('a new limit Facebook sets later is kept and still used with the switch off', () => {
  const limits = constantsModule();
  let on = true;
  assert.equal(holdLimits(limits, () => on), LIMITS.length);
  limits.FEED_VISIBILITY_TIMEOUT = 5000;
  assert.equal(limits.FEED_VISIBILITY_TIMEOUT, NEVER);
  on = false;
  assert.equal(limits.FEED_VISIBILITY_TIMEOUT, 5000);
  assert.deepEqual(Object.keys(limits), Object.keys(constantsModule()), 'the limits stay enumerable, in their places');
});

test("limits Facebook made into something else are reported, and Facebook's values are left as they were", () => {
  const run = start();
  run.fb.define(CONSTANTS, (exports, require, module) => {
    module.exports = Object.freeze(constantsModule());
  });
  const frozen = run.fb.require(CONSTANTS);
  assert.equal(frozen.FEED_STALE_TIMEOUT, 600 * 1e3);
  assert.equal(run.unavailable(), 1);
  assert.match(run.row('Return refresh on Home'), /0 of 3 limits held/);
  assert.match(run.warnings.join('\n'), /couldn't find Facebook's feed refresh limits/);
  run.fb.define(ROUTES, (exports) => {
    exports.isRouteEligible = 'comet.group';
  });
  assert.match(run.row('Return to Home from other pages'), /not held/);
  assert.equal(holdLimits({ FEED_STALE_TIMEOUT: '600000' }, () => true), 0, 'a limit that is no longer a number is left alone');
  assert.equal(holdRouteCheck(null, () => true), false);
});

test("an error in the hook goes to the script's log and never into Facebook's loader", () => {
  const fb = page();
  const errors = [];
  const log = { error: (message, detail, vars) => errors.push(english(message, vars)) };
  afterModuleRuns(fb.win, CONSTANTS, () => {
    throw new Error('boom');
  }, { log });
  whenModule(fb.win, ROUTES, () => {
    throw new Error('boom');
  }, { log });
  fb.define(CONSTANTS, fillConstants);
  let limits;
  assert.doesNotThrow(() => {
    limits = fb.require(CONSTANTS);
  });
  assert.equal(limits.FEED_STALE_TIMEOUT, 600 * 1e3);
  fb.define(ROUTES, fillRoutes);
  assert.deepEqual(fb.caught, []);
  assert.deepEqual(errors, [`Couldn't use Facebook's ${CONSTANTS}`, `Couldn't use Facebook's ${ROUTES}`]);
});

test('the switch starts off, sits with the feed and needs the page', () => {
  assert.equal(keepFeedPlace.default, false);
  assert.equal(keepFeedPlace.section, 'reading');
  assert.equal(keepFeedPlace.needsPage, true);
  assert.equal(keepFeedPlace.android, 'Block background-return feed refresh');
});

// The extension's half: keepTab stands for the worker (tabs.update's autoDiscardable), answering
// with answer(keep). keepTab null is the userscript.
const TAB_ROW = 'Tab kept from Memory Saver';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function withTab({ on = false, prerendering = false, answer = async () => true, keepTab } = {}) {
  const fb = page();
  const switchState = { on };
  const subscribers = [];
  const rows = new Map();
  const asked = [];
  const warnings = [];
  const lifecycle = { pagehide: [], pageshow: [] };
  const shown = [];
  let changes = 0;
  const listen = fb.win.addEventListener;
  fb.win.addEventListener = (type, fn, options) => (type in lifecycle ? lifecycle[type].push(fn) : listen(type, fn, options));
  const doc = {
    prerendering,
    addEventListener: (type, fn, options) => type === 'prerenderingchange' && options?.once && shown.push(fn),
  };
  keepFeedPlace.setup({
    win: fb.win,
    doc,
    settings: { subscribe: (fn) => subscribers.push(fn) },
    enabled: () => switchState.on,
    diagnostics: {
      add: (name, read) => rows.set(name, read),
      changed: () => changes++,
    },
    log: { warn: (message) => warnings.push(message), error: (message) => warnings.push(message) },
    markUnavailable() {},
    keepTab: keepTab === undefined ? (keep) => (asked.push(keep), answer(keep)) : keepTab,
  });
  return {
    asked,
    warnings,
    rows,
    shown,
    changes: () => changes,
    row: () => rows.get(TAB_ROW)(),
    turn(value) {
      switchState.on = value;
      for (const fn of subscribers) fn();
    },
    leave: (persisted) => lifecycle.pagehide.forEach((fn) => fn({ persisted })),
    back: (persisted) => lifecycle.pageshow.forEach((fn) => fn({ persisted })),
    show() {
      doc.prerendering = false;
      shown.splice(0).forEach((fn) => fn());
    },
  };
}

test('in the extension the tab is kept from Memory Saver while the switch is on, and let go when it goes off or the page is left', async () => {
  const run = withTab();
  assert.deepEqual(run.asked, [], 'nothing is asked with the switch off');
  assert.equal(run.row(), 'switch off');
  run.turn(true);
  assert.deepEqual(run.asked, [true]);
  await settle();
  assert.equal(run.row(), 'kept');
  assert.equal(run.changes(), 1, 'Diagnostics hears of it');
  run.turn(true);
  assert.deepEqual(run.asked, [true], 'another setting changing asks nothing');
  run.turn(false);
  await settle();
  assert.deepEqual(run.asked, [true, false]);
  assert.equal(run.row(), 'switch off');
  run.turn(true);
  run.leave(false);
  assert.deepEqual(run.asked, [true, false, true, false], 'a page left lets the tab go');
  assert.deepEqual(run.warnings, []);
  assert.equal(withTab({ on: true }).asked[0], true, 'a page that starts with the switch on asks at once');
});

test('a page kept for Back lets the tab go on the way out and keeps it again on the way back', async () => {
  const run = withTab({ on: true });
  await settle();
  run.leave(true);
  assert.deepEqual(run.asked, [true, false]);
  run.back(false);
  assert.deepEqual(run.asked, [true, false], 'a first showing is no return');
  run.back(true);
  assert.deepEqual(run.asked, [true, false, true]);
  run.turn(false);
  run.leave(true);
  run.back(true);
  assert.deepEqual(run.asked, [true, false, true, false], 'with the switch off there is nothing to keep');
});

test("a browser without the setting is shown as such, and an ask the extension didn't answer is made again", async () => {
  const older = withTab({ on: true, answer: async () => false });
  await settle();
  assert.equal(older.row(), 'not supported by this browser');
  older.turn(true);
  assert.deepEqual(older.asked, [true], 'and it is not asked again on every change');
  const odd = withTab({ on: true, answer: async () => 'yes' });
  await settle();
  assert.equal(odd.row(), 'not supported by this browser', 'only a plain true counts');

  let fail = true;
  const lost = withTab({ on: true, answer: async () => (fail ? Promise.reject(new Error('the extension did not answer')) : true) });
  await settle();
  assert.equal(lost.row(), "couldn't reach the extension");
  assert.equal(lost.warnings.length, 1);
  assert.equal(lost.changes(), 1);
  fail = false;
  lost.turn(true);
  await settle();
  assert.deepEqual(lost.asked, [true, true]);
  assert.equal(lost.row(), 'kept');

  // A let-go that may or may not have landed is sent again too, so the tab is never left kept.
  fail = true;
  lost.turn(false);
  await settle();
  fail = false;
  lost.turn(false);
  await settle();
  assert.deepEqual(lost.asked, [true, true, false, false]);
  assert.equal(lost.row(), 'switch off');
});

test("a late answer or failure for an older ask never covers the newest one, and a let-go lost on the way out isn't reported", async () => {
  const answers = [];
  const run = withTab({ on: true, answer: () => new Promise((resolve, reject) => answers.push({ resolve, reject })) });
  run.turn(false);
  answers[1].resolve(true);
  await settle();
  answers[0].resolve(true);
  await settle();
  assert.deepEqual(run.asked, [true, false]);
  assert.equal(run.row(), 'switch off');

  run.turn(true);
  run.turn(false);
  answers[3].resolve(true);
  await settle();
  answers[2].reject(new Error('the extension did not answer'));
  await settle();
  assert.equal(run.row(), 'switch off');
  assert.deepEqual(run.warnings, []);

  run.turn(true);
  answers[4].resolve(true);
  await settle();
  run.leave(true);
  answers[5].reject(new Error('The page keeping the extension port is moved into back/forward cache, so the message channel is closed.'));
  await settle();
  assert.deepEqual(run.warnings, []);
  run.back(true);
  assert.deepEqual(run.asked, [true, false, true, false, true, false, true]);
});

test("back from the back/forward cache, an ask the extension doesn't answer is reported again", async () => {
  const answers = [];
  const run = withTab({ on: true, answer: () => new Promise((resolve, reject) => answers.push({ resolve, reject })) });
  answers[0].resolve(true);
  await settle();
  run.leave(true);
  answers[1].reject(new Error('The page keeping the extension port is moved into back/forward cache, so the message channel is closed.'));
  await settle();
  run.back(true);
  answers[2].reject(new Error('the extension did not answer'));
  await settle();
  assert.equal(run.row(), "couldn't reach the extension");
  assert.equal(run.warnings.length, 1);
});

test('a page Chrome is prerendering waits until it is shown before keeping the tab', () => {
  const run = withTab({ on: true, prerendering: true });
  run.turn(true);
  assert.deepEqual(run.asked, []);
  assert.equal(run.shown.length, 1, 'it waits once');
  assert.equal(run.row(), 'waiting for the page to be shown');
  run.show();
  assert.deepEqual(run.asked, [true]);

  const dropped = withTab({ on: true, prerendering: true });
  dropped.turn(false);
  assert.equal(dropped.row(), 'switch off');
  dropped.show();
  assert.deepEqual(dropped.asked, [], 'switched off before it was shown');
});

test('the userscript has no tab to keep and shows no row for it', () => {
  const run = withTab({ on: true, keepTab: null });
  assert.equal(run.rows.has(TAB_ROW), false);
  run.leave(false);
  assert.deepEqual(run.asked, []);
});

// Home's feed as React leaves it: [role=feed] carries its fiber, and the CometHomeRefreshContext
// provider a few fibers up holds the value with blockStaleFeedRefresh (Feed Sanity, 2026-12-22).
function homeFeed(win, taken) {
  const feed = win.document.createElement('div');
  feed.setAttribute('role', 'feed');
  const value = {
    refreshHandler() {},
    blockStaleFeedRefresh() {
      const block = { disposed: false, dispose() { block.disposed = true; } };
      taken.push(block);
      return block;
    },
  };
  feed['__reactFiber$x1'] = { memoizedProps: { role: 'feed' }, return: { memoizedProps: {}, return: { memoizedProps: { value }, return: null } } };
  win.document.body.append(feed);
  return feed;
}

test("a Home feed that copied Facebook's limits before the switch was known gets a refresh block when the window loses focus", () => {
  const win = testWindow('https://www.facebook.com/');
  const taken = [];
  const state = { on: false };
  const feed = homeFeed(win, taken);
  assert.equal(typeof homeRefreshOf(win.document)?.blockStaleFeedRefresh, 'function');
  const hold = holdHomeRefresh({ win, doc: win.document, enabled: () => state.on });
  win.dispatchEvent(new win.Event('blur'));
  assert.equal(taken.length, 0, 'nothing is taken with the switch off');
  state.on = true;
  hold.sync();
  assert.equal(taken.length, 1, 'turning the switch on takes the block');
  win.dispatchEvent(new win.Event('blur'));
  win.document.dispatchEvent(new win.Event('visibilitychange'));
  assert.equal(taken.length, 1, 'one block per feed');
  feed.remove();
  const next = homeFeed(win, taken);
  next.dispatchEvent(new win.FocusEvent('blur'));
  assert.equal(taken.length, 1, "a field losing focus isn't the window leaving");
  win.document.dispatchEvent(new win.Event('visibilitychange'));
  assert.deepEqual(taken.map((block) => block.disposed), [true, false], 'a new Home feed gets its own block and the old one goes');
  assert.equal(hold.held(), true);
  state.on = false;
  hold.sync();
  assert.deepEqual(taken.map((block) => block.disposed), [true, true], 'turning the switch off lets go');
  assert.equal(hold.held(), false);
  win.happyDOM.close();
});
