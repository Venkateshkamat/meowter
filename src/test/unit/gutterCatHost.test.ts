/**
 * The gutter cat as the editor drives it, with a fake `vscode` and a clock the test moves by hand: it covers the timing
 * of the cat's moves (a hop in flight when the editor scrolls, the cursor arriving on its line) without an editor.
 */
import * as assert from 'assert';
import Module = require('module');
import type { GutterCat as GutterCatType, GutterCatState } from '../../gutterCat';
import { hopInSteps, hopOutSteps, stepsDurationMs } from '../../gutterCatLayout';

type Handler = (e: any) => void;

class FakeType {
  disposed = false;
  constructor(readonly options: unknown) {}
  dispose(): void {
    this.disposed = true;
  }
}

interface Line {
  start: { line: number };
  end: { line: number };
}

class FakeEditor {
  readonly decorations = new Map<FakeType, number[]>();
  visibleRanges: Line[] = [];
  selections: Array<{ active: { line: number } }> = [{ active: { line: 0 } }];
  readonly document: { lineCount: number; uri: { toString(): string } };
  constructor(lineCount: number, name = 'file:///a.ts') {
    this.document = { lineCount, uri: { toString: () => name } };
  }
  setDecorations(type: FakeType, ranges: Array<{ start: { line: number } }>): void {
    this.decorations.set(type, ranges.map((r) => r.start.line));
  }
  show(start: number, end: number): void {
    this.visibleRanges = [{ start: { line: start }, end: { line: end } }];
  }
  cursorAt(...lines: number[]): void {
    this.selections = lines.map((line) => ({ active: { line } }));
  }
  /** The lines that have a cat drawn on them right now (decorations that are alive and not empty). */
  get catLines(): number[] {
    return [...this.decorations.entries()].filter(([t, l]) => !t.disposed && l.length > 0).flatMap(([, l]) => l);
  }
}

/** A `vscode` that is just enough for the gutter cat. */
function makeVscode(editor: () => FakeEditor | undefined) {
  const handlers = new Map<string, Handler[]>();
  const on = (name: string) => (h: Handler) => {
    handlers.set(name, [...(handlers.get(name) ?? []), h]);
    return { dispose: () => handlers.set(name, (handlers.get(name) ?? []).filter((x) => x !== h)) };
  };
  class Range {
    readonly start: { line: number; character: number };
    readonly end: { line: number; character: number };
    constructor(sl: number, sc: number, el: number, ec: number) {
      this.start = { line: sl, character: sc };
      this.end = { line: el, character: ec };
    }
  }
  class SourceBreakpoint {
    constructor(readonly location: { uri: { toString(): string }; range: Range }) {}
  }
  const vscode = {
    Range,
    SourceBreakpoint,
    Uri: { parse: (s: string) => ({ s }) },
    window: {
      get activeTextEditor() {
        return editor();
      },
      createTextEditorDecorationType: (o: unknown) => new FakeType(o),
      onDidChangeActiveTextEditor: on('active'),
      onDidChangeVisibleTextEditors: on('visible'),
      onDidChangeTextEditorVisibleRanges: on('ranges'),
      onDidChangeTextEditorSelection: on('selection')
    },
    workspace: { onDidChangeTextDocument: on('edit') },
    debug: { breakpoints: [] as unknown[], onDidChangeBreakpoints: on('breakpoints') }
  };
  return { vscode, handlers, fire: (name: string, e?: unknown) => (handlers.get(name) ?? []).slice().forEach((h) => h(e)) };
}

/** Replaces the global timers with a clock the test moves by hand. */
function installClock() {
  const real = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  (global as any).setTimeout = (fn: () => void, ms = 0) => {
    const id = nextId++;
    pending.set(id, { at: now + ms, fn });
    return id;
  };
  (global as any).clearTimeout = (id: number | undefined) => {
    if (id !== undefined) {
      pending.delete(id);
    }
  };
  return {
    get timers(): number {
      return pending.size;
    },
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) {
          break;
        }
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    restore(): void {
      global.setTimeout = real.setTimeout;
      global.clearTimeout = real.clearTimeout;
    }
  };
}

