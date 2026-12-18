import assert from 'node:assert/strict';
import { test } from 'node:test';
import { language, setLanguage } from '../src/core/i18n.js';
import { createLog } from '../src/core/log.js';
import {
  accountFromCookie, accountTag, buildSchema, claimFor, createSettings, EXPORT_SCHEMA, isValid,
  legacyAccountTag, legacyStorageKeyFor, MIGRATIONS, olderThan, storageKeyFor,
} from '../src/core/settings.js';

// A record that has run every change there is.
const ALL_MIGRATIONS = MIGRATIONS.map((migration) => migration.id);
import { applyObjectMutation, createMemoryStorage } from '../src/core/storage.js';
import { OWN } from '../src/core/dom/hide.js';
import { buildDiagnosticReport } from '../src/ui/diagnostic-report.js';
import { applyQuickSetup } from '../src/ui/quick-setups.js';

const features = [
  { id: 'alpha', title: 'Alpha', default: true },
  {
    id: 'beta',
    title: 'Beta',
    default: false,
    options: [
      { key: 'order', type: 'select', default: 'newest', choices: [{ value: 'newest', label: 'Newest' }, { value: 'all', label: 'All' }] },
      { key: 'days', type: 'number', default: 7, min: 1, max: 30 },
      { key: 'words', type: 'text', default: '' },
    ],
  },
];

const make = (stored) => {
  const storage = createMemoryStorage(stored ? { settings: stored } : {});
  return { storage, settings: createSettings({ storage, features, version: '0.0.1' }) };
};

function createAcknowledgedStorage(initial = {}) {
  const data = new Map(Object.entries(structuredClone(initial)));
  const listeners = new Map();
  const mutations = [];
  const storage = {
    kind: 'extension',
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    mutate(key, mutation) {
      let accept;
      let reject;
      const promise = new Promise((resolve, fail) => {
        accept = resolve;
        reject = fail;
      });
      mutations.push({
        key,
        mutation: structuredClone(mutation),
        accept(value) {
          const committed = arguments.length ? value : applyObjectMutation(data.get(key), mutation);
          if (committed === undefined) data.delete(key);
          else data.set(key, structuredClone(committed));
          accept(committed === undefined ? undefined : structuredClone(committed));
        },
        reject,
      });
      return promise;
    },
    onChange(key, listener) {
      listeners.set(key, listener);
    },
  };
  return {
    storage,
    mutations,
    dump: () => Object.fromEntries(structuredClone([...data.entries()])),
    remote(key, value) {
      if (value === undefined) data.delete(key);
      else data.set(key, structuredClone(value));
      listeners.get(key)?.(structuredClone(value), { source: 'remote' });
    },
  };
}

test('duplicate keys are refused', () => {
  assert.throws(() => buildSchema([{ id: 'paused', title: 'Clash' }]), /Duplicate setting key: paused/);
});

test('backups preserve validated pending choices and removals after a rejected save', async () => {
  const { storage, mutations } = createAcknowledgedStorage({ settings: { alpha: false, 'beta.days': 12 } });
  const settings = createSettings({ storage, features, migrations: [] });
  const saving = settings.setMany({ alpha: true, beta: true, 'beta.days': 14 });
  const expected = { beta: true, 'beta.days': 14 };
  assert.deepEqual(JSON.parse(settings.exportJson()).settings, expected, 'a backup uses the choices shown while their save waits');
  mutations[0].reject(new Error('Storage is full'));
  await assert.rejects(saving, /Storage is full/);
  assert.equal(settings.get('beta'), false);
  assert.equal(settings.display('beta'), true);
  assert.deepEqual(JSON.parse(settings.exportJson()).settings, expected, 'rejected choices remain recoverable in a file');
  assert.throws(() => settings.set('beta.days', 99), TypeError);
  assert.deepEqual(JSON.parse(settings.exportJson()).settings, expected, 'invalid input never enters a backup');
});

test('defaults come from the features', () => {
  const { settings } = make();
  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.get('beta'), false);
  assert.equal(settings.get('beta.order'), 'newest');
  assert.equal(settings.get('paused'), false);
  assert.equal(settings.get('ui.launcher'), true);
});

test('only values that differ from the default are stored', () => {
  const { storage, settings } = make();
  settings.set('beta', true);
  settings.set('alpha', true);
  assert.deepEqual(storage.dump().settings, { beta: true });
  settings.set('beta', false);
  assert.deepEqual(storage.dump().settings, {});
});

test('pausing turns every feature off without losing choices', () => {
  const { settings } = make();
  assert.equal(settings.enabled('alpha'), true);
  settings.set('paused', true);
  assert.equal(settings.enabled('alpha'), false);
  assert.equal(settings.get('alpha'), true);
});

test('bad values and unknown keys are refused', () => {
  const { settings } = make();
  assert.throws(() => settings.set('alpha', 'yes'), TypeError);
  assert.throws(() => settings.set('beta.order', 'oldest'), TypeError);
  assert.throws(() => settings.set('beta.days', 31), TypeError);
  assert.throws(() => settings.get('nope'), /Unknown setting/);
});

test('a note setting saved while it was a switch keeps its meaning, and Only for your own filters saves', () => {
  // On is Always and off is Never, as they were.
  for (const [stored, loaded] of [[true, true], [false, false], [OWN, OWN], ['sometimes', false], [1, false]]) {
    const settings = createSettings({ storage: createMemoryStorage({ settings: { 'ui.hiddenNote': stored } }), features: [], version: '0.0.1' });
    assert.equal(settings.get('ui.hiddenNote'), loaded, `saved ${JSON.stringify(stored)}`);
  }
  const settings = createSettings({ storage: createMemoryStorage(), features: [], version: '0.0.1' });
  assert.equal(settings.get('ui.hiddenNote'), false, 'Never until it is picked');
  assert.deepEqual(settings.schema.get('ui.hiddenNote').choices.map((choice) => [choice.value, choice.label]), [[false, 'Never'], [OWN, 'Only for your own filters'], [true, 'Always']]);
  settings.set('ui.hiddenNote', OWN);
  assert.equal(settings.get('ui.hiddenNote'), OWN);
  assert.throws(() => settings.set('ui.hiddenNote', 'sometimes'), TypeError);
});

test('junk in storage is ignored on load', () => {
  const { settings } = make({ alpha: 'broken', beta: true, gone: 1, 'beta.days': 3 });
  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.get('beta'), true);
  assert.equal(settings.get('beta.days'), 3);
});

test('listeners hear which keys changed', () => {
  const { settings } = make();
  const heard = [];
  const stop = settings.subscribe((change) => heard.push(change.keys));
  settings.set('beta', true);
  stop();
  settings.set('beta', false);
  assert.deepEqual(heard, [['beta']]);
});

test('export and import round-trip', () => {
  const first = make().settings;
  first.set('beta', true);
  first.set('beta.words', 'politics\ncrypto');
  const second = make().settings;
  const result = second.importJson(first.exportJson(new Date('2026-10-10T00:00:00Z')));
  assert.deepEqual(result, { applied: ['beta', 'beta.words'], skipped: [] });
  assert.equal(second.get('beta.words'), 'politics\ncrypto');
});

test('a backup keeps the language as its value, never the words it shows', (t) => {
  t.after(() => setLanguage('en'));
  const first = make().settings;
  first.set('ui.language', 'long-test');
  setLanguage('long-test');
  const backup = first.exportJson(new Date('2026-10-18T00:00:00Z'));
  assert.equal(JSON.parse(backup).settings['ui.language'], 'long-test');
  assert.doesNotMatch(backup, /[À-ɏḀ-ỿ]/, 'nothing in it went through a translation');
  const second = make().settings;
  assert.deepEqual(second.importJson(backup).applied, ['ui.language']);
  assert.equal(second.get('ui.language'), 'long-test');
  assert.deepEqual(second.importJson('{"ui.language":"klingon","alpha":false}'), { applied: ['alpha'], skipped: ['ui.language'] }, 'a language this version lacks is skipped');
  assert.equal(second.get('ui.language'), 'long-test');
  assert.throws(() => second.set('ui.language', 'klingon'), TypeError);
});

test('import skips what it does not know and refuses non-settings', () => {
  const { settings } = make();
  assert.deepEqual(settings.importJson('{"alpha":false,"zeta":true,"beta.days":0}'), { applied: ['alpha'], skipped: ['zeta', 'beta.days'] });
  assert.equal(settings.get('alpha'), false);
  assert.throws(() => settings.importJson('[1,2]'), TypeError);
  assert.throws(() => settings.importJson('not json'), SyntaxError);
});

test('reset hands back what it cleared so Undo can restore it', () => {
  const { settings } = make();
  settings.set('beta', true);
  const previous = settings.reset();
  assert.equal(settings.get('beta'), false);
  settings.restore(previous);
  assert.equal(settings.get('beta'), true);
});

