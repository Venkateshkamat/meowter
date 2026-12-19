import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { MeowterTestApi } from '../../extension';
import type { Notifier } from '../../notice';
import { coatVars } from '../../catArt';
import { assignStyles, enabledStyles, STYLE_NAMES } from '../../catStyles';
import { hopOutSteps, stepsDurationMs } from '../../gutterCatLayout';
import { computeLineHeight, overlayWidthPx } from '../../overlayLayout';
import { EXTENSION_MODE_TEST } from '../../testApi';
import { isVisitorBreak, SALT_FILE } from '../../visitor';
import { VISITOR_PALETTE } from '../../visitorArt';

const EXT_ID = 'venkateshkamat.meowter-cats';
const NOTICE_MESSAGE = 'Time for a break 🐱';
const NOTICE_BUTTON = 'I took a break ⏸';
const BREAK_STATUS = '🐱 I took a break ⏸';

interface OverlayMeasure {
  w: number;
  x: number;
  h: number;
  viewOverlaysW: number;
  editorX: number;
  editorW: number;
  pe: string;
  pos: string;
  z: string;
  hscroll: string[];
  /** window.innerWidth, the CSS 100vw the width estimate is based on */
  vw: number;
}

/**
 * The overlay is Monaco's scroll width (the visible text area when no line is wider than the editor), capped by the
 * estimate of the visible width. Either way its right edge must not be beyond the editor's visible right edge, give
 * or take a few pixels (the estimate errs on the small side).
 */
/** The overlay must be Monaco's scroll width, capped to the estimate only when a line is wider than the estimate. */
function assertWidthDecision(m: OverlayMeasure, fraction: number, widestPx: number): void {
  const expected = overlayWidthPx(m.viewOverlaysW, widestPx, m.vw, fraction);
  assert.ok(Math.abs(m.w - expected) <= 1.5, `overlay ${m.w}px should be ${expected}px (scroll width ${m.viewOverlaysW}px, widest line ${widestPx}px, window ${m.vw}px): ${JSON.stringify(m)}`);
}

function assertInsideEditor(m: OverlayMeasure): void {
  assert.ok(m.x >= m.editorX - 1, `starts at the editor's left edge: ${JSON.stringify(m)}`);
  assert.ok(m.x + m.w <= m.editorX + m.editorW + 10, `the right wall is (about) the editor's visible right edge: ${JSON.stringify(m)}`);
}

/**
 * Measures the real overlay elements in the editor's DOM through the DevTools endpoint the test runner enables
 * (MEOWTER_CDP_PORT). Returns undefined when that is not available.
 */
async function measureOverlays(): Promise<OverlayMeasure[] | undefined> {
  return cdpList<OverlayMeasure>(`JSON.stringify([...document.querySelectorAll('[class*="ced-"]')]
    .filter((e) => /svg/.test(getComputedStyle(e).backgroundImage))
    .map((e) => {
      const cs = getComputedStyle(e); const r = e.getBoundingClientRect();
      const ed = e.closest('.monaco-editor'); const sc = ed.querySelector('.monaco-scrollable-element.editor-scrollable');
      const er = sc.getBoundingClientRect(); const vo = e.closest('.view-overlays');
      return { vw: window.innerWidth, w: r.width, x: r.x, h: r.height, viewOverlaysW: vo.getBoundingClientRect().width, editorX: er.x, editorW: er.width,
        pe: cs.pointerEvents, pos: cs.position, z: cs.zIndex,
        hscroll: [...ed.querySelectorAll('.scrollbar.horizontal')].map((h) => h.className + '|' + getComputedStyle(h).visibility) };
    }))`);
}

/** The SVG pictures (decoded) the overlay elements of the real DOM show; undefined when DevTools is not available. */
async function overlayPictures(): Promise<string[] | undefined> {
  return cdpList<string>(`JSON.stringify([...document.querySelectorAll('[class*="ced-"]')]
    .map((e) => getComputedStyle(e).backgroundImage)
    .filter((bg) => /svg/.test(bg))
    .map((bg) => decodeURIComponent(bg.slice(bg.indexOf(',') + 1, bg.lastIndexOf('"')))))`);
}

/**
 * Evaluates `expression` (which returns a JSON array as text) in the editor's own window through the DevTools endpoint
 * the test runner enables (MEOWTER_CDP_PORT). Resolves with the first non-empty array of any page, an empty one if
 * there is none, and undefined when DevTools is not available.
 */
