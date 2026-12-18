import * as vscode from 'vscode';
import { CatOverlay } from './catOverlay';
import { companionVisible, normalizeCompanionCoat } from './companion';
import {
  buildHopSvg,
  buildRestSvg,
  BuiltCat,
  catImageUri,
  catScaleFor,
  cursorCatCss,
  hopDurationMs,
  hopSteps,
  HopStep,
  stepAt
} from './cursorCatLayout';
import { charWidthPx, computeLineHeight, lineColumns } from './overlayLayout';

export interface CursorCatConfig {
  /** The `meowter.cursorCat` setting. */
  enabled: boolean;
  /** The `meowter.companionCoat` setting. */
  coat: string;
  /** A break is running: the big cats are out and this one steps aside. */
  breakActive: boolean;
}

export interface CursorCatState {
  enabled: boolean;
  /** Whether the cat is drawn right now (enabled, no break, and an editor to sit in). */
  visible: boolean;
  coat: string;
  /** The editor and the line it sits at the end of. */
  uri: string | undefined;
  line: number | undefined;
  /** Pixels per sprite pixel. */
  scale: number | undefined;
  /** Whether it is hopping between lines right now (else it rests, a still picture). */
  hopping: boolean;
  /** The SVG of the picture shown now (the hop while hopping, else the still pose). */
  svg: string | undefined;
  typesCreated: number;
  typesDisposed: number;
}

/** A caret move is acted on after it has been still this long, but never later than MAX_WAIT_MS after the first one. */
export const DEBOUNCE_MS = 100;
export const MAX_WAIT_MS = 400;
/**
 * The old decoration is removed this long after the new one is set. The editor draws a new decoration a frame or two
 * after it is set; removing the old one at once would leave a blank frame (measured). For that moment both exist, at
 * the same spot with the same pose, which is why the cat's box has no width in the line (see cursorCatCss): a second
 * cat never lands beside the first.
 */
export const SWAP_OVERLAP_MS = 80;
/** The hop's picture is replaced by the still one this long after the hop's last tick. */
const SETTLE_SLACK_MS = 40;

interface Placed {
  editor: vscode.TextEditor;
  line: number;
  /** Length of the line when the cat was last placed. */
  len: number;
  /** x of the end of the line's text in px (monospace estimate; only used to aim the hop). */
  endPx: number;
}

interface Hop {
  steps: HopStep[];
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * A small cat that sits at the end of the line your text cursor is on, in the active text editor only. When the cursor
 * moves to another line the cat hops there and sits still again; while it sits there nothing animates, so it costs
 * no CPU. It is hidden during a break.
 *
 * The cat is an `after` decoration on the end of the line's text (see cursorCatLayout.ts for the CSS), so the editor
 * positions it, word wrap and horizontal scrolling included. A new decoration type is made per cat move (cheap) and
 * the old one is removed shortly after the new one is set, which avoids a flicker.
 */
export class CursorCat implements vscode.Disposable {
  private config: CursorCatConfig = { enabled: false, coat: 'orange', breakActive: false };
  private visible = false;
  private type: vscode.TextEditorDecorationType | undefined;
  private svg: string | undefined;
  private scale: number | undefined;
  private placed: Placed | undefined;
  /** Which way the cat faces (it turns toward where it hops). */
  private flip = false;
  private hop: Hop | undefined;
  /** What the still picture was built for; when it differs from what is wanted, the picture is rebuilt. */
  private builtKey = '';
  private forceRest = false;
  private readonly retiring = new Map<vscode.TextEditorDecorationType, ReturnType<typeof setTimeout>>();
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private maxWait: ReturnType<typeof setTimeout> | undefined;
  private created = 0;
  private disposedTypes = 0;
  private readonly listeners: vscode.Disposable[];