test('a reset keeps the language and leaves it out of the Quick setup count', () => {
  const { storage, settings } = make();
  settings.set('ui.language', 'rtl-test');
  settings.set('beta', true);
  assert.equal(applyQuickSetup(settings, 'defaults'), 1, 'only the choice that goes back counts');
  assert.equal(settings.get('beta'), false);
  assert.equal(settings.get('ui.language'), 'rtl-test');
  assert.deepEqual(storage.dump().settings, { 'ui.language': 'rtl-test' });
  assert.equal(applyQuickSetup(settings, 'defaults'), 0, 'nothing left to put back');
  const previous = settings.reset();
  settings.set('ui.language', 'en');
  settings.restore(previous);
  assert.equal(settings.get('ui.language'), 'rtl-test', 'Undo puts the language back with the rest');
});

test('failed writes leave saved and running preferences unchanged and can be retried', () => {
  for (const mutate of [
    (settings) => settings.set('alpha', false),
    (settings) => settings.restore({ alpha: false }),
    (settings) => settings.reset(),
    (settings) => settings.importJson('{"alpha":false,"beta":false}'),
  ]) {
    const storage = createMemoryStorage({ settings: { beta: true } });
    const save = storage.set;
    const settings = createSettings({ storage, features });
    const heard = [];
    settings.subscribe((change) => heard.push(change));
    storage.set = () => { throw new Error('Storage unavailable'); };
    assert.throws(() => mutate(settings), /Storage unavailable/);
    assert.deepEqual(settings.snapshot(), { beta: true });
    assert.equal(settings.display('alpha'), true, 'synchronous manager failures roll the visible choice back');
    assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
    assert.deepEqual(storage.dump().settings, { beta: true });
    assert.equal(settings.enabled('beta'), true);
    assert.deepEqual(heard, []);
    storage.set = save;
    mutate(settings);
    assert.equal(heard.length, 1);
    assert.deepEqual(settings.snapshot(), storage.dump().settings);
  }
});

test('a synchronous migration failure leaves manager settings at the committed value', () => {
  const storage = createMemoryStorage();
  storage.mutate = () => { throw new Error('Storage unavailable'); };
  const errors = [];
  const settings = createSettings({
    storage,
    features: [{ id: 'alpha', title: 'Alpha', default: true }],
    migrations: [{ id: 'one', run: (raw) => { raw.alpha = false; } }],
    log: { error: (message, error) => errors.push([message, error]) },
  });

  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.display('alpha'), false, 'the rejected migration remains visible as a retryable draft');
  assert.deepEqual(settings.snapshot(), {});
  assert.deepEqual(settings.saveStatus().pending, ['alpha']);
  assert.equal(storage.dump().settings, undefined);
  assert.equal(storage.dump()['settings.migrated'], undefined);
  assert.equal(errors.length, 1);
});

test('a manager can retry a migration whose settings saved before its receipt failed', () => {
  const storage = createMemoryStorage({ settings: { alpha: false }, 'settings.migrated': [] });
  const mutate = storage.mutate;
  let rejectReceipt = true;
  storage.mutate = (key, mutation) => {
    if (key === 'settings.migrated' && rejectReceipt) throw new Error('receipt unavailable');
    return mutate(key, mutation);
  };
  const settings = createSettings({
    storage,
    features,
    migrations: [{ id: 'one', run: (raw) => { raw.beta = true; } }],
    log: { error() {} },
  });

  assert.deepEqual(settings.snapshot(), { alpha: false }, 'runtime behavior stays on the committed pre-migration record');
  assert.deepEqual(storage.dump().settings, { alpha: false, beta: true }, 'the first settings mutation did commit');
  assert.deepEqual(storage.dump()['settings.migrated'], []);

  rejectReceipt = false;
  settings.retry();
  assert.deepEqual(settings.snapshot(), { alpha: false, beta: true });
  assert.deepEqual(storage.dump()['settings.migrated'], ['one']);
});

test('a committed-value choice overrides a manager migration awaiting its receipt', () => {
  const storage = createMemoryStorage({ settings: {}, 'settings.migrated': [] });
  const mutate = storage.mutate;
  let rejectReceipt = true;
  storage.mutate = (key, mutation) => {
    if (key === 'settings.migrated' && rejectReceipt) throw new Error('receipt unavailable');
    return mutate(key, mutation);
  };
  const settings = createSettings({
    storage,
    features,
    migrations: [{ id: 'one', run: (raw) => { raw.beta = true; } }],
    log: { error() {} },
  });

  assert.equal(settings.get('beta'), false);
  assert.equal(settings.display('beta'), true);
  assert.deepEqual(storage.dump().settings, { beta: true });

  rejectReceipt = false;
  settings.set('beta', false);
  assert.equal(settings.get('beta'), false);
  assert.equal(settings.display('beta'), false);
  assert.deepEqual(storage.dump().settings, {});
  assert.deepEqual(storage.dump()['settings.migrated'], ['one']);
});

test('a synchronous migration receipt failure is reported to the settings caller', () => {
  const account = '615000000000021';
  const accountKey = storageKeyFor(account);
  const receiptKey = `${accountKey}.migrated`;
  const storage = createMemoryStorage({ settings: { source: false }, 'settings.migrated': [] });
  const mutate = storage.mutate;
  let rejectCopy = true;
  let rejectReceipt = true;
  storage.mutate = (key, mutation) => {
    if (key === accountKey && rejectCopy) {
      rejectCopy = false;
      throw new Error('copy unavailable');
    }
    if (key === receiptKey && rejectReceipt) throw new Error('receipt unavailable');
    return mutate(key, mutation);
  };
  const settings = createSettings({
    storage,
    account,
    features: [
      { id: 'source', title: 'Source', default: true },
      { id: 'migrated', title: 'Migrated', default: true },
      { id: 'other', title: 'Other', default: false },
    ],
    migrations: [{ id: 'one', run: (raw) => { raw.migrated = false; } }],
    log: { error() {} },
  });

  assert.throws(() => settings.set('other', true), /receipt unavailable/);
  assert.equal(settings.saveStatus().state, 'error');
  assert.deepEqual(storage.dump()[receiptKey], undefined);

  rejectReceipt = false;
  settings.retry();
  assert.deepEqual(settings.snapshot(), { source: false, migrated: false, other: true });
  assert.deepEqual(storage.dump()[receiptKey], ['one']);
});

test('account inheritance and migration use one manager mutation', () => {
  const inherited = [
    { id: 'source', title: 'Source', default: true },
    { id: 'keep', title: 'Keep', default: false },
    { id: 'migrated', title: 'Migrated', default: true },
    { id: 'other', title: 'Other', default: false },
  ];
  const account = '615000000000020';
  const accountKey = storageKeyFor(account);
  const storage = createMemoryStorage({ settings: { source: false, keep: true } });
  const mutate = storage.mutate;
  let fail = true;
  storage.mutate = (...args) => {
    if (fail) {
      fail = false;
      throw new Error('Storage unavailable');
    }
    return mutate(...args);
  };
  const migrations = [{ id: 'one', run: (raw) => { raw.migrated = false; } }];

  const first = createSettings({ storage, features: inherited, account, migrations, log: { error() {} } });
  assert.deepEqual(first.snapshot(), { source: false, keep: true }, 'failed atomic copy keeps inherited committed behavior');
  assert.equal(storage.dump()[accountKey], undefined);
  assert.equal(storage.dump()[`${accountKey}.migrated`], undefined);

  first.set('other', true);
  assert.deepEqual(first.snapshot(), { source: false, keep: true, migrated: false, other: true });
  assert.deepEqual(storage.dump()[accountKey], { source: false, keep: true, migrated: false, other: true });
  assert.deepEqual(storage.dump()[`${accountKey}.migrated`], ['one']);
  assert.deepEqual(createSettings({ storage, features: inherited, account, migrations }).snapshot(), first.snapshot());
});

test('account inheritance unions source and orphan receipts before running pending migrations', () => {
  const account = '615000000000022';
  const accountKey = storageKeyFor(account);
  const storage = createMemoryStorage({
    settings: { alpha: false },
    'settings.migrated': ['one'],
    [`${accountKey}.migrated`]: [],
  });
  const inherited = [
    { id: 'alpha', title: 'Alpha', default: true },
    { id: 'beta', title: 'Beta', default: false },
  ];
  const migrations = [
    { id: 'one', run: (raw) => { raw.alpha = true; } },
    { id: 'two', run: (raw) => { raw.beta = true; } },
  ];

  const settings = createSettings({ storage, features: inherited, account, migrations });

  assert.deepEqual(settings.snapshot(), { alpha: false, beta: true });
  assert.deepEqual(storage.dump()[accountKey], { alpha: false, beta: true });
  assert.deepEqual(storage.dump()[`${accountKey}.migrated`], ['one', 'two']);
});