async function cdpList<T>(expression: string): Promise<T[] | undefined> {
  const port = process.env.MEOWTER_CDP_PORT;
  const WS = (globalThis as unknown as { WebSocket?: new (url: string) => any }).WebSocket;
  if (!port || !WS) {
    return undefined;
  }
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
  for (const target of targets.filter((t) => t.type === 'page')) {
    const result = await new Promise<string | undefined>((resolve) => {
      const ws = new WS(target.webSocketDebuggerUrl);
      const timer = setTimeout(() => {
        ws.close();
        resolve(undefined);
      }, 5000);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      ws.onmessage = (m: { data: string }) => {
        clearTimeout(timer);
        ws.close();
        try {
          resolve(JSON.parse(m.data).result?.result?.value);
        } catch {
          resolve(undefined);
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
    });
    const list = result ? (JSON.parse(result) as T[]) : [];
    if (list.length > 0) {
      return list;
    }
  }
  return [];
}

/** A notification stand-in the tests resolve by hand (button press = text, dismissal = undefined). */
class FakeNotifier implements Notifier {
  readonly calls: Array<{ message: string; buttons: string[]; resolve: (choice: string | undefined) => void }> = [];
  show(message: string, ...buttons: string[]): Promise<string | undefined> {
    return new Promise((resolve) => this.calls.push({ message, buttons, resolve }));
  }
}

function workspaceDir(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'tests run with an open folder');
  return folder.uri.fsPath;
}

/** Polls the real DOM until `count` overlays exist. Resolves undefined when DevTools is not available. */
async function waitForMeasures(count: number): Promise<OverlayMeasure[] | undefined> {
  const start = Date.now();
  for (;;) {
    const measures = await measureOverlays();
    if (measures === undefined) {
      console.log('DevTools endpoint not available; skipping the DOM measurement');
      return undefined;
    }
    if (measures.length >= count || Date.now() - start > 15000) {
      return measures;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Opens a file whose lines are SHORT, the case where an inline overlay would only be as wide as the text. */
async function openShortLines(name: string, lineCount: number, viewColumn: vscode.ViewColumn = vscode.ViewColumn.One): Promise<vscode.TextEditor> {
  const file = path.join(workspaceDir(), name);
  fs.writeFileSync(file, Array.from({ length: lineCount }, (_, i) => `a${i}`).join('\n'));
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const editor = await vscode.window.showTextDocument(doc, { viewColumn, preview: false });
  await waitFor(() => editor.visibleRanges.length > 0, `visible ranges of ${name}`);
  return editor;
}

/** Opens a file whose lines are about 120 characters long, wider than a split editor. */
async function openLongLines(name: string, lineCount: number, viewColumn: vscode.ViewColumn = vscode.ViewColumn.One): Promise<vscode.TextEditor> {
  const file = path.join(workspaceDir(), name);
  fs.writeFileSync(file, Array.from({ length: lineCount }, (_, i) => `const long${i} = compute(${i}); // ${'x'.repeat(90)}`).join('\n'));
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const editor = await vscode.window.showTextDocument(doc, { viewColumn, preview: false });
  await waitFor(() => editor.visibleRanges.length > 0, `visible ranges of ${name}`);
  return editor;
}

/** Opens a real (clean, so it closes without a save prompt) file as a visible editor. */
async function openCode(name: string, lineCount: number, viewColumn: vscode.ViewColumn = vscode.ViewColumn.One): Promise<vscode.TextEditor> {
  const file = path.join(workspaceDir(), name);
  const lines = Array.from({ length: lineCount }, (_, i) => `const value${i} = compute(${i}); // line ${i}`);
  fs.writeFileSync(file, lines.join('\n'));
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const editor = await vscode.window.showTextDocument(doc, { viewColumn, preview: false });
  await waitFor(() => editor.visibleRanges.length > 0, `visible ranges of ${name}`);
  return editor;
}

/**
 * The window may have counted a second or two on top of what the file says (time is written every 15 s),
 * so a timer value is "the file's value plus a little", never less.
 */
function assertTimer(actual: number, fileValue: number, msg: string): void {
  assert.ok(actual >= fileValue && actual < fileValue + 5000, `${msg}: ${actual} should be ${fileValue} plus at most a few seconds`);
}

/**
 * The real-DOM checks need a window the OS actually renders: an unfocused (occluded) window may not paint the
 * decorations at all, which would be a false failure. Skips the test (with a log line) in that case, like the
 * refocus test does.
 */
function requireFocusedWindow(test: Mocha.Context): void {
  if (!vscode.window.state.focused) {
    console.log(`window not focused; skipping the real-DOM check "${test.test?.title ?? ''}"`);
    test.skip();
  }
}

async function waitFor(cond: () => boolean, what: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for: ${what}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

suite('Meowter extension', () => {
  let api: MeowterTestApi;
  let notifier: FakeNotifier;

  suiteSetup(async () => {
    // Some editors (Cursor) start the test run before the dev extension is registered.
    await waitFor(() => vscode.extensions.getExtension(EXT_ID) !== undefined, 'extension to be registered', 30000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, 'extension should be present');
    api = (await ext.activate()) as MeowterTestApi; // exported in Test mode only
  });

  setup(async () => {
    notifier = new FakeNotifier();
    api.setNotifier(notifier);
    // One break in ten brings something other than cats; the tests about cats must not depend on the dice.
    api.forceVisitor(false);
    await api.pause();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  teardown(async () => {
    api.forceVisitor(false);
    api.forceBeckon(undefined);
    await api.pause();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const f of fs.readdirSync(workspaceDir())) {
      if (f.startsWith('meowter-test-')) {
        fs.rmSync(path.join(workspaceDir(), f), { force: true });
      }
    }
  });

  suiteTeardown(async () => {
    api.forceVisitor(undefined);
    api.forceBeckon(undefined);
    await api.pause();
    api.setNotifier(undefined);
  });

  test('activates and returns the test API', () => {
    assert.ok(vscode.extensions.getExtension(EXT_ID)?.isActive);
    assert.strictEqual(typeof api.startBreakNow, 'function');
  });

  test('the test API is exposed because the extension runs in Test mode', () => {
    assert.strictEqual(api.getExtensionMode(), vscode.ExtensionMode.Test, 'context.extensionMode is Test');
    assert.strictEqual(vscode.ExtensionMode.Test, EXTENSION_MODE_TEST, 'the pure decision uses the real enum value');
    const exported = vscode.extensions.getExtension(EXT_ID)?.exports as MeowterTestApi | undefined;
    assert.ok(exported, 'exports exist in Test mode');
    assert.strictEqual(exported, api);
    for (const name of ['getState', 'startBreakNow', 'pause', 'tickNow', 'setNotifier', 'flushNow'] as const) {
      assert.strictEqual(typeof exported[name], 'function', name);
    }
  });

  test('declares support for untrusted and virtual workspaces', () => {
    const caps = vscode.extensions.getExtension(EXT_ID)?.packageJSON.capabilities;
    assert.deepStrictEqual(caps, { untrustedWorkspaces: { supported: true }, virtualWorkspaces: true });
  });

  test('settings have the right defaults', () => {
    const cfg = vscode.workspace.getConfiguration('meowter');
    assert.strictEqual(cfg.inspect('breakIntervalMinutes')?.defaultValue, 50);
    assert.strictEqual(cfg.inspect('idleThresholdMinutes')?.defaultValue, 5);
    assert.strictEqual(cfg.inspect('catCount')?.defaultValue, 6, 'six cats: one of each style');
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.strictEqual(ext?.packageJSON.contributes.configuration.properties['meowter.catCount'].minimum, 2, 'two cats at least, so a pair can fight');
  });

  test('the styles setting has a checkbox per style, all on by default', () => {
    const cfg = vscode.workspace.getConfiguration('meowter');
    assert.deepStrictEqual(cfg.inspect('styles')?.defaultValue, { wanderer: true, climber: true, bouncer: true, yarnChaser: true, fighters: true });
    const ext = vscode.extensions.getExtension(EXT_ID);
    const props = ext?.packageJSON.contributes.configuration.properties['meowter.styles'];
    assert.deepStrictEqual(Object.keys(props.properties), [...STYLE_NAMES]);
    for (const name of STYLE_NAMES) {
      assert.strictEqual(props.properties[name].type, 'boolean');
      const text: string = props.properties[name].description;
      assert.ok(text.length > 10 && text.length <= 60, `${name} has a short description that fits the Settings UI label (${text.length} chars)`);
    }
  });

  test('meowter.setBreakInterval is registered', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('meowter.setBreakInterval'));
  });

  test('status bar text has the minutes format', async () => {
    await api.tickNow();
    assert.match(api.getStatusBarText(), /^🐱 \d+m$/);
  });

  test('shared state file is written to globalStorage', async () => {
    await api.pause();
    const file = api.getStateFilePath();
    assert.ok(file.includes('globalStorage'), `unexpected path ${file}`);
    assert.ok(fs.existsSync(file), 'state file should exist');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(parsed.activeMs, 0);
    assert.strictEqual(parsed.breakActive, false);
  });

  test('startBreakNow opens the cat webview and renders the cats', async () => {
    await api.startBreakNow();
    assert.strictEqual(api.isBreakPanelOpen(), true);
    const panel = api.getBreakPanelForTest();
    assert.ok(panel);
    assert.strictEqual(panel.viewType, 'meowter.break');
    assert.ok(panel.title.includes('Break time'));
    assert.strictEqual(api.getState().breakActive, true);
    assert.strictEqual(api.getStatusBarText(), BREAK_STATUS);
    const expected = vscode.workspace.getConfiguration('meowter').get<number>('catCount');
    await waitFor(() => api.getWebviewReport().ready, 'webview ready message');
    assert.strictEqual(api.getWebviewReport().cats, expected);
  });

  test('pause closes the panel and resets the state', async () => {
    await api.startBreakNow();
    assert.strictEqual(api.isBreakPanelOpen(), true);
    await api.pause();
    assert.strictEqual(api.isBreakPanelOpen(), false);
    const state = api.getState();
    assert.strictEqual(state.activeMs, 0);
    assert.strictEqual(state.breakActive, false);
    assert.match(api.getStatusBarText(), /^🐱 \d+m$/);
  });

  test('closing the cat tab as a user would is treated as pause', async () => {
    await api.startBreakNow();
    assert.strictEqual(api.isBreakPanelOpen(), true);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await waitFor(() => !api.isBreakPanelOpen(), 'panel closed');
    await waitFor(() => !api.getState().breakActive, 'break ended');
    assert.strictEqual(api.getState().activeMs, 0);
  });

  test('switching away from the cat tab brings it back and keeps the break active', async function () {
    await api.startBreakNow();
    const panel = api.getBreakPanelForTest();
    assert.ok(panel);
    await waitFor(() => panel.active, 'cat panel active');
    if (!vscode.window.state.focused) {
      // The refocus is deliberately skipped while the IDE window is unfocused.
      console.log('window not focused; skipping refocus assertion');
      return this.skip();
    }
    const doc = await vscode.workspace.openTextDocument({ language: 'plaintext' });
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Active });
    await waitFor(() => panel.active, 'cat panel active again after switching away', 5000);
    assert.strictEqual(api.isBreakPanelOpen(), true);
    assert.strictEqual(api.getState().breakActive, true);
    // Empty untitled documents close without a save prompt.
    await api.pause();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  test('the shared file ending a break closes the panel without a second pause', async () => {
    await api.startBreakNow();
    const file = api.getStateFilePath();
    const state = api.getState();
    // Simulate another window pausing: rewrite the shared file.
    fs.writeFileSync(file, JSON.stringify({ ...state, activeMs: 0, breakActive: false, updatedAt: Date.now() }));
    await api.tickNow();
    await waitFor(() => !api.isBreakPanelOpen(), 'panel closed by shared state');
    assert.strictEqual(api.getState().breakActive, false);
    assert.strictEqual(api.getState().breakId, state.breakId);
  });

  test('a pause written by another window is picked up without any tick or click', async () => {
    await openCode('meowter-test-a.ts', 60);
    await api.startBreakNow();
    assert.strictEqual(api.getOverlayState().active, true);
    const state = api.getState();
    // Another window pauses: it rewrites the shared file. This window must notice by itself.
    fs.writeFileSync(api.getStateFilePath(), JSON.stringify({ ...state, activeMs: 0, breakActive: false, updatedAt: Date.now() }));
    await waitFor(() => !api.getState().breakActive, 'the pause from the other window', 5000);
    await waitFor(() => !api.getOverlayState().active, 'cats removed by the other window\'s pause', 5000);
    assert.strictEqual(api.getState().breakId, state.breakId);
    assert.match(api.getStatusBarText(), /^🐱 \d+m$/);
  });

  test('a break started by another window is picked up without any tick', async () => {
    await openCode('meowter-test-a.ts', 60);
    const state = api.getState();
    fs.writeFileSync(
      api.getStateFilePath(),
      JSON.stringify({ ...state, activeMs: 50 * 60_000, breakActive: true, breakId: state.breakId + 1, updatedAt: Date.now() })
    );
    await waitFor(() => api.getState().breakActive, 'the break from the other window', 5000);
    await waitFor(() => api.getOverlayState().active, 'cats shown for the other window\'s break', 5000);
    assert.strictEqual(api.getStatusBarText(), BREAK_STATUS);
    assert.strictEqual(notifier.calls.length, 1, 'one notification for the break');
  });

  test('a break ended by another window is noticed even if the file watcher is dead', async () => {
    await openCode('meowter-test-a.ts', 60);
    await api.startBreakNow();
    assert.strictEqual(api.getOverlayState().active, true);
    try {
      api.stopWatchingForTest();
      assert.strictEqual(api.isWatching(), false);
      const state = api.getState();
      fs.writeFileSync(api.getStateFilePath(), JSON.stringify({ ...state, activeMs: 0, breakActive: false, updatedAt: Date.now() }));
      // The break tick compares the file's signature once a second, so this takes about a second, not a minute.
      await waitFor(() => !api.getState().breakActive, 'the pause, found by the break tick', 5000);
      await waitFor(() => !api.getOverlayState().active, 'cats removed', 5000);
    } finally {
      api.startWatchingForTest();
      await api.pause();
    }
  });

  test('an unreadable shared file is not treated as an empty one: the break and the time survive', async function () {
    await openCode('meowter-test-a.ts', 60);
    await api.startBreakNow();
    const file = api.getStateFilePath();
    const breakId = api.getState().breakId;
    fs.chmodSync(file, 0o000);
    try {
      try {
        fs.readFileSync(file);
        return this.skip(); // running as root
      } catch {
        // as expected
      }
      await api.tickNow();
      await api.flushNow();
      await new Promise((r) => setTimeout(r, 1500)); // a few break ticks
      assert.strictEqual(api.getState().breakActive, true, 'the break is not ended by a read error');
      assert.strictEqual(api.getState().breakId, breakId);
    } finally {
      fs.chmodSync(file, 0o600);
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual([parsed.breakActive, parsed.breakId], [true, breakId], 'the file was not overwritten');
  });

  test('counting a tick touches no file: time is kept in memory and flushed in batches', async () => {
    await api.pause();
    // Background work (the watcher echo of our own write, a focus event) may read the file at any moment, so
    // take a few samples: five ticks must be able to run without touching the disk at all. A tick that did I/O
    // every time would fail every sample.
    let quiet = false;
    for (let attempt = 0; attempt < 5 && !quiet; attempt++) {
      await new Promise((r) => setTimeout(r, 400));
      const before = api.getIoStats();
      for (let i = 0; i < 5; i++) {
        await api.tickMemory();
      }
      quiet = JSON.stringify(api.getIoStats()) === JSON.stringify(before);
    }
    assert.ok(quiet, 'five ticks read and wrote nothing');
    // Flushing writes what was counted (if this window was counting) and leaves the file consistent with the view.
    await api.flushNow();
    const parsed = JSON.parse(fs.readFileSync(api.getStateFilePath(), 'utf8'));
    const view = api.getState();
    assert.ok(parsed.activeMs <= view.activeMs && view.activeMs - parsed.activeMs < 5000, `file ${parsed.activeMs} vs view ${view.activeMs}`);
  });

  test('flushNow writes the time counted in this window', async function () {
    await api.pause();
    // Count for real when the window is focused; otherwise there is nothing to flush and the test is moot.
    if (!vscode.window.state.focused) {
      return this.skip();
    }
    await waitFor(() => api.getPendingMs() > 0, 'a counted second', 6000);
    const pending = api.getPendingMs();
    assert.ok(pending > 0);
    const writes = api.getIoStats().writes;
    await api.flushNow();
    assert.ok(api.getIoStats().writes > writes, 'the flush wrote the file');
    const parsed = JSON.parse(fs.readFileSync(api.getStateFilePath(), 'utf8'));
    assert.ok(parsed.activeMs >= pending, `file has the counted time: ${parsed.activeMs} >= ${pending}`);
  });

  test('the tick runs only while the window is focused or a break is showing', async () => {
    await api.pause();
    await api.tickMemory();
    assert.strictEqual(api.isTicking(), vscode.window.state.focused);
    await api.startBreakNow();
    assert.strictEqual(api.isTicking(), true, 'a break keeps the tick going');
    await api.pause();
    assert.strictEqual(api.isTicking(), vscode.window.state.focused);
  });

  test('the state directory is watched, so other windows are noticed without polling', () => {
    assert.strictEqual(api.isWatching(), true);
  });

  test('a corrupt shared file is recovered as fresh state', async () => {
    fs.writeFileSync(api.getStateFilePath(), '{not json');
    await api.tickNow();
    const s = api.getState();
    assert.strictEqual(s.breakActive, false);
    assert.ok(s.activeMs >= 0);
  });

  /** Sets meowter.styles for one test; restores the default afterwards. */
  async function withStyles(value: unknown, body: () => Promise<void>): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('meowter');
    await cfg.update('styles', value, vscode.ConfigurationTarget.Global);
    try {
      await body();
    } finally {
      await vscode.workspace.getConfiguration('meowter').update('styles', undefined, vscode.ConfigurationTarget.Global);
    }
  }

  suite('cat styles setting', () => {
    test('over the code: the cats are dealt out round-robin to the styles that are on', async () => {
      await openCode('meowter-test-a.ts', 80);
      const want = vscode.workspace.getConfiguration('meowter').get<number>('catCount') ?? 6;
      assert.strictEqual(want, 6, 'six cats by default');
      await api.startBreakNow();
      await waitFor(() => api.getOverlayState().editors.length === 1, 'the editor is decorated');
      assert.deepStrictEqual(api.getOverlayState().editors[0].styles, ['wanderer', 'climber', 'bouncer', 'yarnChaser', 'fighters', 'fighters']);
      await withStyles({ climber: false, yarnChaser: false }, async () => {
        // The setting applies live: the decorations are rebuilt for the new assignment.
        await waitFor(
          () => JSON.stringify(api.getOverlayState().editors[0]?.styles) === JSON.stringify(assignStyles(want, enabledStyles({ climber: false, yarnChaser: false }))),
          'the new styles are applied',
          5000
        );
        assert.ok(api.getOverlayState().editors[0].styles.every((s) => s === 'wanderer' || s === 'bouncer' || s === 'fighters'));
      });
      await waitFor(() => JSON.stringify(api.getOverlayState().editors[0]?.styles) === JSON.stringify(assignStyles(want)), 'back to all styles', 5000);
    });

    test('over the code: a single style, and all styles off falls back to the Wanderer', async () => {
      await openCode('meowter-test-a.ts', 80);
      await api.startBreakNow();
      await waitFor(() => api.getOverlayState().editors.length === 1, 'the editor is decorated');
      await withStyles({ wanderer: false, bouncer: false, yarnChaser: false, fighters: false }, async () => {
        await waitFor(() => api.getOverlayState().editors[0]?.styles.every((s) => s === 'climber'), 'only climbers', 5000);
      });
      await withStyles({ wanderer: false, climber: false, bouncer: false, yarnChaser: false, fighters: false }, async () => {
        await waitFor(() => api.getOverlayState().editors[0]?.styles.every((s) => s === 'wanderer'), 'only wanderers', 5000);
        assert.ok(api.getOverlayState().editors[0].styles.length >= 1);
      });
    });

    test('a small cat count gets one of each style first', async () => {
      await openCode('meowter-test-a.ts', 80);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 3, vscode.ConfigurationTarget.Global);
      try {
        await api.startBreakNow();
        await waitFor(() => api.getOverlayState().editors[0]?.cats === 3, 'three cats');
        assert.deepStrictEqual(api.getOverlayState().editors[0].styles, ['wanderer', 'climber', 'bouncer']);
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('Fighters: a pair over the code, from the Fighters-only setting', async () => {
      await openCode('meowter-test-a.ts', 80);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 3, vscode.ConfigurationTarget.Global);
      try {
        await withStyles({ wanderer: false, climber: false, bouncer: false, yarnChaser: false }, async () => {
          await api.startBreakNow();
          // Three cats with only Fighters on: a pair, and the odd cat is a Wanderer.
          await waitFor(() => api.getOverlayState().editors[0]?.cats === 3, 'three cats');
          assert.deepStrictEqual(api.getOverlayState().editors[0].styles, ['fighters', 'fighters', 'wanderer']);
        });
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('the cat count is at least two, whatever the setting says', async () => {
      await openCode('meowter-test-a.ts', 80);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 1, vscode.ConfigurationTarget.Global);
      try {
        await api.startBreakNow();
        await waitFor(() => api.getOverlayState().editors[0]?.cats === 2, 'two cats even though 1 is set');
        assert.deepStrictEqual(api.getOverlayState().editors[0].styles, ['wanderer', 'climber']);
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('a fighting pair is never split across two editors', async () => {
      // (own file names: another test reopens meowter-test-b.ts with a different length, and a document that is
      // still open in the editor would keep the old text)
      await openCode('meowter-test-pair-a.ts', 80);
      await openCode('meowter-test-pair-b.ts', 80, vscode.ViewColumn.Beside);
      const cfg = vscode.workspace.getConfiguration('meowter');
      // Nine cats in the window: 5 + 4. Dealt in order (w c b y [f f] w c b) the pair would straddle the two editors.
      await cfg.update('catCount', 9, vscode.ConfigurationTarget.Global);
      try {
        await api.startBreakNow();
        await waitFor(
          () => api.getOverlayState().editors.length === 2 && api.getOverlayState().editors.reduce((n, e) => n + e.cats, 0) === 9,
          'nine cats in the window, shared over the two editors'
        );
        const lists = api.getOverlayState().editors.map((e) => e.styles);
        assert.deepStrictEqual(lists.map((l) => l.length).sort(), [4, 5]);
        for (const list of lists) {
          assert.strictEqual(list.filter((s) => s === 'fighters').length % 2, 0, `no split pair: ${list}`);
        }
        assert.strictEqual(lists.flat().filter((s) => s === 'fighters').length, 2, 'the pair is whole, on one editor');
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('in the cat tab a Fighters-only setting makes a fighting pair', async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 2, vscode.ConfigurationTarget.Global);
      try {
        await withStyles({ wanderer: false, climber: false, bouncer: false, yarnChaser: false }, async () => {
          await api.startBreakNow();
          assert.strictEqual(api.getBreakMode(), 'tab');
          await waitFor(() => api.getWebviewReport().ready, 'cat tab ready');
          assert.deepStrictEqual(api.getWebviewReport().styles, ['fighters', 'fighters']);
          await api.pause();
        });
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('in the cat tab the page deals its cats out to the same styles (read at the start of the break)', async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await withStyles({ wanderer: false, bouncer: false }, async () => {
        await api.startBreakNow();
        assert.strictEqual(api.getBreakMode(), 'tab');
        await waitFor(() => api.getWebviewReport().ready, 'cat tab ready');
        const report = api.getWebviewReport();
        const want = vscode.workspace.getConfiguration('meowter').get<number>('catCount') ?? 6;
        assert.deepStrictEqual(report.styles, assignStyles(want, enabledStyles({ wanderer: false, bouncer: false })));
        await api.pause();
      });
    });
  });

  suite('cats over the code', () => {
    test('a break with a visible editor decorates it, shows the notification and opens no cat tab', async () => {
      const editor = await openCode('meowter-test-a.ts', 120);
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'overlay');
      assert.strictEqual(api.isBreakPanelOpen(), false, 'no cat tab when an editor is visible');
      const overlay = api.getOverlayState();
      assert.strictEqual(overlay.active, true);
      assert.strictEqual(overlay.editors.length, 1);
      const info = overlay.editors[0];
      assert.strictEqual(info.uri, editor.document.uri.toString());
      assert.ok(info.cats >= 1 && info.cats <= 30, `cats per editor ${info.cats}`);
      assert.ok(info.heightPx >= 14 * 8, `overlay height ${info.heightPx}`);
      assert.ok(info.anchorLine >= 0 && info.anchorLine < 120);
      assert.strictEqual(info.anchor, 'bottom', 'a long visible range anchors to its last line');
      assert.strictEqual(overlay.typesCreated - overlay.typesDisposed, 1);
      assert.strictEqual(api.getStatusBarText(), BREAK_STATUS);
      assert.strictEqual(notifier.calls.length, 1);
      assert.strictEqual(notifier.calls[0].message, NOTICE_MESSAGE);
      assert.deepStrictEqual(notifier.calls[0].buttons, [NOTICE_BUTTON]);
      // The layout is untouched: still just the one editor, no extra tab.
      assert.strictEqual(vscode.window.tabGroups.all.flatMap((g) => g.tabs).length, 1);
    });

    test('one editor gets all the cats of the catCount setting, up to 30', async () => {
      await openCode('meowter-test-a.ts', 120);
      await api.startBreakNow();
      const want = vscode.workspace.getConfiguration('meowter').get<number>('catCount') ?? 6;
      assert.strictEqual(api.getOverlayState().editors[0].cats, want);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 30, vscode.ConfigurationTarget.Global);
      try {
        await waitFor(() => api.getOverlayState().editors[0]?.cats === 30, 'thirty cats');
        assert.strictEqual(api.getOverlayState().editors[0].styles.length, 30);
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('the cats of the window are shared over its editors: 30 over two editors is 15 + 15', async () => {
      await openCode('meowter-test-share-a.ts', 80);
      await openCode('meowter-test-share-b.ts', 80, vscode.ViewColumn.Beside);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 30, vscode.ConfigurationTarget.Global);
      try {
        await api.startBreakNow();
        await waitFor(
          () => api.getOverlayState().editors.length === 2 && api.getOverlayState().editors.every((e) => e.cats === 15),
          'fifteen cats on each editor'
        );
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('pause removes every decoration', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      assert.strictEqual(api.getOverlayState().editors.length, 1);
      await api.pause();
      const after = api.getOverlayState();
      assert.strictEqual(after.active, false);
      assert.strictEqual(after.editors.length, 0);
      assert.strictEqual(after.typesCreated, after.typesDisposed, 'every decoration type was disposed');
      assert.strictEqual(api.getBreakMode(), undefined);
      assert.strictEqual(api.getState().breakActive, false);
    });

    test('pressing the notification button pauses', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      assert.strictEqual(notifier.calls.length, 1);
      notifier.calls[0].resolve(NOTICE_BUTTON);
      await waitFor(() => !api.getState().breakActive, 'break ended by the button');
      assert.strictEqual(api.getState().activeMs, 0);
      await waitFor(() => !api.getOverlayState().active, 'decorations removed');
    });

    test('dismissing the notification without clicking also pauses', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      notifier.calls[0].resolve(undefined);
      await waitFor(() => !api.getState().breakActive, 'break ended by the dismissal');
      assert.strictEqual(api.getOverlayState().editors.length, 0);
    });

    test('a stale notification from an earlier break is ignored', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      const first = api.getState().breakId;
      await api.pause();
      await api.startBreakNow();
      const second = api.getState().breakId;
      assert.ok(second > first, 'a new break has a new id');
      assert.strictEqual(notifier.calls.length, 2, 'one notification per break');
      // Dismissing the OLD notification must not touch the fresh break.
      notifier.calls[0].resolve(undefined);
      await new Promise((r) => setTimeout(r, 400));
      assert.strictEqual(api.getState().breakActive, true, 'fresh break still running');
      assert.strictEqual(api.getState().breakId, second);
      assert.strictEqual(api.getOverlayState().active, true);
      // The current notification still works.
      notifier.calls[1].resolve(NOTICE_BUTTON);
      await waitFor(() => !api.getState().breakActive, 'current notification pauses');
    });

    test('a stale notification never resets a running timer after the break ended', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      await api.pause();
      const file = api.getStateFilePath();
      const state = api.getState();
      fs.writeFileSync(file, JSON.stringify({ ...state, activeMs: 123456, updatedAt: Date.now() }));
      notifier.calls[0].resolve(undefined);
      await new Promise((r) => setTimeout(r, 400));
      assertTimer(api.getState().activeMs, 123456, 'timer untouched by the stale notification');
    });

    test('with no visible editor the break falls back to the cat tab', async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'tab');
      assert.strictEqual(api.isBreakPanelOpen(), true);
      assert.strictEqual(api.getOverlayState().active, false);
      assert.strictEqual(api.getOverlayState().editors.length, 0);
      assert.strictEqual(notifier.calls.length, 1, 'the notification is shown in this mode too');
      await waitFor(() => api.getWebviewReport().ready, 'cat tab ready');
      // Closing the fallback tab is a pause.
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await waitFor(() => !api.getState().breakActive, 'tab close paused');
    });

    test('an editor that becomes visible during the break gets cats too', async () => {
      await openCode('meowter-test-a.ts', 100);
      await api.startBreakNow();
      assert.strictEqual(api.getOverlayState().editors.length, 1);
      const second = await openCode('meowter-test-b.ts', 8, vscode.ViewColumn.Beside);
      await waitFor(() => api.getOverlayState().editors.length === 2, 'second editor decorated');
      const infos = api.getOverlayState().editors;
      const b = infos.find((e) => e.uri === second.document.uri.toString());
      assert.ok(b, 'the new editor is decorated');
      assert.strictEqual(b.anchor, 'top', 'a short file anchors to its first line and extends downward');
      assert.ok(b.heightPx >= 14 * 8);
      // Closing it removes just its decoration; the other keeps its cats.
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await waitFor(() => api.getOverlayState().editors.length === 1, 'closed editor undecorated');
      assert.strictEqual(api.getState().breakActive, true);
      const s = api.getOverlayState();
      assert.strictEqual(s.typesCreated - s.typesDisposed, 1);
    });

    test('a diff tab shows the cats on both of its sides, not in a cat tab', async () => {
      const left = (await openCode('meowter-test-diff-a.ts', 80)).document.uri;
      const right = (await openCode('meowter-test-diff-b.ts', 81)).document.uri;
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('vscode.diff', left, right, 'meowter diff');
      await waitFor(() => vscode.window.visibleTextEditors.length === 2, 'both sides of the diff');
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'overlay');
      assert.strictEqual(api.isBreakPanelOpen(), false);
      await waitFor(() => api.getOverlayState().editors.length === 2, 'cats on both sides');
      const sides = api.getOverlayState().editors;
      const want = vscode.workspace.getConfiguration('meowter').get<number>('catCount') ?? 6;
      assert.strictEqual(sides.reduce((n, e) => n + e.cats, 0), want, 'the cats of the window, shared by the two sides');
      for (const side of sides) {
        assert.strictEqual(side.viewColumn, 1, 'both sides belong to the diff tab\'s group');
        assert.ok(side.widthFraction <= 0.5, `each side has half of the group: ${side.widthFraction}`);
      }
    });

    test('a break that starts at the end of a file knows the editor height from before the break', async () => {
      const editor = await openCode('meowter-test-end.ts', 400);
      await waitFor(() => editor.visibleRanges.length > 0, 'lines in view');
      await new Promise((r) => setTimeout(r, 500)); // (a newly opened editor reports a few rows too many at first)
      const rowsInView = editor.visibleRanges[0].end.line - editor.visibleRanges[0].start.line + 1;
      assert.ok(rowsInView > 16, `the test window shows enough lines: ${rowsInView}`);
      editor.revealRange(new vscode.Range(399, 0, 399, 0), vscode.TextEditorRevealType.AtTop);
      await waitFor(() => editor.visibleRanges[0].start.line >= 390, 'scrolled to the end');
      await api.startBreakNow();
      const info = api.getOverlayState().editors[0];
      assert.strictEqual(info.anchor, 'top', 'the lines stop above the bottom of the editor');
      const cfg = vscode.workspace.getConfiguration('editor');
      const lineHeight = computeLineHeight(cfg.get<number>('fontSize', 14), cfg.get<number>('lineHeight', 0), process.platform === 'darwin');
      assert.ok(info.heightPx >= (rowsInView - 2) * lineHeight, `as tall as the editor: ${info.heightPx}px for ${rowsInView} rows of ${lineHeight}px`);
    });

    test('scrolling re-anchors the cats to the visible lines', async () => {
      const editor = await openCode('meowter-test-a.ts', 400);
      await api.startBreakNow();
      const before = api.getOverlayState().editors[0].anchorLine;
      // Layout can still be settling right after the editor opened, so keep asking until it scrolls.
      const start = Date.now();
      while (!(api.getOverlayState().editors[0]?.anchorLine > before + 100)) {
        assert.ok(Date.now() - start < 20000, 'overlay re-anchored after scrolling');
        editor.revealRange(new vscode.Range(300, 0, 300, 0), vscode.TextEditorRevealType.AtTop);
        await new Promise((r) => setTimeout(r, 400));
      }
      assert.strictEqual(api.getOverlayState().editors.length, 1);
    });

    test('opening an editor after a tab-mode break started keeps the cat tab as is', async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'tab');
      await openCode('meowter-test-a.ts', 40, vscode.ViewColumn.Beside);
      await new Promise((r) => setTimeout(r, 300));
      assert.strictEqual(api.getOverlayState().active, false, 'one cat surface per break');
      assert.strictEqual(api.isBreakPanelOpen(), true);
    });

    test('the overlay covers the whole visible text width of the editor, even over short lines (real DOM)', async function () {
      requireFocusedWindow(this);
      await openShortLines('meowter-test-short.ts', 120);
      await api.startBreakNow();
      let measures: OverlayMeasure[] | undefined;
      const start = Date.now();
      do {
        measures = await measureOverlays();
        if (measures === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM measurement');
          return this.skip();
        }
        if (measures.length === 0) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } while (measures.length === 0 && Date.now() - start < 15000);
      assert.strictEqual(measures.length, 1, 'one overlay in the one visible editor');
      const m = measures[0];
      assert.ok(m.editorW > 200, `editor width ${m.editorW}`);
      // Short lines: Monaco's width is the text area, and the estimate only caps it if it is smaller.
      const info = api.getOverlayState().editors[0];
      assert.strictEqual(info.widthFraction, 1, 'one column');
      assertWidthDecision(m, info.widthFraction, info.widestPx);
      assert.ok(Math.abs(m.w - m.viewOverlaysW) <= 1.5, `short lines: no cap, the overlay is the whole text area (${m.w}px vs ${m.viewOverlaysW}px)`);
      assertInsideEditor(m);
      assert.ok(m.h >= 14 * 8, `overlay height ${m.h}`);
      assert.strictEqual(m.pe, 'none', 'click-through');
      assert.strictEqual(m.pos, 'absolute');
      assert.ok(Number(m.z) >= 1, `stacked above the text (z-index ${m.z})`);
      for (const h of m.hscroll) {
        assert.ok(/invisible/.test(h) || /hidden/.test(h), `no horizontal scrollbar appeared: ${h}`);
      }
    });

    test('in split editors every overlay spans its own editor (real DOM)', async function () {
      requireFocusedWindow(this);
      await openShortLines('meowter-test-a.ts', 90);
      await openShortLines('meowter-test-b.ts', 90, vscode.ViewColumn.Beside);
      await api.startBreakNow();
      await waitFor(() => api.getOverlayState().editors.length === 2, 'both editors decorated');
      await waitFor(() => api.getOverlayState().editors.every((e) => Math.abs(e.widthFraction - 0.5) < 0.05), 'each editor knows it has half the width');
      let measures: OverlayMeasure[] | undefined;
      const start = Date.now();
      do {
        measures = await measureOverlays();
        if (measures === undefined) {
          return this.skip();
        }
        if (measures.length < 2) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } while (measures.length < 2 && Date.now() - start < 15000);
      assert.strictEqual(measures.length, 2);
      const widest = api.getOverlayState().editors[0].widestPx;
      for (const m of measures) {
        assertWidthDecision(m, 0.5, widest);
        if (m.viewOverlaysW <= m.editorW + 1) {
          assertInsideEditor(m);
        } else {
          console.log(`short lines but the editor's own layer is wider than it (${m.viewOverlaysW}px > ${m.editorW}px): no cap applies`);
        }
      }
      assert.notStrictEqual(Math.round(measures[0].x), Math.round(measures[1].x), 'two different editors');
    });

    test('in a narrow split with long lines the overlay is capped to about the visible width (real DOM)', async function () {
      requireFocusedWindow(this);
      // 120-character lines: wider than a split editor, so Monaco's scroll width exceeds the visible width.
      await openLongLines('meowter-test-a.ts', 90);
      await openLongLines('meowter-test-b.ts', 90, vscode.ViewColumn.Beside);
      await api.startBreakNow();
      await waitFor(() => api.getOverlayState().editors.length === 2, 'both editors decorated');
      await waitFor(() => api.getOverlayState().editors.every((e) => Math.abs(e.widthFraction - 0.5) < 0.05), 'each editor knows it has half the width');
      let measures: OverlayMeasure[] | undefined;
      const start = Date.now();
      do {
        measures = await measureOverlays();
        if (measures === undefined) {
          return this.skip();
        }
        if (measures.length < 2) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } while (measures.length < 2 && Date.now() - start < 15000);
      assert.strictEqual(measures.length, 2);
      for (const m of measures) {
        console.log(`narrow split, long lines: scroll width ${Math.round(m.viewOverlaysW)}px, overlay ${Math.round(m.w)}px, visible editor ${Math.round(m.editorW)}px, window ${m.vw}px`);
        assertWidthDecision(m, 0.5, api.getOverlayState().editors[0].widestPx);
        assert.ok(api.getOverlayState().editors[0].widestPx > 600, 'the document has long lines');
        assert.ok(m.w <= m.editorW + 10, `the overlay (${m.w}px) stays within the visible editor width (${m.editorW}px)`);
      }
    });

    test('short lines with the sidebar hidden: the overlay is the whole text area, not an estimate (real DOM)', async function () {
      requireFocusedWindow(this);
      await vscode.commands.executeCommand('workbench.action.closeSidebar');
      try {
        await openShortLines('meowter-test-short.ts', 120);
        await api.startBreakNow();
        const measures = await waitForMeasures(1);
        if (!measures) {
          return this.skip();
        }
        const m = measures[0];
        const info = api.getOverlayState().editors[0];
        assert.ok(info.widestPx <= 200, `short lines (${info.widestPx}px)`);
        assert.ok(Math.abs(m.w - m.viewOverlaysW) <= 1.5, `overlay ${m.w}px must equal the text area ${m.viewOverlaysW}px, whatever the sidebar state`);
        assertWidthDecision(m, 1, info.widestPx);
        console.log(`sidebar hidden, short lines: overlay ${Math.round(m.w)}px, text area ${Math.round(m.viewOverlaysW)}px, window ${m.vw}px`);
      } finally {
        await vscode.commands.executeCommand('workbench.view.explorer');
      }
    });

    test('typing a very long line mid-break switches the overlay to the cap (real DOM)', async function () {
      requireFocusedWindow(this);
      const editor = await openShortLines('meowter-test-short.ts', 60);
      await api.startBreakNow();
      let measures = await waitForMeasures(1);
      if (!measures) {
        return this.skip();
      }
      const before = measures[0];
      assert.ok(Math.abs(before.w - before.viewOverlaysW) <= 1.5, 'short lines: the whole layer');
      const widestBefore = api.getOverlayState().editors[0].widestPx;
      try {
        await editor.edit((b) => b.insert(new vscode.Position(0, 2), 'x'.repeat(500)));
        await waitFor(() => api.getOverlayState().editors[0]?.widestPx > widestBefore + 2000, 'the overlay noticed the long line');
        // The decoration is replaced, so wait for the capped width to show up in the DOM.
        const start = Date.now();
        let after: OverlayMeasure | undefined;
        do {
          measures = await measureOverlays();
          after = measures?.[0];
          if (!after || Math.abs(after.w - after.viewOverlaysW) <= 1.5) {
            await new Promise((r) => setTimeout(r, 300));
          }
        } while ((!after || Math.abs(after.w - after.viewOverlaysW) <= 1.5) && Date.now() - start < 15000);
        assert.ok(after, 'overlay still present');
        const info = api.getOverlayState().editors[0];
        assertWidthDecision(after, 1, info.widestPx);
        assert.ok(after.w < after.viewOverlaysW, `capped (${after.w}px) below Monaco's layer (${after.viewOverlaysW}px)`);
        // The estimate errs small for ordinary layouts; a window crowded by other panels (Cursor's agent
        // panel in a small test window) can leave the editor narrower than any estimate can know.
        if (overlayWidthPx(1e9, 1e9, after.vw, 1) <= after.editorW + 10) {
          assert.ok(after.w <= after.editorW + 10, `within the visible editor (${after.editorW}px)`);
        } else {
          console.log(`the editor (${after.editorW}px) is narrower than the estimate (${Math.round(after.w)}px): crowded window`);
        }
        console.log(`before typing: overlay ${Math.round(before.w)}px; after a 500-character line: overlay ${Math.round(after.w)}px of a ${Math.round(after.viewOverlaysW)}px layer, visible editor ${Math.round(after.editorW)}px`);
      } finally {
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
      // Reverting removes the long line, but Monaco's layer stays wide, so the cap is held for the rest of the break.
      await new Promise((r) => setTimeout(r, 1200));
      assert.ok(api.getOverlayState().editors[0].widestPx > widestBefore + 2000, 'the peak is held after the line is gone');
      // A new break starts fresh.
      await api.pause();
      await api.startBreakNow();
      await waitFor(() => api.getOverlayState().editors.length === 1, 'decorated again');
      assert.ok(api.getOverlayState().editors[0].widestPx <= widestBefore, 'the peak was reset when the break ended');
    });

    test('typing a long line and undoing it keeps the cap: the layer never shrinks (real DOM)', async function () {
      requireFocusedWindow(this);
      const editor = await openShortLines('meowter-test-short.ts', 60);
      await api.startBreakNow();
      const measures = await waitForMeasures(1);
      if (!measures) {
        return this.skip();
      }
      const widestBefore = api.getOverlayState().editors[0].widestPx;
      try {
        await editor.edit((b) => b.insert(new vscode.Position(0, 2), 'x'.repeat(500)));
        await waitFor(() => api.getOverlayState().editors[0]?.widestPx > widestBefore + 2000, 'the overlay noticed the long line');
        if (vscode.window.state.focused) {
          await vscode.commands.executeCommand('undo');
        } else {
          // The undo command needs a focused window; deleting the text has the same effect on the document.
          await editor.edit((b) => b.delete(new vscode.Range(0, 2, 0, 502)));
        }
        await waitFor(() => !editor.document.getText().includes('xxxxxxxxxx'), 'the long line is undone');
        // Give the debounced re-check time to run, then look at what the browser really did.
        await new Promise((r) => setTimeout(r, 1500));
        const info = api.getOverlayState().editors[0];
        assert.ok(info.widestPx > widestBefore + 2000, 'the peak is held, so the cap stays');
        const after = (await measureOverlays())?.[0];
        assert.ok(after, 'overlay still present');
        assertWidthDecision(after, 1, info.widestPx);
        if (after.viewOverlaysW > after.editorW * 2) {
          // The case this test is about: Monaco keeps the wide layer, the overlay must stay capped.
          assert.ok(after.w < after.viewOverlaysW, `still capped (${after.w}px), not the stale layer`);
        } else {
          console.log(`this editor shrank its layer back to ${Math.round(after.viewOverlaysW)}px after the undo`);
        }
        if (overlayWidthPx(1e9, 1e9, after.vw, 1) <= after.editorW + 10) {
          assert.ok(after.w <= after.editorW + 10, `within the visible editor (${after.editorW}px)`);
        } else {
          console.log(`the editor (${after.editorW}px) is narrower than the estimate: crowded window`);
        }
        console.log(`after typing and undoing a long line: overlay ${Math.round(after.w)}px, layer ${Math.round(after.viewOverlaysW)}px, visible editor ${Math.round(after.editorW)}px`);
        // Scrolling does not bring the stale width back either.
        editor.revealRange(new vscode.Range(50, 0, 50, 0), vscode.TextEditorRevealType.AtTop);
        await new Promise((r) => setTimeout(r, 1000));
        const scrolled = (await measureOverlays())?.[0];
        assert.ok(scrolled && Math.abs(scrolled.w - after.w) <= 1.5, 'unchanged after scrolling');
      } finally {
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
    });

    test('during a break the status bar is the pause button; outside one it is the countdown', async () => {
      const cmd = (): string | undefined => api.getStatusBarCommand();
      assert.match(api.getStatusBarText(), /^🐱 \d+m$/);
      assert.strictEqual(cmd(), 'workbench.action.openSettings');
      assert.ok(api.getStatusBarTooltip().includes('Click to change the break interval'));
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      assert.strictEqual(api.getStatusBarText(), BREAK_STATUS);
      assert.strictEqual(cmd(), 'meowter.pause');
      assert.ok(api.getStatusBarTooltip().includes(NOTICE_BUTTON));
      // Clicking runs the item's command, exactly like the notification button.
      await vscode.commands.executeCommand(cmd() as string);
      await waitFor(() => !api.getState().breakActive, 'status bar click paused');
      assert.strictEqual(api.getState().activeMs, 0);
      assert.strictEqual(api.getOverlayState().editors.length, 0);
      assert.match(api.getStatusBarText(), /^🐱 \d+m$/);
      assert.strictEqual(cmd(), 'workbench.action.openSettings');
    });

    test('meowter.pause outside a break leaves the timer alone', async () => {
      await api.tickNow();
      const file = api.getStateFilePath();
      const state = api.getState();
      assert.strictEqual(state.breakActive, false);
      fs.writeFileSync(file, JSON.stringify({ ...state, activeMs: 654321, updatedAt: Date.now() }));
      await vscode.commands.executeCommand('meowter.pause');
      const after = api.getState();
      assertTimer(after.activeMs, 654321, 'a stray pause must not zero the timer');
      assert.strictEqual(after.breakActive, false);
      assert.strictEqual(after.breakId, state.breakId);
    });

    test('meowter.pause during a break pauses', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      assert.strictEqual(api.getState().breakActive, true);
      await vscode.commands.executeCommand('meowter.pause');
      assert.strictEqual(api.getState().breakActive, false);
      assert.strictEqual(api.getState().activeMs, 0);
      assert.strictEqual(api.getOverlayState().editors.length, 0);
    });

    test('a stale pause click after another window already paused does nothing', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      const state = api.getState();
      // Another window pauses and the user has since worked for a while.
      fs.writeFileSync(api.getStateFilePath(), JSON.stringify({ ...state, breakActive: false, activeMs: 4242, updatedAt: Date.now() }));
      await vscode.commands.executeCommand('meowter.pause');
      assertTimer(api.getState().activeMs, 4242, 'the click must not reset the timer again');
      assert.strictEqual(api.getState().breakActive, false);
      await api.tickNow();
      await waitFor(() => !api.getOverlayState().active, 'decorations removed by the shared state');
    });

    test('the status bar item never pauses outside a break', async () => {
      const state = api.getState();
      fs.writeFileSync(api.getStateFilePath(), JSON.stringify({ ...state, activeMs: 777000, updatedAt: Date.now() }));
      await api.tickNow();
      const cmd = api.getStatusBarCommand();
      assert.strictEqual(cmd, 'workbench.action.openSettings', 'outside a break the item opens settings, not pause');
      await vscode.commands.executeCommand('meowter.pause');
      assert.ok(api.getState().activeMs >= 777000);
    });

    test('the status bar button also works in cat-tab mode', async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'tab');
      assert.strictEqual(api.getStatusBarText(), BREAK_STATUS);
      await vscode.commands.executeCommand(api.getStatusBarCommand() as string);
      await waitFor(() => !api.getState().breakActive, 'status bar click paused');
      await waitFor(() => !api.isBreakPanelOpen(), 'cat tab closed');
    });

    test('closing every text editor during an overlay break falls back to the cat tab', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'overlay');
      assert.strictEqual(api.isBreakPanelOpen(), false);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor(() => api.getBreakMode() === 'tab', 'fell back to the cat tab', 10000);
      await waitFor(() => api.isBreakPanelOpen(), 'cat tab opened');
      assert.strictEqual(api.getOverlayState().active, false);
      assert.strictEqual(api.getOverlayState().editors.length, 0);
      assert.strictEqual(api.getState().breakActive, true, 'still the same break');
      // No flip-flopping: an editor that appears later does not switch the break back to decorations.
      await openCode('meowter-test-b.ts', 40, vscode.ViewColumn.Beside);
      await new Promise((r) => setTimeout(r, 1500));
      assert.strictEqual(api.getBreakMode(), 'tab');
      assert.strictEqual(api.getOverlayState().active, false);
      assert.strictEqual(api.isBreakPanelOpen(), true);
      // The fallback tab pauses like any cat tab.
      await api.pause();
      assert.strictEqual(api.isBreakPanelOpen(), false);
      assert.strictEqual(api.getBreakMode(), undefined);
    });

    test('switching between editors during a break does not drop to the cat tab', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      await openCode('meowter-test-b.ts', 60);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await new Promise((r) => setTimeout(r, 1500));
      assert.strictEqual(api.getBreakMode(), 'overlay');
      assert.strictEqual(api.isBreakPanelOpen(), false);
      assert.strictEqual(api.getOverlayState().editors.length, 1);
    });

    test('the shared file ending a break removes the decorations without a second pause', async () => {
      await openCode('meowter-test-a.ts', 60);
      await api.startBreakNow();
      const state = api.getState();
      fs.writeFileSync(api.getStateFilePath(), JSON.stringify({ ...state, activeMs: 0, breakActive: false, updatedAt: Date.now() }));
      await api.tickNow();
      await waitFor(() => !api.getOverlayState().active, 'decorations removed by shared state');
      assert.strictEqual(api.getState().breakId, state.breakId);
    });
  });

  suite('a different visitor', () => {
    /** The first break id after `from` the real choice (shared data only) gives (or does not give) the visitor. */
    function idWhere(visitor: boolean, from: number): number {
      for (let id = from + 1; id < from + 5000; id++) {
        if (api.visitorChoice(id) === visitor) return id;
      }
      throw new Error('no such break id');
    }

    /** Another window starting (or ending) a break, as it shows in the shared file. */
    function writeBreak(breakId: number, active: boolean): void {
      const state = api.getState();
      fs.writeFileSync(
        api.getStateFilePath(),
        JSON.stringify({ ...state, activeMs: active ? 50 * 60_000 : 0, breakActive: active, breakId, updatedAt: Date.now() })
      );
    }

    test('over the code every editor gets exactly one and no cats; pausing removes it like the cats', async () => {
      await openCode('meowter-test-a.ts', 80);
      await openCode('meowter-test-b.ts', 80, vscode.ViewColumn.Beside);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 30, vscode.ConfigurationTarget.Global);
      try {
        api.forceVisitor(true);
        await api.startBreakNow();
        assert.strictEqual(api.getBreakMode(), 'overlay');
        assert.strictEqual(api.isBreakPanelOpen(), false);
        assert.strictEqual(api.isVisitorBreak(), true);
        await waitFor(() => api.getOverlayState().editors.length === 2, 'both editors decorated');
        const overlay = api.getOverlayState();
        for (const e of overlay.editors) {
          assert.strictEqual(e.visitors, 1, 'one visitor per editor');
          assert.strictEqual(e.cats, 0, 'no cats');
          assert.deepStrictEqual(e.styles, []);
        }
        assert.strictEqual(overlay.typesCreated - overlay.typesDisposed, 2, 'one decoration per editor');
        assert.strictEqual(notifier.calls.length, 1, 'announced like any break');
        await api.pause();
        const after = api.getOverlayState();
        assert.strictEqual(after.active, false);
        assert.strictEqual(after.editors.length, 0);
        assert.strictEqual(after.typesCreated, after.typesDisposed, 'every decoration type was disposed');
        assert.strictEqual(api.getState().breakActive, false);
        assert.strictEqual(api.isVisitorBreak(), false);
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('in the cat tab there is one and no cats; closing the tab pauses like the cat tab', async () => {
      api.forceVisitor(true);
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'tab');
      assert.strictEqual(api.isBreakPanelOpen(), true);
      await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
      const report = api.getWebviewReport();
      assert.strictEqual(report.visitors, 1);
      assert.strictEqual(report.cats, 0);
      assert.deepStrictEqual(report.styles, []);
      assert.strictEqual(notifier.calls.length, 1);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await waitFor(() => !api.getState().breakActive, 'closing the tab paused');
      assert.strictEqual(api.isBreakPanelOpen(), false);
    });

    test('a normal break is unchanged: the cats of the settings, no visitor, over the code and in the tab', async () => {
      api.forceVisitor(false);
      const want = vscode.workspace.getConfiguration('meowter').get<number>('catCount') ?? 6;
      await openCode('meowter-test-a.ts', 80);
      await api.startBreakNow();
      assert.strictEqual(api.isVisitorBreak(), false);
      const info = api.getOverlayState().editors[0];
      assert.strictEqual(info.cats, want);
      assert.strictEqual(info.visitors, 0);
      assert.strictEqual(info.styles.length, want);
      await api.pause();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'tab');
      await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
      assert.strictEqual(api.getWebviewReport().cats, want);
      assert.strictEqual(api.getWebviewReport().visitors, 0);
    });

    test('the pause button (status bar, notification) and the command end it like any break', async () => {
      await openCode('meowter-test-a.ts', 60);
      api.forceVisitor(true);
      await api.startBreakNow();
      assert.strictEqual(api.getStatusBarText(), BREAK_STATUS);
      assert.strictEqual(api.getStatusBarCommand(), 'meowter.pause');
      assert.strictEqual(api.getOverlayState().editors[0].visitors, 1);
      await vscode.commands.executeCommand('meowter.pause');
      await waitFor(() => !api.getState().breakActive, 'the pause command ended the break');
      await waitFor(() => !api.getOverlayState().active, 'the visitor was removed');
      assert.strictEqual(api.getState().activeMs, 0, 'the timer starts over');
      // ...and by the notification button
      await api.startBreakNow();
      assert.strictEqual(api.getOverlayState().editors[0].visitors, 1);
      notifier.calls[notifier.calls.length - 1].resolve(NOTICE_BUTTON);
      await waitFor(() => !api.getState().breakActive, 'the notification button ended the break');
      await waitFor(() => !api.getOverlayState().active, 'the visitor was removed again');
    });

    test('the choice comes from shared data only: the break id and the salt file next to the shared state file', async () => {
      const saltFile = path.join(path.dirname(api.getStateFilePath()), SALT_FILE);
      assert.ok(fs.existsSync(saltFile), 'the salt file exists');
      const salt = Number(fs.readFileSync(saltFile, 'utf8'));
      assert.ok(Number.isInteger(salt));
      // Another window of this install reads the same file, so it makes the same choice for every break.
      let yes = 0;
      for (let id = 1; id <= 2000; id++) {
        assert.strictEqual(api.visitorChoice(id), isVisitorBreak(id, salt), `break ${id}`);
        if (api.visitorChoice(id)) yes++;
      }
      assert.ok(yes >= 100 && yes <= 300, `${yes} of 2000 breaks`);
    });

    test('a break another window starts brings the visitor, or not, exactly as the shared data says, over the code', async () => {
      await openCode('meowter-test-a.ts', 60);
      api.forceVisitor(undefined);
      const yes = idWhere(true, api.getState().breakId);
      writeBreak(yes, true);
      await waitFor(() => api.getOverlayState().editors.length === 1, 'the break from the other window', 8000);
      assert.strictEqual(api.getState().breakId, yes);
      assert.strictEqual(api.isVisitorBreak(), true);
      assert.deepStrictEqual([api.getOverlayState().editors[0].visitors, api.getOverlayState().editors[0].cats], [1, 0]);
      // It ends, and the next break the data does not choose brings the cats.
      writeBreak(yes, false);
      await waitFor(() => !api.getOverlayState().active, 'the end of the break', 8000);
      const no = idWhere(false, yes);
      writeBreak(no, true);
      await waitFor(() => api.getOverlayState().editors.length === 1, 'the next break', 8000);
      assert.strictEqual(api.isVisitorBreak(), false);
      assert.deepStrictEqual([api.getOverlayState().editors[0].visitors, api.getOverlayState().editors[0].cats > 0], [0, true]);
    });

    test('the same in the cat tab', async () => {
      api.forceVisitor(undefined);
      const yes = idWhere(true, api.getState().breakId);
      writeBreak(yes, true);
      await waitFor(() => api.isBreakPanelOpen(), 'the cat tab for the other window\'s break', 8000);
      await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
      assert.deepStrictEqual([api.getWebviewReport().visitors, api.getWebviewReport().cats], [1, 0]);
      writeBreak(yes, false);
      await waitFor(() => !api.isBreakPanelOpen(), 'the end of the break', 8000);
      const no = idWhere(false, yes);
      writeBreak(no, true);
      await waitFor(() => api.isBreakPanelOpen(), 'the next break\'s tab', 8000);
      await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready again');
      assert.strictEqual(api.getWebviewReport().visitors, 0);
      assert.ok(api.getWebviewReport().cats > 0);
    });

    test('one break straight after another, with no break-free state seen in between, shows the right thing', async () => {
      api.forceVisitor(undefined);
      const yes = idWhere(true, api.getState().breakId);
      writeBreak(yes, true);
      await waitFor(() => api.isBreakPanelOpen(), 'the first break\'s tab', 8000);
      await waitFor(() => api.getWebviewReport().ready && api.getWebviewReport().visitors === 1, 'the visitor tab');
      const no = idWhere(false, yes);
      writeBreak(no, true); // the next break, written before this window ever saw the first one end
      await waitFor(() => api.getState().breakId === no, 'the second break', 8000);
      await waitFor(() => api.getWebviewReport().ready && api.getWebviewReport().visitors === 0 && api.getWebviewReport().cats > 0, 'the cats\' tab replaced the visitor\'s', 8000);
      assert.strictEqual(api.isBreakPanelOpen(), true);
    });

    test('the choice does not change while the break goes on: ticks, a settings change and the move to the cat tab', async () => {
      await openCode('meowter-test-a.ts', 60);
      api.forceVisitor(undefined);
      const yes = idWhere(true, api.getState().breakId);
      writeBreak(yes, true);
      await waitFor(() => api.getOverlayState().editors.length === 1, 'the break', 8000);
      const cfg = vscode.workspace.getConfiguration('meowter');
      try {
        for (let i = 0; i < 3; i++) {
          await api.tickNow();
          assert.strictEqual(api.isVisitorBreak(), true);
        }
        await cfg.update('catCount', 12, vscode.ConfigurationTarget.Global);
        await new Promise((r) => setTimeout(r, 600));
        assert.deepStrictEqual([api.getOverlayState().editors[0].visitors, api.getOverlayState().editors[0].cats], [1, 0]);
        // Every editor closed: the break moves to the cat tab, and the visitor goes with it.
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await waitFor(() => api.getBreakMode() === 'tab', 'the cat tab', 10000);
        await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
        assert.deepStrictEqual([api.getWebviewReport().visitors, api.getWebviewReport().cats], [1, 0]);
        assert.strictEqual(api.getState().breakId, yes);
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('over the code the real DOM shows exactly one white animal per editor, no cat (real DOM)', async function () {
      requireFocusedWindow(this);
      await openCode('meowter-test-a.ts', 80);
      await openCode('meowter-test-b.ts', 80, vscode.ViewColumn.Beside);
      api.forceVisitor(true);
      await api.startBreakNow();
      let pictures: string[] | undefined;
      const start = Date.now();
      do {
        pictures = await overlayPictures();
        if (pictures === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM check');
          return this.skip();
        }
        if (pictures.length < 2) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } while (pictures.length < 2 && Date.now() - start < 15000);
      assert.strictEqual(pictures.length, 2, 'one picture per editor');
      for (const svg of pictures) {
        assert.strictEqual((svg.match(/<g class="m\d+">/g) ?? []).length, 1, 'one animal in the picture');
        assert.ok(svg.includes('#f6f2ec'), 'it is white');
        assert.ok(!svg.includes('var('), 'no cat coat');
        for (const colour of svg.match(/#[0-9a-f]{6}/g) ?? []) {
          assert.ok(Object.values(VISITOR_PALETTE).includes(colour), `${colour} is in the animal's palette`);
        }
      }
    });
  });

  suite('a wanderer beckons', () => {
    /** The wanderers beckoned as their first move: forced for a test (the test API is the only way to do it). */
    test('over the code the wanderer of the scene beckons (forced), and the cats are the same as in any break', async () => {
      await openCode('meowter-test-a.ts', 80);
      api.forceBeckon(true);
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'overlay');
      await waitFor(() => api.getOverlayState().editors.length === 1, 'the editor is decorated');
      const info = api.getOverlayState().editors[0];
      assert.deepStrictEqual(info.styles, ['wanderer', 'climber', 'bouncer', 'yarnChaser', 'fighters', 'fighters'], 'the cats are the settings\'');
      assert.strictEqual(info.cats, 6);
      // (forced: the first move of the wanderer; its loop may hold one more by chance, and the seed is the clock's)
      assert.ok(info.beckons >= 1 && info.beckons <= 4, `the one wanderer beckons (${info.beckons})`);
      assert.strictEqual(info.visitors, 0);
      await api.pause();
      await waitFor(() => !api.getOverlayState().active, 'the cats are gone');
      const after = api.getOverlayState();
      assert.strictEqual(after.typesCreated, after.typesDisposed, 'every decoration type was disposed');
    });

    test('over the code every editor gets its own wanderer, and each one beckons', async () => {
      await openCode('meowter-test-a.ts', 80);
      await openCode('meowter-test-b.ts', 80, vscode.ViewColumn.Beside);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 12, vscode.ConfigurationTarget.Global);
      try {
        api.forceBeckon(true);
        await api.startBreakNow();
        await waitFor(() => api.getOverlayState().editors.length === 2, 'both editors decorated');
        for (const e of api.getOverlayState().editors) {
          // (a Fighter without its partner wanders, so it beckons too)
          let wandering = 0;
          for (let i = 0; i < e.styles.length; i++) {
            if (e.styles[i] === 'fighters' && e.styles[i + 1] === 'fighters') i++;
            else if (e.styles[i] === 'wanderer' || e.styles[i] === 'fighters') wandering++;
          }
          assert.ok(wandering >= 1);
          assert.ok(e.beckons >= wandering, `at least one beckon for every cat that wanders (${e.beckons} for ${wandering} in ${e.styles})`);
        }
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('over the code nothing else beckons: with the wanderers off there is no beckon, even forced', async () => {
      await openCode('meowter-test-a.ts', 80);
      api.forceBeckon(true);
      await withStyles({ wanderer: false, fighters: false }, async () => {
        await api.startBreakNow();
        await waitFor(() => api.getOverlayState().editors.length === 1, 'decorated');
        const info = api.getOverlayState().editors[0];
        assert.ok(info.styles.length > 0 && !info.styles.includes('wanderer'));
        assert.strictEqual(info.beckons, 0);
      });
    });

    test('a normal break is not forced: the scene is planned by the real odds (some wanderers beckon in their cycle, most do not)', async () => {
      await openCode('meowter-test-a.ts', 80);
      const seen = new Set<number>();
      // (a break plans its scene from a new seed: breaks are started until both outcomes have been seen)
      for (let i = 0; i < 60 && !(seen.has(0) && [...seen].some((n) => n > 0)); i++) {
        await api.startBreakNow();
        await waitFor(() => api.getOverlayState().editors.length === 1, 'decorated');
        const n = api.getOverlayState().editors[0].beckons;
        assert.ok(n >= 0 && n <= 4, `${n} beckons from one wanderer`);
        seen.add(n);
        await api.pause();
        await waitFor(() => !api.getOverlayState().active, 'cleared');
      }
      assert.ok(seen.has(0) && [...seen].some((n) => n > 0), `both happen (${[...seen]})`);
    });

    test('over the code the real DOM shows the lucky cat: the gold frames and the colours are in the picture, and the picture is valid', async function () {
      requireFocusedWindow(this);
      await openCode('meowter-test-a.ts', 80);
      api.forceBeckon(true);
      await api.startBreakNow();
      let pictures: string[] | undefined;
      const start = Date.now();
      do {
        pictures = await overlayPictures();
        if (pictures === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM check');
          return this.skip();
        }
        if (pictures.length < 1) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } while (pictures.length < 1 && Date.now() - start < 15000);
      assert.strictEqual(pictures.length, 1, 'one picture');
      const svg = pictures[0];
      for (const frame of ['beckonSit', 'beckonSitFlash', 'beckonSitGold', 'beckonRest', 'beckon0', 'beckon1', 'beckon2']) {
        assert.ok(svg.includes(`id="cell-${frame}"`), `${frame} is in the picture`);
      }
      for (const colour of ['#c8941a', '#fff0a8', '#e5484d']) assert.ok(svg.includes(colour), `${colour} is in the picture`);
      assert.strictEqual((svg.match(/<g class="m\d+">/g) ?? []).length, 6, 'six cats in the picture');
    });

    test('in the cat tab the wanderer walks up and beckons (forced), and the tab says so', async () => {
      api.forceBeckon(true);
      await api.startBreakNow();
      assert.strictEqual(api.getBreakMode(), 'tab');
      await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
      assert.strictEqual(api.getWebviewReport().styles[0], 'wanderer');
      assert.strictEqual(api.getWebviewReport().cats, 6);
      await waitFor(() => api.getWebviewReport().beckons >= 1, 'the wanderer to beckon', 20000);
      assert.strictEqual(api.getWebviewReport().beckons, 1, 'the only wanderer, once, as its first move');
      assert.strictEqual(api.getWebviewReport().visitors, 0);
      await api.pause();
      assert.strictEqual(api.isBreakPanelOpen(), false);
    });

    test('in the cat tab nothing else beckons, and the tab is not forced in a normal break', async () => {
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('catCount', 4, vscode.ConfigurationTarget.Global);
      try {
        api.forceBeckon(true);
        await withStyles({ wanderer: false, fighters: false }, async () => {
          await api.startBreakNow();
          await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
          await new Promise((r) => setTimeout(r, 7000));
          assert.strictEqual(api.getWebviewReport().beckons, 0, 'no wanderer, no beckon');
          await api.pause();
        });
        api.forceBeckon(undefined);
        await withStyles({ wanderer: true, climber: false, bouncer: false, yarnChaser: false, fighters: false }, async () => {
          await api.startBreakNow();
          await waitFor(() => api.getWebviewReport().ready, 'the tab to be ready');
          await new Promise((r) => setTimeout(r, 1000));
          assert.strictEqual(api.getWebviewReport().beckons, 0, 'not at once: the first move is not forced');
          await api.pause();
        });
      } finally {
        await cfg.update('catCount', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('the test hook is reachable in Test mode only, like the rest of the test API', () => {
      assert.strictEqual(api.getExtensionMode(), vscode.ExtensionMode.Test);
      assert.strictEqual(typeof api.forceBeckon, 'function');
    });
  });

  suite('cursor cat', () => {
    /** Turns the cursor cat on (with a coat) for one test and restores the defaults afterwards. */
    async function withCursorCat(coat: string | undefined, body: () => Promise<void>): Promise<void> {
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('cursorCat', true, vscode.ConfigurationTarget.Global);
      await cfg.update('companionCoat', coat, vscode.ConfigurationTarget.Global);
      try {
        await body();
      } finally {
        await cfg.update('cursorCat', undefined, vscode.ConfigurationTarget.Global);
        await cfg.update('companionCoat', undefined, vscode.ConfigurationTarget.Global);
      }
    }

    const moveCaret = (editor: vscode.TextEditor, line: number, character = 0): void => {
      editor.selection = new vscode.Selection(line, character, line, character);
    };
    const atRest = (): boolean => api.getCursorCatState().visible && !api.getCursorCatState().hopping;

    /** The cat decorations in the DOM: where the cat is relative to the end of the text of its line. */
    async function measureCats(): Promise<Array<{ x: number; textRight: number; lineH: number; pe: string; bg: string; baseline: number; feet: number }> | undefined> {
      const port = process.env.MEOWTER_CDP_PORT;
      const WS = (globalThis as unknown as { WebSocket?: new (url: string) => any }).WebSocket;
      if (!port || !WS) {
        return undefined;
      }
      const expression = `JSON.stringify([...document.querySelectorAll('.monaco-editor .view-lines span[class*="ced-"]')]
        .filter((e) => /svg/.test(getComputedStyle(e, '::after').backgroundImage))
        .map((e) => {
          const cs = getComputedStyle(e, '::after'); const r = e.getBoundingClientRect();
          const line = e.closest('.view-line'); const lr = line.getBoundingClientRect();
          const texts = [...line.querySelectorAll('span > span')].filter((s) => !/ced-/.test(s.className) && s.textContent);
          const last = texts[texts.length - 1]; const lt = last && last.getBoundingClientRect();
          return { x: r.x, textRight: lt ? lt.right : lr.x, lineH: lr.height, pe: cs.pointerEvents, bg: cs.backgroundImage.slice(0, 30),
            baseline: r.y, feet: parseFloat(cs.top) };
        }))`;
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
      for (const target of targets.filter((t) => t.type === 'page')) {
        const result = await new Promise<string | undefined>((resolve) => {
          const ws = new WS(target.webSocketDebuggerUrl);
          const timer = setTimeout(() => {
            ws.close();
            resolve(undefined);
          }, 5000);
          ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
          ws.onmessage = (m: { data: string }) => {
            clearTimeout(timer);
            ws.close();
            try {
              resolve(JSON.parse(m.data).result?.result?.value);
            } catch {
              resolve(undefined);
            }
          };
          ws.onerror = () => {
            clearTimeout(timer);
            resolve(undefined);
          };
        });
        const list = result ? JSON.parse(result) : [];
        if (list.length > 0) {
          return list;
        }
      }
      return [];
    }

    /**
     * Watches the real DOM once per animation frame (over the DevTools endpoint) and returns where the cat elements
     * were in every frame. Returns undefined when that is not available.
     */
    async function sampleFrames(action: () => Promise<void>): Promise<Array<{ t: number; at: string[] }> | undefined> {
      const port = process.env.MEOWTER_CDP_PORT;
      const WS = (globalThis as unknown as { WebSocket?: new (url: string) => any }).WebSocket;
      if (!port || !WS) {
        return undefined;
      }
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
      const target = targets.find((t) => t.type === 'page' && /workbench/.test(t.url));
      if (!target) {
        return undefined;
      }
      const ws = new WS(target.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('DevTools connection failed'));
      });
      let nextId = 0;
      const pending = new Map<number, (value: string | undefined) => void>();
      ws.onmessage = (m: { data: string }) => {
        const msg = JSON.parse(m.data);
        pending.get(msg.id)?.(msg.result?.result?.value);
        pending.delete(msg.id);
      };
      const evaluate = (expression: string): Promise<string | undefined> =>
        new Promise((resolve) => {
          const id = ++nextId;
          pending.set(id, resolve);
          ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
        });
      try {
        await evaluate(`window.__catFrames = []; window.__catRun = true;
          (function loop() {
            const cats = [...document.querySelectorAll('.monaco-editor .view-lines span[class*="ced-"]')]
              .filter((e) => /svg/.test(getComputedStyle(e, '::after').backgroundImage))
              .map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y); });
            window.__catFrames.push({ t: Math.round(performance.now()), at: cats });
            if (window.__catRun) requestAnimationFrame(loop);
          })(); true`);
        await new Promise((r) => setTimeout(r, 150));
        await action();
        await evaluate('window.__catRun = false; true');
        await new Promise((r) => setTimeout(r, 100));
        return JSON.parse((await evaluate('JSON.stringify(window.__catFrames)')) ?? '[]');
      } finally {
        ws.close();
      }
    }

    test('is off by default: no cat decoration', async () => {
      const cfg = vscode.workspace.getConfiguration('meowter');
      assert.strictEqual(cfg.inspect('cursorCat')?.defaultValue, false);
      assert.strictEqual(cfg.inspect('companionCoat')?.defaultValue, 'orange');
      assert.strictEqual(cfg.get('cursorCat'), false);
      await openCode('meowter-test-a.ts', 40);
      await new Promise((r) => setTimeout(r, 400));
      const state = api.getCursorCatState();
      assert.strictEqual(state.enabled, false);
      assert.strictEqual(state.visible, false);
      assert.strictEqual(state.svg, undefined);
      assert.strictEqual(state.typesCreated - state.typesDisposed, 0, 'no decoration type is alive');
    });

    test('enabling it shows the cat on the line the cursor is on, with no reload', async () => {
      const editor = await openCode('meowter-test-a.ts', 40);
      moveCaret(editor, 5, 3);
      await withCursorCat(undefined, async () => {
        await waitFor(() => api.getCursorCatState().visible, 'the cat is shown');
        const state = api.getCursorCatState();
        assert.strictEqual(state.enabled, true);
        assert.strictEqual(state.line, 5);
        assert.strictEqual(state.uri, editor.document.uri.toString());
        assert.strictEqual(state.hopping, false, 'it simply sits there when first shown');
        assert.strictEqual(state.coat, 'orange');
        assert.ok(state.svg?.startsWith('<svg'));
        assert.ok(!/@keyframes|<animate/.test(state.svg as string), 'a still picture');
        assert.strictEqual(state.scale, 1);
      });
    });

    test('moving the caret to another line hops the cat there, and it settles into a still pose', async () => {
      const editor = await openCode('meowter-test-a.ts', 60);
      moveCaret(editor, 2);
      await withCursorCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest on line 2');
        assert.strictEqual(api.getCursorCatState().line, 2);
        moveCaret(editor, 12, 4);
        await waitFor(() => api.getCursorCatState().line === 12, 'the cat moved to line 12');
        assert.strictEqual(api.getCursorCatState().hopping, true, 'it hops');
        assert.ok(/@keyframes m\{/.test(api.getCursorCatState().svg as string), 'the hop is an animation that plays once');
        await waitFor(atRest, 'the hop is over', 5000);
        assert.ok(!/@keyframes|<animate/.test(api.getCursorCatState().svg as string), 'resting is a still picture again');
        // Far away: it drops in instead of crossing the file.
        moveCaret(editor, 55);
        await waitFor(() => api.getCursorCatState().line === 55, 'the cat moved to line 55');
        await waitFor(atRest, 'the drop is over', 5000);
        // Primary selection only: a second cursor does not bring a second cat.
        editor.selections = [new vscode.Selection(3, 0, 3, 0), new vscode.Selection(30, 0, 30, 0)];
        await waitFor(() => api.getCursorCatState().line === 3, 'the cat follows the primary selection');
        await waitFor(atRest, 'settled', 5000);
        assert.strictEqual(api.getCursorCatState().typesCreated - api.getCursorCatState().typesDisposed <= 2, true);
      });
    });

    test('typing on the same line keeps the cat at the end of it without hopping again', async () => {
      const editor = await openCode('meowter-test-a.ts', 30);
      moveCaret(editor, 7);
      await withCursorCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const before = api.getCursorCatState();
        const end = editor.document.lineAt(7).range.end;
        await editor.edit((b) => b.insert(end, ' more text'));
        moveCaret(editor, 7, editor.document.lineAt(7).text.length);
        await new Promise((r) => setTimeout(r, 600));
        const after = api.getCursorCatState();
        assert.strictEqual(after.line, 7);
        assert.strictEqual(after.hopping, false);
        assert.strictEqual(after.svg, before.svg, 'the picture is the same one');
        await vscode.commands.executeCommand('workbench.action.files.revert');
      });
    });

    test('only the active editor has the cat', async function () {
      const a = await openCode('meowter-test-a.ts', 30, vscode.ViewColumn.One);
      moveCaret(a, 4);
      const b = await openCode('meowter-test-b.ts', 30, vscode.ViewColumn.Two);
      moveCaret(b, 9);
      await withCursorCat(undefined, async () => {
        await waitFor(() => api.getCursorCatState().uri === b.document.uri.toString(), 'the cat is in the active editor');
        assert.strictEqual(api.getCursorCatState().line, 9);
        await vscode.window.showTextDocument(a.document, { viewColumn: vscode.ViewColumn.One, preview: false });
        await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
        if (vscode.window.activeTextEditor?.document !== a.document) {
          // An unfocused window can keep the other editor active whatever is shown (as the refocus test above notes).
          await new Promise((r) => setTimeout(r, 500));
        }
        if (vscode.window.activeTextEditor?.document !== a.document) {
          console.log('the window does not make the other editor active (not focused); skipping the switch check');
          return this.skip();
        }
        await waitFor(() => api.getCursorCatState().uri === a.document.uri.toString(), 'the cat moved to the other editor');
        assert.strictEqual(api.getCursorCatState().line, 4);
        assert.strictEqual(api.getCursorCatState().hopping, false, 'it does not hop between editors');
        const state = api.getCursorCatState();
        assert.strictEqual(state.typesCreated - state.typesDisposed, 1, 'the old editor lost its cat at once, not after an overlap');
      });
    });

    test('a break hides the cat (over the code) and the end of the break brings it back', async () => {
      const editor = await openCode('meowter-test-a.ts', 40);
      moveCaret(editor, 6);
      await withCursorCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        await api.startBreakNow();
        assert.strictEqual(api.getBreakMode(), 'overlay');
        await waitFor(() => !api.getCursorCatState().visible, 'the cat steps aside for the big cats');
        assert.strictEqual(api.getCursorCatState().enabled, true, 'the setting is still on');
        assert.strictEqual(api.getCursorCatState().svg, undefined);
        // Moving the caret during the break does not bring it back.
        moveCaret(editor, 10);
        await new Promise((r) => setTimeout(r, 500));
        assert.strictEqual(api.getCursorCatState().visible, false);
        await api.pause();
        await waitFor(atRest, 'the cat is back after the break');
        assert.strictEqual(api.getCursorCatState().line, 10, 'on the line the cursor is on now');
      });
    });

    test('a break in the cat tab (no editor) hides it too, and it returns afterwards', async () => {
      const editor = await openCode('meowter-test-a.ts', 40);
      moveCaret(editor, 3);
      await withCursorCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        await api.startBreakNow();
        await waitFor(() => !api.getCursorCatState().visible, 'hidden during the break');
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await new Promise((r) => setTimeout(r, 400));
        assert.strictEqual(api.getCursorCatState().visible, false);
        await api.pause();
        const again = await openCode('meowter-test-a.ts', 40);
        moveCaret(again, 3);
        await waitFor(atRest, 'back with the editor');
      });
    });

    test('changing the coat changes the picture, live', async () => {
      const editor = await openCode('meowter-test-a.ts', 30);
      moveCaret(editor, 8);
      await withCursorCat('orange', async () => {
        await waitFor(atRest, 'cat at rest');
        const orange = api.getCursorCatState();
        assert.ok((orange.svg as string).includes(coatVars('orange').split(';')[0]));
        const cfg = vscode.workspace.getConfiguration('meowter');
        for (const coat of ['siamese', 'black']) {
          await cfg.update('companionCoat', coat, vscode.ConfigurationTarget.Global);
          await waitFor(() => api.getCursorCatState().coat === coat && api.getCursorCatState().svg !== orange.svg, `the ${coat} cat`);
          const state = api.getCursorCatState();
          assert.ok((state.svg as string).includes(coatVars(coat).split(';')[0]), `${coat} colours in the picture`);
          assert.strictEqual(state.line, 8, 'same spot');
          assert.strictEqual(state.hopping, false, 'no hop for a new coat');
        }
      });
    });

    test('disabling it removes the cat and every decoration it made', async () => {
      const editor = await openCode('meowter-test-a.ts', 30);
      moveCaret(editor, 8);
      await withCursorCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        moveCaret(editor, 14);
        await waitFor(() => api.getCursorCatState().line === 14, 'moved');
        await vscode.workspace.getConfiguration('meowter').update('cursorCat', false, vscode.ConfigurationTarget.Global);
        await waitFor(() => !api.getCursorCatState().visible, 'the cat is gone');
        const state = api.getCursorCatState();
        assert.strictEqual(state.enabled, false);
        assert.strictEqual(state.line, undefined);
        assert.strictEqual(state.svg, undefined);
        assert.strictEqual(state.typesCreated, state.typesDisposed, 'nothing leaks');
      });
    });

    test('swapping pictures never shows a second cat beside the first and never leaves a frame without one (real DOM, every frame)', async function () {
      requireFocusedWindow(this);
      const editor = await openCode('meowter-test-a.ts', 60);
      moveCaret(editor, 5);
      await withCursorCat('orange', async () => {
        await waitFor(atRest, 'cat at rest');
        await new Promise((r) => setTimeout(r, 500));
        const sameSpot = (frames: Array<{ at: string[] }>, what: string): void => {
          assert.ok(frames.length > 10, `${what}: sampled ${frames.length} frames`);
          for (const f of frames) {
            assert.ok(f.at.length >= 1, `${what}: a frame with no cat: ${JSON.stringify(frames.filter((x) => x.at.length !== 1).slice(0, 5))}`);
            assert.ok(f.at.every((p) => p === f.at[0]), `${what}: two cats side by side: ${JSON.stringify(f)}`);
          }
        };
        // The hop ends: the picture is replaced by the still one in the same spot.
        moveCaret(editor, 6);
        await waitFor(() => api.getCursorCatState().hopping, 'hop started');
        await new Promise((r) => setTimeout(r, 150));
        const hopEnd = await sampleFrames(async () => {
          await waitFor(atRest, 'the hop is over', 5000);
          await new Promise((r) => setTimeout(r, 300));
        });
        if (hopEnd === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM sampling');
          return;
        }
        sameSpot(hopEnd, 'hop end');
        // A new coat replaces the picture in the same spot.
        const coatChange = await sampleFrames(async () => {
          await vscode.workspace.getConfiguration('meowter').update('companionCoat', 'grey', vscode.ConfigurationTarget.Global);
          await waitFor(() => api.getCursorCatState().coat === 'grey', 'grey coat');
          await new Promise((r) => setTimeout(r, 400));
        });
        sameSpot(coatChange ?? [], 'coat change');
        // Another line: the old cat stays until the hop's first picture is there, so one cat is always showing.
        const lineChange = await sampleFrames(async () => {
          moveCaret(editor, 9);
          await waitFor(() => api.getCursorCatState().line === 9, 'moved');
          await new Promise((r) => setTimeout(r, 400));
        });
        assert.ok(lineChange && lineChange.length > 10);
        for (const f of lineChange ?? []) {
          assert.ok(f.at.length >= 1 && f.at.length <= 2, `line change: ${JSON.stringify(f)}`);
        }
        assert.strictEqual(lineChange?.[lineChange.length - 1].at.length, 1, 'one cat once it has settled');
        assert.ok((lineChange ?? []).filter((f) => f.at.length === 2).length <= 12, 'the two only overlap for a few frames');
      });
    });

    test('in the real editor the cat sits right after the end of the line, on the baseline, and moves no text', async function () {
      requireFocusedWindow(this);
      const editor = await openCode('meowter-test-a.ts', 40);
      moveCaret(editor, 5);
      await withCursorCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        await new Promise((r) => setTimeout(r, 600));
        const cats = await measureCats();
        if (cats === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM measurement');
          return;
        }
        assert.strictEqual(cats.length, 1, `one cat in the DOM: ${JSON.stringify(cats)}`);
        const cat = cats[0];
        const gap = cat.x - cat.textRight;
        assert.ok(gap >= 0 && gap <= 12, `the cat starts just after the text (gap ${gap}px): ${JSON.stringify(cat)}`);
        assert.strictEqual(cat.pe, 'none');
        const cfg = vscode.workspace.getConfiguration('editor');
        const lh = computeLineHeight(cfg.get<number>('fontSize', 14), cfg.get<number>('lineHeight', 0), process.platform === 'darwin');
        assert.strictEqual(cat.lineH, lh, 'the line is as tall as without the cat');
      });
    });
  });

  suite('gutter cat', () => {
    /** Turns the gutter cat on (with a coat) for one test and restores the defaults afterwards. */
    async function withGutterCat(coat: string | undefined, body: () => Promise<void>): Promise<void> {
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('gutterCat', true, vscode.ConfigurationTarget.Global);
      await cfg.update('companionCoat', coat, vscode.ConfigurationTarget.Global);
      try {
        await body();
      } finally {
        await cfg.update('gutterCat', undefined, vscode.ConfigurationTarget.Global);
        await cfg.update('companionCoat', undefined, vscode.ConfigurationTarget.Global);
        vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
      }
    }

    /** Opens a file scrolled to its top (an editor remembers how far a file of the same name was scrolled). */
    async function openAtTop(name: string, lineCount: number, viewColumn: vscode.ViewColumn = vscode.ViewColumn.One): Promise<vscode.TextEditor> {
      const editor = await openCode(name, lineCount, viewColumn);
      editor.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
      await waitFor(() => editor.visibleRanges.some((r) => r.start.line === 0), `${name} scrolled to its top`);
      return editor;
    }

    const cat = (): ReturnType<MeowterTestApi['getGutterCatState']> => api.getGutterCatState();
    const still = (svg: string | undefined): boolean => svg !== undefined && !/@keyframes|<animate/.test(svg);
    const atRest = (): boolean => cat().visible && cat().phase === 'rest' && still(cat().svg);
    const settled = (): boolean => atRest() && cat().timers === 1;
        const inView = (editor: vscode.TextEditor, line: number): boolean => editor.visibleRanges.some((r) => r.start.line <= line && line <= r.end.line);

    /** Evaluates `expression` in the editor window over the DevTools endpoint (undefined when that is not available). */
    async function inWindow(expression: string): Promise<string | undefined> {
      const port = process.env.MEOWTER_CDP_PORT;
      const WS = (globalThis as unknown as { WebSocket?: new (url: string) => any }).WebSocket;
      if (!port || !WS) {
        return undefined;
      }
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
      const target = targets.find((t) => t.type === 'page' && /workbench/.test(t.url));
      if (!target) {
        return undefined;
      }
      return new Promise<string | undefined>((resolve) => {
        const ws = new WS(target.webSocketDebuggerUrl);
        const timer = setTimeout(() => {
          ws.close();
          resolve(undefined);
        }, 5000);
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
        ws.onmessage = (m: { data: string }) => {
          clearTimeout(timer);
          ws.close();
          try {
            resolve(JSON.parse(m.data).result?.result?.value);
          } catch {
            resolve(undefined);
          }
        };
        ws.onerror = () => {
          clearTimeout(timer);
          resolve(undefined);
        };
      });
    }

    const CATS_IN_DOM = `[...document.querySelectorAll('.monaco-editor .cgmr[class*="ced-"]')].filter((e) => /svg/.test(getComputedStyle(e).backgroundImage))`;

    /** The gutter cats in the DOM: where they are relative to the line numbers and the margin. */
    async function measureGutter(): Promise<Array<{ x: number; y: number; w: number; h: number; size: string; marginX: number; marginW: number; numberX: number; lineH: number }> | undefined> {
      const out = await inWindow(`JSON.stringify(${CATS_IN_DOM}.map((e) => {
        const r = e.getBoundingClientRect(); const ed = e.closest('.monaco-editor'); const m = ed.querySelector('.glyph-margin').getBoundingClientRect();
        const nums = [...ed.querySelectorAll('.line-numbers')].map((n) => n.getBoundingClientRect()).filter((n) => n.y <= r.y + 1 && n.y + n.height > r.y + 1);
        const line = ed.querySelector('.view-line').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, size: getComputedStyle(e).backgroundSize, marginX: m.x, marginW: m.width,
          numberX: nums.length ? nums[0].x : -1, lineH: line.height };
      }))`);
      return out === undefined ? undefined : JSON.parse(out);
    }

    /** Watches the cats in the DOM once per animation frame; returns how many there were and where, per frame. */
    async function sampleGutterFrames(action: () => Promise<void>): Promise<Array<{ n: number; ys: number[] }> | undefined> {
      if ((await inWindow('1')) === undefined) {
        return undefined;
      }
      await inWindow(`window.__gc = []; window.__gcRun = true;
        (function loop() { const cs = ${CATS_IN_DOM}.map((e) => Math.round(e.getBoundingClientRect().y));
          window.__gc.push({ n: cs.length, ys: cs }); if (window.__gcRun) requestAnimationFrame(loop); })(); true`);
      await new Promise((r) => setTimeout(r, 150));
      await action();
      await inWindow('window.__gcRun = false; true');
      await new Promise((r) => setTimeout(r, 100));
      return JSON.parse((await inWindow('JSON.stringify(window.__gc)')) ?? '[]');
    }

    test('is off by default: no cat, no decoration, no timer', async () => {
      const cfg = vscode.workspace.getConfiguration('meowter');
      assert.strictEqual(cfg.inspect('gutterCat')?.defaultValue, false);
      assert.strictEqual(cfg.get('gutterCat'), false);
      await openAtTop('meowter-test-a.ts', 60);
      await new Promise((r) => setTimeout(r, 500));
      const state = cat();
      assert.strictEqual(state.enabled, false);
      assert.strictEqual(state.visible, false);
      assert.strictEqual(state.phase, 'stopped');
      assert.strictEqual(state.svg, undefined);
      assert.strictEqual(state.typesCreated - state.typesDisposed, 0, 'no decoration type is alive');
      assert.strictEqual(state.timers, 0);
      assert.strictEqual(api.playGutterCatBurst('blink'), false, 'nothing plays while it is off');
    });

    test('enabling it shows one cat in the active editor, resting as a still picture, with no reload', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'the cat is shown');
        const state = cat();
        assert.strictEqual(state.enabled, true);
        assert.strictEqual(state.uri, editor.document.uri.toString());
        assert.ok(state.line !== undefined && inView(editor, state.line), `on a visible line (${state.line})`);
        assert.strictEqual(state.pose, 'sit');
        assert.strictEqual(state.coat, 'orange');
        assert.ok(still(state.svg), 'a still picture: nothing animates while it rests');
        assert.strictEqual(state.timers, 1, 'one timer (the end of the rest) and nothing else running');
        assert.strictEqual(state.typesCreated - state.typesDisposed, 1, 'one decoration type');
      });
    });

    test('in the real editor the cat is one icon in the margin, left of its line number, as tall as the line (real DOM)', async function () {
      requireFocusedWindow(this);
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        await new Promise((r) => setTimeout(r, 600));
        const cats = await measureGutter();
        if (cats === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM measurement');
          return;
        }
        assert.strictEqual(cats.length, 1, `one cat in the DOM: ${JSON.stringify(cats)}`);
        const c = cats[0];
        assert.ok(c.x >= c.marginX - 1 && c.x + c.w <= c.marginX + c.marginW + 1, `inside the margin: ${JSON.stringify(c)}`);
        assert.ok(c.numberX < 0 || c.x + c.w <= c.numberX + 1, `left of the line number: ${JSON.stringify(c)}`);
        assert.strictEqual(c.size, 'contain');
        const lh = computeLineHeight(vscode.workspace.getConfiguration('editor').get<number>('fontSize', 14), 0, process.platform === 'darwin');
        assert.ok(Math.abs(c.h - lh) <= 1 && c.h === c.lineH, `as tall as the line (${c.h} vs ${c.lineH} vs ${lh})`);
        assert.ok(editor.document.lineCount > 0);
      });
    });

    test('a burst animates once and then the still picture is back; bursts are blink, tail, groom, stretch, sleep and wake', async () => {
      await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const line = cat().line;
        for (const kind of ['blink', 'tail', 'groom', 'stretch'] as const) {
          assert.strictEqual(api.playGutterCatBurst(kind), true, kind);
          assert.strictEqual(cat().phase, 'burst');
          assert.strictEqual(cat().burst, kind);
          assert.ok(/@keyframes f\{/.test(cat().svg as string), `${kind} is an animation that plays once`);
          assert.ok(!/infinite/.test(cat().svg as string));
          await waitFor(atRest, `the ${kind} is over`, 6000);
          assert.ok(still(cat().svg), 'a still picture again');
          assert.strictEqual(cat().line, line, `${kind} stays on its line`);
          assert.strictEqual(cat().pose, 'sit');
        }
        // falling asleep leaves it sleeping; waking leaves it sitting
        assert.strictEqual(api.playGutterCatBurst('sleep'), true);
        await waitFor(atRest, 'asleep', 6000);
        assert.strictEqual(cat().pose, 'sleep');
        assert.ok(still(cat().svg));
        assert.strictEqual(api.playGutterCatBurst('wake'), true);
        await waitFor(atRest, 'awake', 6000);
        assert.strictEqual(cat().pose, 'sit');
        const state = cat();
        assert.strictEqual(state.typesCreated - state.typesDisposed <= 3, true, 'a still type per pose and nothing left over from the bursts');
        assert.strictEqual(state.burstsPlayed, 6);
      });
    });

    test('a hop jumps out of its line and lands on another visible line, then rests sitting', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const from = cat().line as number;
        assert.strictEqual(api.playGutterCatBurst('hop'), true);
        assert.strictEqual(cat().line, from, 'it starts on its own line');
        await waitFor(() => cat().line !== from, 'it landed on another line');
        const to = cat().line as number;
        assert.ok(inView(editor, to), 'a visible line');
        assert.ok(Math.abs(to - from) >= 2 && Math.abs(to - from) <= 6, `2 to 6 lines away (${from} to ${to})`);
        await waitFor(atRest, 'the hop is over', 6000);
        assert.strictEqual(cat().line, to);
        assert.strictEqual(cat().pose, 'sit');
        assert.ok(still(cat().svg));
        await waitFor(settled, 'only the end of the rest is waiting');
      });
    });

    test('left to itself it plays bursts now and then (scheduler running for real)', async function () {
      this.timeout(60000);
      await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const before = cat().burstsPlayed;
        await waitFor(() => cat().burstsPlayed > before, 'the first burst, after a rest of 14 to 26 s', 35000);
        await waitFor(atRest, 'and back to rest', 6000);
      });
    });

    test('a cat whose line scrolls out of view lands on a visible line once the scrolling stops', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 300);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const from = cat().line as number;
        editor.revealRange(new vscode.Range(250, 0, 250, 0), vscode.TextEditorRevealType.AtTop);
        await waitFor(() => !inView(editor, from), 'the cat\'s line scrolled away');
        await waitFor(() => cat().line !== from && inView(editor, cat().line as number), 'the cat is on a visible line again', 6000);
        await waitFor(atRest, 'landed', 6000);
        assert.strictEqual(cat().pose, 'sit');
        const quiet = cat().burstsPlayed;
        await new Promise((r) => setTimeout(r, 700));
        assert.strictEqual(cat().burstsPlayed, quiet, 'no busy work while it sits there');
        await waitFor(settled, 'nothing else is waiting');
      });
    });

    test('it keeps off lines with a breakpoint, and moves away when one is set on its line', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const line = cat().line as number;
        vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(editor.document.uri, new vscode.Position(line, 0)))]);
        await waitFor(() => cat().line !== line, 'the cat left the line with the breakpoint', 6000);
        await waitFor(atRest, 'landed', 6000);
        assert.ok(inView(editor, cat().line as number));
        // hops avoid the line too
        const here = cat().line as number;
        const near = [here - 3, here + 3, here - 2, here + 2].filter((l) => l >= 0 && inView(editor, l));
        vscode.debug.addBreakpoints(near.slice(0, 1).map((l) => new vscode.SourceBreakpoint(new vscode.Location(editor.document.uri, new vscode.Position(l, 0)))));
        for (let i = 0; i < 6; i++) {
          const before = cat().line as number;
          assert.strictEqual(api.playGutterCatBurst('hop'), true);
          await waitFor(() => cat().line !== before, 'hopped');
          await waitFor(atRest, 'hop over', 6000);
          assert.ok(!vscode.debug.breakpoints.some((b) => b instanceof vscode.SourceBreakpoint && b.location.range.start.line === cat().line), 'not onto a breakpoint');
        }
      });
    });

    test('a hop in flight survives the editor scrolling: it lands on a visible line and never jumps back to a stale one', async function () {
      this.timeout(30000);
      const editor = await openAtTop('meowter-test-a.ts', 300);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        // scrolled away and back, so that the landing after the scroll is still playing when the hop starts
        editor.revealRange(new vscode.Range(250, 0, 250, 0), vscode.TextEditorRevealType.AtTop);
        await waitFor(() => cat().line !== undefined && inView(editor, cat().line as number) && cat().line! > 200, 'the cat followed the scroll', 8000);
        await waitFor(atRest, 'landed far away', 8000);
        editor.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
        await new Promise((r) => setTimeout(r, 700));
        assert.strictEqual(api.playGutterCatBurst('hop'), true);
        await new Promise((r) => setTimeout(r, 300));
        editor.revealRange(new vscode.Range(60, 0, 60, 0), vscode.TextEditorRevealType.AtTop);
        await waitFor(() => !inView(editor, 5), 'scrolled again');
        await waitFor(() => atRest() && inView(editor, cat().line as number) && (cat().line as number) >= 60, 'resting on the new screen', 8000);
        const line = cat().line;
        // the stale second half of the hop (or the end of the landing) would fire in the next seconds
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 100));
          assert.strictEqual(cat().line, line, 'the cat stays where it landed');
          assert.ok(inView(editor, cat().line as number), 'on a visible line');
        }
        await waitFor(settled, 'only the end of the rest is waiting');
        assert.ok(cat().typesCreated - cat().typesDisposed <= 3, 'nothing left over');
      });
    });

    test('a hop whose editor scrolled during its first half comes down on a visible line at once', async function () {
      this.timeout(30000);
      const editor = await openAtTop('meowter-test-a.ts', 300);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const from = cat().line as number;
        assert.strictEqual(api.playGutterCatBurst('hop'), true);
        await new Promise((r) => setTimeout(r, stepsDurationMs(hopOutSteps()) - 150));
        editor.revealRange(new vscode.Range(200, 0, 200, 0), vscode.TextEditorRevealType.AtTop);
        // (the second half starts about 150 ms later, before the scroll has settled)
        const began = Date.now();
        let checked = false;
        while (Date.now() - began < 2000) {
          if (cat().line !== from) {
            if (!inView(editor, from)) {
              assert.ok(inView(editor, cat().line as number), `the hop came down on a visible line (${cat().line}), not off-screen`);
              checked = true;
            }
            break;
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        console.log(`hop scrolled mid-way: ${checked ? 'checked the landing' : 'the editor had not scrolled yet when it landed'}`);
        await waitFor(() => atRest() && inView(editor, cat().line as number), 'resting on a visible line', 8000);
      });
    });

    test('the cursor arriving on the cat\'s line moves it to another visible line once it has settled, and typing there does not move it again', async function () {
      this.timeout(30000);
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const line = cat().line as number;
        editor.selection = new vscode.Selection(line, 0, line, 0);
        await waitFor(() => cat().line !== line, 'the cat left the cursor line', 6000);
        const moved = cat().line as number;
        assert.ok(inView(editor, moved), 'a visible line');
        assert.notStrictEqual(moved, editor.selection.active.line, 'not onto the cursor line');
        await waitFor(atRest, 'landed', 6000);
        // typing on the cursor line: the cat is elsewhere and stays there
        const created = cat().typesCreated;
        const bursts = cat().burstsPlayed;
        for (let i = 0; i < 12; i++) {
          await editor.edit((b) => b.insert(new vscode.Position(line, 0), 'x'), { undoStopBefore: false, undoStopAfter: false });
          await new Promise((r) => setTimeout(r, 40));
        }
        await new Promise((r) => setTimeout(r, 900));
        assert.strictEqual(cat().line, moved, 'no second move');
        assert.strictEqual(cat().typesCreated, created, 'no second landing');
        assert.strictEqual(cat().burstsPlayed, bursts);
        await waitFor(settled, 'only the end of the rest is waiting');
        await vscode.commands.executeCommand('workbench.action.files.revert');
      });
    });

    test('typing on the cat\'s own line moves it once, after the typing pauses', async function () {
      this.timeout(30000);
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const line = cat().line as number;
        editor.selection = new vscode.Selection(line, 0, line, 0);
        const seen = new Set<number>();
        // keystrokes 60 ms apart keep pushing the move back: it happens when they stop
        for (let i = 0; i < 12; i++) {
          editor.selection = new vscode.Selection(line, i, line, i);
          await new Promise((r) => setTimeout(r, 60));
          seen.add(cat().line as number);
        }
        assert.deepStrictEqual([...seen], [line], 'it waits for the typing to pause');
        await waitFor(() => cat().line !== line, 'moved once the typing paused', 6000);
        const moved = cat().line;
        await waitFor(atRest, 'landed', 6000);
        assert.strictEqual(cat().line, moved);
        assert.notStrictEqual(cat().line, line);
      });
    });

    test('with no other line to go to (a one-line file) the cat stays put when the cursor arrives', async function () {
      this.timeout(30000);
      const editor = await openAtTop('meowter-test-one.ts', 1);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        assert.strictEqual(cat().line, 0);
        const created = cat().typesCreated;
        editor.selection = new vscode.Selection(0, 3, 0, 3);
        await new Promise((r) => setTimeout(r, 1200));
        assert.strictEqual(cat().line, 0);
        assert.strictEqual(cat().typesCreated, created, 'no landing is played on the same line');
        await waitFor(settled, 'only the end of the rest is waiting');
        assert.strictEqual(cat().visible, true);
      });
    });

    test('the cursor on another line, or the setting off, costs nothing (no timer)', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(settled, 'cat at rest');
        const line = cat().line as number;
        editor.selection = new vscode.Selection(line === 3 ? 4 : 3, 0, line === 3 ? 4 : 3, 0);
        await new Promise((r) => setTimeout(r, 200));
        assert.strictEqual(cat().timers, 1, 'only the end of the rest is waiting');
        assert.strictEqual(cat().line, line);
      });
      editor.selection = new vscode.Selection(5, 0, 5, 0);
      await new Promise((r) => setTimeout(r, 200));
      assert.strictEqual(cat().timers, 0, 'switched off: nothing is running');
    });

    test('lines added above it move it down with its line', async function () {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const line = cat().line as number;
        if (line < 3) {
          return this.skip();
        }
        await editor.edit((b) => b.insert(new vscode.Position(0, 0), '// one\n// two\n'));
        assert.strictEqual(cat().line, line + 2);
        await editor.edit((b) => b.delete(new vscode.Range(0, 0, 2, 0)));
        assert.strictEqual(cat().line, line);
        await vscode.commands.executeCommand('workbench.action.files.revert');
      });
    });

    test('only the active editor has the cat, and it moves to the new active editor at once', async function () {
      const a = await openAtTop('meowter-test-a.ts', 60, vscode.ViewColumn.One);
      const b = await openAtTop('meowter-test-b.ts', 60, vscode.ViewColumn.Two);
      await withGutterCat(undefined, async () => {
        await waitFor(() => cat().uri === b.document.uri.toString() && atRest(), 'the cat is in the active editor');
        await vscode.window.showTextDocument(a.document, { viewColumn: vscode.ViewColumn.One, preview: false });
        await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
        if (vscode.window.activeTextEditor?.document !== a.document) {
          await new Promise((r) => setTimeout(r, 500));
        }
        if (vscode.window.activeTextEditor?.document !== a.document) {
          // An unfocused window keeps the other editor active whatever is shown; closing the active editor hands over.
          await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
          await waitFor(() => vscode.window.activeTextEditor?.document === a.document, 'the other editor is active', 3000).catch(() => undefined);
        }
        if (vscode.window.activeTextEditor?.document !== a.document) {
          console.log('the window does not make the other editor active (not focused); skipping the switch check');
          return this.skip();
        }
        await waitFor(() => cat().uri === a.document.uri.toString(), 'the cat moved to the other editor', 2000);
        assert.ok(inView(a, cat().line as number));
        assert.strictEqual(cat().phase, 'rest');
        assert.strictEqual(cat().typesCreated - cat().typesDisposed <= 2, true, 'the old editor lost its cat');
      });
    });

    test('switching tabs in one group moves the cat to the newly active editor at once', async function () {
      const a = await openAtTop('meowter-test-a.ts', 60);
      const b = await openAtTop('meowter-test-b.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(() => cat().uri === b.document.uri.toString() && atRest(), 'the cat is in the active editor');
        await vscode.window.showTextDocument(a.document, { viewColumn: vscode.ViewColumn.One, preview: false });
        if (vscode.window.activeTextEditor?.document !== a.document) {
          console.log('the window does not make the other editor active (not focused); skipping the tab switch check');
          return this.skip();
        }
        await waitFor(() => cat().uri === a.document.uri.toString(), 'the cat moved to the other tab', 2000);
        assert.ok(inView(a, cat().line as number));
        assert.strictEqual(cat().pose, 'sit');
        await vscode.window.showTextDocument(b.document, { viewColumn: vscode.ViewColumn.One, preview: false });
        await waitFor(() => cat().uri === b.document.uri.toString(), 'and back', 2000);
        await waitFor(() => cat().typesCreated - cat().typesDisposed <= 2, 'one cat at a time');
      });
    });

    test('it stays during a break, still works, and nothing about it changes when the break ends', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        const line = cat().line;
        await api.startBreakNow();
        assert.strictEqual(api.getBreakMode(), 'overlay');
        await new Promise((r) => setTimeout(r, 600));
        assert.strictEqual(cat().visible, true, 'the cat does not hide');
        assert.strictEqual(cat().line, line);
        assert.strictEqual(cat().uri, editor.document.uri.toString());
        assert.strictEqual(cat().enabled, true);
        assert.strictEqual(api.playGutterCatBurst('groom'), true, 'it still plays during the break');
        assert.strictEqual(cat().phase, 'burst');
        await waitFor(atRest, 'burst over', 6000);
        assert.ok(cat().timers >= 1, 'its scheduler keeps running');
        await api.pause();
        await new Promise((r) => setTimeout(r, 400));
        assert.strictEqual(cat().visible, true);
        assert.strictEqual(cat().line, line);
      });
    });

    test('it stays during a break in the cat tab too (the setting is all that decides)', async () => {
      await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        await api.startBreakNow();
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await waitFor(() => !cat().visible, 'no editor, so no cat');
        await api.pause();
        const again = await openAtTop('meowter-test-a.ts', 60);
        await waitFor(atRest, 'back with an editor');
        assert.strictEqual(cat().uri, again.document.uri.toString());
      });
    });

    suite('during a break with a visitor', () => {
      /** The gutter cat is gone and left nothing behind: no type, no timer, nothing in the DOM. */
      async function assertGone(what: string): Promise<void> {
        const state = cat();
        assert.strictEqual(state.visible, false, `${what}: not shown`);
        assert.strictEqual(state.line, undefined, `${what}: no line`);
        assert.strictEqual(state.svg, undefined, `${what}: no picture`);
        assert.strictEqual(state.phase, 'stopped', `${what}: stopped`);
        assert.strictEqual(state.timers, 0, `${what}: no timer`);
        assert.strictEqual(state.typesCreated, state.typesDisposed, `${what}: every decoration type disposed`);
        const cats = await measureGutter();
        if (cats !== undefined && vscode.window.state.focused) {
          assert.strictEqual(cats.length, 0, `${what}: no cat in the DOM`);
        }
      }

      /** Another window's break, as it shows in the shared file (the break id is what the next break is told apart by). */
      function writeBreak(breakId: number): void {
        fs.writeFileSync(
          api.getStateFilePath(),
          JSON.stringify({ ...api.getState(), activeMs: 50 * 60_000, breakActive: true, breakId, updatedAt: Date.now() })
        );
      }

      test('over the code it is gone for the break, with nothing left behind, and is back resting after the pause', async () => {
        const editor = await openAtTop('meowter-test-a.ts', 60);
        await withGutterCat(undefined, async () => {
          await waitFor(atRest, 'cat at rest');
          const line = cat().line;
          api.forceVisitor(true);
          await api.startBreakNow();
          assert.strictEqual(api.getBreakMode(), 'overlay');
          assert.strictEqual(api.isVisitorBreak(), true);
          await waitFor(() => !cat().visible, 'the cat is gone for this break');
          await assertGone('start of the break');
          assert.strictEqual(api.playGutterCatBurst('blink'), false, 'nothing plays');
          // Nothing brings it back while the break goes on: ticks, a coat change, a setting change, a scroll.
          const cfg = vscode.workspace.getConfiguration('meowter');
          await api.tickNow();
          await cfg.update('companionCoat', 'siamese', vscode.ConfigurationTarget.Global);
          await cfg.update('gutterCat', false, vscode.ConfigurationTarget.Global);
          await cfg.update('gutterCat', true, vscode.ConfigurationTarget.Global);
          editor.revealRange(new vscode.Range(30, 0, 30, 0), vscode.TextEditorRevealType.AtTop);
          await new Promise((r) => setTimeout(r, 1200));
          await assertGone('later in the break');
          assert.strictEqual(cat().coat, 'siamese', 'it follows the setting meanwhile');
          assert.strictEqual(cat().enabled, false);
          await api.pause();
          await waitFor(atRest, 'the cat is back after the pause');
          assert.strictEqual(cat().uri, editor.document.uri.toString());
          assert.strictEqual(cat().coat, 'siamese', 'in the coat chosen meanwhile');
          assert.strictEqual(cat().pose, 'sit');
          assert.ok(inView(editor, cat().line as number), `on a visible line (was ${line})`);
          await waitFor(settled, 'resting with its scheduler running');
          assert.strictEqual(cat().typesCreated - cat().typesDisposed, 1, 'one picture alive');
          const cats = await measureGutter();
          if (cats !== undefined && vscode.window.state.focused) {
            assert.strictEqual(cats.length, 1, 'one cat in the DOM again');
          }
          assert.strictEqual(api.isVisitorBreak(), false);
          await api.tickNow();
          assert.strictEqual(cat().visible, true, 'it stays after more ticks');
        });
      });

      test('in the cat tab it is gone too, and back after the pause (ordinary breaks in the tab keep it)', async () => {
        await withGutterCat(undefined, async () => {
          // A break that starts with no editor shown is a cat tab break; an editor opened beside it gets the cat or not.
          api.forceVisitor(true);
          await api.startBreakNow();
          assert.strictEqual(api.getBreakMode(), 'tab');
          await waitFor(() => api.getWebviewReport().ready && api.getWebviewReport().visitors === 1, 'the visitor tab');
          const editor = await openAtTop('meowter-test-a.ts', 60, vscode.ViewColumn.Beside);
          await new Promise((r) => setTimeout(r, 1000));
          assert.strictEqual(api.getBreakMode(), 'tab', 'the tab stays the surface');
          assert.strictEqual(api.isBreakPanelOpen(), true);
          await assertGone('visitor tab with an editor beside it');
          await api.pause();
          await waitFor(atRest, 'the cat is back after the pause');
          assert.strictEqual(cat().uri, editor.document.uri.toString());
          await waitFor(settled, 'with its scheduler running');
          // The same with the cats' tab: the editor beside it has its cat.
          await vscode.commands.executeCommand('workbench.action.closeAllEditors');
          await waitFor(() => !cat().visible, 'no editor, no cat');
          api.forceVisitor(false);
          await api.startBreakNow();
          assert.strictEqual(api.getBreakMode(), 'tab');
          await waitFor(() => api.getWebviewReport().ready && api.getWebviewReport().cats > 0, 'the cats\' tab');
          const second = await openAtTop('meowter-test-b.ts', 60, vscode.ViewColumn.Beside);
          await waitFor(atRest, 'the cat sits in the editor beside the cats\' tab');
          assert.strictEqual(cat().uri, second.document.uri.toString());
          await api.pause();
          await new Promise((r) => setTimeout(r, 400));
          assert.strictEqual(cat().visible, true);
        });
      });

      test('an ordinary break replaced by one with a visitor hides it, and the other way round brings it back, break still running', async () => {
        const editor = await openAtTop('meowter-test-a.ts', 60);
        await withGutterCat(undefined, async () => {
          await waitFor(atRest, 'cat at rest');
          api.forceVisitor(false);
          await api.startBreakNow();
          const first = api.getState().breakId;
          await new Promise((r) => setTimeout(r, 500));
          assert.strictEqual(cat().visible, true, 'ordinary break: it stays');
          // the next break, from another window, brings the visitor
          api.forceVisitor(true);
          writeBreak(first + 1);
          await waitFor(() => api.getState().breakId === first + 1 && api.isVisitorBreak(), 'the break with the visitor', 8000);
          await waitFor(() => !cat().visible, 'the cat is gone');
          await assertGone('ordinary -> visitor');
          await waitFor(() => api.getOverlayState().editors.some((e) => e.visitors === 1), 'the visitor is shown');
          // and the one after brings the cats again, the break never having ended in this window
          api.forceVisitor(false);
          writeBreak(first + 2);
          await waitFor(() => api.getState().breakId === first + 2 && !api.isVisitorBreak(), 'the next ordinary break', 8000);
          await waitFor(atRest, 'the cat is back while the break goes on');
          assert.strictEqual(api.getState().breakActive, true);
          assert.strictEqual(cat().uri, editor.document.uri.toString());
          await waitFor(settled, 'with its scheduler running');
          assert.ok(api.getOverlayState().editors.some((e) => e.cats > 0 && e.visitors === 0), 'the cats are shown');
          await api.pause();
          await new Promise((r) => setTimeout(r, 400));
          assert.strictEqual(cat().visible, true);
          assert.strictEqual(cat().typesCreated - cat().typesDisposed, 1);
        });
      });

      test('only the break with the visitor hides it: the next ordinary break after a pause finds it in place', async () => {
        await openAtTop('meowter-test-a.ts', 60);
        await withGutterCat(undefined, async () => {
          await waitFor(atRest, 'cat at rest');
          api.forceVisitor(true);
          await api.startBreakNow();
          await waitFor(() => !cat().visible, 'gone');
          await api.pause();
          await waitFor(atRest, 'back');
          api.forceVisitor(false);
          await api.startBreakNow();
          await new Promise((r) => setTimeout(r, 600));
          assert.strictEqual(cat().visible, true, 'ordinary break: it stays');
          await api.pause();
          await new Promise((r) => setTimeout(r, 300));
          assert.strictEqual(cat().visible, true);
        });
      });

      test('with the setting off it stays off through and after a break with a visitor', async () => {
        await openAtTop('meowter-test-a.ts', 60);
        const before = cat().typesCreated;
        api.forceVisitor(true);
        await api.startBreakNow();
        await new Promise((r) => setTimeout(r, 400));
        assert.strictEqual(cat().visible, false);
        assert.strictEqual(cat().typesCreated, before, 'it never built anything');
        await api.pause();
        await new Promise((r) => setTimeout(r, 400));
        assert.strictEqual(cat().visible, false);
        assert.strictEqual(cat().typesCreated, before);
        assert.strictEqual(cat().timers, 0);
      });
    });

    test('changing the coat changes the picture, live, on the same line and pose', async () => {
      await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat('orange', async () => {
        await waitFor(atRest, 'cat at rest');
        const orange = cat();
        assert.ok((orange.svg as string).includes(coatVars('orange').split(';')[0]));
        const cfg = vscode.workspace.getConfiguration('meowter');
        for (const coat of ['siamese', 'black']) {
          await cfg.update('companionCoat', coat, vscode.ConfigurationTarget.Global);
          await waitFor(() => cat().coat === coat && cat().svg !== orange.svg, `the ${coat} cat`);
          const state = cat();
          assert.ok((state.svg as string).includes(coatVars(coat).split(';')[0]), `${coat} colours in the picture`);
          assert.strictEqual(state.line, orange.line, 'same spot');
          assert.strictEqual(state.pose, 'sit');
          assert.ok(still(state.svg));
        }
        await waitFor(() => cat().typesCreated - cat().typesDisposed === 1, 'the old coat\'s picture is gone');
        // a burst in the new coat
        assert.strictEqual(api.playGutterCatBurst('blink'), true);
        assert.ok((cat().svg as string).includes(coatVars('black').split(';')[0]));
      });
    });

    test('the cursor cat and the gutter cat can both be on, each in its own place', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      editor.selection = new vscode.Selection(4, 0, 4, 0);
      const cfg = vscode.workspace.getConfiguration('meowter');
      await cfg.update('cursorCat', true, vscode.ConfigurationTarget.Global);
      try {
        await withGutterCat(undefined, async () => {
          await waitFor(atRest, 'gutter cat');
          await waitFor(() => api.getCursorCatState().visible, 'cursor cat');
          assert.notStrictEqual(cat().line, 4, 'the gutter cat keeps off the cursor line');
          assert.strictEqual(api.getCursorCatState().line, 4);
          await api.startBreakNow();
          await waitFor(() => !api.getCursorCatState().visible, 'the cursor cat steps aside');
          assert.strictEqual(cat().visible, true, 'the gutter cat stays');
          await api.pause();
        });
      } finally {
        await cfg.update('cursorCat', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    test('disabling it removes the cat and every decoration and timer it made', async () => {
      const editor = await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat(undefined, async () => {
        await waitFor(atRest, 'cat at rest');
        api.playGutterCatBurst('hop');
        await waitFor(() => cat().phase === 'burst', 'mid-burst');
        await vscode.workspace.getConfiguration('meowter').update('gutterCat', false, vscode.ConfigurationTarget.Global);
        await waitFor(() => !cat().visible, 'the cat is gone');
        const state = cat();
        assert.strictEqual(state.enabled, false);
        assert.strictEqual(state.line, undefined);
        assert.strictEqual(state.svg, undefined);
        assert.strictEqual(state.phase, 'stopped');
        assert.strictEqual(state.timers, 0, 'no timer left');
        assert.strictEqual(state.typesCreated, state.typesDisposed, 'nothing leaks');
        const cats = await measureGutter();
        if (cats !== undefined && vscode.window.state.focused) {
          assert.strictEqual(cats.length, 0, 'nothing left in the DOM');
        }
        assert.ok(editor);
        // and it can be switched on again
        await vscode.workspace.getConfiguration('meowter').update('gutterCat', true, vscode.ConfigurationTarget.Global);
        await waitFor(atRest, 'back');
      });
    });

    test('swapping pictures never leaves a frame without a cat or shows two on different lines (real DOM, every frame)', async function () {
      requireFocusedWindow(this);
      await openAtTop('meowter-test-a.ts', 60);
      await withGutterCat('orange', async () => {
        await waitFor(atRest, 'cat at rest');
        await new Promise((r) => setTimeout(r, 600));
        const noGaps = (frames: Array<{ n: number; ys: number[] }>, what: string, allowEmpty = 0): void => {
          assert.ok(frames.length > 10, `${what}: sampled ${frames.length} frames`);
          assert.ok(frames.filter((f) => f.n === 0).length <= allowEmpty, `${what}: a frame with no cat: ${JSON.stringify(frames.filter((x) => x.n === 0).length)}`);
          for (const f of frames) {
            assert.ok(f.n <= 2 && f.ys.every((y) => y === f.ys[0]), `${what}: two cats apart: ${JSON.stringify(f)}`);
          }
        };
        // rest to blink to rest: the swaps happen in the same spot
        const blink = await sampleGutterFrames(async () => {
          api.playGutterCatBurst('blink');
          await waitFor(atRest, 'blink over', 6000);
          await new Promise((r) => setTimeout(r, 300));
        });
        if (blink === undefined) {
          console.log('DevTools endpoint not available; skipping the DOM sampling');
          return;
        }
        noGaps(blink, 'blink');
        // a coat change
        const coatChange = await sampleGutterFrames(async () => {
          await vscode.workspace.getConfiguration('meowter').update('companionCoat', 'grey', vscode.ConfigurationTarget.Global);
          await waitFor(() => cat().coat === 'grey', 'grey');
          await new Promise((r) => setTimeout(r, 400));
        });
        noGaps(coatChange ?? [], 'coat change');
        // the hop: out on one line, in on the next; the cat is out of the picture (still an element) in between
        const hop = await sampleGutterFrames(async () => {
          api.playGutterCatBurst('hop');
          await waitFor(atRest, 'hop over', 6000);
          await new Promise((r) => setTimeout(r, 300));
        });
        assert.ok(hop && hop.length > 20);
        assert.ok((hop ?? []).every((f) => f.n >= 1), 'there is always a gutter icon element (the cat is in or out of its picture)');
        assert.strictEqual(hop?.[hop.length - 1].n, 1, 'one cat once it has settled');
      });
    });
  });
});
