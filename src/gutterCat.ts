import * as vscode from 'vscode';
import { normalizeCompanionCoat } from './companion';
import { activeCompanionEditor } from './companionEditor';
import {
  buildBurstSvg,
  buildStillSvg,
  burstSteps,
  BuiltGutterCat,
  GutterStep,
  gutterImageUri,
  hopInSteps,
  hopOutSteps,
  stepsDurationMs
} from './gutterCatLayout';
import {
  BurstKind,
  BurstScheduler,
  chooseLine,
  LineChange,
  Phase,
  Pose,
  realTimers,
  shiftLine,
  visibleLines
} from './gutterCatPlan';

export interface GutterCatConfig {
  /** The `meowter.gutterCat` setting (false while a break with a visitor is showing). */
  enabled: boolean;
  /** The `meowter.companionCoat` setting. */
  coat: string;
}

export interface GutterCatState {
  enabled: boolean;
  /** Whether the cat is drawn right now (enabled, and an active editor to sit in). */
  visible: boolean;
  coat: string;
  /** The editor and the line whose number the cat sits beside. */
  uri: string | undefined;
  line: number | undefined;
  pose: Pose;
  /** `rest` (a still picture), `burst` (an animated one is playing) or `stopped` (the cat is not shown). */
  phase: Phase;
  burst: BurstKind | undefined;
  /** The SVG of the picture shown now (a still one at rest). */
  svg: string | undefined;
  burstsPlayed: number;
  /** Timers waiting to fire (none while the cat is not shown). */
  timers: number;
  typesCreated: number;
  typesDisposed: number;
}

/** After the editor's visible lines change (scrolling, folding, an edit), the cat is looked after once it has been still this long. */
export const SETTLE_MS = 300;
/**
 * The picture that takes over from another at the same spot is set first and the one it replaces is removed this long
 * after, so there is never a frame without a cat (the editor draws a new decoration a frame or two after it is set).
 */
export const SWAP_OVERLAP_MS = 80;
/** A burst's picture is replaced by the still one this long after its last tick. */
const SETTLE_SLACK_MS = 40;

interface Placed {
  editor: vscode.TextEditor;
  line: number;
}

/** Breakpoints in a document: lines the cat would share the margin with. */
function breakpointLines(doc: vscode.TextDocument): Set<number> {
  const lines = new Set<number>();
  for (const b of vscode.debug.breakpoints) {
    if (b instanceof vscode.SourceBreakpoint && b.location.uri.toString() === doc.uri.toString()) {
      lines.add(b.location.range.start.line);
    }
  }
  return lines;
}

/**
 * A small cat that lives in the margin beside the line numbers of the active text editor. It sits (or sleeps) as a
 * still picture, which costs nothing, and now and then plays a short animated burst (see BurstScheduler): a blink, a
 * flick of the tail, a groom, a stretch, falling asleep or waking, or a hop to another visible line.
 *
 * It is a `gutterIconPath` decoration (an SVG as a data URI), so the editor places it beside the line number. An
 * icon cannot travel between lines, so a hop is a jump out of the old line and then a landing on the new one. When its
 * line scrolls out of view it lands on a visible line once the scrolling stops; it prefers lines with no
 * breakpoint (which share the margin) and not the cursor line (where the lightbulb of the quick fixes appears).
 *
 * It does not step aside during a break: the margin is not under the big cats' area, and a cat that stays is the point
 * of a companion. (The one break it does leave is a break that brings a visitor in place of the cats: the owner then
 * configures it as disabled, which stops it as cleanly as the setting does, and enables it again when the break ends.)
 */