  constructor() {
    const ifActive = (editor: vscode.TextEditor): void => {
      if (editor === vscode.window.activeTextEditor) {
        this.schedule();
      }
    };
    this.listeners = [
      vscode.window.onDidChangeTextEditorSelection((e) => ifActive(e.textEditor)),
      // A new active editor gets the cat at once: waiting out the debounce would leave it without one for a moment.
      // (The window's list of visible editors can lag behind this event, so look again after the debounce too.)
      vscode.window.onDidChangeActiveTextEditor(() => {
        if (this.visible) {
          this.cancelSchedule();
          this.apply();
          this.schedule();
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.schedule()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length > 0 && e.document === vscode.window.activeTextEditor?.document) {
          this.schedule();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('editor')) {
          this.schedule();
        }
      })
    ];
  }

  /** Applies the settings and the break state. Cheap when nothing changed (it is called on every tick). */
  configure(next: CursorCatConfig): void {
    const coat = normalizeCompanionCoat(next.coat);
    const changed = next.enabled !== this.config.enabled || coat !== this.config.coat || next.breakActive !== this.config.breakActive;
    this.config = { enabled: next.enabled, coat, breakActive: next.breakActive };
    if (!changed) {
      return;
    }
    this.visible = companionVisible(this.config.enabled, this.config.breakActive);
    this.cancelSchedule();
    this.apply();
  }

  getState(): CursorCatState {
    return {
      enabled: this.config.enabled,
      visible: this.type !== undefined,
      coat: this.config.coat,
      uri: this.placed?.editor.document.uri.toString(),
      line: this.placed?.line,
      scale: this.scale,
      hopping: this.hop !== undefined,
      svg: this.svg,
      typesCreated: this.created,
      typesDisposed: this.disposedTypes
    };
  }

  dispose(): void {
    this.cancelSchedule();
    this.clear();
    for (const l of this.listeners.splice(0)) {
      l.dispose();
    }
  }

  // -------------------------------------------------------------------------------------------

