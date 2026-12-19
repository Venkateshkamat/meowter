import * as vscode from 'vscode';
import { ActivityTracker } from './activity';
import { BreakPanel, WebviewReport } from './breakPanel';
import { CatOverlay, OverlayState } from './catOverlay';
import { CatStyle, enabledStyles } from './catStyles';
import { gutterCatVisible, normalizeCompanionCoat, parseCursorCat, parseGutterCat } from './companion';
import { CursorCat, CursorCatState } from './cursorCat';
import { GutterCat, GutterCatState } from './gutterCat';
import { BurstKind } from './gutterCatPlan';
import { Notifier, NOTICE_BUTTON, NOTICE_MESSAGE, shouldPauseForNotice } from './notice';
import { SharedStateStore, StateWatcher } from './sharedState';
import { SharedTimer } from './stateSync';
import {
  canPause,
  DEFAULT_BREAK_INTERVAL_MINUTES,
  DEFAULT_IDLE_THRESHOLD_MINUTES,
  effectiveIntervalMs,
  formatStatusText,
  graceForInterval,
  IntervalGrace,
  isCounting,
  MS_PER_MINUTE,
  nextMidnight,
  normalizeCatCount,
  normalizeMinutes,
  parseIntervalInput,
  remainingMinutes,
  freshState,
  SharedState,
  validateIntervalInput
} from './timer';
import { exportsForMode } from './testApi';
import { ensureSalt, isVisitorBreak } from './visitor';

/** One counting tick per second, only while this window is focused or a break is showing. */
const TICK_MS = 1000;
/** Other windows' writes arrive as file-system events; this is only a cheap safety net (a stat, no read). */
const SAFETY_POLL_MS = 60_000;
/** Used instead when the directory cannot be watched. */
const FALLBACK_POLL_MS = 1000;
/** Coalesces the burst of events one atomic write produces. */
const WATCH_DEBOUNCE_MS = 30;
/** The midnight check runs at least this often, so a sleeping laptop or a clock change cannot make it miss the day. */
const MIDNIGHT_CHECK_MAX_MS = 60 * 60_000;

export interface MeowterTestApi {
  /** The `vscode.ExtensionMode` this extension was activated in. */
  getExtensionMode(): vscode.ExtensionMode;
  getState(): SharedState;
  getStateFilePath(): string;
  startBreakNow(): Promise<void>;
  pause(): Promise<void>;
  /** Re-reads the shared file (as a file-system event would), then runs one tick. */
  tickNow(): Promise<void>;
  /** One tick from memory only: no disk access unless a flush falls due. */
  tickMemory(): Promise<void>;
  /** Writes the active time counted in this window to the shared file now. */
  flushNow(): Promise<void>;
  /** Active time counted in this window that the shared file does not have yet. */
  getPendingMs(): number;
  /** File reads and writes made by this window so far. */
  getIoStats(): { reads: number; writes: number };
  /** Whether the 1 s tick is running (only while focused or during a break). */
  isTicking(): boolean;
  /** Whether the state directory is watched (otherwise it is polled). */
  isWatching(): boolean;
  /** Kills the file watcher, as if it had died; other windows must still be noticed. */
  stopWatchingForTest(): void;
  startWatchingForTest(): void;
  isBreakPanelOpen(): boolean;
  getStatusBarText(): string;
  getBreakPanelForTest(): vscode.WebviewPanel | undefined;
  getWebviewReport(): WebviewReport;
  /** Decorations currently drawn over the visible editors. */
  getOverlayState(): OverlayState;
  /** The small cat at the end of the cursor line: whether it is drawn, where, and its picture. */
  getCursorCatState(): CursorCatState;
  /** The small cat in the margin beside the line numbers: whether it is drawn, where, its pose and its picture. */
  getGutterCatState(): GutterCatState;
  /** Plays one of the gutter cat's bursts now instead of waiting for the next one; false if it cannot play. */
  playGutterCatBurst(kind: BurstKind): boolean;
  /** Replaces the break notification UI (tests); pass undefined to restore the real one. */
  setNotifier(notifier: Notifier | undefined): void;
  /** How this window shows the current break: cats over the editors, or the fallback cat tab. */
  getBreakMode(): 'overlay' | 'tab' | undefined;
  /** Command run when the status bar item is clicked (the pause command during a break, else the settings). */
  getStatusBarCommand(): string | undefined;
  getStatusBarTooltip(): string;
  /** Makes the wanderers of the next breaks beckon as their first move (true); undefined goes back to the real chance. */
  forceBeckon(on: boolean | undefined): void;
  /** Forces the next breaks to bring the visitor (true) or the cats (false); undefined goes back to the real choice. */
  forceVisitor(on: boolean | undefined): void;
  /** Whether the break showing now (this window's surfaces) brings the visitor. */
  isVisitorBreak(): boolean;
  /** Whether the break with this id brings the visitor, by the real choice (the one every window makes). */
  visitorChoice(breakId: number): boolean;
}

