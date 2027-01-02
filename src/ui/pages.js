// What each settings page shows: the feature pages' cards with their switches, options, lists and
// buttons, Overview, General, Diagnostics and search results. panel.js draws them into the dialog
// on every render and keeps the frame around them. What a button does to settings is in
// panel-actions.js.

import { extensionReloaded } from '../core/bridge.js';
import { decisionLine } from '../core/diagnostics.js';
import { english, language, LANGUAGES, plural, stretched, t } from '../core/i18n.js';
import { KEPT_ON_RESET } from '../core/settings.js';
import { TARGET } from '../core/target.js';
import { h } from './h.js';
import { navigationIcon } from './navigation-icons.js';
import { buildProblemReport } from './problem-report.js';
import { QUICK_SETUPS } from './quick-setups.js';
import { matchesHiddenHelp } from './search.js';
import { firstSentence } from './sentences.js';

const ALWAYS_OPENS = TARGET === 'extension' ? "The extension's toolbar button" : "Your userscript manager's menu";
const KOFI_URL = 'https://ko-fi.com/X8K126YVER';
// General's rows by group, in this order. The first has no heading: it's for rows that need you
// now (a failed save, an Undo, a newer release), so they head the page.
const GENERAL_GROUPS = [
  { id: 'attention', title: null },
  { id: 'facebook', title: 'On Facebook' },
  { id: 'yours', title: 'Language and backups' },
  { id: 'about', title: 'About' },
];
// The rows of that first group that also lead Overview: a Quick setup's Undo, saving or loading
// trouble, and a newer release.
const OVERVIEW_ATTENTION = ['storage-recovery', 'save-recovery', 'reset-undo', 'update'];
// Plain words for the reasons the hider counts (src/core/dom/hide.js), on Overview. A reason
// missing here shows as the hider names it.
const REASON_WORDS = {
  Filter: 'Your filters',
  Repeat: 'Shown again',
  Seen: 'Already seen',
  Dismissed: 'Hidden by you before',
  People: 'People you may know',
  Promotion: 'Promotions',
  Suggested: 'Suggested for you',
  Sponsored: 'Ads',
  Reels: 'Reels',
  'AI-labeled': 'Labeled as AI',
  Old: 'Old posts',
};
const reasonWords = (reason) => (Object.hasOwn(REASON_WORDS, reason) ? t(REASON_WORDS[reason]) : reason);
// How many reasons Overview names under its hidden count, the most common first.
const TOP_REASONS = 3;
// Why a feature isn't running, by the reason startFeatures recorded: on its card, then
// shorter in Diagnostics.
const UNAVAILABLE_NOTES = {
  page: "This one has to run in Facebook's page, and your userscript manager runs the script outside it. Diagnostics says how to change that.",
  network: "Network protection couldn't start, so this one isn't running. The log in Diagnostics says why.",
  api: "Your browser or userscript manager doesn't offer what this one needs.",
  failed: "This one couldn't start on this page, or stopped working. The log in Diagnostics says why.",
};
const UNAVAILABLE_SHORT = { page: 'needs page access', network: 'network protection unavailable', api: 'missing from this browser or manager', failed: 'see the log' };
// The extension's toolbar button. The userscript has no button of its own to put it on.
const TOOLBAR_COUNT_NOTE = "How many posts were hidden in this tab, on the extension's button in the browser toolbar. NEW there instead means a newer release is out.";
const LOAD_WARNING_NOTE = "A notice when Home or a group's feed still shows Facebook's loading cards 20 seconds after it opened. It offers a way to pause the script for that tab. Diagnostics keeps the result either way.";
const LAUNCHER_NOTE = "The gear in Facebook's top bar, next to Messenger and Notifications. A page without that bar shows it in the bottom-left corner. {opener} always opens settings too, and so does the row in your account menu while Settings in your account menu is on.";
const HIDDEN_NOTE_NOTE = 'A short line that says why a post was hidden. Click it to see that post, or Show hidden at its end to see every post on the page with a note. Only for your own filters puts it on posts that Hide posts by words or Keep posts you hide hidden took out, so a wrong guess is easy to spot. Ads and suggestions disappear completely then.';
const BACKUP_NOTE = 'Save your choices to a file and load them in another browser, or move them between the userscript and the extension. Seen posts, video spots, speed and volume stay behind. Reset to defaults puts every setting but the language back the way it came, with Undo right after.';
const REPORT_NOTE = 'Opens a GitHub report with your versions and settings filled in, for you to add what happened.';
const LANGUAGE_NOTE = "The language for these settings and the script's notices. Facebook's own language doesn't change it, and Reset to defaults keeps it. The two tests stretch every phrase or mirror the panel, to show how a translation will fit.";
const QUICK_SETUPS_NOTE = 'Turn on a tested group of cleanup or privacy switches, or put every setting back to its default.';
const ACTIVITY_CONTEXT_NOTES = {
  managed: "In a private window, or when the extension can't tell what kind of window it is, your activity, like seen posts and video spots, stays in this tab only.",
  private: 'Activity stays in this private tab and disappears when you close it. Saved settings still apply, but your userscript manager may forget changes you make here once the private window closes.',
  unknown: "Your userscript manager doesn't say whether this is a private window, so your activity, like seen posts and video spots, stays in this tab only. Saved settings still apply.",
  loading: 'Checking where this tab keeps activity.',
};