describe('gutter cat in the editor (fake editor, hand-moved clock)', () => {
  const OUT_MS = stepsDurationMs(hopOutSteps());
  const IN_MS = stepsDurationMs(hopInSteps());
  let GutterCat: typeof GutterCatType;
  let SETTLE_MS: number;
  let active: FakeEditor | undefined;
  let fake: ReturnType<typeof makeVscode>;
  let clock: ReturnType<typeof installClock>;
  let cat: GutterCatType;
  let realRandom: () => number;
  let originalLoad: (request: string, ...rest: unknown[]) => unknown;

  before(() => {
    const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
    originalLoad = M._load;
    fake = makeVscode(() => active);
    M._load = function (this: unknown, request: string, ...rest: unknown[]) {
      if (request === 'vscode') {
        return fake.vscode;
      }
      if (/(^|\/)companionEditor$/.test(request)) {
        return { activeCompanionEditor: () => active };
      }
      return originalLoad.call(this, request, ...rest);
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('../../gutterCat');
    GutterCat = mod.GutterCat;
    SETTLE_MS = mod.SETTLE_MS;
  });

  after(() => {
    (Module as unknown as { _load: unknown })._load = originalLoad;
  });

  beforeEach(() => {
    clock = installClock();
    realRandom = Math.random;
    let seed = 12345;
    Math.random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    fake.handlers.clear();
    fake.vscode.debug.breakpoints = [];
    cat = new GutterCat();
  });

  afterEach(() => {
    cat.dispose();
    Math.random = realRandom;
    clock.restore();
    active = undefined;
  });

  const state = (): GutterCatState => cat.getState();

  /** An editor of `lines` lines scrolled to `start..end`, with the cat on. */
  function start(lines: number, start: number, end: number, cursor = 0): FakeEditor {
    const editor = new FakeEditor(lines);
    editor.show(start, end);
    editor.cursorAt(cursor);
    active = editor;
    cat.configure({ enabled: true, coat: 'orange' });
    return editor;
  }

  /** The editor scrolled: the cat is looked after once it has been still for the settle time. */
  function scroll(editor: FakeEditor, start: number, end: number): void {
    editor.show(start, end);
    fake.fire('ranges', { textEditor: editor });
  }

  const inView = (editor: FakeEditor, line: number | undefined): boolean =>
    line !== undefined && editor.visibleRanges.some((r) => r.start.line <= line && line <= r.end.line);

  /** One cat, on a visible line, resting as a still picture, with only the end of the rest waiting. */
  function assertSettled(editor: FakeEditor, what: string): void {
    assert.strictEqual(editor.catLines.length, 1, `${what}: one cat drawn (${JSON.stringify(editor.catLines)})`);
    assert.strictEqual(editor.catLines[0], state().line, `${what}: drawn where the state says`);
    assert.ok(inView(editor, state().line), `${what}: on a visible line (${state().line})`);
    assert.strictEqual(state().phase, 'rest', what);
    assert.strictEqual(state().timers, 1, `${what}: only the end of the rest is waiting`);
    assert.ok(!/@keyframes/.test(state().svg ?? ''), `${what}: a still picture`);
  }

  describe('a hop in flight', () => {
    it('is not undone by an earlier landing that finishes during it, nor jumps back to a stale line after the editor scrolled', () => {
      const editor = start(300, 100, 140);
      clock.advance(1000);
      // scroll back to the top: the cat lands there once the scrolling stops (a landing of IN_MS)
      scroll(editor, 0, 40);
      clock.advance(700);
      assert.strictEqual(state().phase, 'rest', 'the landing is still playing; the scheduler rests');
      assert.strictEqual(cat.playBurst('hop'), true);
      const from = state().line;
      clock.advance(300);
      scroll(editor, 60, 100);
      clock.advance(6000);
      assertSettled(editor, 'after the scroll in the middle of the hop');
      assert.ok(state().line !== from);
      assert.ok(state().line! >= 60, `on the new screen, not on the stale line 0 to 40 (${state().line})`);
    });

    it('does not let a landing that is still waiting end a burst that began meanwhile', () => {
      const editor = start(300, 100, 140);
      scroll(editor, 0, 40);
      clock.advance(SETTLE_MS + 1);
      assert.ok(/@keyframes/.test(state().svg ?? ''), 'landing');
      assert.strictEqual(cat.playBurst('groom'), true);
      const burstSvg = state().svg;
      // the landing would have ended here, with the still picture, in the middle of the groom
      clock.advance(IN_MS + 100);
      assert.strictEqual(state().svg, burstSvg, 'the groom keeps playing');
      assert.strictEqual(state().phase, 'burst');
      clock.advance(6000);
      assertSettled(editor, 'after the groom');
    });

    it('lands on a line that is visible when the editor scrolled during the first half (never stranded off-screen)', () => {
      const editor = start(300, 0, 40);
      clock.advance(500);
      assert.strictEqual(cat.playBurst('hop'), true);
      const from = state().line;
      clock.advance(OUT_MS - 100);
      scroll(editor, 150, 190);
      // the second half starts before the scroll has settled: it must come down on the new screen at once
      clock.advance(110);
      assert.ok(inView(editor, state().line) && state().line !== from, `landing on the visible screen (${state().line})`);
      assert.ok(editor.catLines.includes(state().line!), 'and drawn there');
      clock.advance(6000);
      assertSettled(editor, 'after the hop');
      assert.ok(inView(editor, state().line));
    });

    it('lands on another line when the cursor took the one it was going to', () => {
      for (let i = 0; i < 12; i++) {
        const editor = start(300, 0, 40);
        clock.advance(1000);
        assert.strictEqual(cat.playBurst('hop'), true);
        // every line but 5 to 8 is under a cursor now: wherever it was going, it comes down on a free line
        editor.cursorAt(...Array.from({ length: 41 }, (_, l) => l).filter((l) => l < 5 || l > 8));
        clock.advance(OUT_MS + 1);
        assert.ok(state().line! >= 5 && state().line! <= 8, `lands on a free line (${state().line})`);
        cat.configure({ enabled: false, coat: 'orange' });
      }
    });
  });

  describe('the cursor arrives on the cat\'s line', () => {
    it('moves the cat to another visible line once it has settled, like a breakpoint does', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      const line = state().line!;
      editor.cursorAt(line);
      fake.fire('selection', { textEditor: editor, selections: editor.selections });
      clock.advance(SETTLE_MS - 10);
      assert.strictEqual(state().line, line, 'not at once: the cursor may be passing through');
      clock.advance(20);
      assert.notStrictEqual(state().line, line, 'moved off');
      assert.notStrictEqual(state().line, line);
      assert.ok(inView(editor, state().line));
      assert.notStrictEqual(state().line, editor.selections[0].active.line, 'and not onto the cursor');
      clock.advance(5000);
      assertSettled(editor, 'after the move');
    });

    it('moves once however fast you type on that line, and does nothing while the cursor stays on other lines', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      const line = state().line!;
      editor.cursorAt(line);
      const created = state().typesCreated;
      const seen = new Set<number>();
      for (let i = 0; i < 10; i++) {
        fake.fire('selection', { textEditor: editor, selections: editor.selections });
        clock.advance(50);
        seen.add(state().line!);
      }
      assert.deepStrictEqual([...seen], [line], 'it waits until the typing pauses');
      clock.advance(SETTLE_MS);
      const moved = state().line!;
      assert.notStrictEqual(moved, line);
      // more typing on the cursor line, while it lands and after: the cat is elsewhere now and stays there
      for (let i = 0; i < 40; i++) {
        fake.fire('selection', { textEditor: editor, selections: editor.selections });
        clock.advance(50);
        assert.strictEqual(state().line, moved, 'no second move');
      }
      clock.advance(3000);
      assert.strictEqual(state().typesCreated - created, 1, 'one landing, one picture made');
      assert.strictEqual(state().burstsPlayed, 0);
      assertSettled(editor, 'after the typing');
    });

    it('does nothing for a cursor on another line, in another editor, or while the setting is off', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      const line = state().line!;
      const timers = state().timers;
      editor.cursorAt(line === 3 ? 4 : 3);
      fake.fire('selection', { textEditor: editor, selections: editor.selections });
      assert.strictEqual(state().timers, timers, 'no timer for a cursor elsewhere');
      const other = new FakeEditor(100, 'file:///b.ts');
      other.cursorAt(line);
      fake.fire('selection', { textEditor: other, selections: other.selections });
      assert.strictEqual(state().timers, timers, 'nor for another editor');
      cat.configure({ enabled: false, coat: 'orange' });
      editor.cursorAt(line);
      fake.fire('selection', { textEditor: editor, selections: editor.selections });
      assert.strictEqual(state().timers, 0, 'nor when it is off');
      assert.strictEqual(clock.timers, 0, 'nothing at all is running');
    });

    it('reacts to any of several cursors', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      const line = state().line!;
      editor.cursorAt(line === 1 ? 2 : 1, line);
      fake.fire('selection', { textEditor: editor, selections: editor.selections });
      clock.advance(SETTLE_MS + 1);
      assert.notStrictEqual(state().line, line);
    });

    it('stays put when there is no other line to go to (one line, or one visible line)', () => {
      for (const [lines, a, b] of [[1, 0, 0], [100, 7, 7]] as const) {
        const editor = start(lines, a, b);
        clock.advance(1000);
        const line = state().line!;
        const created = state().typesCreated;
        editor.cursorAt(line);
        fake.fire('selection', { textEditor: editor, selections: editor.selections });
        clock.advance(SETTLE_MS * 3);
        assert.strictEqual(state().line, line, `${lines} lines: stays on ${line}`);
        assert.strictEqual(state().typesCreated, created, 'no landing is played on the same line');
        assertSettled(editor, `${lines} lines`);
        cat.configure({ enabled: false, coat: 'orange' });
      }
    });

    it('stays put when every other visible line is taken too (a move would gain nothing)', () => {
      const editor = start(100, 10, 12);
      clock.advance(1000);
      const line = state().line!;
      const created = state().typesCreated;
      editor.cursorAt(10, 11, 12);
      fake.fire('selection', { textEditor: editor, selections: editor.selections });
      clock.advance(SETTLE_MS * 3);
      assert.strictEqual(state().line, line);
      assert.strictEqual(state().typesCreated, created);
    });

    it('is also what a scroll does when the cursor is on the cat\'s line by then', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      const line = state().line!;
      editor.cursorAt(line);
      scroll(editor, 0, 41);
      clock.advance(SETTLE_MS + 1);
      assert.notStrictEqual(state().line, line);
    });
  });

  describe('switched off for a while (a break with a visitor) and on again', () => {
    const quiet = (editor: FakeEditor, what: string): void => {
      assert.strictEqual(state().visible, false, `${what}: not shown`);
      assert.deepStrictEqual(editor.catLines, [], `${what}: nothing drawn`);
      assert.strictEqual(state().typesCreated, state().typesDisposed, `${what}: no decoration type left`);
      assert.strictEqual(state().timers, 0, `${what}: no timer of its own`);
      assert.strictEqual(clock.timers, 0, `${what}: no timer at all`);
    };

    it('stops cleanly at rest and comes back resting, with the scheduler running', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      cat.configure({ enabled: false, coat: 'orange' });
      quiet(editor, 'off');
      clock.advance(60_000);
      quiet(editor, 'a minute later');
      cat.configure({ enabled: true, coat: 'orange' });
      assertSettled(editor, 'on again');
    });

    it('stops cleanly in the middle of a burst and of a hop', () => {
      const editor = start(100, 0, 40);
      clock.advance(500);
      assert.strictEqual(cat.playBurst('groom'), true);
      clock.advance(100);
      cat.configure({ enabled: false, coat: 'orange' });
      quiet(editor, 'after a burst');
      cat.configure({ enabled: true, coat: 'orange' });
      clock.advance(500);
      assert.strictEqual(cat.playBurst('hop'), true);
      clock.advance(OUT_MS - 50);
      cat.configure({ enabled: false, coat: 'orange' });
      quiet(editor, 'after a hop');
      clock.advance(60_000);
      quiet(editor, 'and later');
    });

    it('does not show early when only the coat changes meanwhile, and comes back in the new coat', () => {
      const editor = start(100, 0, 40);
      clock.advance(1000);
      cat.configure({ enabled: false, coat: 'orange' });
      cat.configure({ enabled: false, coat: 'siamese' });
      cat.configure({ enabled: false, coat: 'black' });
      quiet(editor, 'coats changed while off');
      assert.strictEqual(state().coat, 'black');
      cat.configure({ enabled: true, coat: 'black' });
      assertSettled(editor, 'on again');
      assert.strictEqual(state().coat, 'black');
    });

    it('stays away while the editor changes, and sits in the active editor when it returns', () => {
      const first = start(100, 0, 40);
      clock.advance(1000);
      cat.configure({ enabled: false, coat: 'orange' });
      const second = new FakeEditor(80, 'file:///b.ts');
      second.show(0, 30);
      active = second;
      fake.fire('active');
      scroll(second, 10, 40);
      clock.advance(SETTLE_MS * 3);
      quiet(first, 'first');
      quiet(second, 'second');
      cat.configure({ enabled: true, coat: 'orange' });
      assertSettled(second, 'in the editor that is active now');
      assert.deepStrictEqual(first.catLines, []);
    });

    it('can be hidden and shown again many times without leaking a type or a timer', () => {
      const editor = start(100, 0, 40);
      for (let i = 0; i < 20; i++) {
        clock.advance(300);
        cat.configure({ enabled: false, coat: 'orange' });
        quiet(editor, `off ${i}`);
        cat.configure({ enabled: true, coat: 'orange' });
        clock.advance(2000);
        assert.strictEqual(editor.catLines.length, 1, `on ${i}`);
      }
      assert.ok(state().typesCreated - state().typesDisposed <= 2, 'only the pictures in use are alive');
    });
  });
});
