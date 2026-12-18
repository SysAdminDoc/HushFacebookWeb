// What the panel's buttons do to settings: save one change (apply), turn on a Quick setup, back
// up, restore and reset, with Undo after a Quick setup, a restore or a reset, and copy the
// Diagnostics report. A failure in any of them puts up the error notice through actionError.
//
// actionError's message reaches the translation template only from calls in this file, since the
// phrase collector (scripts/lib/phrases.mjs) follows a parameter through the calls in its own
// file. So every action that reports a failure in its own words lives here, Delete on the card for
// activity from before accounts were kept apart among them, and a button in pages.js reports its
// failure through actionFailed.

import { saveThroughLink } from '../core/download.js';
import { plural, t } from '../core/i18n.js';
import { MAX_BACKUP_BYTES } from '../core/settings.js';
import { buildDiagnosticReport } from './diagnostic-report.js';
import { h } from './h.js';
import { applyQuickSetup } from './quick-setups.js';
import { codeIn } from './toasts.js';

// panel: what mountPanel shares (panel.js). preferenceSave and lastErrorNotice are read from it
// when they're needed, since the panel replaces them as it goes.
export function createPanelActions(panel) {
  const {
    settings, log, hider, unavailable, environment, root, dialog, drafts, fieldErrors, freshErrors, pending,
    settingValue, bulkChangePending, featureRows, decisions, render, refreshChrome, toast, announceError,
  } = panel;

  // The choices from before the last reset, held in memory for this page and account until
  // Undo puts them back, the person dismisses it, or a later change here or in another tab
  // supersedes the reset. after is the committed reset record it undoes.
  let resetUndo = null;
  // The notice offering Undo for resetUndo, if it's still up.
  let undoNotice = null;
  const accountMatches = () => environment.accountMatches?.() ?? true;
  const recordValue = (record, key) => (Object.hasOwn(record, key) ? record[key] : settings.schema.get(key).default);
  const sameAs = (read, record) => [...settings.schema.keys()].every((key) => JSON.stringify(read(key)) === JSON.stringify(recordValue(record, key)));
  const currentUndo = () => {
    if (resetUndo && !resetUndo.restoring && !accountMatches()) resetUndo = null;
    return resetUndo;
  };
  // A failed Undo leaves its choices waiting to save, so showing them still counts as the reset's.
  // Once they're saved (a Retry got them through) the Undo is done.
  const supersedeUndo = () => {
    if (!resetUndo || resetUndo.restoring) return;
    const { previous, after } = resetUndo;
    if (sameAs(settings.get, previous) || (!sameAs(settingValue, after) && !sameAs(settingValue, previous))) resetUndo = null;
  };

  // The file picker behind Restore from a file (backupCard in pages.js). The panel puts it in the
  // dialog.
  const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: importSettings });

  async function apply(key, value, control) {
    if (bulkChangePending()) return;
    const draft = control?.value;
    try {
      const spec = settings.schema.get(key);
      if (control && !control.validity.valid) {
        throw new TypeError(spec.type === 'number' ? t('Enter a number from {min} to {max}.', { min: spec.min, max: spec.max }) : t('Check this value and try again.'));
      }
      const problem = spec?.validate?.(value);
      if (problem) {
        if (control) {
          drafts.set(key, draft);
          fieldErrors.set(key, () => spec.validate(value));
          freshErrors.add(key);
        }
        refreshChrome();
        if (dialog.open) render();
        return;
      }
      drafts.delete(key);
      fieldErrors.delete(key);
      await settings.set(key, value);
    } catch (error) {
      if (control && error instanceof TypeError) {
        drafts.set(key, draft);
        fieldErrors.set(key, error.message);
        freshErrors.add(key);
      }
      if (!(control && error instanceof TypeError)) actionError("Couldn't save your change. Try again", error);
      refreshChrome();
      if (dialog.open) render();
    }
  }

  function runLinkAction(action) {
    const failed = (error) => actionFailed(action.label, error);
    try {
      const result = action.run();
      if (result && typeof result.then === 'function') Promise.resolve(result).catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  function applySetup(id) {
    const key = `quick:${id}`;
    if (bulkChangePending()) return;
    pending.add(key);
    render();
    settings.whenLoaded(() => {
      const previous = settings.snapshot({ displayed: true });
      const finish = () => {
        pending.delete(key);
        if (dialog.open) render();
      };
      const succeeded = (changed) => {
        // Typed values Reset to defaults throws away are a change the person can see.
        const clearedDrafts = id === 'defaults' && drafts.size > 0;
        if (id === 'defaults') {
          drafts.clear();
          fieldErrors.clear();
          render();
        }
        // A Quick setup that found its switches already on wrote nothing, so it has nothing to undo,
        // even while a failed save leaves another choice showing that isn't saved yet.
        const undo = (changed || id === 'defaults') && rememberUndo(previous, { kind: id === 'defaults' ? 'reset' : 'quick', focusKey: key });
        if (dialog.open) render();
        let message;
        if (changed) message = plural(changed, 'Changed {count} setting.', 'Changed {count} settings.');
        else if (undo || clearedDrafts) message = t('Settings are back to their defaults.');
        else message = t(id === 'defaults' ? 'Nothing to change. Your settings were already at their defaults.' : 'Nothing to change. Those settings were already on.');
        if (undo) offerUndo(message);
        else toast(message);
      };
      const failed = (error) => actionError("Couldn't apply the Quick setup. Try again", error);
      try {
        const result = applyQuickSetup(settings, id);
        if (result && typeof result.then === 'function') {
          result.then(succeeded, failed).finally(finish);
        } else {
          succeeded(result);
          finish();
        }
      } catch (error) {
        failed(error);
        finish();
      }
    });
  }

  function exportSettings() {
    try {
      saveThroughLink(new Blob([settings.exportJson()], { type: 'application/json' }),
        `hushfacebook-web-settings-${new Date().toISOString().slice(0, 10)}.json`, document, root);
      toast(t(panel.preferenceSave.pending.length ? 'Settings saved to a file, including choices waiting to save.' : 'Settings saved to a file.'));
    } catch (error) {
      actionError("Couldn't back up settings. Try again", error);
    }
  }

  async function importSettings() {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (bulkChangePending()) return;
    pending.add('import');
    pending.add('restore');
    render();
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new TypeError('Choose a settings file smaller than 1 MB');
      const text = await file.text();
      await new Promise((resolve) => settings.whenLoaded(resolve));
      const { applied, skipped, previous } = await settings.importJson(text, { withPrevious: true });
      drafts.clear();
      fieldErrors.clear();
      const undo = previous && rememberUndo(previous, { kind: 'restore', focusKey: 'restore' });
      const message = skipped.length
        ? plural(applied.length, "Restored {count} setting, and skipped {skipped} this version can't use.", "Restored {count} settings, and skipped {skipped} this version can't use.", { skipped: skipped.length })
        : plural(applied.length, 'Restored {count} setting.', 'Restored {count} settings.');
      if (undo) offerUndo(message);
      else toast(message);
    } catch (error) {
      // A refusal settings built in the chosen language carries it in shown, the English in message.
      const shown = error instanceof TypeError && typeof error.shown === 'string';
      actionError(shown ? error.shown : error instanceof TypeError ? error.message : "Couldn't restore settings. Choose a valid backup and try again", error, undefined, { translated: shown });
    } finally {
      pending.delete('import');
      pending.delete('restore');
      if (dialog.open) render();
    }
  }

  function rememberUndo(previous, { kind, focusKey }) {
    const after = settings.snapshot();
    if (sameAs((key) => recordValue(previous, key), after) || !accountMatches()) return false;
    resetUndo = { previous, after, restoring: false, kind, focusKey };
    return true;
  }

  // Each notice's Undo acts only on the change it announced, and a newer change takes the
  // older notice down, so an Undo left on screen can't put back the wrong change.
  function offerUndo(message) {
    undoNotice?.dismiss();
    const record = resetUndo;
    undoNotice = toast(message, { action: { label: 'Undo', run: () => startUndo(record) } });
  }

  function dropUndoNotice() {
    undoNotice?.dismiss();
    undoNotice = null;
  }

  function resetSettings() {
    const run = () => {
      const succeeded = (previous) => {
        drafts.clear();
        fieldErrors.clear();
        // Resetting settings that were already at their defaults keeps any earlier Undo.
        rememberUndo(previous, { kind: 'reset', focusKey: 'reset' });
        render();
        if (resetUndo) offerUndo(t('Settings are back to their defaults. Undo stays in General until you change a setting or leave this page.'));
        else toast(t('Settings are back to their defaults.'));
      };
      const saved = settings.reset();
      return saved && typeof saved.then === 'function' ? saved.then(succeeded) : succeeded(saved);
    };
    let syncResult;
    let ranSync = false;
    let deferred = false;
    let resolveWait;
    let rejectWait;
    settings.whenLoaded(() => {
      if (!deferred) {
        ranSync = true;
        syncResult = run();
        return;
      }
      try {
        resolveWait(run());
      } catch (error) {
        rejectWait(error);
      }
    });
    if (ranSync) return syncResult;
    deferred = true;
    return new Promise((resolve, reject) => {
      resolveWait = resolve;
      rejectWait = reject;
    });
  }

  // Puts back the choices from before the reset once storage has saved them. A failure keeps
  // the Undo in General for another try.
  function undoReset() {
    const undo = currentUndo();
    if (!undo) {
      toast(t("Undo isn't available any more. A setting changed, or another Facebook account signed in."));
      if (dialog.open) render();
      return undefined;
    }
    undo.restoring = true;
    return Promise.resolve().then(() => settings.restore(undo.previous)).then(
      () => {
        undo.restoring = false;
        if (resetUndo === undo) {
          resetUndo = null;
          dropUndoNotice();
        }
        toast(t(undo.kind === 'reset' ? 'Your settings from before the reset are back.' : 'Your settings from before the change are back.'));
        if (dialog.open) {
          render();
          root.querySelector(`[data-key="${CSS.escape(undo.focusKey)}"]`)?.focus({ preventScroll: true });
        }
      },
      (error) => {
        undo.restoring = false;
        actionError(undo.kind === 'reset' ? "Couldn't undo the settings reset. Undo is still in General" : "Couldn't undo those settings changes. Undo is still in General", error);
      },
    );
  }

  // The notice's Undo, sharing the General row's busy state so the two can't both run. expected
  // is the change that notice announced. Once a newer one replaced it, there's nothing to undo.
  function startUndo(expected) {
    if (bulkChangePending() || pending.has('reset:undo')) return;
    if (expected && currentUndo() !== expected) {
      toast(t("Undo isn't available any more. A setting changed, or another Facebook account signed in."));
      return;
    }
    pending.add('reset:undo');
    if (dialog.open) render();
    Promise.resolve(undoReset()).finally(() => {
      pending.delete('reset:undo');
      if (dialog.open) render();
    });
  }

  function dismissUndo() {
    const focusKey = currentUndo()?.focusKey ?? 'reset';
    resetUndo = null;
    dropUndoNotice();
    render();
    root.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
    toast(t('Undo dismissed.'));
  }

  async function copyReport() {
    const report = buildDiagnosticReport({
      version: environment.version,
      manager: environment.manager,
      managerVersion: environment.managerVersion,
      mode: environment.mode,
      pageAccess: environment.pageAccess,
      browser: navigator.userAgent,
      settings,
      unavailable,
      hidden: hider?.counts() ?? {},
      rows: featureRows(),
      decisions: decisions(),
      log: log.entries(),
    });
    try {
      await navigator.clipboard.writeText(report);
      toast(t('Report copied. Paste it into a GitHub issue.'));
    } catch (error) {
      actionError("Couldn't copy the report", error);
    }
  }

  function actionError(message, error, vars, { translated = false } = {}) {
    log.error('A settings action failed. Try again', error);
    const code = codeIn(error);
    const text = code === 'ACTIVITY_SAVE_UNCONFIRMED'
      ? t('This activity save is still unconfirmed. Your recovery copy stays here.')
      : code === 'ACTIVITY_REGISTER_CONFLICT'
        ? t('Two tabs saved different activity. Try the action again to use this copy')
      : translated ? message : t(message, vars);
    announceError({ message }, true, text, error ?? null);
    return panel.lastErrorNotice;
  }

  // A button's own action failed, named by its English label. The one place these words are
  // written, for runLinkAction and for actionButton in pages.js.
  function actionFailed(label, error) {
    return actionError('{action} failed. Try again', error, { action: t(label) });
  }

  // Delete them on the card for activity from before accounts were kept apart (legacyActivityCard
  // in pages.js), with Undo on its notice.
  async function deleteLegacyActivity(activity) {
    const undo = await activity.clearLegacy();
    let failureNotice = null;
    const notice = toast(t('Deleted the activity from before accounts were kept apart.'), { action: { label: 'Undo', keep: true, run: async () => {
      try {
        await undo();
        failureNotice?.dismiss();
        notice.dismiss();
        if (dialog.open) render();
      } catch (error) {
        failureNotice = actionError("Couldn't restore the deleted activity. Try Undo again", error);
      }
    } } });
  }

  return {
    fileInput, apply, runLinkAction, applySetup, exportSettings, resetSettings, undoReset, dismissUndo, currentUndo,
    supersedeUndo, copyReport, actionFailed, deleteLegacyActivity,
    // General's Undo row and card (pages.js) read what it undoes once currentUndo() has said there is one.
    get resetUndo() { return resetUndo; },
  };
}