export const PAUSE_COMMAND = 'meowter.pause';
const SETTINGS_COMMAND = {
  title: 'Meowter settings',
  command: 'workbench.action.openSettings',
  arguments: ['meowter.breakIntervalMinutes']
};

const vscodeNotifier: Notifier = {
  show: (message, ...buttons) => vscode.window.showInformationMessage(message, ...buttons)
};

interface Settings {
  intervalMs: number;
  idleMs: number;
  catCount: number;
  /** The enabled cat styles, in the fixed style order. */
  styles: CatStyle[];
  /** Show the small cat at the end of the line the text cursor is on. */
  cursorCat: boolean;
  /** Show the small cat in the margin beside the line numbers. */
  gutterCat: boolean;
  /** Coat of the small companion cats (the cursor cat and the gutter cat). */
  companionCoat: string;
}

function readSettings(): Settings {
  const cfg = vscode.workspace.getConfiguration('meowter');
  return {
    intervalMs:
      normalizeMinutes(cfg.get('breakIntervalMinutes'), DEFAULT_BREAK_INTERVAL_MINUTES) * MS_PER_MINUTE,
    idleMs: normalizeMinutes(cfg.get('idleThresholdMinutes'), DEFAULT_IDLE_THRESHOLD_MINUTES) * MS_PER_MINUTE,
    catCount: normalizeCatCount(cfg.get('catCount')),
    styles: enabledStyles(cfg.get('styles')),
    cursorCat: parseCursorCat(cfg.get('cursorCat')),
    gutterCat: parseGutterCat(cfg.get('gutterCat')),
    companionCoat: normalizeCompanionCoat(cfg.get('companionCoat'))
  };
}