test('deleting a live account record restores shared settings through the next edit and reload', async () => {
  const account = '615000000000023';
  const accountKey = storageKeyFor(account);
  const acknowledged = createAcknowledgedStorage({
    settings: { beta: true },
    [accountKey]: { alpha: false },
  });
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [],
  });

  assert.equal(settings.get('alpha'), false);
  assert.equal(settings.get('beta'), false);
  acknowledged.remote(accountKey, undefined);

  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.get('beta'), true);

  const saving = settings.set('alpha', false);
  assert.deepEqual(acknowledged.mutations[0].mutation.initialize, { beta: true });
  acknowledged.mutations[0].accept();
  await saving;
  assert.deepEqual(acknowledged.dump()[accountKey], { alpha: false, beta: true });

  const reloaded = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [],
  });
  assert.equal(reloaded.get('alpha'), false);
  assert.equal(reloaded.get('beta'), true);
});

test('an account edit initializes from shared storage even before its deletion callback arrives', async () => {
  const account = '615000000000032';
  const accountKey = storageKeyFor(account);
  const doneKey = `${accountKey}.migrated`;
  const data = new Map(Object.entries({
    settings: { beta: true },
    'settings.migrated': ['shared'],
    [accountKey]: { 'beta.words': 'account' },
    [doneKey]: ['orphan'],
  }));
  const migrations = [];
  const storage = {
    kind: 'extension',
    get: (name, fallback) => (data.has(name) ? structuredClone(data.get(name)) : fallback),
    onChange() {},
    migrate(name, mutation, receiptKey, receipt, options) {
      migrations.push({ name, mutation: structuredClone(mutation), receiptKey, receipt, options });
      const target = data.get(name);
      const source = target === undefined ? data.get(options.sourceKey) : target;
      const effective = target === undefined ? { ...mutation, initialize: structuredClone(source ?? {}) } : mutation;
      const value = applyObjectMutation(target, effective);
      data.set(name, structuredClone(value));
      data.set(receiptKey, [...new Set([
        ...(Array.isArray(data.get(receiptKey)) ? data.get(receiptKey) : []),
        ...(target === undefined && Array.isArray(data.get(options.sourceDoneKey)) ? data.get(options.sourceDoneKey) : []),
        ...receipt,
      ])]);
      return structuredClone(value);
    },
  };
  const settings = createSettings({ storage, features, account, migrations: [] });

  data.delete(accountKey);
  await settings.set('alpha', false);

  assert.equal(migrations.length, 1);
  assert.deepEqual(migrations[0], {
    name: accountKey,
    mutation: { initialize: {}, set: { alpha: false }, remove: [] },
    receiptKey: doneKey,
    receipt: [],
    options: { sourceKey: 'settings', sourceDoneKey: 'settings.migrated' },
  });
  assert.deepEqual(data.get(accountKey), { alpha: false, beta: true });
  assert.deepEqual(data.get(doneKey), ['orphan', 'shared']);
});

test('a newer account deletion supersedes an in-flight replacement and re-arms inheritance', async () => {
  const account = '615000000000025';
  const accountKey = storageKeyFor(account);
  const acknowledged = createAcknowledgedStorage({
    settings: { beta: true },
    [accountKey]: { alpha: false },
  });
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [],
  });

  const resetting = settings.reset();
  acknowledged.remote(accountKey, undefined);
  acknowledged.mutations[0].accept(undefined);
  await resetting;

  assert.deepEqual(settings.snapshot(), { beta: true });
  const saving = settings.set('alpha', false);
  assert.deepEqual(acknowledged.mutations[1].mutation.initialize, { beta: true });
  acknowledged.mutations[1].accept();
  await saving;
  assert.deepEqual(acknowledged.dump()[accountKey], { alpha: false, beta: true });
});

test('a malformed live account record re-arms shared inheritance before the next edit', async () => {
  const account = '615000000000024';
  const accountKey = storageKeyFor(account);
  const acknowledged = createAcknowledgedStorage({
    settings: { beta: true },
    [accountKey]: { alpha: false },
  });
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [],
  });

  acknowledged.remote(accountKey, 'bad');
  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.get('beta'), true);

  const saving = settings.set('alpha', false);
  assert.deepEqual(acknowledged.mutations[0].mutation.initialize, { beta: true });
  acknowledged.mutations[0].accept({ alpha: false, beta: true });
  await saving;
  assert.deepEqual(acknowledged.dump()[accountKey], { alpha: false, beta: true });
});

test('a draft queued before account deletion reinitializes when it flushes afterward', async () => {
  const account = '615000000000026';
  const accountKey = storageKeyFor(account);
  const acknowledged = createAcknowledgedStorage({
    settings: { 'beta.words': 'shared' },
    [accountKey]: { alpha: false },
  });
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [],
  });

  const first = settings.set('alpha', true);
  const second = settings.set('beta', true);
  acknowledged.remote(accountKey, undefined);
  acknowledged.mutations[0].accept(undefined);
  await first;

  assert.deepEqual(acknowledged.mutations[1].mutation.initialize, { 'beta.words': 'shared' });
  assert.deepEqual(acknowledged.mutations[1].mutation.set, { beta: true });
  acknowledged.mutations[1].accept();
  await second;
  assert.deepEqual(acknowledged.dump()[accountKey], { beta: true, 'beta.words': 'shared' });
});

test('retry after account deletion reinitializes a retained failed draft', async () => {
  const account = '615000000000027';
  const accountKey = storageKeyFor(account);
  const acknowledged = createAcknowledgedStorage({
    settings: { beta: true },
    [accountKey]: { alpha: false },
  });
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [],
  });

  const saving = settings.set('alpha', true);
  const rejected = assert.rejects(saving, /disconnected/);
  acknowledged.mutations[0].reject(new Error('disconnected'));
  await rejected;
  acknowledged.remote(accountKey, undefined);

  const retrying = settings.retry();
  assert.deepEqual(acknowledged.mutations[1].mutation.initialize, { beta: true });
  acknowledged.mutations[1].accept();
  await retrying;
  assert.deepEqual(acknowledged.dump()[accountKey], { beta: true });
});

test('a stale migration conflict after account deletion rederives from shared settings', async () => {
  const account = '615000000000028';
  const accountKey = storageKeyFor(account);
  const acknowledged = createAcknowledgedStorage({
    settings: { beta: true },
    [accountKey]: { alpha: false },
    [`${accountKey}.migrated`]: [],
  });
  acknowledged.storage.getAtLoad = acknowledged.storage.get;
  acknowledged.storage.whenReady = (run) => run();
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    account,
    migrations: [{ id: 'one', run: (raw) => { raw['beta.words'] = 'migrated'; } }],
  });

  acknowledged.remote(accountKey, undefined);
  const conflict = new Error('changed while saving');
  conflict.code = 'STORAGE_MIGRATION_CONFLICT';
  conflict.current = { alpha: false };
  conflict.receipt = [];
  conflict.copyAll = false;
  acknowledged.mutations[0].reject(conflict);
  await Promise.resolve();

  assert.deepEqual(settings.snapshot(), { beta: true });
  assert.deepEqual(acknowledged.mutations[1].mutation.initialize, { beta: true });
  acknowledged.mutations[1].accept({ beta: true, 'beta.words': 'migrated' });
  await Promise.resolve();
  assert.equal(acknowledged.mutations[2].key, `${accountKey}.migrated`);
  acknowledged.mutations[2].accept(['one']);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(settings.snapshot(), { beta: true, 'beta.words': 'migrated' });
});

test('manual Retry resets an exhausted migration conflict budget', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: {}, 'settings.migrated': [] });
  acknowledged.storage.getAtLoad = acknowledged.storage.get;
  acknowledged.storage.whenReady = (run) => run();
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    migrations: [{ id: 'one', run: (raw) => { raw['beta.words'] = 'migrated'; } }],
  });
  const rejectConflict = async (index, current) => {
    const conflict = new Error('changed while saving');
    conflict.code = 'STORAGE_MIGRATION_CONFLICT';
    conflict.current = current;
    conflict.receipt = [];
    acknowledged.mutations[index].reject(conflict);
    await Promise.resolve();
  };

  for (let index = 0; index < 4; index++) {
    await rejectConflict(index, index % 2 ? { beta: true } : {});
  }
  assert.equal(settings.saveStatus().state, 'error');
  assert.equal(acknowledged.mutations.length, 4);

  const retrying = settings.retry();
  await rejectConflict(4, { beta: true });
  acknowledged.mutations[5].accept({ beta: true, 'beta.words': 'migrated' });
  await Promise.resolve();
  acknowledged.mutations[6].accept(['one']);
  await retrying;

  assert.deepEqual(settings.snapshot(), { beta: true, 'beta.words': 'migrated' });
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('canceling a rejected draft with the committed value notifies consumers and clears recovery', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: {} });
  const settings = createSettings({ storage: acknowledged.storage, features, migrations: [] });
  const heard = [];
  settings.subscribe((change) => heard.push(change.keys));

  const saving = settings.set('beta', true);
  const rejected = assert.rejects(saving, /disconnected/);
  acknowledged.mutations[0].reject(new Error('disconnected'));
  await rejected;
  assert.equal(settings.display('beta'), true);

  settings.set('beta', false);
  assert.equal(settings.display('beta'), false);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
  assert.deepEqual(heard, [['beta']], 'the explicit committed-value choice still carries account authority');
});