  private schedule(): void {
    if (!this.visible) {
      return;
    }
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.cancelSchedule();
      this.apply();
    }, DEBOUNCE_MS);
    this.maxWait ??= setTimeout(() => {
      this.cancelSchedule();
      this.apply();
    }, MAX_WAIT_MS);
  }

  private cancelSchedule(): void {
    clearTimeout(this.debounce);
    clearTimeout(this.maxWait);
    this.debounce = undefined;
    this.maxWait = undefined;
  }

  /** The editor the cat sits in: the active text editor, if it is an editor tab (not an output or terminal one). */
  private static target(): vscode.TextEditor | undefined {
    const active = vscode.window.activeTextEditor;
    return active && CatOverlay.surfaces().some((s) => s.editor === active) ? active : undefined;
  }

  /** Takes the cat away at once (no overlap needed: nothing replaces it). */
  private clear(): void {
    if (this.hop) {
      clearTimeout(this.hop.timer);
      this.hop = undefined;
    }
    for (const [type, timer] of this.retiring) {
      clearTimeout(timer);
      this.disposeType(type);
    }
    this.retiring.clear();
    if (this.type) {
      this.disposeType(this.type);
      this.type = undefined;
    }
    this.svg = undefined;
    this.scale = undefined;
    this.placed = undefined;
    this.builtKey = '';
    this.forceRest = false;
  }

  private disposeType(type: vscode.TextEditorDecorationType): void {
    try {
      type.dispose();
    } finally {
      this.disposedTypes++;
    }
  }

  /** Puts `next` in place of the current decoration; the old one goes a moment later (see SWAP_OVERLAP_MS). */
  private swapIn(next: vscode.TextEditorDecorationType, overlapMs: number): void {
    const old = this.type;
    this.type = next;
    if (old && overlapMs <= 0) {
      this.disposeType(old);
    } else if (old) {
      const timer = setTimeout(() => {
        this.retiring.delete(old);
        this.disposeType(old);
      }, overlapMs);
      this.retiring.set(old, timer);
    }
  }

  /** Brings the cat in line with the active editor, its caret, the settings and the break state. */
  private apply(): void {
    try {
      this.place();
    } catch (err) {
      console.error('Meowter: failed to place the cursor cat', err);
    }
  }

  private place(): void {
    const editor = this.visible ? CursorCat.target() : undefined;
    if (!editor) {
      this.clear();
      return;
    }
    const doc = editor.document;
    const line = Math.min(editor.selection.active.line, doc.lineCount - 1);
    const text = doc.lineAt(line).text;
    const len = text.length;
    const range = new vscode.Range(line, len, line, len);

    const cfg = vscode.workspace.getConfiguration('editor', { uri: doc.uri, languageId: doc.languageId });
    const fontSize = cfg.get<number>('fontSize', 14);
    const lineHeight = computeLineHeight(fontSize, cfg.get<number>('lineHeight', 0), process.platform === 'darwin');
    const charWidth = charWidthPx(fontSize, cfg.get<number>('letterSpacing', 0));
    const tabSize = typeof editor.options.tabSize === 'number' ? editor.options.tabSize : 4;
    const endPx = lineColumns(text, tabSize) * charWidth;
    const scale = catScaleFor(lineHeight);
    const key = `${this.config.coat}|${scale}|${charWidth}`;
    const placed = this.placed;

    if (!placed || placed.editor !== editor) {
      this.cancelHop();
      // A different editor: the cat is gone from the old one at once.
      this.showRest(editor, range, scale, charWidth, key, 0);
    } else if (placed.line !== line) {
      this.hopTo(editor, range, { lineHeight, charWidth, scale, endPx, key });
    } else if (this.forceRest || key !== this.builtKey) {
      this.cancelHop();
      this.showRest(editor, range, scale, charWidth, key, SWAP_OVERLAP_MS);
    } else if (placed.len !== len && this.type && !this.hop) {
      // Typing on the cat's line: the editor already keeps the decoration at the end of the line; this only makes
      // sure of it (the picture is a still one, so setting it again shows nothing new).
      editor.setDecorations(this.type, [range]);
    }
    this.placed = { editor, line, len, endPx };
  }

  private cancelHop(): void {
    if (this.hop) {
      clearTimeout(this.hop.timer);
      this.hop = undefined;
    }
  }

  private showRest(editor: vscode.TextEditor, range: vscode.Range, scale: number, charWidth: number, key: string, overlapMs: number): void {
    const built = buildRestSvg(this.config.coat, scale, this.flip);
    this.show(editor, range, built, scale, charWidth, overlapMs);
    this.builtKey = key;
    this.forceRest = false;
  }

  private show(editor: vscode.TextEditor, range: vscode.Range, built: BuiltCat, scale: number, charWidth: number, overlapMs: number): void {
    const css = cursorCatCss({ image: built.image, imageUri: catImageUri(built), scale, charWidth, flip: this.flip });
    const next = vscode.window.createTextEditorDecorationType({ after: { contentText: '', backgroundColor: css } });
    this.created++;
    editor.setDecorations(next, [range]);
    this.swapIn(next, overlapMs);
    this.svg = built.svg;
    this.scale = scale;
  }

  private hopTo(
    editor: vscode.TextEditor,
    range: vscode.Range,
    m: { lineHeight: number; charWidth: number; scale: number; endPx: number; key: string }
  ): void {
    const placed = this.placed as Placed;
    // Where the cat is now, relative to the spot it was heading for (a hop cut short carries on from where it is).
    const now = this.hop ? stepAt(this.hop.steps, Date.now() - this.hop.startedAt) : undefined;
    this.cancelHop();
    const steps = hopSteps({
      dx: placed.endPx - m.endPx + (now?.x ?? 0),
      dy: (placed.line - range.start.line) * m.lineHeight + (now?.y ?? 0),
      scale: m.scale,
      lineHeight: m.lineHeight,
      charWidth: m.charWidth,
      flip: now?.flip ?? this.flip,
      startCell: now?.cell
    });
    this.flip = steps[steps.length - 1].flip;
    const built = buildHopSvg(steps, this.config.coat, m.scale);
    this.show(editor, range, built, m.scale, m.charWidth, SWAP_OVERLAP_MS);
    this.builtKey = m.key;
    // The hop is a picture that plays once; when it is over, the still picture takes its place (the same pose in
    // the same spot), so that editing the line never replays the hop.
    this.hop = {
      steps,
      startedAt: Date.now(),
      timer: setTimeout(() => {
        this.hop = undefined;
        this.forceRest = true;
        this.apply();
      }, hopDurationMs(steps) + SETTLE_SLACK_MS)
    };
  }
}