let shutdown: (() => Promise<void>) | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<MeowterTestApi | undefined> {
  const store = new SharedStateStore(context.globalStorageUri.fsPath);
  await store.ensureDir();
  // The salt the choice of visitor breaks is mixed with: one per install, the same in every window (see visitor.ts).
  const visitorSalt = await ensureSalt(context.globalStorageUri.fsPath);
  /** The real choice for a break id: the same in every window, as it depends on shared data only. */
  const chooseVisitor = (breakId: number): boolean => visitorSalt !== undefined && isVisitorBreak(breakId, visitorSalt);
  let visitorOverride: boolean | undefined;
  let beckonOverride: boolean | undefined;
  // A file that cannot be read now is not "no state": start fresh in memory and let the first refresh adopt the real one.
  const core = new SharedTimer(
    store,
    await store.read().catch((err) => {
      console.error('Meowter: could not read shared state', err);
      return freshState();
    })
  );
  // Settings are read once and again only when they change, not on every tick.
  let settings = readSettings();
  // Set when the interval was lowered below the time already counted (see IntervalGrace).
  let intervalGrace: IntervalGrace | undefined;
  /** The interval counted against right now. */
  const intervalNow = (): number => effectiveIntervalMs(settings.intervalMs, intervalGrace, core.view);
  const activity = new ActivityTracker();
  const breakPanel = new BreakPanel(context.extensionUri);
  const overlay = new CatOverlay();
  const cursorCat = new CursorCat();
  const gutterCat = new GutterCat();
  /** The small cat follows the settings and steps aside while a break is showing. */
  const updateCompanions = (): void => {
    cursorCat.configure({ enabled: settings.cursorCat, coat: settings.companionCoat, breakActive: core.view.breakActive });
    // The gutter cat stays during a break, unless that break brings the visitor: then it is gone until the break ends.
    gutterCat.configure({
      enabled: gutterCatVisible(settings.gutterCat, core.view.breakActive, breakVisitor),
      coat: settings.companionCoat
    });
  };
  let notifier: Notifier = vscodeNotifier;
  let breakMode: 'overlay' | 'tab' | undefined;
  /** Whether the break showing now brings the visitor instead of the cats (decided from its id, see chooseVisitor). */
  let breakVisitor = false;
  /** What the open break tab was opened with. */
  let panelVisitor = false;
  let noticedBreakId: number | undefined;
  let noEditorTimer: ReturnType<typeof setTimeout> | undefined;
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = SETTINGS_COMMAND;

  // Serializes panel open/close so ticks and pause requests cannot interleave.
  let queue: Promise<void> = Promise.resolve();

  // The status bar is only touched when what it shows changes (each assignment is a message to the UI process).
  let shownText: string | undefined;
  let shownBreak: boolean | undefined;
  let shownTooltip: string | undefined;
  const updateStatusBar = (state: SharedState): void => {
    const intervalMs = effectiveIntervalMs(settings.intervalMs, intervalGrace, state);
    const text = formatStatusText(state, intervalMs);
    if (text !== shownText) {
      shownText = text;
      statusBar.text = text;
    }
    if (state.breakActive !== shownBreak) {
      shownBreak = state.breakActive;
      // During a break the item is a pause button too: notifications auto-hide, the status bar stays.
      statusBar.command = state.breakActive ? { title: NOTICE_BUTTON, command: PAUSE_COMMAND } : SETTINGS_COMMAND;
    }
    const tooltip = state.breakActive
      ? `Meowter: time for a break! Click "${NOTICE_BUTTON}" to send the cats away and restart the timer.`
      : `Meowter: ${remainingMinutes(state.activeMs, intervalMs)} min of active IDE use until your next break. ` +
        'Click to change the break interval.';
    if (tooltip !== shownTooltip) {
      shownTooltip = tooltip;
      statusBar.tooltip = tooltip;
    }
  };

  // The break notification is the pause control. Its result (button or dismissal) pauses, but only
  // while the break it was shown for is still the current one: a stale notification is ignored.
  const showNotice = (breakId: number): void => {
    if (noticedBreakId === breakId) {
      return;
    }
    noticedBreakId = breakId;
    const onResult = async (): Promise<void> => {
      // Judge by the shared file as it is now, not by what this window last saw.
      await core.refresh().catch(() => false);
      if (shouldPauseForNotice(breakId, core.view)) {
        void pause();
      }
    };
    try {
      Promise.resolve(notifier.show(NOTICE_MESSAGE, NOTICE_BUTTON)).then(onResult, (err) =>
        console.error('Meowter: break notification failed', err)
      );
    } catch (err) {
      console.error('Meowter: break notification failed', err);
    }
  };

  // Brings this window's UI in line with the shared file.
  const reconcileNow = async (): Promise<void> => {
    const state = core.view;
    reconciledKey = stateKey(state);
    updateStatusBar(state);
    // What this break brings is decided before the companions are looked at: the gutter cat follows it.
    breakVisitor = state.breakActive && (visitorOverride ?? chooseVisitor(state.breakId));
    updateCompanions();
    if (state.breakActive) {
      showNotice(state.breakId);
      if (!breakMode) {
        // Cats over the visible editors, or the cat tab when none is visible.
        breakMode = CatOverlay.candidates().length > 0 ? 'overlay' : 'tab';
      } else if (breakMode === 'overlay' && CatOverlay.candidates().length === 0) {
        // Every text editor was closed during the break: nothing is left to draw on, so use the cat tab.
        // It stays even if an editor becomes visible again (no flip-flopping between the two surfaces).
        overlay.stop();
        breakMode = 'tab';
      }
      if (breakMode === 'overlay') {
        overlay.start(() => ({ catCount: settings.catCount, styles: settings.styles, visitor: breakVisitor, beckon: beckonOverride === true }));
      } else {
        if (breakPanel.isOpen && panelVisitor !== breakVisitor) {
          // The next break replaced this one without this window seeing a break-free state in between.
          await breakPanel.close();
        }
        if (!breakPanel.isOpen) {
          panelVisitor = breakVisitor;
          await breakPanel.show(settings.catCount, settings.styles, breakVisitor, beckonOverride === true);
        }
      }
    } else {
      breakMode = undefined;
      // Break ids can start over (the file was deleted): the next break must be announced even with an id seen before.
      noticedBreakId = undefined;
      overlay.stop();
      if (breakPanel.isOpen) {
        await breakPanel.close();
      }
    }
  };
  const reconcile = (): Promise<void> => {
    queue = queue.then(reconcileNow).catch((err) => console.error('Meowter: reconcile failed', err));
    return queue;
  };

  // Reconcile only when the break state changed or this window's surfaces are not what the state calls for.
  let reconciledKey = '';
  const stateKey = (s: SharedState): string => `${s.breakActive}:${s.breakId}`;
  const surfacesHealthy = (s: SharedState): boolean => {
    if (!s.breakActive) {
      return breakMode === undefined && !overlay.active && !breakPanel.isOpen;
    }
    if (breakMode === 'overlay') {
      // (No editor left to draw on is handled by the debounced onDidChangeVisibleTextEditors check, which waits
      // out the moment between closing one tab and opening another.)
      return overlay.active;
    }
    return breakMode === 'tab' && breakPanel.isOpen;
  };

  // The tick runs only while this window is focused (it may count) or a break is showing (it keeps the surfaces
  // right). An unfocused window with no break does nothing: file events and window-state events wake it.
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  const syncTicking = (): void => {
    const want = vscode.window.state.focused || core.view.breakActive;
    if (want && !tickTimer) {
      core.resetClock(Date.now());
      tickTimer = setInterval(() => void tick(), TICK_MS);
    } else if (!want && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
  };

  // Brings status bar, surfaces and the tick in line with the in-memory state.
  const sync = async (): Promise<void> => {
    const view = core.view;
    updateStatusBar(view);
    updateCompanions();
    if (core.breakPending) {
      // A break this window just started is a guess until it is in the file (its id may change when another
      // window started one first): show the surfaces and the notification once it is written.
      syncTicking();
      return;
    }
    if (stateKey(view) !== reconciledKey || !surfacesHealthy(view)) {
      await reconcile();
    }
    syncTicking();
  };

  const flush = async (): Promise<void> => {
    try {
      await core.flush(intervalNow());
    } catch (err) {
      console.error('Meowter: failed to write shared state', err);
    }
    await sync();
  };

  const countTick = (): void => {
    const now = Date.now();
    const win = vscode.window.state;
    if (win.focused && win.active) {
      activity.touch(now);
    }
    const counting = isCounting({
      focused: win.focused,
      windowActive: win.active,
      lastActivityAt: activity.lastActivityAt,
      now,
      idleMs: settings.idleMs,
      breakActive: core.view.breakActive
    });
    core.count({ now, counting, intervalMs: intervalNow() });
    if (core.flushDue(now)) {
      void flush();
    }
  };

  // At 12 am local time the timer starts over, and a break still showing ends.
  const startNewDayIfDue = async (): Promise<void> => {
    const now = Date.now();
    if (!core.isNewDay(now)) {
      return;
    }
    try {
      await core.startNewDay(now);
    } catch (err) {
      console.error('Meowter: failed to write shared state', err);
    }
  };

  const tick = async (): Promise<void> => {
    await startNewDayIfDue();
    countTick();
    if (core.view.breakActive) {
      // The tick runs during a break anyway: one stat per second notices a pause written by another window even
      // if a file event was missed or the watcher died (no file is read unless the stat shows a change).
      const sig = await store.signature();
      if (sig !== lastSignature) {
        await externalRefresh();
      }
      overlay.checkLayout();
    }
    await sync();
  };

  // Another window changed the shared file (file event or safety poll): take it over.
  let lastSignature: string | undefined;
  let readFailureLogged = false;
  const externalRefresh = async (): Promise<void> => {
    try {
      const sig = await store.signature();
      const changed = await core.refresh();
      lastSignature = sig; // only after a successful read: a file that could not be read is looked at again
      readFailureLogged = false;
      if (changed) {
        await sync();
      }
    } catch (err) {
      if (!readFailureLogged) {
        readFailureLogged = true;
        console.error('Meowter: failed to read shared state', err);
      }
    }
  };

  let watchDebounce: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  const startPolling = (everyMs: number): void => {
    if (pollTimer) {
      clearInterval(pollTimer);
    }
    pollTimer = setInterval(() => {
      void store.signature().then((sig) => {
        if (sig !== lastSignature) {
          void externalRefresh();
        }
      });
    }, everyMs);
  };
  let watcher: StateWatcher | undefined;
  const startWatching = (): void => {
    watcher?.close();
    watcher = store.watch(
      () => {
        if (!watchDebounce) {
          watchDebounce = setTimeout(() => {
            watchDebounce = undefined;
            void externalRefresh();
          }, WATCH_DEBOUNCE_MS);
        }
      },
      () => {
        watcher = undefined;
        startPolling(FALLBACK_POLL_MS);
      }
    );
  };
  startWatching();
  lastSignature = await store.signature();

  // Unfocused windows do not tick: wake up at midnight (or at least every hour) so their surfaces follow the new day.
  let midnightTimer: ReturnType<typeof setTimeout> | undefined;
  const armMidnight = (): void => {
    clearTimeout(midnightTimer);
    const wait = Math.min(Math.max(1000, nextMidnight(Date.now()) - Date.now() + 1000), MIDNIGHT_CHECK_MAX_MS);
    midnightTimer = setTimeout(() => {
      armMidnight();
      void externalRefresh().then(() => (core.isNewDay(Date.now()) ? tick() : undefined));
    }, wait);
  };
  armMidnight();
  startPolling(watcher ? SAFETY_POLL_MS : FALLBACK_POLL_MS);

  // Ends the break and restarts the timer, whatever the state is.
  const resetNow = async (): Promise<void> => {
    try {
      await core.pause(Date.now());
    } catch (err) {
      console.error('Meowter: failed to write shared state', err);
    }
    // Close even if another reconcile is queued; close() is idempotent.
    queue = queue
      .then(async () => {
        overlay.stop();
        await breakPanel.close();
      })
      .catch((err) => console.error('Meowter: close failed', err));
    await queue;
    await reconcile();
    await sync();
  };

  // A user pause (command, status bar, notification, cat tab): a no-op unless a break is running. The shared
  // file is re-read now, so a stale status bar item, a keybinding or another extension can never zero the timer,
  // and a click after another window already paused does nothing.
  const pause = async (): Promise<void> => {
    await core.refresh().catch(() => false);
    if (!canPause(core.view)) {
      await sync();
      return;
    }
    await resetNow();
  };

  const startBreakNow = async (): Promise<void> => {
    try {
      await core.breakNow(settings.intervalMs, Date.now());
    } catch (err) {
      console.error('Meowter: failed to write shared state', err);
    }
    await reconcile();
    await sync();
  };

  context.subscriptions.push(
    activity,
    breakPanel,
    overlay,
    cursorCat,
    gutterCat,
    statusBar,
    breakPanel.onDidRequestPause(() => void pause()),
    vscode.commands.registerCommand(PAUSE_COMMAND, () => pause()),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      if (breakMode !== 'overlay' || noEditorTimer) {
        return;
      }
      // Re-check shortly: closing one tab and opening another can briefly show no editor.
      noEditorTimer = setTimeout(() => {
        noEditorTimer = undefined;
        if (breakMode === 'overlay' && CatOverlay.candidates().length === 0) {
          void reconcile();
        }
      }, 300);
    }),
    { dispose: () => noEditorTimer && clearTimeout(noEditorTimer) },
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('meowter')) {
        const previous = settings.intervalMs;
        settings = readSettings();
        updateCompanions();
        if (settings.intervalMs !== previous) {
          // A lower interval the time counted has already reached starts the break after a minute more of use, not
          // mid-typing in the Settings editor; a value above the time counted needs no grace.
          intervalGrace = graceForInterval(core.view, settings.intervalMs);
        }
        void tick();
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        // Pick up what other windows did meanwhile, then start counting.
        void externalRefresh().then(sync);
        syncTicking();
      } else {
        // Do not hold time back while in the background: other windows must see it.
        void flush();
        syncTicking();
      }
    }),
    {
      dispose: () => {
        clearInterval(tickTimer);
        clearInterval(pollTimer);
        clearTimeout(watchDebounce);
        clearTimeout(midnightTimer);
        watcher?.close();
      }
    },
    vscode.commands.registerCommand('meowter.setBreakInterval', async () => {
      const current = settings.intervalMs / MS_PER_MINUTE;
      const input = await vscode.window.showInputBox({
        title: 'Meowter: Set Break Interval',
        prompt: 'Minutes of active IDE use before a break',
        value: String(current),
        validateInput: validateIntervalInput
      });
      if (input === undefined) {
        return;
      }
      const minutes = parseIntervalInput(input);
      if (minutes === undefined) {
        return;
      }
      await vscode.workspace
        .getConfiguration('meowter')
        .update('breakIntervalMinutes', minutes, vscode.ConfigurationTarget.Global);
      // (onDidChangeConfiguration applies the new interval)
      updateStatusBar(core.view);
    })
  );

  shutdown = async () => {
    clearInterval(tickTimer);
    tickTimer = undefined;
    clearInterval(pollTimer);
    clearTimeout(watchDebounce);
    watchDebounce = undefined;
    clearTimeout(midnightTimer);
    watcher?.close();
    try {
      await core.flush(intervalNow());
    } catch (err) {
      console.error('Meowter: failed to write shared state on shutdown', err);
    }
  };

  statusBar.show();
  updateCompanions();
  await tick();

  // The test API is exposed only in Test mode; otherwise nothing is exported.
  return exportsForMode(context.extensionMode, {
    getExtensionMode: () => context.extensionMode,
    getState: () => core.view,
    getStateFilePath: () => store.filePath,
    startBreakNow,
    // Tests use this to reset the timer from any state; real pause paths use the guarded `pause`.
    pause: resetNow,
    tickNow: async () => {
      await externalRefresh();
      await tick();
    },
    tickMemory: tick,
    flushNow: flush,
    getPendingMs: () => core.pendingMs,
    getIoStats: () => ({ ...store.stats }),
    isTicking: () => tickTimer !== undefined,
    isWatching: () => watcher !== undefined,
    stopWatchingForTest: () => {
      watcher?.close();
      watcher = undefined;
    },
    startWatchingForTest: startWatching,
    isBreakPanelOpen: () => breakPanel.isOpen,
    getStatusBarText: () => statusBar.text,
    getBreakPanelForTest: () => breakPanel.webviewPanel,
    getWebviewReport: () => breakPanel.webviewReport,
    getOverlayState: () => overlay.getState(),
    getCursorCatState: () => cursorCat.getState(),
    getGutterCatState: () => gutterCat.getState(),
    playGutterCatBurst: (kind) => gutterCat.playBurst(kind),
    setNotifier: (n) => {
      notifier = n ?? vscodeNotifier;
    },
    getBreakMode: () => breakMode,
    getStatusBarCommand: () => (typeof statusBar.command === 'string' ? statusBar.command : statusBar.command?.command),
    getStatusBarTooltip: () => String(statusBar.tooltip ?? ''),
    forceVisitor: (on) => {
      visitorOverride = on;
    },
    forceBeckon: (on) => {
      beckonOverride = on;
    },
    isVisitorBreak: () => breakVisitor,
    visitorChoice: chooseVisitor
  });
}

export function deactivate(): Promise<void> | undefined {
  // The time counted since the last flush must reach the shared file before the host goes away.
  // Disposables registered in context.subscriptions are cleaned up by the host.
  return shutdown?.();
}