test('rejected acknowledged saves retain committed choices and drafts until retry succeeds', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: { beta: true } });
  const errors = [];
  const settings = createSettings({
    storage: acknowledged.storage,
    features,
    migrations: [],
    log: { error: (message, error) => errors.push([message, error]) },
  });
  const states = [];
  settings.onSaveStatus((status) => states.push(status.state));

  const saving = settings.set('alpha', false);
  assert.equal(settings.get('alpha'), true, 'running behavior stays on the acknowledged value');
  assert.equal(settings.display('alpha'), false, 'the unsaved draft remains visible');
  assert.deepEqual(settings.saveStatus().pending, ['alpha']);
  assert.equal(settings.saveStatus().state, 'saving');
  const rejected = assert.rejects(saving, /Quota exceeded/);
  acknowledged.mutations[0].reject(new Error('Quota exceeded'));
  await rejected;

  assert.deepEqual(settings.snapshot(), { beta: true });
  assert.equal(settings.display('alpha'), false);
  assert.equal(settings.saveStatus().state, 'error');
  assert.equal(errors.length, 1);

  const retry = settings.retry();
  assert.equal(settings.saveStatus().state, 'saving');
  assert.deepEqual(acknowledged.mutations[1].mutation, { set: { alpha: false }, remove: [] });
  acknowledged.mutations[1].accept();
  await retry;

  assert.equal(settings.get('alpha'), false);
  assert.equal(settings.display('alpha'), false);
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
  assert.equal(createSettings({ storage: acknowledged.storage, features }).get('alpha'), false, 'reload sees the last acknowledgement');
  assert.deepEqual(states, ['idle', 'saving', 'error', 'saving', 'idle']);
});

test('field mutations remove defaults and merge remote updates without losing a pending draft', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: { beta: true } });
  const settings = createSettings({ storage: acknowledged.storage, features, migrations: [] });

  const remove = settings.set('beta', false);
  assert.deepEqual(acknowledged.mutations[0].mutation, { set: {}, remove: ['beta'] });
  acknowledged.remote('settings', { alpha: false, beta: true });
  assert.equal(settings.get('alpha'), false, 'the unrelated remote field is committed immediately');
  assert.equal(settings.get('beta'), true, 'the pending field is not committed before acknowledgement');
  assert.equal(settings.display('beta'), false, 'the local draft survives the remote record');
  acknowledged.mutations[0].accept({ alpha: false });
  await remove;

  assert.equal(settings.get('beta'), false);
  assert.equal(settings.get('alpha'), false);
  const set = settings.set('beta', true);
  assert.deepEqual(acknowledged.mutations[1].mutation, { set: { beta: true }, remove: [] });
  acknowledged.mutations[1].accept({ alpha: false, beta: true });
  await set;
  assert.deepEqual(settings.snapshot(), { alpha: false, beta: true });
});

test('a newer acknowledged deletion wins over an older local response', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: {} });
  const settings = createSettings({ storage: acknowledged.storage, features, migrations: [] });

  const saving = settings.set('beta', true);
  acknowledged.remote('settings', undefined);
  acknowledged.mutations[0].accept(undefined);
  await saving;

  assert.equal(settings.get('beta'), false);
  assert.equal(settings.display('beta'), false);
  assert.deepEqual(settings.snapshot(), {});
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('concurrent preference calls settle with their own browser acknowledgement', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: {} });
  const settings = createSettings({ storage: acknowledged.storage, features, migrations: [] });

  const first = settings.set('alpha', false);
  const second = settings.set('beta', true);
  assert.notEqual(first, second);
  acknowledged.mutations[0].accept({ alpha: false });
  await first;
  assert.equal(settings.get('alpha'), false);
  assert.equal(acknowledged.mutations.length, 2);

  const rejected = assert.rejects(second, /quota/i);
  acknowledged.mutations[1].reject(new Error('quota exceeded'));
  await rejected;
  assert.equal(settings.get('alpha'), false, 'the acknowledged first operation stays committed');
  assert.equal(settings.get('beta'), false);
  assert.equal(settings.display('beta'), true, 'only the rejected second operation remains a draft');
});

test('a failed mutation rejects callers queued behind it and keeps one retryable draft batch', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: {} });
  const settings = createSettings({ storage: acknowledged.storage, features, migrations: [] });

  const first = settings.set('alpha', false);
  const second = settings.set('beta', true);
  const firstRejected = assert.rejects(first, /quota/i);
  const secondRejected = assert.rejects(second, /quota/i);
  acknowledged.mutations[0].reject(new Error('quota exceeded'));
  await Promise.all([firstRejected, secondRejected]);

  assert.equal(acknowledged.mutations.length, 1, 'a failed operation does not start another save behind the error');
  assert.equal(settings.saveStatus().state, 'error');
  assert.match(settings.saveStatus().error.message, /quota/i);
  assert.deepEqual(settings.saveStatus().pending, ['alpha', 'beta']);

  const retry = settings.retry();
  assert.deepEqual(acknowledged.mutations[1].mutation, { set: { alpha: false, beta: true }, remove: [] });
  acknowledged.mutations[1].accept({ alpha: false, beta: true });
  await retry;
  assert.deepEqual(settings.snapshot(), { alpha: false, beta: true });
});

test('reset and complete restore each publish one replacement record and resolve after acknowledgement', async () => {
  const acknowledged = createAcknowledgedStorage({ settings: { beta: true } });
  const settings = createSettings({ storage: acknowledged.storage, features, version: '0.0.1', migrations: [] });

  const reset = settings.reset();
  assert.equal(acknowledged.mutations.length, 1);
  assert.deepEqual(acknowledged.mutations[0].mutation, { replace: {} });
  assert.deepEqual(settings.snapshot(), { beta: true });
  acknowledged.mutations[0].accept();
  assert.deepEqual(await reset, { beta: true });
  assert.deepEqual(settings.snapshot(), {});

  const restore = settings.importJson(JSON.stringify({
    app: 'HushFacebook Web', schema: EXPORT_SCHEMA, version: '0.0.1', settings: { alpha: false, beta: true },
  }));
  assert.equal(acknowledged.mutations.length, 2);
  assert.deepEqual(acknowledged.mutations[1].mutation, { replace: { alpha: false, beta: true } });
  assert.deepEqual(settings.snapshot(), {}, 'the restore is not reported as committed early');
  acknowledged.mutations[1].accept();
  assert.deepEqual(await restore, { applied: ['alpha', 'beta'], skipped: [] });
  assert.deepEqual(settings.snapshot(), { alpha: false, beta: true });
});

test('canceling one field of a rejected replacement keeps it in the retried record', async () => {
  const replacementFeatures = [
    { id: 'alpha', title: 'Alpha', default: false },
    { id: 'beta', title: 'Beta', default: false },
  ];
  const acknowledged = createAcknowledgedStorage({ settings: { alpha: true, beta: true } });
  const settings = createSettings({ storage: acknowledged.storage, features: replacementFeatures, migrations: [] });

  const reset = settings.reset();
  const rejected = assert.rejects(reset, /disconnected/);
  acknowledged.mutations[0].reject(new Error('disconnected'));
  await rejected;

  const keepAlpha = settings.set('alpha', true);
  assert.deepEqual(acknowledged.mutations[1].mutation, { replace: { alpha: true } });
  acknowledged.mutations[1].accept({ alpha: true });
  await keepAlpha;

  assert.equal(settings.get('alpha'), true);
  assert.equal(settings.get('beta'), false);
  assert.deepEqual(settings.snapshot(), { alpha: true });
});