// panel: what mountPanel shares (panel.js), with query, current and preferenceSave read from it
// when they're needed, since the panel replaces them as it goes. panelActions: what
// createPanelActions made from it (panel-actions.js), resetUndo read from it the same way.
export function createPages(panel, panelActions) {
  const {
    settings, features, log, hider, diagnostics, actions, unavailable, environment, root, shadow, dialog,
    groups, pages, featurePages, pageFeatures, pageIsNew, newDots, newDot, drafts, openHelp, closedHelp,
    fieldErrors, freshErrors, pending, actionNotices, settingValue, bulkChangePending, featureRows, decisions,
    render, toast, showPage, showSetting, reloadFacebook,
  } = panel;
  const {
    fileInput, apply, runLinkAction, applySetup, exportSettings, resetSettings, undoReset, dismissUndo,
    currentUndo, copyReport, actionFailed, deleteLegacyActivity,
  } = panelActions;

  // A locked switch can't be turned on, but one that's on still turns off, so a feature that
  // failed partway can stop what did start. Locked and off, it stays focusable (aria-disabled
  // rather than disabled) so the note on why is still read with it.
  function toggle(key, label, { locked = false, describedBy } = {}) {
    const on = settingValue(key) === true;
    const stuck = locked && !on;
    return h('input', {
      class: 'switch', type: 'checkbox', role: 'switch', 'aria-label': t(label),
      'aria-describedby': describedBy, 'aria-disabled': stuck ? 'true' : null,
      checked: on, disabled: bulkChangePending(), dataset: { key },
      onclick: stuck ? (event) => event.preventDefault() : undefined,
      onchange: (event) => apply(key, event.target.checked),
    });
  }

  function optionControl(feature, option, dots) {
    const key = `${feature.id}.${option.key}`;
    const value = drafts.get(key) ?? settingValue(key);
    const errorId = `hfw-error-${key}`;
    const dotId = dots && newDots.isNew(key) ? `hfw-${key}-new` : null;
    const dot = dotId ? newDot(dotId) : null;
    const props = {
      dataset: { key }, 'aria-invalid': fieldErrors.has(key) ? 'true' : null,
      'aria-describedby': fieldErrors.has(key) ? errorId : null,
      disabled: bulkChangePending(),
      oninput: (event) => drafts.set(key, event.target.value),
    };
    const errorText = () => {
      const entry = fieldErrors.get(key);
      return typeof entry === 'function' ? entry() : entry;
    };
    // An empty list shows a few example lines, each its own phrase, so they come in every language.
    const placeholder = option.placeholder?.map((line) => t(line)).join('\n');
    const field = (control) => h('div', { class: 'field' }, h('label', null, dot ? h('span', null, t(option.label), dot) : t(option.label), control),
      fieldErrors.has(key) ? h('p', { class: 'field-error', id: errorId, role: freshErrors.has(key) ? 'alert' : null, text: errorText() }) : null);
    switch (option.type) {
      case 'toggle':
        return h('label', { class: 'option-toggle' }, toggle(key, option.label, { describedBy: dotId }), h('span', null, t(option.label), dot));
      case 'select':
        return field(h('select', { ...props, onchange: (event) => apply(key, option.choices.find((choice) => String(choice.value) === event.target.value)?.value, event.target) },
            option.choices.map((choice) => h('option', { value: String(choice.value), selected: choice.value === value, text: t(choice.label) }))));
      case 'number':
        return field(h('input', { ...props, type: 'number', value: String(value), required: true, min: option.min, max: option.max, onchange: (event) => apply(key, Number(event.target.value), event.target) }));
      default:
        // A short value, like a font name or a color, gets one line.
        if (option.lines === 1) {
          return field(h('input', { ...props, type: 'text', value, placeholder, maxLength: option.maxLength, spellcheck: 'false', onchange: (event) => apply(key, event.target.value.trim(), event.target) }));
        }
        return field(
          h('textarea', {
            ...props,
            // Code reads left to right in every language.
            rows: option.rows ?? 3, class: option.code ? 'code' : undefined, spellcheck: option.code ? 'false' : undefined, dir: option.code ? 'ltr' : undefined,
            // The browser stops a paste at the setting's limit, rather than the save failing
            // and the text being lost on the next redraw.
            maxLength: option.maxLength, placeholder,
            onchange: (event) => apply(key, event.target.value, event.target),
          }, value));
    }
  }

  // The links a feature lists on its card (ctx.actions.links), opened in this tab. An item with
  // no href is a plain line, and an item's action ({ label, run }) is a button beside it, named by
  // its own word and then the item.
  const linkSignatures = new WeakMap();
  function featureLinks(feature) {
    const found = actions?.links?.(feature.id);
    if (!found) return null;
    const node = !found.items.length ? h('div', { class: 'links-empty', dataset: { linksFor: feature.id }, text: t(found.empty) })
      : h('ol', { class: 'links', dataset: { linksFor: feature.id } }, found.items.map(({ label, detail, href, action }, index) => {
        const labelId = `hfw-${feature.id}-link-${index}`;
        const buttonId = `${labelId}-action`;
        return h('li', { class: action ? 'with-action' : null },
          href ? h('a', { href, text: label, dir: 'auto', id: action ? labelId : null }) : h('span', { class: 'link-label', id: labelId, text: label, dir: 'auto' }),
          detail ? h('span', { class: 'detail', text: detail, dir: 'auto' }) : null,
          action ? h('button', {
            class: 'button link-action', type: 'button', id: buttonId, 'aria-labelledby': `${buttonId} ${labelId}`,
            dataset: { key: `link:${feature.id}:${index}` }, text: t(action.label), onclick: () => runLinkAction(action),
          }) : null);
      }));
    linkSignatures.set(node, JSON.stringify(found));
    return node;
  }

  // A list item's button that went away with its item (Show again): the one now in its place, the
  // one before it, or the feature's switch when the list is empty.
  function nearestLinkAction(key) {
    const match = /^link:(.+):(\d+)$/.exec(key);
    if (!match) return null;
    const [, id, index] = match;
    return root.querySelector(`[data-key="${CSS.escape(`link:${id}:${Number(index) - 1}`)}"]`) ?? root.querySelector(`[data-key="${CSS.escape(id)}"]`);
  }

  // Buttons the feature added for itself (ctx.actions).
  function featureActions(feature) {
    const list = actions?.list(feature.id) ?? [];
    return h('div', { dataset: { actionsFor: feature.id, actionSignature: JSON.stringify(list.map(({ label, index }) => [label, index])) } },
      list.length ? h('div', { class: 'actions' }, list.map(({ label, run, index }) => actionButton(`action:${feature.id}:${index}`, label, run))) : null);
  }

  // label and busyLabel in English: the log keeps the English, the button shows t().
  function actionButton(key, label, run, { primary = false, busyLabel = 'Working...' } = {}) {
    const locked = bulkChangePending() && !pending.has(key) && key !== 'storage:retry';
    return h('button', {
      class: `button${primary ? ' primary' : ''}`, type: 'button', text: t(pending.has(key) ? busyLabel : label),
      dataset: { key }, disabled: locked, 'aria-disabled': pending.has(key) ? 'true' : null, 'aria-busy': pending.has(key) ? 'true' : null,
      onclick: () => {
        if (pending.has(key)) return;
        pending.add(key);
        render();
        const finish = () => {
          pending.delete(key);
          if (dialog.open) render();
        };
        const succeeded = () => { actionNotices.get(key)?.dismiss(); actionNotices.delete(key); };
        const failed = (error) => actionNotices.set(key, actionFailed(label, error));
        try {
          const result = run();
          if (result && typeof result.then === 'function') Promise.resolve(result).then(succeeded, failed).finally(finish);
          else { succeeded(); finish(); }
        } catch (error) {
          failed(error);
          finish();
        }
      },
    });
  }

  // A row's help: its first sentence, with the rest behind More, shown in place. A search that
  // finds the row by words in the rest opens it. id goes on a hidden copy of the whole text for
  // the row's control to read, since a screen reader leaves out the hidden part of a shown one.
  // shownTitle: the row's title as it shows, when that isn't just t(title).
  function help(key, title, description, { vars, id, shownTitle } = {}) {
    const text = t(description, vars);
    const [first, rest] = helpParts(description, vars, text);
    if (!rest) return h('div', { class: 'desc', id, text });
    const [plainFirst, plainRest] = firstSentence(english(description, vars), 'en');
    const found = panel.query.trim() !== '' && matchesHiddenHelp(panel.query, [rest, plainRest], [t(title), english(title), first, plainFirst]);
    const open = openHelp.has(key) || (found && !closedHelp.has(key));
    const restId = `hfw-${key}-more`;
    const more = h('span', { id: restId, hidden: !open, text: ` ${rest}` });
    // Named by its own word and then its row's title, since a screen reader's list of buttons
    // shows only names. The word it shows comes first in every language, so saying it works.
    const buttonId = `hfw-${key}-more-button`;
    const titleId = `hfw-${key}-more-title`;
    const toggleMore = (event) => {
      const opening = more.hidden;
      more.hidden = !opening;
      const button = event.currentTarget;
      button.setAttribute('aria-expanded', String(opening));
      button.textContent = opening ? t('Less') : t('More');
      if (opening) {
        openHelp.add(key);
        closedHelp.delete(key);
      } else {
        openHelp.delete(key);
        if (panel.query.trim()) closedHelp.add(key);
      }
    };
    return [
      h('div', { class: 'desc' }, first, more, ' ',
        h('button', { class: 'more', type: 'button', id: buttonId, 'aria-expanded': String(open), 'aria-controls': restId, 'aria-labelledby': `${buttonId} ${titleId}`, dataset: { key: `more:${key}` }, text: open ? t('Less') : t('More'), onclick: toggleMore })),
      h('span', { id: titleId, hidden: true, text: shownTitle ?? t(title) }),
      id ? h('div', { id, hidden: true, text }) : null,
    ];
  }

  // Where a row's help splits. The long text layout stretches each part in its own [ ], so the
  // sentence shown grows the way a longer translation would and still reads as whole.
  function helpParts(description, vars, text) {
    if (!language().transform) return firstSentence(text, language().lang);
    const [first, rest] = firstSentence(description, 'en');
    return rest ? [stretched(first, vars), stretched(rest, vars)] : [text, ''];
  }

  // dots: marks what an update added (new-dots.js), in a section's own view only.
  function featureCard(feature, { showOptions = false, dots = false } = {}) {
    const reason = unavailable.get(feature.id);
    const blocked = reason !== undefined;
    const on = settingValue(feature.id) === true;
    // Stable ids, so the switch reads its help, why it's unavailable and the reload note.
    const ids = { desc: `hfw-${feature.id}-desc`, note: `hfw-${feature.id}-note`, reload: `hfw-${feature.id}-reload`, dot: `hfw-${feature.id}-new` };
    const isNew = dots && newDots.featureIsNew(feature);
    const describedBy = [isNew ? ids.dot : null, ids.desc, blocked ? ids.note : null, feature.reload ? ids.reload : null].filter(Boolean).join(' ');
    const status = on && diagnostics?.hasStatus?.(feature.id) ? diagnostics.statusOf(feature.id) : undefined;
    // A hidden option is the feature's own store (the parts Hide parts of the page keeps), shown
    // as its list instead.
    const options = (feature.options ?? []).filter((option) => !option.hidden);
    return h('div', { class: `card${blocked ? ' unavailable' : ''}` },
      h('div', { class: 'row' },
        h('div', { class: 'text' },
          h('div', { class: 'title' }, t(feature.title), isNew ? newDot(ids.dot) : null),
          help(feature.id, feature.title, feature.description, { id: ids.desc }),
          blocked ? h('div', { class: 'note', id: ids.note, text: `${t(UNAVAILABLE_NOTES[reason] ?? UNAVAILABLE_NOTES.failed)}${on ? ` ${t('You can still turn it off.')}` : ''}` }) : null,
          feature.reload ? h('div', { class: 'note', id: ids.reload, text: t('Applies after Facebook reloads.') }) : null,
          status === undefined ? null : h('div', { class: 'note', 'data-status-for': feature.id, role: 'status', hidden: status === null, text: t(status ?? '') })),
        toggle(feature.id, feature.title, { locked: blocked, describedBy })),
      // A search result shows an off row's options too, so they can be set first. A line says
      // they wait for the switch, so a change there doesn't look like it did nothing.
      (on || showOptions) && options.length ? h('div', { class: 'options' },
        on ? null : h('p', { class: 'options-note', text: t('These take effect once the switch is on.') }),
        options.map((option) => optionControl(feature, option, dots))) : null,
      on ? featureLinks(feature) : null,
      on ? featureActions(feature) : null);
  }

  // A heading over a box of rows. tiles: a grid of tiles instead of the box.
  function groupBlock(id, title, children, { description, tiles = false } = {}) {
    const headingId = `hfw-group-${id}`;
    return h('div', { class: 'group', role: title ? 'group' : null, 'aria-labelledby': title ? headingId : null, dataset: { group: id } },
      title ? h('h4', { class: 'group-title', id: headingId, text: title }) : null,
      description ? h('p', { class: 'group-desc', text: description }) : null,
      h('div', { class: tiles ? 'tiles' : 'settings-group' }, ...children));
  }

  // A feature page's groups. A page with one group needs no heading over it.
  function pageView(pageId) {
    const shown = groups.filter((group) => group.page === pageId);
    return shown.map((group) => groupBlock(group.id, shown.length > 1 ? t(group.title) : null,
      features.filter((feature) => feature.section === group.id).map((feature) => featureCard(feature, { dots: true }))));
  }

  // Where a row lives, as its result link names it: the page, and the group on a page with more
  // than one. The angle mirrors itself in right to left text.
  function placeName(sectionId) {
    const group = groups.find((entry) => entry.id === sectionId);
    const page = t(pages.find((entry) => entry.id === (group?.page ?? sectionId)).title);
    return group && groups.filter((entry) => entry.page === group.page).length > 1 ? `${page} › ${t(group.title)}` : page;
  }

  function resultsView(found) {
    if (!found.length) return [h('p', { class: 'empty', text: t('No setting matches "{query}". Try a shorter word, or pick a page.', { query: panel.query.trim() }) })];
    return [h('div', { class: 'settings-group results' }, found.map((setting) => h('div', { class: 'result' },
      h('button', { class: 'result-section', type: 'button', text: t('In {section}', { section: placeName(setting.section) }), dataset: { key: `show:${setting.id}` }, onclick: (event) => showSetting(setting, event.currentTarget.closest('.result')) }),
      setting.render ? setting.render() : featureCard(setting, { showOptions: true }))))];
  }

  // How the extension's release check went (environment.update, extension only, from
  // src/core/extension.js updateStatus), with the newer release when there is one.
  // English keeps the browser's own date format, a translation its language's.
  const dateLocale = () => (language().value === 'en' || language().test ? undefined : language().lang);
  const when = (time) => new Date(time).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  function updateLine(status) {
    if (status.checking) return t('Checking GitHub now.');
    const checked = status.checkedAt === null ? '' : t('Checked {time}.', { time: when(status.checkedAt) });
    const lastWorked = status.checkedAt === null ? t('No check has worked yet.') : t('The last one that worked was {time}.', { time: when(status.checkedAt) });
    const tried = status.triedAt === null ? null : { time: when(status.triedAt) };
    const again = t('It tries again on its own.');
    if (status.state === 'current') return `${t('You have the newest release.')} ${checked}`.trim();
    if (status.state === 'newer') return checked;
    if (status.state === 'offline') return `${tried ? t("The check on {time} couldn't reach GitHub.", tried) : t("The last check couldn't reach GitHub.")} ${lastWorked} ${again}`;
    if (status.state === 'failed') return `${tried ? t("GitHub's answer to the check on {time} didn't make sense.", tried) : t("GitHub's answer to the last check didn't make sense.")} ${lastWorked} ${again}`;
    if (status.state === 'rate-limited') {
      const until = status.nextAt === null ? t('GitHub asked for a pause before the next check.') : t('GitHub asked for a pause, so the next check waits until {time}.', { time: when(status.nextAt) });
      return `${until} ${lastWorked}`;
    }
    return t('No check has finished for this version yet. It checks GitHub once a day.');
  }

  async function checkForUpdateNow() {
    const answer = await environment.checkForUpdate();
    if (answer?.asked !== false) return;
    const status = environment.update?.();
    toast(status?.state === 'rate-limited' && status.nextAt > Date.now()
      ? t('GitHub asked for a pause. The next check is after {time}.', { time: when(status.nextAt) })
      : t('It checked a moment ago. Try again in a couple of minutes.'));
  }

  function updateCard(status = environment.update?.()) {
    if (!status) return null;
    const { update } = status;
    const line = updateLine(status);
    return h('div', { class: 'card', dataset: { key: 'update' } },
      h('div', { class: 'title', text: update ? t('HushFacebook Web {version} is out', { version: update.version }) : t('Updates') }),
      update ? h('div', { class: 'desc', text: t("You have {version}. Download hushfacebook-web-extension.zip from the release and unzip it over the folder you loaded. Then click Reload on HushFacebook Web in your browser's extensions page. Your settings stay.", { version: environment.version }) }) : null,
      line ? h('div', { class: 'desc', text: line, dataset: { key: 'update:status' } }) : null,
      h('div', { class: 'actions' },
        update ? h('a', { class: 'button primary', href: update.url, target: '_blank', rel: 'noopener noreferrer', dataset: { key: 'update:open' }, text: t('Open the release') }) : null,
        environment.checkForUpdate ? actionButton('update:check', 'Check now', checkForUpdateNow, { primary: !update, busyLabel: 'Checking...' }) : null));
  }

  // A General row's title and description are English, with {name} words from vars, so search
  // can match them as shown and in English.
  function updateRow(status) {
    const check = environment.checkForUpdate ? [{ label: 'Check now', focusKey: 'update:check' }] : [];
    if (status.update) {
      return {
        id: 'update', section: 'general', title: 'HushFacebook Web {version} is out',
        description: 'You have {current}. Download the new extension files, then reload HushFacebook Web in your browser.',
        vars: { version: status.update.version, current: environment.version },
        options: [{ label: 'Open the release', focusKey: 'update:open' }, ...check], focusKey: 'update:open', render: () => updateCard(status),
      };
    }
    return {
      id: 'update', section: 'general', title: 'Updates',
      description: 'The extension checks GitHub for a newer release once a day. Check now asks right away.',
      options: check, focusKey: check.length ? 'update:check' : 'update', render: () => updateCard(status),
    };
  }

  function reloadCard() {
    return h('div', { class: 'reload-card', dataset: { key: 'reload-facebook' } },
      h('div', { class: 'text' },
        h('div', { class: 'title', text: t('Reload Facebook to apply this change') })),
      h('button', { class: 'button primary', type: 'button', text: t('Reload'), onclick: reloadFacebook }));
  }

  function externalLinkIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'link-external' })) svg.setAttribute(key, value);
    for (const d of ['M12 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6', 'M11 13l9-9', 'M15 4h5v5']) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  // How much of a Quick setup is already on, or for Reset to defaults how much it would change.
  function setupStatus(setup) {
    if (setup.reset) {
      const changed = [...settings.schema].filter(([key, spec]) => !KEPT_ON_RESET.includes(key) && JSON.stringify(settingValue(key)) !== JSON.stringify(spec.default)).length;
      return { text: changed ? plural(changed, '{count} setting changed', '{count} settings changed') : t('Nothing changed yet'), some: changed > 0 };
    }
    const keys = setup.keys.filter((key) => settings.schema.has(key));
    const on = keys.filter((key) => settingValue(key) === true).length;
    return { text: on === keys.length ? t('All on') : t('{on} of {total} on', { on, total: keys.length }), some: on > 0 };
  }

  // One tile per Quick setup. The button reads with its tile's name: Turn on, Quiet. Reset's tile
  // is named for what it does, Reset to defaults as in General, so that name alone is the button's.
  function setupTiles() {
    return h('div', { class: 'setup-tiles', dataset: { key: 'quick-setups' } }, QUICK_SETUPS.map((setup) => {
      const key = `quick:${setup.id}`;
      const ids = { title: `hfw-setup-${setup.id}`, button: `hfw-setup-${setup.id}-button` };
      const status = setupStatus(setup);
      return h('div', { class: `tile setup-tile${setup.reset ? ' reset' : ''}` },
        h('div', { class: 'tile-title', id: ids.title, text: t(setup.label) }),
        h('div', { class: 'tile-desc', text: t(setup.description) }),
        h('div', { class: 'tile-foot' },
          h('span', { class: `tile-count${status.some ? ' some' : ''}`, text: status.text }),
          h('button', {
            class: `button${setup.reset ? '' : ' primary'}`, type: 'button', id: ids.button, 'aria-labelledby': setup.reset ? ids.title : `${ids.button} ${ids.title}`,
            text: t(pending.has(key) ? 'Waiting...' : setup.reset ? 'Reset' : 'Turn on'), dataset: { key },
            // The tile being applied stays focusable, so keyboard focus stays on it.
            disabled: bulkChangePending() && !pending.has(key), 'aria-disabled': pending.has(key) ? 'true' : null, 'aria-busy': pending.has(key) ? 'true' : null,
            onclick: () => applySetup(setup.id),
          })));
    }));
  }

  // The same tiles as a search result, with the heading Overview gives them.
  function quickSetupsCard() {
    return h('div', { class: 'card' },
      h('div', { class: 'title', text: t('Quick setups') }),
      h('div', { class: 'desc', text: t(QUICK_SETUPS_NOTE) }),
      setupTiles());
  }

  // A tile for each feature page: what it's for, and how many of its switches are on.
  function pageTile(page) {
    const list = pageFeatures(page.id);
    const on = list.filter((feature) => settingValue(feature.id) === true).length;
    return h('button', { class: 'tile page-tile', type: 'button', dataset: { key: `go:${page.id}` }, onclick: () => showPage(page.id) },
      h('span', { class: 'tile-icon' }, navigationIcon(page.id)),
      h('span', { class: 'tile-copy' },
        h('span', { class: 'tile-title' }, t(page.title), pageIsNew(page.id) ? newDot() : null),
        h('span', { class: 'tile-desc', text: t(page.description) }),
        h('span', { class: `tile-count${on ? ' some' : ''}`, text: t('{on} of {total} on', { on, total: list.length }) })));
  }

  // What the script hid on this page since it loaded, so its work shows without a note on every
  // post. Show them shows every post still hidden, notes on or off, as a note's Show hidden does.
  function hiddenCard() {
    const counts = Object.entries(hider?.counts() ?? {}).sort((a, b) => b[1] - a[1]);
    const total = counts.reduce((sum, [, count]) => sum + count, 0);
    const dropped = diagnostics?.dropped?.() ?? 0;
    const showing = hider?.hiddenNow?.() ?? 0;
    return h('div', { class: `card hidden-count${total || dropped ? ' has-hidden' : ''}`, tabindex: '-1', dataset: { key: 'overview-hidden' } },
      // With nothing hidden on the page, the drops are the whole story, so they make the title.
      h('div', { class: 'hidden-copy' },
        h('div', { class: 'title', text: total ? t('Hidden on this page: {count}', { count: total }) : dropped ? t('Posts removed before they showed: {count}', { count: dropped }) : t('Nothing hidden on this page yet') }),
        counts.length ? h('div', { class: 'desc', text: counts.slice(0, TOP_REASONS).map(([reason, count]) => t('{reason}: {count}', { reason: reasonWords(reason), count })).join(t(', ')) }) : null,
        total && dropped ? h('div', { class: 'desc', text: t('Posts removed before they showed: {count}', { count: dropped }) }) : null),
      showing ? h('div', { class: 'actions' },
        h('button', { class: 'button', type: 'button', text: t('Show them'), dataset: { key: 'overview-hidden:show' }, onclick: showHidden })) : null);
  }

  // The card redraws even when nothing came back, so a button left from before goes away.
  function showHidden() {
    const { posts = 0, comments = 0 } = hider?.revealEvery?.() ?? {};
    refreshHiddenCard();
    if (posts && comments) toast(plural(posts + comments, 'Showing {count} hidden posts and comments again', 'Showing {count} hidden posts and comments again'));
    else if (posts) toast(plural(posts, 'Showing {count} hidden post again', 'Showing {count} hidden posts again'));
    else if (comments) toast(plural(comments, 'Showing {count} hidden comment again', 'Showing {count} hidden comments again'));
    else toast(t('Nothing is hidden on the page right now'));
  }

  // The hidden count keeps up while Overview is open, redrawn in place so focus stays put.
  let hiddenQueued = false;
  const refreshHiddenCard = () => {
    if (!dialog.open || panel.current !== 'overview' || hiddenQueued) return;
    hiddenQueued = true;
    requestAnimationFrame(() => {
      hiddenQueued = false;
      const node = root.querySelector('[data-key="overview-hidden"]');
      if (!node || !dialog.open) return;
      const active = shadow.activeElement;
      const focusedKey = node.contains(active) ? active.dataset.key : null;
      const next = hiddenCard();
      node.replaceWith(next);
      if (focusedKey) (next.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`) ?? next).focus({ preventScroll: true });
    });
  };

  function overviewView() {
    const attention = generalRows().filter((row) => row.group === 'attention' && OVERVIEW_ATTENTION.includes(row.id));
    return [
      attention.length ? groupBlock('overview-attention', null, attention.map((row) => row.render())) : null,
      groupBlock('overview-hidden', null, [hiddenCard()]),
      groupBlock('quick-setups', t('Quick setups'), [setupTiles()], { description: t(QUICK_SETUPS_NOTE), tiles: true }),
      // Not 'Pages': that phrase is Facebook's Pages in the Following feed choice, and a
      // translation can only give it one meaning.
      groupBlock('pages', t('Settings pages'), featurePages.map(pageTile), { tiles: true }),
    ].filter(Boolean);
  }

  function launcherCard() {
    return h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('div', { class: 'text' },
            h('div', { class: 'title', text: t('Show the settings button') }),
            help('ui.launcher', 'Show the settings button', LAUNCHER_NOTE, { vars: { opener: t(ALWAYS_OPENS) }, id: 'hfw-ui.launcher-desc' })),
          toggle('ui.launcher', 'Show the settings button', { describedBy: 'hfw-ui.launcher-desc' })));
  }

  // Never, only for the person's own filters, or always. The values aren't all strings, so the
  // choice is found again by its spelling, as a feature's select does.
  function hiddenNoteCard() {
    const key = 'ui.hiddenNote';
    const value = settingValue(key);
    const { choices } = settings.schema.get(key);
    const select = h('select', {
      dataset: { key }, 'aria-describedby': 'hfw-ui.hiddenNote-desc', disabled: bulkChangePending(),
      onchange: (event) => apply(key, choices.find((choice) => String(choice.value) === event.target.value)?.value, event.target),
    }, choices.map((choice) => h('option', { value: String(choice.value), selected: choice.value === value, text: t(choice.label) })));
    // Picked by value too: happy-dom 21 keeps the second of three options when the third is marked.
    select.value = String(value);
    return h('div', { class: 'card' },
      h('div', { class: 'title', text: t('Leave a note where a post was hidden') }),
      help(key, 'Leave a note where a post was hidden', HIDDEN_NOTE_NOTE, { id: 'hfw-ui.hiddenNote-desc' }),
      h('div', { class: 'options' }, h('div', { class: 'field' }, h('label', null, t('Leave a note'), select))));
  }

  function toolbarCountCard() {
    return h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('div', { class: 'text' },
            h('div', { class: 'title', text: t('Show the hidden count on the toolbar button') }),
            help('ui.toolbarCount', 'Show the hidden count on the toolbar button', TOOLBAR_COUNT_NOTE, { id: 'hfw-ui.toolbarCount-desc' })),
          toggle('ui.toolbarCount', 'Show the hidden count on the toolbar button', { describedBy: 'hfw-ui.toolbarCount-desc' })));
  }

  function loadWarningCard() {
    return h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('div', { class: 'text' },
            h('div', { class: 'title', text: t('Warn when the feed seems stuck') }),
            help('ui.loadWarning', 'Warn when the feed seems stuck', LOAD_WARNING_NOTE, { id: 'hfw-ui.loadWarning-desc' })),
          toggle('ui.loadWarning', 'Warn when the feed seems stuck', { describedBy: 'hfw-ui.loadWarning-desc' })));
  }

  // Each language keeps its own name, never translated, so English can always be found again,
  // and the title keeps the English word beside the translated one.
  function languageCard() {
    const value = settingValue('ui.language');
    const title = t('Language');
    const shownTitle = title === 'Language' ? title : `${title} (Language)`;
    return h('div', { class: 'card', dataset: { key: 'language' } },
      h('div', { class: 'title', text: shownTitle }),
      help('ui.language', 'Language', LANGUAGE_NOTE, { id: 'hfw-ui.language-desc', shownTitle }),
      h('div', { class: 'options' },
        h('div', { class: 'field' },
          h('label', null, title,
            h('select', {
              dataset: { key: 'ui.language' }, 'aria-describedby': 'hfw-ui.language-desc', disabled: bulkChangePending(),
              onchange: (event) => apply('ui.language', event.target.value, event.target),
            }, LANGUAGES.map((entry) => h('option', { value: entry.value, lang: entry.lang, selected: entry.value === value, text: entry.label })))))));
  }

  function backupCard() {
    return h('div', { class: 'card', dataset: { key: 'backup-restore' } },
        h('div', { class: 'title', text: t('Back up and restore') }),
        help('backup-restore', 'Back up and restore', BACKUP_NOTE),
        h('div', { class: 'actions' },
          h('button', { class: 'button primary', type: 'button', text: t('Back up settings'), dataset: { key: 'backup' }, disabled: bulkChangePending(), onclick: exportSettings }),
          actionButton('restore', 'Restore from a file', () => fileInput.click(), { busyLabel: 'Restoring...' }),
          actionButton('reset', 'Reset to defaults', resetSettings, { busyLabel: 'Resetting...' })));
  }

  function reportProblemCard() {
    const report = buildProblemReport({
      version: environment.version,
      browser: document.defaultView?.navigator?.userAgent ?? navigator.userAgent,
      manager: environment.manager,
      managerVersion: environment.managerVersion,
      features,
      settings,
    });
    return h('a', { class: 'card link-card', href: report.url, target: '_blank', rel: 'noopener noreferrer', dataset: { key: 'report-problem' } },
      h('div', { class: 'text' },
        h('div', { class: 'title', text: t('Report a problem') }),
        h('div', { class: 'desc', text: t(REPORT_NOTE) })),
      externalLinkIcon());
  }

  function kofiCard() {
    return h('a', { class: 'card link-card', href: KOFI_URL, target: '_blank', rel: 'noopener', dataset: { key: 'kofi' } },
      h('div', { class: 'text' },
        h('div', { class: 'title', text: t('Buy me a coffee') })),
      externalLinkIcon());
  }

  function storageRecoveryCard(state) {
    if (extensionReloaded(environment.storage)) {
      return h('div', { class: 'card', dataset: { key: 'storage-recovery' } },
        h('div', { class: 'title', text: t('HushFacebook Web was updated') }),
        h('div', { class: 'desc', text: t("This page still runs the copy from before the update, which can't save anything. Reload the page to pick up the new one. Changes made here since the update weren't saved.") }),
        h('div', { class: 'actions' },
          h('button', { class: 'button primary', type: 'button', text: t('Reload page'), dataset: { key: 'storage:reload' }, onclick: reloadFacebook })));
    }
    const loading = state === 'loading';
    return h('div', { class: 'card', dataset: { key: 'storage-recovery' }, tabindex: loading ? '-1' : null },
      h('div', { class: 'title', text: t(loading ? 'Loading saved settings' : "Saved settings aren't available") }),
      h('div', { class: 'desc', text: t(loading
        ? 'Recognized privacy requests wait while the extension confirms your saved choices.'
        : "Privacy choices aren't confirmed. Recognized requests are held back until you retry the connection.") }),
      loading ? null : h('div', { class: 'actions' }, actionButton('storage:retry', 'Retry', async () => {
        const loaded = await environment.storage.retry();
        if (!loaded) throw environment.storage.status().error ?? new Error("Saved settings still aren't available");
        toast(t('Saved settings loaded.'));
      }, { primary: true, busyLabel: 'Retrying...' })));
  }

  function saveRecoveryCard() {
    return h('div', { class: 'card save-recovery', dataset: { key: 'save-recovery' } },
      h('div', { class: 'title', text: t("Changes couldn't be saved") }),
      h('div', { class: 'desc', text: t('Your latest choices are still shown here. Retry to save them without losing the draft.') }),
      h('div', { class: 'actions' }, actionButton('settings:retry', 'Retry', async () => {
        await settings.retry();
        toast(t('Changes saved.'));
      }, { primary: true, busyLabel: 'Retrying...' })));
  }

  function resetUndoCard() {
    const reset = panelActions.resetUndo.kind === 'reset';
    return h('div', { class: 'card reset-undo', dataset: { key: 'reset-undo' } },
      h('div', { class: 'title', text: t(reset ? 'Settings were reset' : panelActions.resetUndo.kind === 'restore' ? 'Settings were restored' : 'Quick setup applied') }),
      h('div', { class: 'desc', text: t(reset
        ? "Undo puts back the choices you had before the reset. It stays here until you dismiss it or change a setting, and it's gone once you leave or reload this page."
        : "Undo puts back the choices you had before this change. It stays here until you dismiss it or change a setting, and it's gone once you leave or reload this page.") }),
      h('div', { class: 'actions' },
        actionButton('reset:undo', reset ? 'Undo reset' : 'Undo changes', undoReset, { primary: true, busyLabel: 'Undoing...' }),
        h('button', { class: 'button', type: 'button', text: t('Dismiss'), dataset: { key: 'reset:dismiss' }, disabled: pending.has('reset:undo'), onclick: dismissUndo })));
  }

  // Seen posts and playback state from before each account kept its own (core/activity.js).
  // They're only added to an account or deleted when you say so here.
  function legacyActivityCard(found) {
    const activity = environment.activity;
    const parts = [
      found.seen ? plural(found.seen, '{count} seen post', '{count} seen posts') : null,
      found.spots ? plural(found.spots, '{count} video spot', '{count} video spots') : null,
      found.speed ? t('a kept video speed') : null,
      found.volume ? t('a kept volume') : null,
    ].filter(Boolean);
    const list = parts.length > 1 ? t('{list} and {last}', { list: parts.slice(0, -1).join(t(', ')), last: parts.at(-1) }) : parts[0];
    return h('div', { class: 'card', dataset: { key: 'legacy-activity' } },
      h('div', { class: 'title', text: t('Activity from before accounts were kept apart') }),
      h('div', { class: 'desc', text: activity.perAccount
        ? t("This browser still has {list} from before each Facebook account kept its own. They aren't tied to any account. Add them to the account you're signed in to, or delete them.", { list })
        : t("This browser still has {list} from before each Facebook account kept its own. They aren't tied to any account. Add them to signed-out browsing, or delete them.", { list }) }),
      h('div', { class: 'actions' },
        actionButton('legacy:add', activity.perAccount ? 'Add to this account' : 'Use while signed out', async () => {
          await activity.addLegacy();
          toast(activity.perAccount
            ? t("Added to the account you're signed in to. The shared copy stays until you delete it.")
            : t('Added to signed-out browsing. The shared copy stays until you delete it.'));
        }, { primary: true, busyLabel: 'Adding...' }),
        actionButton('legacy:delete', 'Delete them', () => deleteLegacyActivity(activity), { busyLabel: 'Deleting...' })));
  }

  function generalRows() {
    const update = environment.update?.();
    const storageState = environment.storage?.status?.().state;
    const reloaded = extensionReloaded(environment.storage);
    // Once the account changed, here or in another tab, nothing goes to any account until a reload.
    const legacy = environment.activity?.check() ? environment.activity.legacy() : null;
    const activityContext = environment.activity?.context?.();
    // Only a private window can lose changes made here, so only that note asks for attention.
    const activityNote = ACTIVITY_CONTEXT_NOTES[activityContext];
    // Titles, descriptions and labels in English, as in a feature (see updateRow). group is one
    // of GENERAL_GROUPS.
    return [
      ...(reloaded ? [{
        id: 'storage-recovery', section: 'general', group: 'attention', title: 'HushFacebook Web was updated',
        description: 'Reload the page so it can save your changes again.', options: [{ label: 'Reload page' }], focusKey: 'storage:reload',
        render: () => storageRecoveryCard(environment.storage.status().state),
      }] : storageState && storageState !== 'ready' ? [{
        id: 'storage-recovery', section: 'general', group: 'attention', title: storageState === 'loading' ? 'Loading saved settings' : "Saved settings aren't available",
        description: 'Retry extension storage without treating defaults as loaded choices.', options: storageState === 'loading' ? [] : [{ label: 'Retry' }], focusKey: storageState === 'loading' ? 'storage-recovery' : 'storage:retry',
        render: () => storageRecoveryCard(environment.storage.status().state),
      }] : []),
      // Retrying a save can't work while the page runs the old copy. The card above says to reload.
      ...(panel.preferenceSave.state === 'error' && !reloaded ? [{
        id: 'save-recovery', section: 'general', group: 'attention', title: "Changes couldn't be saved",
        description: 'Retry unsaved choices without losing the draft.', options: [{ label: 'Retry' }], focusKey: 'settings:retry',
        render: saveRecoveryCard,
      }] : []),
      ...(currentUndo() ? [{
        id: 'reset-undo', section: 'general', group: 'attention', title: panelActions.resetUndo.kind === 'reset' ? 'Undo the settings reset' : 'Undo the settings change',
        description: 'Put back your earlier choices, until you change a setting or leave this page.',
        options: [{ label: panelActions.resetUndo.kind === 'reset' ? 'Undo reset' : 'Undo changes', focusKey: 'reset:undo' }, { label: 'Dismiss', focusKey: 'reset:dismiss' }], focusKey: 'reset:undo', render: resetUndoCard,
      }] : []),
      ...(update?.update ? [{ ...updateRow(update), group: 'attention' }] : []),
      ...(activityNote ? [{
        id: 'activity-context', section: 'general', group: activityContext === 'private' ? 'attention' : 'about', title: 'Activity in this tab', description: activityNote,
        render: () => h('div', { class: 'card', dataset: { key: 'activity-context' }, tabindex: '-1' },
          h('div', { class: 'title', text: t('Activity in this tab') }), h('div', { class: 'desc', text: t(activityNote) })),
      }] : []),
      ...(legacy ? [{
        id: 'legacy-activity', section: 'general', group: 'attention', title: 'Activity from before accounts were kept apart',
        description: environment.activity.perAccount
          ? 'Seen posts and video spots shared by everyone on this browser. Add them to this account or delete them.'
          : 'Seen posts and video spots shared by everyone on this browser. Use them while signed out or delete them.',
        options: [{ label: environment.activity.perAccount ? 'Add to this account' : 'Use while signed out', focusKey: 'legacy:add' }, { label: 'Delete them', focusKey: 'legacy:delete' }], focusKey: 'legacy:add', render: () => legacyActivityCard(legacy),
      }] : []),
      { id: 'ui.launcher', section: 'general', group: 'facebook', title: 'Show the settings button', description: LAUNCHER_NOTE, vars: { opener: t(ALWAYS_OPENS) }, render: launcherCard },
      // environment.update is there only in the extension, the build with a toolbar button.
      ...(environment.update ? [{ id: 'ui.toolbarCount', section: 'general', group: 'facebook', title: 'Show the hidden count on the toolbar button', description: TOOLBAR_COUNT_NOTE, keywords: ['badge', 'icon'], render: toolbarCountCard }] : []),
      { id: 'ui.hiddenNote', section: 'general', group: 'facebook', title: 'Leave a note where a post was hidden', description: HIDDEN_NOTE_NOTE, render: hiddenNoteCard },
      { id: 'ui.loadWarning', section: 'general', group: 'facebook', title: 'Warn when the feed seems stuck', description: LOAD_WARNING_NOTE, keywords: ['loading', 'popup'], render: loadWarningCard },
      { id: 'ui.language', section: 'general', group: 'yours', title: 'Language', description: LANGUAGE_NOTE, options: LANGUAGES.map((entry) => ({ label: entry.label })), keywords: ['translation', 'locale', 'right to left'], focusKey: 'ui.language', render: languageCard },
      { id: 'backup-restore', section: 'general', group: 'yours', title: 'Back up and restore', description: BACKUP_NOTE,
        options: [
          { label: 'Back up settings', focusKey: 'backup', keywords: ['backup', 'export'] },
          { label: 'Restore from a file', focusKey: 'restore', keywords: ['import', 'load'] },
          // The Overview tile's name through 0.0.47, so a search for it lands here too.
          { label: 'Reset to defaults', focusKey: 'reset', keywords: ['back to defaults'] },
        ], focusKey: 'backup', render: backupCard },
      ...(update && !update.update ? [{ ...updateRow(update), group: 'about' }] : []),
      { id: 'report-problem', section: 'general', group: 'about', title: 'Report a problem', description: REPORT_NOTE, keywords: ['bug', 'issue'], render: reportProblemCard },
      { id: 'kofi', section: 'general', group: 'about', title: 'Buy me a coffee', keywords: ['donate', 'kofi'], render: kofiCard },
    ];
  }

  function generalView() {
    const rows = generalRows();
    return GENERAL_GROUPS.map((group) => {
      const shown = rows.filter((row) => row.group === group.id);
      return shown.length ? groupBlock(`general-${group.id}`, group.title && t(group.title), shown.map((row) => row.render())) : null;
    }).filter(Boolean);
  }

  // Overview's own row for search, as a General row is.
  const overviewRows = () => [{
    id: 'quick-setups', section: 'overview', title: 'Quick setups', description: QUICK_SETUPS_NOTE,
    options: QUICK_SETUPS.map((setup) => ({ label: setup.label, keywords: setup.keywords, focusKey: `quick:${setup.id}` })),
    focusKey: 'quick:quiet', render: quickSetupsCard,
  }];

  function hiddenSummary() {
    const counts = Object.entries(hider?.counts() ?? {});
    return counts.length ? counts.map(([reason, count]) => `${reason} ${count}`).join(', ') : t('None yet');
  }

  // The values, the hide decisions and the log stay in English, as Copy report has them. A
  // decision line names where the post was hidden in words, where the report has a tag.
  function diagnosticsView() {
    const entries = log.entries().slice(-150);
    const blocked = features.filter((feature) => unavailable.has(feature.id))
      .map((feature) => `${t(feature.title)} (${t(UNAVAILABLE_SHORT[unavailable.get(feature.id)] ?? UNAVAILABLE_SHORT.failed)})`);
    return [
      h('div', { class: 'diagnostic-summary' },
        h('h4', { class: 'summary-title', text: t('Environment') }),
        h('div', { class: 'diagnostic-card' },
          h('dl', null,
            h('dt', { text: t('Version') }), h('dd', { text: environment.version }),
            h('dt', { text: t('Userscript manager') }), h('dd', { text: `${environment.manager} ${environment.managerVersion}` }),
            h('dt', { text: t('Injection mode') }), h('dd', { text: environment.mode }),
            h('dt', { text: t('Page access') }), h('dd', { text: t(environment.pageAccess === 'page' ? 'Yes' : 'No. Network and playback features are off. In Violentmonkey, set this script to inject into the page.') }),
            h('dt', { text: t("Features that didn't start") }), h('dd', { text: blocked.length ? blocked.join(', ') : t('None') }),
            h('dt', { text: t('Posts hidden since the page loaded') }), h('dd', { text: hiddenSummary() }),
            ...featureRows().flatMap(({ label, value }) => [h('dt', { text: t(label) }), h('dd', { text: value })])),
          h('div', { class: 'actions' }, actionButton('copy-report', 'Copy report', copyReport, { primary: true, busyLabel: 'Copying...' })))),
      h('section', { class: 'diagnostic-group' },
      h('h4', { class: 'subheading', text: t('Why posts were hidden') }),
      h('p', { class: 'desc', text: t('The last 50, newest first. Each post has a short tag instead of its id.') }),
      decisions().length
        ? h('div', { class: 'log', dir: 'ltr' }, decisions().slice().reverse().map((decision) => h('div', { text: decisionLine(decision) })))
        : h('p', { class: 'empty', text: t('Nothing hidden yet.') })),
      h('section', { class: 'diagnostic-group' },
      h('h4', { class: 'subheading', text: t('Recent log') }),
      entries.length
        ? h('div', { class: 'log', dir: 'ltr' }, entries.map((entry) => h('div', { class: entry.level, text: `${entry.time.slice(11, 19)} ${entry.level.padEnd(5)} ${entry.message}${entry.detail ? `\n    ${entry.detail}` : ''}` })))
        : h('p', { class: 'empty', text: t('Nothing logged yet.') })),
    ];
  }

  let statusQueued = false;
  // A card's status line is rewritten where it is, so a list being typed into keeps its focus.
  const refreshStatuses = () => {
    if (!dialog.open || statusQueued || !root.querySelector('[data-status-for]')) return;
    statusQueued = true;
    requestAnimationFrame(() => {
      statusQueued = false;
      for (const node of root.querySelectorAll('[data-status-for]')) {
        const text = t(diagnostics.statusOf(node.getAttribute('data-status-for')) ?? '');
        node.hidden = text === '';
        if (node.textContent !== text) node.textContent = text;
      }
      // Status-driven recovery can add a Retry action or acknowledge a watched entry while
      // this page stays open. Replace only those widgets, preserving any input being edited.
      for (const node of root.querySelectorAll('[data-actions-for], [data-links-for]')) {
        const id = node.dataset.actionsFor ?? node.dataset.linksFor;
        const feature = features.find((item) => item.id === id);
        if (!feature) continue;
        const buttons = node.dataset.actionsFor !== undefined;
        const found = buttons ? actions?.list(id) ?? [] : actions?.links?.(id);
        const signature = buttons ? JSON.stringify(found.map(({ label, index }) => [label, index])) : JSON.stringify(found);
        if (signature === (buttons ? node.dataset.actionSignature : linkSignatures.get(node))) continue;
        const active = shadow.activeElement;
        const restore = node.contains(active);
        const replacement = buttons ? featureActions(feature) : featureLinks(feature);
        if (!replacement) continue;
        node.replaceWith(replacement);
        if (restore) {
          const next = active.dataset?.key ? replacement.querySelector(`[data-key="${CSS.escape(active.dataset.key)}"]`) ?? nearestLinkAction(active.dataset.key)
            : [...replacement.querySelectorAll('a')].find((link) => link.getAttribute('href') === active.getAttribute('href'));
          (next ?? root.querySelector(`[data-key="${CSS.escape(id)}"]`))?.focus({ preventScroll: true });
        }
      }
    });
  };

  return {
    pageView, resultsView, reloadCard, overviewView, generalView, diagnosticsView, overviewRows, generalRows,
    nearestLinkAction, refreshHiddenCard, refreshStatuses,
  };
}