export class GutterCat implements vscode.Disposable {
  private config: GutterCatConfig = { enabled: false, coat: 'orange' };
  private placed: Placed | undefined;
  /** The still decorations, one per pose, for the current coat (reused: a rest is only a `setDecorations`). */
  private restTypes = new Map<Pose, vscode.TextEditorDecorationType>();
  /** The pose whose still decoration is showing the cat now (none while a burst plays). */
  private restShown: Pose | undefined;
  private burstType: vscode.TextEditorDecorationType | undefined;
  private svg: string | undefined;
  /** The second half of a hop, or the end of a burst, waiting for its time. */
  private nextStep: ReturnType<typeof setTimeout> | undefined;
  /** Removals waiting out the overlap of a swap (see SWAP_OVERLAP_MS). */
  private readonly later = new Set<{ timer: ReturnType<typeof setTimeout>; run: () => void }>();
  private settle: ReturnType<typeof setTimeout> | undefined;
  private created = 0;
  private disposedTypes = 0;
  private readonly scheduler: BurstScheduler;
  private readonly listeners: vscode.Disposable[];

  constructor() {
    this.scheduler = new BurstScheduler(realTimers, Math.random, {
      begin: (kind) => this.beginBurst(kind),
      end: () => this.endBurst()
    });
    const ifActive = (editor: vscode.TextEditor): void => {
      if (editor === vscode.window.activeTextEditor) {
        this.scheduleSettle();
      }
    };
    this.listeners = [
      // A new active editor gets the cat at once: waiting would leave it without one for a moment.
      vscode.window.onDidChangeActiveTextEditor(() => {
        if (this.config.enabled) {
          this.cancelSettle();
          this.apply();
          this.scheduleSettle();
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.scheduleSettle()),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => ifActive(e.textEditor)),
      vscode.workspace.onDidChangeTextDocument((e) => this.onEdit(e)),
      vscode.window.onDidChangeTextEditorSelection((e) => this.onSelection(e)),
      vscode.debug.onDidChangeBreakpoints(() => this.scheduleSettle())
    ];
  }

  /** Applies the settings. Cheap when nothing changed (it is called on every tick). */
  configure(next: GutterCatConfig): void {
    const coat = normalizeCompanionCoat(next.coat);
    const enabledChanged = next.enabled !== this.config.enabled;
    const coatChanged = coat !== this.config.coat;
    this.config = { enabled: next.enabled, coat };
    if (enabledChanged) {
      this.cancelSettle();
      this.apply();
    } else if (coatChanged && this.config.enabled) {
      this.recolour();
    }
  }

  getState(): GutterCatState {
    return {
      enabled: this.config.enabled,
      visible: this.placed !== undefined,
      coat: this.config.coat,
      uri: this.placed?.editor.document.uri.toString(),
      line: this.placed?.line,
      pose: this.scheduler.pose,
      phase: this.scheduler.phase,
      burst: this.scheduler.burst,
      svg: this.svg,
      burstsPlayed: this.scheduler.burstsPlayed,
      timers: this.pendingTimers(),
      typesCreated: this.created,
      typesDisposed: this.disposedTypes
    };
  }

  /** Plays a burst now instead of waiting for the next one (tests). False if it cannot play. */
  playBurst(kind: BurstKind): boolean {
    return this.scheduler.playNow(kind);
  }

  dispose(): void {
    this.cancelSettle();
    this.clear();
    for (const l of this.listeners.splice(0)) {
      l.dispose();
    }
  }

  // -------------------------------------------------------------------------------------------
  // Settling: where the cat is, after the editor changed
  // -------------------------------------------------------------------------------------------

  private scheduleSettle(): void {
    if (!this.config.enabled) {
      return;
    }
    clearTimeout(this.settle);
    this.settle = setTimeout(() => {
      this.settle = undefined;
      this.apply();
    }, SETTLE_MS);
  }

  private cancelSettle(): void {
    clearTimeout(this.settle);
    this.settle = undefined;
  }

  private pendingTimers(): number {
    return (
      (this.scheduler.hasTimer ? 1 : 0) + (this.nextStep ? 1 : 0) + (this.settle ? 1 : 0) + this.later.size
    );
  }

  private onEdit(e: vscode.TextDocumentChangeEvent): void {
    const placed = this.placed;
    if (!placed || e.document !== placed.editor.document || e.contentChanges.length === 0) {
      return;
    }
    const changes: LineChange[] = e.contentChanges.map((c) => ({
      startLine: c.range.start.line,
      startCharacter: c.range.start.character,
      endLine: c.range.end.line,
      text: c.text
    }));
    if (changes.some((c) => c.startLine !== c.endLine || c.text.includes('\n'))) {
      const line = Math.min(shiftLine(placed.line, changes), e.document.lineCount - 1);
      placed.line = line;
      // Whatever the editor did with the decoration, it is on this line again.
      this.setRanges(placed.editor, line);
      this.scheduleSettle();
    }
  }

  /**
   * The cursor arrives on the cat's line: the lightbulb of the quick fixes shares the margin there and would widen it,
   * so the cat is moved off like it is for a breakpoint (once the cursor has been still for the settle time, so typing
   * on that line moves it once, not on every key).
   */
  private onSelection(e: vscode.TextEditorSelectionChangeEvent): void {
    const placed = this.placed;
    if (!this.config.enabled || !placed || e.textEditor !== placed.editor || e.textEditor !== vscode.window.activeTextEditor) {
      return;
    }
    if (e.selections.some((s) => s.active.line === placed.line)) {
      this.scheduleSettle();
    }
  }

  /** Brings the cat in line with the settings, the active editor, what is visible there and its breakpoints. */
  private apply(): void {
    try {
      this.place();
    } catch (err) {
      console.error('Meowter: failed to place the gutter cat', err);
    }
  }

  private place(): void {
    const editor = this.config.enabled ? activeCompanionEditor() : undefined;
    if (!editor) {
      this.clear();
      return;
    }
    const placed = this.placed;
    if (!placed || placed.editor !== editor) {
      // A different editor: the cat is gone from the old one at once and sits in the new one, in the same pose.
      this.takeAway();
      const line = this.chooseStart(editor);
      this.placed = { editor, line };
      this.showRest(0);
      this.scheduler.start();
    } else if (!this.lineOk(editor, placed.line)) {
      this.land(editor);
    }
  }

  /** The lines of the editor the cat may be on. */
  private candidates(editor: vscode.TextEditor): number[] {
    const doc = editor.document;
    const lines = visibleLines(
      editor.visibleRanges.map((r) => ({ start: r.start.line, end: r.end.line })),
      doc.lineCount
    );
    if (lines.length > 0) {
      return lines;
    }
    // (an editor that has just opened has no visible range yet)
    return Array.from({ length: Math.min(doc.lineCount, 12) }, (_, i) => i);
  }

  private avoided(editor: vscode.TextEditor): Set<number> {
    const avoid = breakpointLines(editor.document);
    for (const s of editor.selections) {
      avoid.add(s.active.line);
    }
    return avoid;
  }

  private chooseStart(editor: vscode.TextEditor): number {
    return chooseLine({ candidates: this.candidates(editor), avoid: this.avoided(editor), rand: Math.random }) ?? 0;
  }

  /** Whether a line exists and is on screen (a line at the very edge is still fine: only the first placement keeps away from the edges). */
  private onScreen(editor: vscode.TextEditor, line: number): boolean {
    if (line >= editor.document.lineCount) {
      return false;
    }
    return editor.visibleRanges.length === 0 || editor.visibleRanges.some((r) => r.start.line <= line && line <= r.end.line);
  }

  /** Whether the cat's line is a good place to stay: on screen, with no breakpoint and not under the cursor. */
  private lineOk(editor: vscode.TextEditor, line: number): boolean {
    if (!this.onScreen(editor, line)) {
      return false;
    }
    return editor.visibleRanges.length === 0 || !this.avoided(editor).has(line);
  }

  /**
   * The cat's line scrolled away (or got a breakpoint, or the cursor): it drops in on a visible line. When it is on
   * screen still and there is no better line to go to, it stays where it is.
   */
  private land(editor: vscode.TextEditor): void {
    const here = this.placed?.line;
    const avoid = this.avoided(editor);
    const others = this.candidates(editor).filter((l) => l !== here);
    if (others.length === 0 || (here !== undefined && this.onScreen(editor, here) && others.every((l) => avoid.has(l)))) {
      return;
    }
    this.cancelPlay();
    const line = chooseLine({ candidates: others, avoid, rand: Math.random }) ?? 0;
    this.placed = { editor, line };
    this.scheduler.setPose('sit');
    this.playOnce(hopInSteps(), editor, line, () => {
      this.showRest(SWAP_OVERLAP_MS);
    });
    this.scheduler.interrupt();
  }

  // -------------------------------------------------------------------------------------------
  // Bursts
  // -------------------------------------------------------------------------------------------

  /** The scheduler asks for a burst: shows it now and says how long it plays (undefined: it cannot play). */
  private beginBurst(kind: BurstKind): number | undefined {
    const placed = this.placed;
    if (!placed) {
      return undefined;
    }
    const { editor } = placed;
    try {
      if (kind === 'hop') {
        return this.beginHop(editor, placed.line);
      }
      const steps = burstSteps(kind);
      this.cancelPlay();
      this.startPicture(buildBurstSvg(steps, this.config.coat), editor, placed.line);
      return stepsDurationMs(steps) + SETTLE_SLACK_MS;
    } catch (err) {
      console.error('Meowter: failed to play a gutter cat burst', err);
      return undefined;
    }
  }

  private beginHop(editor: vscode.TextEditor, from: number): number | undefined {
    const to = chooseLine({ current: from, candidates: this.candidates(editor), avoid: this.avoided(editor), rand: Math.random });
    if (to === undefined) {
      return undefined;
    }
    // (a landing or the second half of an earlier hop still waiting would fire in the middle of this one)
    this.cancelPlay();
    const out = hopOutSteps();
    const inn = hopInSteps();
    const outMs = stepsDurationMs(out);
    this.startPicture(buildBurstSvg(out, this.config.coat), editor, from);
    // The second half starts when the cat has left the picture: on the new line it comes down from above. The editor
    // may have scrolled, or the cursor or a breakpoint arrived there, in the meantime: then it comes down on a line
    // that is fine now (or, if there is none, back on the one it left).
    this.nextStep = setTimeout(() => {
      this.nextStep = undefined;
      const placed = this.placed;
      if (placed && placed.editor === editor) {
        let line = to;
        if (!this.lineOk(editor, line)) {
          line = chooseLine({ candidates: this.candidates(editor), avoid: this.avoided(editor), rand: Math.random }) ?? from;
        }
        placed.line = line;
        this.startPicture(buildBurstSvg(inn, this.config.coat), editor, line);
      }
    }, outMs);
    return outMs + stepsDurationMs(inn) + SETTLE_SLACK_MS;
  }

  /** The burst is over: the still picture of the pose the cat rests in takes its place. */
  private endBurst(): void {
    this.showRest(SWAP_OVERLAP_MS);
  }

  /** Plays steps once outside the scheduler (the landing after a scroll), then calls `done`. */
  private playOnce(steps: GutterStep[], editor: vscode.TextEditor, line: number, done: () => void): void {
    this.cancelPlay();
    this.startPicture(buildBurstSvg(steps, this.config.coat), editor, line);
    this.nextStep = setTimeout(() => {
      this.nextStep = undefined;
      done();
    }, stepsDurationMs(steps) + SETTLE_SLACK_MS);
  }

  private cancelPlay(): void {
    clearTimeout(this.nextStep);
    this.nextStep = undefined;
  }

  // -------------------------------------------------------------------------------------------
  // Decorations
  // -------------------------------------------------------------------------------------------

  private makeType(built: BuiltGutterCat): vscode.TextEditorDecorationType {
    this.created++;
    return vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.parse(gutterImageUri(built)),
      gutterIconSize: 'contain'
    });
  }

  private disposeType(type: vscode.TextEditorDecorationType): void {
    try {
      type.dispose();
    } finally {
      this.disposedTypes++;
    }
  }

  /** Runs `run` after `ms` (a removal that waits out the overlap of a swap). */
  private afterOverlap(run: () => void, ms: number): void {
    if (ms <= 0) {
      run();
      return;
    }
    const entry = {
      timer: setTimeout(() => {
        this.later.delete(entry);
        run();
      }, ms),
      run
    };
    this.later.add(entry);
  }

  /** Does the waiting removals now (before the next change of picture, which assumes they are done). */
  private flushLater(): void {
    for (const entry of [...this.later]) {
      clearTimeout(entry.timer);
      this.later.delete(entry);
      entry.run();
    }
  }

  private range(line: number): vscode.Range {
    return new vscode.Range(line, 0, line, 0);
  }

  private restType(pose: Pose): vscode.TextEditorDecorationType {
    let type = this.restTypes.get(pose);
    if (!type) {
      type = this.makeType(buildStillSvg(pose, this.config.coat));
      this.restTypes.set(pose, type);
    }
    return type;
  }

  /** Puts the cat's decorations on `line` again (after an edit moved things around). */
  private setRanges(editor: vscode.TextEditor, line: number): void {
    if (this.burstType) {
      editor.setDecorations(this.burstType, [this.range(line)]);
    }
    if (this.restShown) {
      editor.setDecorations(this.restType(this.restShown), [this.range(line)]);
    }
  }

  /** Shows an animated picture at `line`; whatever it replaces goes after the overlap. */
  private startPicture(built: BuiltGutterCat, editor: vscode.TextEditor, line: number): void {
    this.flushLater();
    const next = this.makeType(built);
    editor.setDecorations(next, [this.range(line)]);
    const oldBurst = this.burstType;
    const oldRest = this.restShown ? this.restTypes.get(this.restShown) : undefined;
    this.burstType = next;
    this.restShown = undefined;
    this.svg = built.svg;
    if (oldBurst) {
      this.afterOverlap(() => this.disposeType(oldBurst), SWAP_OVERLAP_MS);
    }
    if (oldRest) {
      this.afterOverlap(() => editor.setDecorations(oldRest, []), SWAP_OVERLAP_MS);
    }
  }

  /** Shows the still picture of the pose at the cat's spot; an animated one showing goes after the overlap. */
  private showRest(overlapMs: number): void {
    const placed = this.placed;
    if (!placed) {
      return;
    }
    this.flushLater();
    const pose = this.scheduler.pose;
    const type = this.restType(pose);
    placed.editor.setDecorations(type, [this.range(placed.line)]);
    const oldBurst = this.burstType;
    const oldRest = this.restShown;
    this.burstType = undefined;
    this.restShown = pose;
    this.svg = buildStillSvg(pose, this.config.coat).svg;
    if (oldBurst) {
      this.afterOverlap(() => this.disposeType(oldBurst), overlapMs);
    }
    if (oldRest && oldRest !== pose) {
      const old = this.restType(oldRest);
      const editor = placed.editor;
      this.afterOverlap(() => editor.setDecorations(old, []), overlapMs);
    }
  }

  /** A new coat: the pictures are rebuilt, and the old ones go after the overlap. */
  private recolour(): void {
    const placed = this.placed;
    if (!placed) {
      return;
    }
    this.cancelPlay();
    this.scheduler.interrupt();
    this.flushLater();
    const olds = [...this.restTypes.values(), ...(this.burstType ? [this.burstType] : [])];
    this.restTypes = new Map();
    this.burstType = undefined;
    this.restShown = undefined;
    this.showRest(0);
    this.afterOverlap(() => olds.forEach((t) => this.disposeType(t)), SWAP_OVERLAP_MS);
  }

  /** Removes the cat from the editor it is in, at once (nothing replaces it there). */
  private takeAway(): void {
    this.cancelPlay();
    // (removals still waiting out an overlap are done now, so nothing they were to dispose is left behind)
    this.flushLater();
    if (this.burstType) {
      this.disposeType(this.burstType);
      this.burstType = undefined;
    }
    const old = this.placed?.editor;
    if (old) {
      for (const type of this.restTypes.values()) {
        old.setDecorations(type, []);
      }
    }
    this.restShown = undefined;
    this.placed = undefined;
    this.svg = undefined;
  }

  /** Takes the cat away and frees everything it made. */
  private clear(): void {
    this.scheduler.stop();
    this.takeAway();
    for (const type of this.restTypes.values()) {
      this.disposeType(type);
    }
    this.restTypes.clear();
    this.scheduler.setPose('sit');
  }
}