test('backup envelopes reject foreign apps and unsupported schemas without changing preferences', () => {
  const { settings, storage } = make({ beta: true });
  const before = settings.exportJson(new Date('2026-10-18T00:00:00Z'));
  for (const value of [
    { app: 'Another app', schema: 1, settings: { beta: false } },
    { app: 'HushFacebook Web', schema: 2, settings: { beta: false } },
    { app: 'HushFacebook Web', schema: 1, settings: [] },
    { settings: { beta: false } },
    { app: 'HushFacebook Web', schema: 1 },
    // Nothing in it this version knows, which would otherwise put every choice back to default.
    { app: 'HushFacebook Web', schema: 1, version: '9.0.0', settings: { zeta: true, 'beta.order': 'sideways' } },
  ]) {
    assert.throws(() => settings.importJson(JSON.stringify(value)), TypeError);
    assert.deepEqual(settings.snapshot(), { beta: true });
    assert.deepEqual(storage.get('settings'), { beta: true });
    assert.equal(settings.exportJson(new Date('2026-10-18T00:00:00Z')), before, 'a backup made now is the same as before');
  }
  assert.throws(() => settings.importJson('{"zeta":true}'), /nothing changed/);
  assert.deepEqual(settings.importJson('{}'), { applied: [], skipped: [] }, 'an empty partial import changes nothing and says so');
});

test('direct imports reject oversized UTF-8 text before parsing', () => {
  const { settings } = make({ beta: true });
  assert.throws(() => settings.importJson(' '.repeat(1024 * 1024 + 1)), /1 MB/);
  assert.throws(() => settings.importJson('é'.repeat(600000)), /1 MB/);
  assert.deepEqual(settings.snapshot(), { beta: true });
});

test('a complete backup restores defaults too while legacy partial imports keep other choices', () => {
  const { settings } = make();
  const defaults = settings.exportJson();
  settings.set('beta', true);
  const heard = [];
  settings.subscribe(({ keys }) => heard.push(keys));
  settings.importJson(defaults);
  assert.equal(settings.get('beta'), false);
  assert.ok(heard[0].includes('beta'));
  settings.set('beta', true);
  settings.importJson('{"alpha":false}');
  assert.equal(settings.get('beta'), true);
  assert.equal(settings.get('alpha'), false);
});

test('a complete backup with a bad value for a known setting is refused whole and names that setting', () => {
  const labeled = [...features, { id: 'gamma', title: 'Gamma', options: [{ key: 'mode', type: 'select', label: 'Mode', default: 'a', choices: [{ value: 'a' }, { value: 'b' }] }] }];
  const storage = createMemoryStorage({ settings: { paused: true, alpha: false } });
  const settings = createSettings({ storage, features: labeled, version: '0.0.1' });
  const writes = [];
  const save = storage.set;
  storage.set = (...args) => {
    writes.push(args[0]);
    return save.apply(storage, args);
  };
  const heard = [];
  settings.subscribe((change) => heard.push(change));
  const backup = (values, version = '0.0.1') => JSON.stringify({ app: 'HushFacebook Web', schema: EXPORT_SCHEMA, version, settings: values });
  for (const [values, message, version] of [
    [{ paused: 'yes', bogus: true }, /^That backup has a value this version can't use for Pause HushFacebook Web, so nothing changed$/],
    // The valid choices beside the bad one would otherwise replace everything and turn Pause off.
    [{ paused: 'yes', alpha: true, beta: true }, /for Pause HushFacebook Web, so nothing changed$/],
    [{ alpha: true, 'beta.days': 0 }, /can't use for Beta, so/],
    [{ 'gamma.mode': 'c' }, /can't use for Mode in Gamma, so/],
    [{ alpha: 'off', 'beta.order': 'sideways', 'beta.words': 7 }, /^That backup has values this version can't use for Alpha and 2 more, so nothing changed$/],
    [{ 'beta.order': 'sideways', zeta: true }, /can't use for Beta, so nothing changed\. It's from version 9\.0\.0, so update HushFacebook Web and restore it again$/, '9.0.0<b>later</b>'],
  ]) {
    assert.throws(() => settings.importJson(backup(values, version)), (error) => error instanceof TypeError && message.test(error.message));
    assert.deepEqual(settings.snapshot(), { paused: true, alpha: false });
    assert.deepEqual(storage.get('settings'), { paused: true, alpha: false });
  }
  assert.deepEqual(writes, [], 'nothing was written');
  assert.deepEqual(heard, [], 'nobody was told anything changed');

  // A key this version doesn't know is still only left out, so a newer backup restores the rest.
  assert.deepEqual(settings.importJson(backup({ alpha: false, 'beta.days': 30, zeta: true, 'beta.someday': 'x' }, '9.0.0')), { applied: ['alpha', 'beta.days'], skipped: ['zeta', 'beta.someday'] });
  assert.deepEqual(settings.snapshot(), { alpha: false, 'beta.days': 30 }, 'the full backup still replaced every choice');
  // A bare object stays a tolerant partial import.
  assert.deepEqual(settings.importJson('{"paused":"yes","alpha":true}'), { applied: ['alpha'], skipped: ['paused'] });
  assert.deepEqual(settings.snapshot(), { 'beta.days': 30 });

  settings.set('paused', true);
  settings.set('beta.order', 'all');
  settings.set('beta.words', 'politics');
  settings.set('gamma.mode', 'b');
  const fresh = createSettings({ storage: createMemoryStorage(), features: labeled, version: '0.0.1' });
  fresh.importJson(settings.exportJson());
  assert.deepEqual(fresh.snapshot(), settings.snapshot(), 'a backup made by this version restores every choice');
});

test('the signed-in account comes from the c_user cookie, and nothing else', () => {
  assert.equal(accountFromCookie('datr=abc; c_user=615000000000017; xs=12%3Aabc'), '615000000000017');
  assert.equal(accountFromCookie('c_user=615000000000017'), '615000000000017');
  assert.equal(accountFromCookie('datr=abc; xs=1'), null);
  assert.equal(accountFromCookie('not_c_user=615000000000017'), null);
  assert.equal(accountFromCookie('c_user=deleted'), null);
  assert.equal(accountFromCookie(undefined), null);
  assert.equal(accountFromCookie('c_user=615000000000017; c_user=615000000000017'), '615000000000017');
  assert.equal(accountFromCookie('c_user=615000000000099; datr=abc; c_user=615000000000017'), null, 'a second account planted on a deeper path picks neither');
  assert.equal(accountFromCookie('c_user=615000000000099;c_user=615000000000017'), null);
});

test('two accounts in one browser keep their own settings, and signed out uses the shared ones', () => {
  const storage = createMemoryStorage();
  const first = createSettings({ storage, features, account: '615000000000017' });
  const second = createSettings({ storage, features, account: '615000000000018' });
  first.set('beta', true);
  second.set('beta.days', 3);
  assert.equal(createSettings({ storage, features, account: '615000000000017' }).get('beta.days'), 7);
  assert.equal(createSettings({ storage, features, account: '615000000000018' }).get('beta'), false);
  const signedOut = createSettings({ storage, features });
  assert.equal(signedOut.perAccount, false);
  assert.equal(signedOut.get('beta'), false);
  assert.equal(first.perAccount, true);
  // The ids themselves are never written down.
  assert.ok(Object.keys(storage.dump()).every((key) => !key.includes('615000000000')));
  assert.notEqual(storageKeyFor('615000000000017'), storageKeyFor('615000000000018'));
});

test('settings from before the switch carry over once to each account seen for the first time', () => {
  const storage = createMemoryStorage({ settings: { beta: true, 'beta.words': 'crypto', junk: 1 } });
  const account = createSettings({ storage, features, account: '615000000000017' });
  assert.equal(account.get('beta'), true);
  assert.equal(account.get('beta.words'), 'crypto');
  assert.deepEqual(storage.dump()[storageKeyFor('615000000000017')], { beta: true, 'beta.words': 'crypto' });
  // From now on the account's own copy counts: changing the shared settings doesn't reach it.
  account.set('beta.words', 'politics');
  createSettings({ storage, features }).set('beta', false);
  const again = createSettings({ storage, features, account: '615000000000017' });
  assert.equal(again.get('beta'), true);
  assert.equal(again.get('beta.words'), 'politics');
  // An account that cleared everything stays cleared rather than picking the shared ones up again.
  const other = createSettings({ storage, features, account: '615000000000018' });
  other.reset();
  createSettings({ storage, features }).set('beta', true);
  assert.equal(createSettings({ storage, features, account: '615000000000018' }).get('beta'), false);
});

// Made-up ids whose v0.0.2 tags are the same.
const COLLIDING = ['943636461527714', '816007231797254'];

test('two ids that shared a v0.0.2 tag keep their own settings, receipts and notifications', () => {
  const [a, b] = COLLIDING;
  assert.equal(legacyAccountTag(a), legacyAccountTag(b), 'the pair really did collide');
  assert.notEqual(accountTag(a), accountTag(b));
  assert.match(accountTag(a), /^[0-9a-f]{32}$/);
  assert.equal(accountTag(a), accountTag(a), 'the same id always gets the same tag');

  const acknowledged = createAcknowledgedStorage();
  const first = createSettings({ storage: acknowledged.storage, features, account: a, migrations: [] });
  const second = createSettings({ storage: acknowledged.storage, features, account: b, migrations: [] });
  const heard = { a: [], b: [] };
  first.subscribe(({ keys }) => heard.a.push(keys));
  second.subscribe(({ keys }) => heard.b.push(keys));
  acknowledged.remote(storageKeyFor(a), { 'ui.launcher': false });
  assert.equal(first.get('ui.launcher'), false);
  assert.equal(second.get('ui.launcher'), true);
  assert.deepEqual(heard, { a: [['ui.launcher']], b: [] });
  acknowledged.remote(storageKeyFor(b), { beta: true });
  assert.equal(first.get('beta'), false);
  assert.equal(second.get('beta'), true);
  assert.deepEqual(heard.b, [['beta']]);

  const storage = createMemoryStorage();
  createSettings({ storage, features, account: a }).set('beta', true);
  assert.equal(createSettings({ storage, features, account: b }).get('beta'), false);
  assert.ok(storage.dump()[`${storageKeyFor(a)}.migrated`]);
  assert.ok(storage.dump()[`${storageKeyFor(b)}.migrated`]);
  assert.notEqual(`${storageKeyFor(a)}.migrated`, `${storageKeyFor(b)}.migrated`);
});

test('a copy from the v0.0.2 record that loses a race retries from that same record', async () => {
  const [account] = COLLIDING;
  const legacy = legacyStorageKeyFor(account);
  const data = new Map(Object.entries({
    settings: { alpha: false },
    'settings.migrated': ALL_MIGRATIONS,
    [legacy]: { beta: true, 'beta.words': 'crypto' },
    [`${legacy}.migrated`]: ALL_MIGRATIONS,
  }));
  const calls = [];
  const get = (name, fallback) => (data.has(name) ? structuredClone(data.get(name)) : fallback);
  const storage = {
    kind: 'extension',
    get,
    getAtLoad: get,
    whenReady: (run) => run(),
    set: (name, value) => data.set(name, structuredClone(value)),
    onChange() {},
    migrate(name, mutation, receiptKey, receipt, options) {
      calls.push(options);
      if (calls.length === 1) {
        // Another tab's write landed between the read and the copy, and the account is still empty.
        const conflict = new Error('changed while saving');
        conflict.code = 'STORAGE_MIGRATION_CONFLICT';
        conflict.current = { beta: true, 'beta.words': 'crypto' };
        conflict.receipt = ALL_MIGRATIONS;
        conflict.copyAll = true;
        return Promise.reject(conflict);
      }
      return Promise.resolve(applyObjectMutation(data.get(name), mutation));
    },
  };
  createSettings({ storage, features, account });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { sourceKey: legacy, sourceDoneKey: `${legacy}.migrated` });
  assert.deepEqual(calls[1], calls[0], 'the retry copies from the record the account claimed, not the shared one');
});

test("a copy from the v0.0.2 record keeps its source when the other account's claim lands before the retry", async () => {
  const [account, other] = COLLIDING;
  const legacy = legacyStorageKeyFor(account);
  const data = new Map(Object.entries({
    settings: { alpha: false },
    'settings.migrated': ALL_MIGRATIONS,
    [legacy]: { beta: true, 'beta.words': 'crypto' },
    [`${legacy}.migrated`]: ALL_MIGRATIONS,
  }));
  const calls = [];
  const get = (name, fallback) => (data.has(name) ? structuredClone(data.get(name)) : fallback);
  const storage = {
    kind: 'extension',
    get,
    getAtLoad: get,
    whenReady: (run) => run(),
    set: (name, value) => data.set(name, structuredClone(value)),
    onChange() {},
    migrate(name, mutation, receiptKey, receipt, options) {
      calls.push(options);
      if (calls.length === 1) {
        // The other account with the same old tag opened in another tab and claimed it too.
        data.set(`${legacy}.migrated`, [...data.get(`${legacy}.migrated`), claimFor(other)]);
        const conflict = new Error('changed while saving');
        conflict.code = 'STORAGE_MIGRATION_CONFLICT';
        conflict.current = { beta: true, 'beta.words': 'crypto' };
        conflict.receipt = ALL_MIGRATIONS;
        conflict.copyAll = true;
        return Promise.reject(conflict);
      }
      return Promise.resolve(applyObjectMutation(data.get(name), mutation));
    },
  };
  const settings = createSettings({ storage, features, account });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(data.get(`${legacy}.migrated`), [...ALL_MIGRATIONS, claimFor(account), claimFor(other)]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { sourceKey: legacy, sourceDoneKey: `${legacy}.migrated` }, 'the first claim keeps the old record');
  assert.equal(settings.get('beta.words'), 'crypto');
  assert.equal(settings.get('alpha'), true, "the shared settings don't come in halfway");

  // The account that claimed second starts from the shared settings, as when it comes later.
  const second = createSettings({ storage: { ...storage, migrate: (name, mutation) => Promise.resolve(applyObjectMutation(data.get(name), mutation)) }, features, account: other });
  assert.equal(second.get('beta'), false);
  assert.equal(second.get('alpha'), false);
});

test('an upgrade from v0.0.2 copies the old record to one account and keeps it for anyone else', () => {
  const [a, b] = COLLIDING;
  const legacy = legacyStorageKeyFor(a);
  const log = createLog({ sink: { info() {}, warn() {}, error() {} } });
  const storage = createMemoryStorage({
    settings: { alpha: false },
    'settings.migrated': ['split-ad-switch'],
    [legacy]: { beta: true, 'beta.words': 'crypto' },
    [`${legacy}.migrated`]: ['split-ad-switch'],
  });
  const first = createSettings({ storage, features, account: a, log });
  assert.equal(first.get('beta'), true, "the account's own v0.0.2 choices come along");
  assert.equal(first.get('beta.words'), 'crypto');
  assert.equal(first.get('alpha'), true, 'and not the shared ones');
  assert.deepEqual(storage.dump()[storageKeyFor(a)], { beta: true, 'beta.words': 'crypto' });
  assert.deepEqual(storage.dump()[`${storageKeyFor(a)}.migrated`], ALL_MIGRATIONS, 'the claim stays out of its receipt');
  assert.deepEqual(storage.dump()[legacy], { beta: true, 'beta.words': 'crypto' }, 'the old record stays for going back');
  assert.deepEqual(storage.dump()[`${legacy}.migrated`], ['split-ad-switch', claimFor(a)]);

  // A reload keeps everything and claims nothing twice.
  first.set('beta.days', 3);
  const reloaded = createSettings({ storage, features, account: a, log });
  assert.deepEqual(reloaded.snapshot(), { beta: true, 'beta.words': 'crypto', 'beta.days': 3 });
  assert.deepEqual(storage.dump()[`${legacy}.migrated`], ['split-ad-switch', claimFor(a)]);

  // The other id with the same old tag can't tell whose that record was, so it doesn't get it.
  const second = createSettings({ storage, features, account: b, log });
  assert.equal(second.get('beta'), false);
  assert.equal(second.get('alpha'), false, 'it starts from the shared settings like any new account');
  assert.deepEqual(storage.dump()[storageKeyFor(b)], { alpha: false });
  assert.deepEqual(storage.dump()[legacy], { beta: true, 'beta.words': 'crypto' }, 'the old record is still there to recover');
  assert.deepEqual(storage.dump()[`${legacy}.migrated`], ['split-ad-switch', claimFor(a)]);
  second.set('beta.order', 'all');
  assert.equal(createSettings({ storage, features, account: b, log }).get('beta.order'), 'all');
  assert.equal(createSettings({ storage, features, account: a, log }).get('beta.order'), 'newest');

  // The account that took it can take it again if its own record goes missing.
  storage.remove(storageKeyFor(a));
  assert.equal(createSettings({ storage, features, account: a, log }).get('beta.words'), 'crypto');
  assert.deepEqual(storage.dump()[`${storageKeyFor(a)}.migrated`], ALL_MIGRATIONS, 'its own claim stays out of its receipt too');

  // The migrations the old record already had count, not the shared ones, so none runs on it twice.
  const flip = [{ id: 'flip-beta', run: (raw) => { if (Object.hasOwn(raw, 'beta')) raw.beta = !raw.beta; } }];
  const migrated = createMemoryStorage({ settings: {}, [legacy]: { beta: true }, [`${legacy}.migrated`]: ['flip-beta'] });
  assert.equal(createSettings({ storage: migrated, features, account: a, migrations: flip }).get('beta'), true);
  assert.deepEqual(migrated.dump()[`${storageKeyFor(a)}.migrated`], ['flip-beta']);

  // An account with no v0.0.2 record of its own starts from the shared settings, as before.
  const fresh = createMemoryStorage({ settings: { alpha: false }, [`${legacy}.migrated`]: ['split-ad-switch'] });
  assert.equal(createSettings({ storage: fresh, features, account: a }).get('alpha'), false);
  assert.equal(fresh.dump()[`${legacy}.migrated`].includes(claimFor(a)), false, 'nothing to claim');

  // A claim that can't be saved is logged, and a copied report names no account.
  const failing = createMemoryStorage({ [legacy]: { beta: true } });
  const save = failing.set;
  failing.set = (key, value) => {
    if (key === `${legacy}.migrated`) throw new Error('Storage unavailable');
    return save(key, value);
  };
  assert.equal(createSettings({ storage: failing, features, account: a, log }).get('beta'), true);
  assert.ok(log.entries().some(({ message }) => message === 'Could not mark your old settings as copied'));
  const report = buildDiagnosticReport({ version: '0.0.3', settings: reloaded, log: log.entries() });
  for (const secret of [a, b, accountTag(a), accountTag(b), legacyAccountTag(a)]) {
    assert.equal(report.includes(secret), false, 'the report names no account');
  }
});

test('an export says which schema it uses', () => {
  const { settings } = make();
  const exported = JSON.parse(settings.exportJson(new Date('2026-10-11T00:00:00Z')));
  assert.equal(exported.schema, EXPORT_SCHEMA);
  assert.equal(EXPORT_SCHEMA, 1);
  assert.deepEqual(Object.keys(exported), ['app', 'schema', 'version', 'exported', 'settings']);
});

const adSwitches = [
  { id: 'hideSponsoredPosts', title: 'Feed ads', default: true },
  { id: 'hideSponsoredSearch', title: 'Search ads', default: true },
  { id: 'hideSponsoredMarketplace', title: 'Marketplace ads', default: true },
];

test('the old ad switch turned off carries over to search and Marketplace once', () => {
  const storage = createMemoryStorage({ settings: { hideSponsoredPosts: false } });
  const settings = createSettings({ storage, features: adSwitches });
  assert.equal(settings.get('hideSponsoredSearch'), false);
  assert.equal(settings.get('hideSponsoredMarketplace'), false);
  assert.deepEqual(storage.dump().settings, { hideSponsoredPosts: false, hideSponsoredSearch: false, hideSponsoredMarketplace: false });
  assert.deepEqual(storage.dump()['settings.migrated'], ALL_MIGRATIONS);
  // Turning search back on sticks: the change doesn't run a second time.
  settings.set('hideSponsoredSearch', true);
  const again = createSettings({ storage, features: adSwitches });
  assert.equal(again.get('hideSponsoredSearch'), true);
  assert.equal(again.get('hideSponsoredMarketplace'), false);
});

// An account record that isn't a settings object (a damaged write, an older bug) counts as missing,
// the way the panel already reads it, so the first edit copies the shared values in.
test('a malformed account record inherits the shared settings and keeps them after an edit', () => {
  for (const bad of ['bad', null, [1]]) {
    const account = '615000000000031';
    const accountKey = storageKeyFor(account);
    const storage = createMemoryStorage({ settings: { beta: true, 'beta.order': 'all' }, 'settings.migrated': ALL_MIGRATIONS, [accountKey]: bad, [`${accountKey}.migrated`]: ALL_MIGRATIONS });
    const settings = createSettings({ storage, features, account });
    assert.equal(settings.get('beta'), true, `${JSON.stringify(bad)}: the shared value shows`);
    settings.set('alpha', false);
    assert.deepEqual(storage.dump()[accountKey], { beta: true, 'beta.order': 'all', alpha: false }, `${JSON.stringify(bad)}: and is kept`);
    const again = createSettings({ storage, features, account });
    assert.equal(again.get('beta.order'), 'all', `${JSON.stringify(bad)}: after a reload too`);
  }
});

test("a malformed account record doesn't run a change the shared record already ran", () => {
  const account = '615000000000032';
  const accountKey = storageKeyFor(account);
  // Search was turned back on after the ad switch change carried the old switch over.
  const storage = createMemoryStorage({ settings: { hideSponsoredPosts: false, hideSponsoredMarketplace: false }, 'settings.migrated': ALL_MIGRATIONS, [accountKey]: null });
  const settings = createSettings({ storage, features: adSwitches, account });
  assert.equal(settings.get('hideSponsoredSearch'), true);
  assert.equal(settings.get('hideSponsoredPosts'), false);
  assert.equal(settings.get('hideSponsoredMarketplace'), false);
});

test('the ad switch change leaves people who had it on, and new installs, alone for good', () => {
  const kept = createMemoryStorage({ settings: { hideSponsoredPosts: true } });
  assert.equal(createSettings({ storage: kept, features: adSwitches }).get('hideSponsoredSearch'), true);
  const fresh = createMemoryStorage();
  const settings = createSettings({ storage: fresh, features: adSwitches });
  assert.equal(fresh.dump().settings, undefined, 'nothing is written for someone with no settings');
  assert.deepEqual(fresh.dump()['settings.migrated'], ALL_MIGRATIONS);
  // Feed ads switched off later, by hand, is just that one switch.
  settings.set('hideSponsoredPosts', false);
  const later = createSettings({ storage: fresh, features: adSwitches });
  assert.equal(later.get('hideSponsoredSearch'), true);
  assert.equal(later.get('hideSponsoredMarketplace'), true);
});

test('an explicit search or Marketplace choice wins over the old ad switch', () => {
  const storage = createMemoryStorage({ settings: { hideSponsoredPosts: false, hideSponsoredMarketplace: true } });
  const settings = createSettings({ storage, features: adSwitches });
  assert.equal(settings.get('hideSponsoredSearch'), false);
  assert.equal(settings.get('hideSponsoredMarketplace'), true);
});

test('each account runs the ad switch change once, and a copy of migrated shared settings is not changed again', () => {
  const storage = createMemoryStorage({ settings: { hideSponsoredPosts: false } });
  const shared = createSettings({ storage, features: adSwitches });
  shared.set('hideSponsoredSearch', true);
  const account = createSettings({ storage, features: adSwitches, account: '615000000000017' });
  assert.equal(account.get('hideSponsoredSearch'), true, 'the shared choice made after the change is kept');
  assert.equal(account.get('hideSponsoredMarketplace'), false);
  // An account whose own v0.0.1 settings had feed ads off gets the change on its own key.
  const ownKey = storageKeyFor('615000000000018');
  const old = createMemoryStorage({ [ownKey]: { hideSponsoredPosts: false } });
  const second = createSettings({ storage: old, features: adSwitches, account: '615000000000018' });
  assert.equal(second.get('hideSponsoredSearch'), false);
  assert.deepEqual(old.dump()[`${ownKey}.migrated`], ALL_MIGRATIONS);
});

test('an account inherits a shared migration record even when every shared setting is at its default', () => {
  const account = '615000000000019';
  const accountKey = storageKeyFor(account);
  const storage = createMemoryStorage({ 'settings.migrated': ['split-ad-switch'] });
  const first = createSettings({ storage, features: adSwitches, account });
  first.set('hideSponsoredPosts', false);
  const second = createSettings({ storage, features: adSwitches, account });
  assert.equal(second.get('hideSponsoredSearch'), true);
  assert.equal(second.get('hideSponsoredMarketplace'), true);
  assert.deepEqual(storage.dump()[`${accountKey}.migrated`], ALL_MIGRATIONS);
});

test('importing a v0.0.1 export gets the ad switch change, a newer export does not', () => {
  const exported = (version) => JSON.stringify({ app: 'HushFacebook Web', schema: 1, version, settings: { hideSponsoredPosts: false } });
  const old = createSettings({ storage: createMemoryStorage(), features: adSwitches });
  assert.deepEqual(old.importJson(exported('0.0.1')).applied, ['hideSponsoredPosts', 'hideSponsoredSearch', 'hideSponsoredMarketplace']);
  assert.equal(old.get('hideSponsoredSearch'), false);
  const newer = createSettings({ storage: createMemoryStorage(), features: adSwitches });
  newer.importJson(exported('0.0.2'));
  assert.equal(newer.get('hideSponsoredSearch'), true);
  const plain = createSettings({ storage: createMemoryStorage(), features: adSwitches });
  plain.importJson('{"hideSponsoredPosts":false}');
  assert.equal(plain.get('hideSponsoredSearch'), true, 'a bare settings object has no version to go by');
  // A bare object is only settings, so a key named version in it isn't the file's version.
  const keyed = createSettings({ storage: createMemoryStorage(), features: adSwitches });
  assert.deepEqual(keyed.importJson('{"version":"0.0.1","hideSponsoredPosts":false}').applied, ['hideSponsoredPosts']);
  assert.equal(keyed.get('hideSponsoredSearch'), true);
});

const peopleSwitches = [
  { id: 'hideSuggestedPosts', title: 'Hide suggested posts', default: true },
  { id: 'hidePeopleYouMayKnow', title: 'Hide People you may know', default: true, options: [{ key: 'friendsPages', type: 'toggle', default: false }] },
];

test('Hide suggested posts switched off before 0.0.23 keeps People you may know showing, once (#16)', () => {
  const storage = createMemoryStorage({ settings: { hideSuggestedPosts: false, 'hideSuggestedPosts.friendsPages': true } });
  const settings = createSettings({ storage, features: peopleSwitches });
  assert.equal(settings.get('hidePeopleYouMayKnow'), false);
  assert.equal(settings.get('hidePeopleYouMayKnow.friendsPages'), true, 'the Friends page option moves with its value');
  assert.deepEqual(storage.dump().settings, { hideSuggestedPosts: false, hidePeopleYouMayKnow: false, 'hidePeopleYouMayKnow.friendsPages': true });
  assert.ok(storage.dump()['settings.migrated'].includes('split-people-switch'));
  // Switching the rows back off later sticks: the change doesn't run again.
  settings.set('hidePeopleYouMayKnow', true);
  assert.equal(createSettings({ storage, features: peopleSwitches }).get('hidePeopleYouMayKnow'), true);
});

test('the People you may know change leaves people who had suggestions hidden, and new installs, on the defaults (#16)', () => {
  const kept = createMemoryStorage({ settings: { hideSuggestedPosts: true } });
  const settings = createSettings({ storage: kept, features: peopleSwitches });
  assert.equal(settings.get('hidePeopleYouMayKnow'), true);
  assert.equal(settings.get('hidePeopleYouMayKnow.friendsPages'), false);
  const fresh = createMemoryStorage();
  assert.equal(createSettings({ storage: fresh, features: peopleSwitches }).get('hidePeopleYouMayKnow'), true);
  assert.equal(fresh.dump().settings, undefined, 'nothing is written for someone with no settings');
  // An explicit choice on the new switch wins over the old one.
  const chosen = createMemoryStorage({ settings: { hideSuggestedPosts: false, hidePeopleYouMayKnow: true, 'hideSuggestedPosts.friendsPages': true, 'hidePeopleYouMayKnow.friendsPages': false } });
  const mine = createSettings({ storage: chosen, features: peopleSwitches });
  assert.equal(mine.get('hidePeopleYouMayKnow'), true);
  assert.equal(mine.get('hidePeopleYouMayKnow.friendsPages'), false);
  assert.equal(Object.hasOwn(chosen.dump().settings, 'hideSuggestedPosts.friendsPages'), false, 'the old option key is gone');
});

test('importing a 0.0.22 export gets the People you may know change, a 0.0.23 one does not (#16)', () => {
  const exported = (version) => JSON.stringify({ app: 'HushFacebook Web', schema: 1, version, settings: { hideSuggestedPosts: false, 'hideSuggestedPosts.friendsPages': true } });
  const old = createSettings({ storage: createMemoryStorage(), features: peopleSwitches });
  old.importJson(exported('0.0.22'));
  assert.equal(old.get('hidePeopleYouMayKnow'), false);
  assert.equal(old.get('hidePeopleYouMayKnow.friendsPages'), true);
  const newer = createSettings({ storage: createMemoryStorage(), features: peopleSwitches });
  newer.importJson(exported('0.0.23'));
  assert.equal(newer.get('hidePeopleYouMayKnow'), true);
  assert.equal(newer.get('hidePeopleYouMayKnow.friendsPages'), false);
});

test('olderThan compares release numbers and refuses anything else', () => {
  assert.equal(olderThan('0.0.1', '0.0.2'), true);
  assert.equal(olderThan('0.0.2', '0.0.2'), false);
  assert.equal(olderThan('0.1.0', '0.0.2'), false);
  assert.equal(olderThan('0.0.10', '0.0.9'), false);
  assert.equal(olderThan('dev', '0.0.2'), false);
  assert.equal(olderThan(undefined, '0.0.2'), false);
});

// The panel's notice shows the sentence in the chosen language (shown), and the error's message,
// which the log and Copy report keep, stays in English.
test("a backup this version can't use says so in the chosen language, naming the setting as the panel does, and logs the English", (t) => {
  t.after(() => setLanguage('en'));
  setLanguage('ru');
  const settings = createSettings({ storage: createMemoryStorage(), features: adSwitches, version: '0.0.1' });
  const backup = (values, version = '0.0.1') => JSON.stringify({ app: 'HushFacebook Web', schema: EXPORT_SCHEMA, version, settings: values });
  for (const [values, version, shown, message] of [
    [{ paused: 'yes' }, '0.0.1', 'В этой резервной копии есть значение, которое эта версия не может использовать: Приостановить HushFacebook Web, поэтому ничего не изменилось', "That backup has a value this version can't use for Pause HushFacebook Web, so nothing changed"],
    [{ paused: 'yes', 'ui.launcher': 'no', 'ui.toolbarCount': 2 }, '9.0.0', 'В этой резервной копии есть значения, которые эта версия не может использовать: Приостановить HushFacebook Web и ещё 2, поэтому ничего не изменилось. Копия из версии 9.0.0, так что обновите HushFacebook Web и восстановите её ещё раз', "That backup has values this version can't use for Pause HushFacebook Web and 2 more, so nothing changed. It's from version 9.0.0, so update HushFacebook Web and restore it again"],
  ]) {
    let refusal = null;
    try {
      settings.importJson(backup(values, version));
    } catch (error) {
      refusal = error;
    }
    assert.ok(refusal instanceof TypeError, 'refused');
    assert.equal(refusal.shown, shown);
    assert.equal(refusal.message, message);
    assert.equal(language().value, 'ru', 'the chosen language stays');
  }
});

test('a backup whose version is not text restores like one with no version', () => {
  const settings = createSettings({ storage: createMemoryStorage(), features: adSwitches });
  // JSON can't make a function, so this object has no way to turn into text at all.
  for (const version of ['{"toString":null}', '{"toString":null,"valueOf":null}', '[1]', '0.0']) {
    const result = settings.importJson(`{"app":"HushFacebook Web","schema":1,"version":${version},"settings":{"hideSponsoredPosts":false}}`);
    assert.deepEqual(result.applied, ['hideSponsoredPosts'], version);
    assert.equal(settings.get('hideSponsoredSearch'), true, `${version}: no migration without a release number`);
  }
  assert.throws(
    () => settings.importJson('{"app":"HushFacebook Web","schema":1,"version":{"toString":null},"settings":{"hideSponsoredPosts":"no"}}'),
    { name: 'TypeError', message: /^That backup has a value this version can't use for Feed ads/ },
  );
});

test('a malformed stored migration receipt is treated as empty', () => {
  for (const receipt of ['junk', [7]]) {
    const storage = createMemoryStorage({ settings: { hideSponsoredPosts: false }, 'settings.migrated': receipt });
    assert.equal(createSettings({ storage, features: adSwitches }).get('hideSponsoredSearch'), false);
    assert.deepEqual(storage.dump()['settings.migrated'], ALL_MIGRATIONS);
  }
});

test('isValid knows every setting type', () => {
  assert.equal(isValid({ type: 'toggle' }, false), true);
  assert.equal(isValid({ type: 'text', maxLength: 3 }, 'abcd'), false);
  assert.equal(isValid({ type: 'number', min: 1 }, Number.NaN), false);
  assert.equal(isValid({ type: 'mystery' }, 1), false);
});

test('finishSave flushes queued pendingInternal even when drafts is empty', async () => {
  const account = '615000000000088';
  const accountKey = storageKeyFor(account);
  const { storage, mutations, remote } = createAcknowledgedStorage({ [accountKey]: { alpha: false } });
  const settings = createSettings({ storage, features, account, migrations: [] });
  const first = settings.set('beta', true);
  assert.equal(mutations.length, 1);
  // While the first save is in flight, another tab deletes the account record, then a no-draft
  // write stages account reinitialization in pendingInternal while drafts only holds 'beta'.
  remote(accountKey, undefined);
  const second = settings.setMany({});
  mutations[0].accept({ alpha: false, beta: true });
  await first;
  assert.equal(mutations.length, 2, 'pendingInternal flushed instead of stalling in saving');
  mutations[1].accept({ beta: true });
  await second;
  assert.deepEqual(settings.saveStatus(), { state: 'idle', error: null, pending: [] });
});

test('reset preserves a pending unsaved ui.language draft', async () => {
  const { storage, mutations } = createAcknowledgedStorage({ settings: { alpha: false } });
  const settings = createSettings({ storage, features, migrations: [] });
  const langSave = settings.set('ui.language', 'ru');
  const resetSave = settings.reset();
  mutations[0].accept({ alpha: false, 'ui.language': 'ru' });
  await langSave;
  assert.equal(mutations[1].mutation.replace['ui.language'], 'ru', 'pending language draft kept in reset replacement');
  mutations[1].accept({ 'ui.language': 'ru' });
  await resetSave;
  assert.equal(settings.get('ui.language'), 'ru');
});
