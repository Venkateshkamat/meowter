import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { coatVars, frameGrid, frameNames, isCell } from '../../catArt';
import { COATS } from '../../catArt';
import { companionCoatVars, companionVisible, gutterCatVisible, parseGutterCat } from '../../companion';
import { SCENE_TICK_HZ } from '../../catArt';
import { spriteBounds, TICK_MS } from '../../cursorCatLayout';
import {
  buildBurstSvg,
  buildStillSvg,
  burstSteps,
  cellShift,
  gutterImageUri,
  hopInSteps,
  hopOutSteps,
  REST_CELLS,
  stepsDurationMs,
  WINDOW_LEFT,
  WINDOW_SIZE,
  WINDOW_TOP
} from '../../gutterCatLayout';
import {
  BURST_KINDS,
  burstWeights,
  BurstHooks,
  BurstKind,
  BurstScheduler,
  chooseLine,
  MAX_HOP_LINES,
  MIN_HOP_LINES,
  pickBurst,
  Pose,
  POSE_AFTER,
  REST_MAX_MS,
  REST_MIN_MS,
  restDelayMs,
  shiftLine,
  Timers,
  visibleLines
} from '../../gutterCatPlan';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'));
const props = pkg.contributes.configuration.properties;

/** A clock the test moves by hand. */
class FakeClock implements Timers {
  now = 0;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  set(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.pending.set(id, { at: this.now + ms, fn });
    return id;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  get timers(): number {
    return this.pending.size;
  }
  /** Moves time forward, running every timer that comes due, in order. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.pending.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) {
        break;
      }
      this.pending.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
    }
    this.now = end;
  }
}

/** A random source that returns the given values in turn (then the last one forever). */
const seq = (...values: number[]) => {
  let i = 0;
  return (): number => values[Math.min(i++, values.length - 1)];
};

describe('gutter cat setting', () => {
  it('is off by default and only a real true switches it on', () => {
    assert.strictEqual(props['meowter.gutterCat'].type, 'boolean');
    assert.strictEqual(props['meowter.gutterCat'].default, false);
    assert.strictEqual(parseGutterCat(true), true);
    for (const v of [false, undefined, null, 'true', 1, {}, []]) {
      assert.strictEqual(parseGutterCat(v), false, String(v));
    }
  });

  it('is described, and the coat setting now names both small cats', () => {
    assert.strictEqual(
      props['meowter.gutterCat'].description,
      'Show a small cat that sits in the margin beside the line numbers and now and then plays.'
    );
    assert.strictEqual(
      props['meowter.companionCoat'].description,
      'Coat of the small cats that keep you company (the cursor cat and the gutter cat).'
    );
  });
});

describe('gutter cat visibility', () => {
  it('stays in an ordinary break and goes only for a break with a visitor', () => {
    assert.strictEqual(gutterCatVisible(true, false, false), true, 'no break');
    assert.strictEqual(gutterCatVisible(true, true, false), true, 'an ordinary break: it stays');
    assert.strictEqual(gutterCatVisible(true, true, true), false, 'a break with a visitor: it is gone');
    assert.strictEqual(gutterCatVisible(true, false, true), true, 'a visitor left over from a break that is over does not hide it');
  });

  it('is never shown when the setting is off', () => {
    for (const breakActive of [false, true]) {
      for (const visitor of [false, true]) {
        assert.strictEqual(gutterCatVisible(false, breakActive, visitor), false, `${breakActive}/${visitor}`);
      }
    }
  });

  it('leaves the cursor cat alone (it steps aside in every break)', () => {
    assert.strictEqual(companionVisible(true, true), false);
    assert.strictEqual(companionVisible(true, false), true);
  });
});

describe('gutter cat bursts', () => {
  it('picks by weight, from what the pose allows', () => {
    // sitting: blink 3, tail 3, groom 2, stretch 1, hop 3, sleep 1 (total 13)
    assert.strictEqual(pickBurst('sit', () => 0), 'blink');
    assert.strictEqual(pickBurst('sit', () => 0.3), 'tail');
    assert.strictEqual(pickBurst('sit', () => 0.6), 'groom');
    assert.strictEqual(pickBurst('sit', () => 0.65), 'stretch');
    assert.strictEqual(pickBurst('sit', () => 0.8), 'hop');
    assert.strictEqual(pickBurst('sit', () => 0.999), 'sleep');
    assert.strictEqual(pickBurst('sleep', () => 0), 'doze');
    assert.strictEqual(pickBurst('sleep', () => 0.999), 'wake');
  });

  it('only offers a sleeping cat bursts that suit it, and a sitting one bursts that suit it', () => {
    const sleeping = burstWeights('sleep').map(([k]) => k);
    assert.deepStrictEqual([...sleeping].sort(), ['doze', 'wake']);
    assert.ok(!burstWeights('sit').some(([k]) => k === 'wake' || k === 'doze'));
    for (let r = 0; r < 1; r += 0.01) {
      assert.ok(BURST_KINDS.includes(pickBurst('sit', () => r) as BurstKind));
    }
  });

  it('never repeats the burst it just did, and skips kinds that cannot play', () => {
    for (let r = 0; r < 1; r += 0.01) {
      assert.notStrictEqual(pickBurst('sit', () => r, 'blink'), 'blink');
      assert.notStrictEqual(pickBurst('sit', () => r, 'hop', new Set<BurstKind>(['tail', 'blink'])), 'tail');
    }
    assert.strictEqual(pickBurst('sit', () => 0, undefined, new Set<BurstKind>(['blink', 'tail', 'groom', 'stretch', 'hop', 'sleep'])), undefined);
    // the only kind left may repeat rather than leave the cat with nothing to do
    assert.strictEqual(pickBurst('sit', () => 0, 'sleep', new Set<BurstKind>(['blink', 'tail', 'groom', 'stretch', 'hop'])), 'sleep');
  });

  it('every kind of burst is reachable', () => {
    const seen = new Set<BurstKind>();
    for (const pose of ['sit', 'sleep'] as Pose[]) {
      for (let r = 0; r < 1; r += 0.005) {
        seen.add(pickBurst(pose, () => r) as BurstKind);
      }
    }
    assert.deepStrictEqual([...seen].sort(), [...BURST_KINDS].sort());
  });

  it('rests 14 to 26 seconds between bursts (about 20 on average)', () => {
    assert.strictEqual(REST_MIN_MS, 14000);
    assert.strictEqual(REST_MAX_MS, 26000);
    assert.strictEqual(restDelayMs(() => 0), 14000);
    assert.strictEqual(restDelayMs(() => 0.5), 20000);
    assert.strictEqual(restDelayMs(() => 0.999999), 26000);
  });

  it('changes the pose only for falling asleep, waking and hopping (which ends sitting)', () => {
    assert.deepStrictEqual(POSE_AFTER, { hop: 'sit', sleep: 'sleep', wake: 'sit' });
  });
});

describe('gutter cat scheduler', () => {
  function setup(rand: () => number, begin?: (kind: BurstKind) => number | undefined) {
    const clock = new FakeClock();
    const log: string[] = [];
    const hooks: BurstHooks = {
      begin: (kind) => {
        log.push(`${clock.now}:begin:${kind}`);
        return begin ? begin(kind) : 3000;
      },
      end: (kind, pose) => log.push(`${clock.now}:end:${kind}:${pose}`)
    };
    return { clock, log, scheduler: new BurstScheduler(clock, rand, hooks) };
  }

  it('does nothing until it is started, and nothing again once it is stopped', () => {
    const { clock, log, scheduler } = setup(() => 0);
    assert.strictEqual(scheduler.phase, 'stopped');
    assert.strictEqual(clock.timers, 0);
    clock.advance(120000);
    assert.deepStrictEqual(log, []);
    scheduler.start();
    assert.strictEqual(scheduler.phase, 'rest');
    assert.strictEqual(clock.timers, 1, 'one timer while resting');
    scheduler.stop();
    assert.strictEqual(scheduler.phase, 'stopped');
    assert.strictEqual(clock.timers, 0, 'no timer left');
    clock.advance(120000);
    assert.deepStrictEqual(log, []);
  });

  it('rests, plays a burst, and rests again, on schedule', () => {
    // rand 0: the shortest rest (14 s) and the first burst of the list (blink); the burst takes 3 s here
    const { clock, log, scheduler } = setup(() => 0);
    scheduler.start();
    clock.advance(13999);
    assert.deepStrictEqual(log, [], 'still resting');
    assert.strictEqual(scheduler.phase, 'rest');
    clock.advance(1);
    assert.deepStrictEqual(log, ['14000:begin:blink']);
    assert.strictEqual(scheduler.phase, 'burst');
    assert.strictEqual(scheduler.burst, 'blink');
    assert.strictEqual(clock.timers, 1, 'one timer while a burst plays');
    clock.advance(2999);
    assert.strictEqual(scheduler.phase, 'burst');
    clock.advance(1);
    assert.deepStrictEqual(log, ['14000:begin:blink', '17000:end:blink:sit']);
    assert.strictEqual(scheduler.phase, 'rest');
    assert.strictEqual(scheduler.burst, undefined);
    // the next rest is again 14 s (and the burst is not blink again)
    clock.advance(14000);
    assert.deepStrictEqual(log.slice(2), ['31000:begin:tail']);
    assert.strictEqual(scheduler.burstsPlayed, 2);
  });

  it('keeps to a duty cycle: bursts of 3 to 4 seconds about every 20 seconds, over a long time', () => {
    const { clock, log, scheduler } = setup(
      (() => {
        let i = 0;
        return () => ((i++ * 0.6180339887) % 1); // a spread of values
      })(),
      () => 3500
    );
    scheduler.start();
    clock.advance(60 * 60 * 1000);
    const begins = log.filter((l) => l.includes(':begin:')).length;
    assert.ok(begins >= 130 && begins <= 230, `${begins} bursts in an hour`);
    assert.ok((begins * 3500) / (60 * 60 * 1000) < 0.2, 'animating less than a fifth of the time');
    assert.ok(clock.timers <= 1);
  });

  it('tracks the pose: sleeping, then dozing or waking, and a hop leaves it sitting', () => {
    const kinds: BurstKind[] = [];
    const { clock, scheduler } = setup(() => 0.999, (k) => (kinds.push(k), 1000));
    scheduler.start();
    clock.advance(26000);
    assert.deepStrictEqual(kinds, ['sleep'], 'rand 0.999: the last sitting burst is falling asleep');
    clock.advance(1000);
    assert.strictEqual(scheduler.pose, 'sleep');
    clock.advance(26000);
    assert.deepStrictEqual(kinds, ['sleep', 'wake'], 'rand 0.999: the last sleeping burst is waking');
    clock.advance(1000);
    assert.strictEqual(scheduler.pose, 'sit');
  });

  it('picks another burst when one cannot play (a hop with nowhere to hop to)', () => {
    // 0.9 would be a hop; refuse it and a different one plays
    const tried: BurstKind[] = [];
    const { clock, scheduler } = setup(seq(0, 0.9, 0.9, 0.9, 0.9, 0.9), (k) => {
      tried.push(k);
      return k === 'hop' ? undefined : 2000;
    });
    scheduler.start();
    clock.advance(14000);
    assert.deepStrictEqual(tried, ['hop', 'sleep'], 'refused hop, then the next kind of the list');
    assert.strictEqual(scheduler.phase, 'burst');
    // when nothing can play it rests again
    const none = setup(() => 0, () => undefined);
    none.scheduler.start();
    none.clock.advance(14000);
    assert.strictEqual(none.scheduler.phase, 'rest');
    assert.strictEqual(none.clock.timers, 1);
  });

  it('can be told to play a burst now, and to drop one that is playing', () => {
    const { clock, log, scheduler } = setup(() => 0);
    assert.strictEqual(scheduler.playNow('groom'), false, 'not while stopped');
    scheduler.start();
    clock.advance(5000);
    assert.strictEqual(scheduler.playNow('groom'), true);
    assert.deepStrictEqual(log, ['5000:begin:groom']);
    assert.strictEqual(clock.timers, 1, 'the rest timer was replaced');
    clock.advance(1000);
    scheduler.interrupt();
    assert.strictEqual(scheduler.phase, 'rest');
    assert.strictEqual(clock.timers, 1);
    clock.advance(13999);
    assert.strictEqual(log.length, 1, 'a full rest again');
    clock.advance(1);
    assert.strictEqual(log.length, 2);
  });

  it('keeps going when the end of a burst throws', () => {
    const clock = new FakeClock();
    let ends = 0;
    const scheduler = new BurstScheduler(clock, () => 0, {
      begin: () => 1000,
      end: () => {
        ends++;
        throw new Error('boom');
      }
    });
    scheduler.start();
    assert.throws(() => clock.advance(15000));
    assert.strictEqual(ends, 1);
    assert.strictEqual(clock.timers, 1, 'the next rest is still scheduled');
  });
});

describe('gutter cat lines', () => {
  it('lists the visible lines, minus the first and last (which can be cut off)', () => {
    assert.deepStrictEqual(visibleLines([{ start: 10, end: 20 }], 100), [11, 12, 13, 14, 15, 16, 17, 18, 19]);
    assert.deepStrictEqual(visibleLines([{ start: 0, end: 2 }], 100), [0, 1, 2], 'a tiny view keeps what it has');
    assert.deepStrictEqual(visibleLines([], 100), []);
  });

  it('leaves out folded lines (a gap between ranges) and lines past the end of the file', () => {
    assert.deepStrictEqual(visibleLines([{ start: 0, end: 3 }, { start: 10, end: 14 }], 100), [1, 2, 3, 10, 11, 12, 13]);
    assert.deepStrictEqual(visibleLines([{ start: 8, end: 30 }], 13), [9, 10, 11]);
  });

  it('never chooses the current line, and nothing if there is nowhere else', () => {
    const candidates = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    for (let r = 0; r < 1; r += 0.05) {
      assert.notStrictEqual(chooseLine({ current: 5, candidates, rand: () => r }), 5);
    }
    assert.strictEqual(chooseLine({ current: 5, candidates: [5], rand: () => 0 }), undefined);
    assert.strictEqual(chooseLine({ candidates: [], rand: () => 0 }), undefined);
  });

  it('hops 2 to 6 lines when it can, and further or nearer only when it has to', () => {
    const candidates = Array.from({ length: 40 }, (_, i) => i);
    for (let r = 0; r < 1; r += 0.02) {
      const to = chooseLine({ current: 20, candidates, rand: () => r }) as number;
      const d = Math.abs(to - 20);
      assert.ok(d >= MIN_HOP_LINES && d <= MAX_HOP_LINES, `${d}`);
    }
    assert.strictEqual(chooseLine({ current: 5, candidates: [5, 6], rand: () => 0 }), 6, 'the next line, when that is all there is');
    assert.strictEqual(chooseLine({ current: 5, candidates: [5, 30], rand: () => 0 }), 30, 'far, when that is all there is');
  });

  it('prefers lines without a breakpoint or the cursor, but takes them if nothing else is left', () => {
    const candidates = [10, 11, 12, 13, 14];
    for (let r = 0; r < 1; r += 0.05) {
      assert.ok(![11, 13].includes(chooseLine({ candidates, avoid: new Set([11, 13]), rand: () => r }) as number));
    }
    assert.strictEqual(chooseLine({ current: 10, candidates: [10, 12], avoid: new Set([12]), rand: () => 0 }), 12);
    // an avoided line is never taken while another one is left
    assert.strictEqual(chooseLine({ current: 10, candidates: [10, 12, 14], avoid: new Set([12]), rand: () => 0 }), 14);
  });

  it('places a new cat in the middle of what is visible', () => {
    const candidates = Array.from({ length: 30 }, (_, i) => i + 100);
    for (let r = 0; r < 1; r += 0.02) {
      const l = chooseLine({ candidates, rand: () => r }) as number;
      assert.ok(l >= 106 && l <= 123, `${l}`);
    }
    assert.strictEqual(chooseLine({ candidates: [7], rand: () => 0.5 }), 7);
  });

  it('follows the lines edits add and remove above it', () => {
    const at = (startLine: number, endLine: number, text: string, startCharacter = 0) => ({ startLine, startCharacter, endLine, text });
    assert.strictEqual(shiftLine(10, [at(2, 2, '\n\n', 4)]), 12, 'two lines added above');
    assert.strictEqual(shiftLine(10, [at(2, 5, '')]), 7, 'three lines deleted above');
    assert.strictEqual(shiftLine(10, [at(2, 5, 'x\ny')]), 8, 'replaced by two lines (net minus two)');
    assert.strictEqual(shiftLine(10, [at(12, 14, '')]), 10, 'below: nothing');
    assert.strictEqual(shiftLine(10, [at(10, 10, 'abc', 3)]), 10, 'typing on its line');
    assert.strictEqual(shiftLine(10, [at(10, 10, '\n', 3)]), 10, 'a line break after some text on its line');
    assert.strictEqual(shiftLine(10, [at(10, 10, '\n', 0)]), 11, 'a line break in front of its line: pushed down');
    assert.strictEqual(shiftLine(10, [at(8, 12, '')]), 8, 'its line deleted with others');
    assert.strictEqual(shiftLine(3, [at(0, 100, '')]), 0);
    assert.strictEqual(shiftLine(10, [at(0, 0, '\n'), at(5, 6, '')]), 10, 'one added, one removed');
  });
});

describe('gutter cat pictures', () => {
  const decode = (uri: string): string => decodeURIComponent(uri.slice(uri.indexOf(',') + 1));

  it('shows a window just big enough for the sitting cat, which then fits entirely', () => {
    const b = spriteBounds(REST_CELLS.sit);
    assert.ok(b.left >= WINDOW_LEFT && b.right <= WINDOW_LEFT + WINDOW_SIZE, 'across');
    assert.ok(b.top >= WINDOW_TOP && b.bottom <= WINDOW_TOP + WINDOW_SIZE, 'down');
    assert.strictEqual(cellShift(REST_CELLS.sit), 0);
    assert.strictEqual(WINDOW_SIZE, 21, 'one sprite pixel is one screen pixel on the default 21 px line height');
  });

  it('slides wide cells so the head stays in view (the tail end is what is clipped)', () => {
    for (const cell of frameNames()) {
      const b = spriteBounds(cell);
      const shift = cellShift(cell);
      assert.ok(b.right + shift <= WINDOW_LEFT + WINDOW_SIZE || b.right - b.left > WINDOW_SIZE, `${cell}: head in view`);
      assert.ok(Number.isInteger(shift), 'whole pixels, so the art stays crisp');
    }
    assert.ok(cellShift('lieA') < 0);
  });

  /** Painted pixels of a cell that fall outside the window once the cell is shifted, by side. */
  function clipped(cell: string): { left: Array<[number, number]>; right: Array<[number, number]>; top: number; bottom: number } {
    const shift = cellShift(cell);
    const out = { left: [] as Array<[number, number]>, right: [] as Array<[number, number]>, top: 0, bottom: 0 };
    frameGrid(cell).forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === '.') {
          continue;
        }
        const at = x + shift;
        if (at < WINDOW_LEFT) {
          out.left.push([x, y]);
        } else if (at >= WINDOW_LEFT + WINDOW_SIZE) {
          out.right.push([x, y]);
        }
        if (y < WINDOW_TOP) {
          out.top++;
        } else if (y >= WINDOW_TOP + WINDOW_SIZE) {
          out.bottom++;
        }
      }
    });
    return out;
  }

  it('never clips the right side of any picture a burst uses: the raised paw of the groom and the head stay in view', () => {
    const cells = new Set<string>();
    for (const kind of BURST_KINDS) {
      burstSteps(kind).forEach((s) => cells.add(s.cell));
    }
    for (const cell of cells) {
      assert.deepStrictEqual(clipped(cell).right, [], `${cell}: nothing painted is lost on the right`);
    }
    // the paw of the groom reaches the edge of the window and not beyond it
    for (const cell of ['swipe0', 'swipe1', 'swipe2']) {
      const shift = cellShift(cell);
      const paw = Math.max(...frameGrid(cell).map((row) => Math.max(...[...row].map((ch, x) => (ch === '.' ? -1 : x)))));
      assert.ok(paw + shift <= WINDOW_LEFT + WINDOW_SIZE - 1, `${cell}: the tip of the paw is the last column of the window or before it`);
      assert.ok(paw + shift >= WINDOW_LEFT + WINDOW_SIZE - 2, `${cell}: and the cell is not slid further than it needs to be`);
    }
  });

  it('keeps the whole sitting, standing and grooming cat in the window, but for the tip of the tail (on the left, the cat faces right)', () => {
    for (const cell of frameNames().filter((c) => /^(sit|stand|swipe)/.test(c))) {
      const c = clipped(cell);
      assert.strictEqual(c.top + c.bottom, 0, `${cell}: head and feet in view`);
      assert.deepStrictEqual(c.right, [], `${cell}: head and paw in view`);
      assert.ok(Math.max(0, ...c.left.map(([x]) => cellShift(cell) + x < WINDOW_LEFT ? WINDOW_LEFT - (cellShift(cell) + x) : 0)) <= 2, `${cell}: by two columns at most (the cat faces right: the tail is on the left)`);
    }
    assert.deepStrictEqual(clipped(REST_CELLS.sit).left, [], 'the resting cat is whole, and stays exactly where it was');
    assert.strictEqual(cellShift(REST_CELLS.sit), 0);
  });

  it('draws the still cat with no animation at all', () => {
    for (const pose of ['sit', 'sleep'] as Pose[]) {
      const built = buildStillSvg(pose, 'orange');
      assert.strictEqual(built.durationMs, 0);
      assert.ok(built.svg.startsWith('<svg'));
      assert.ok(!/@keyframes|animation|<animate|<set|transition/.test(built.svg), `${pose}: nothing moves`);
      assert.ok(built.svg.includes(`viewBox="${WINDOW_LEFT} ${WINDOW_TOP} ${WINDOW_SIZE} ${WINDOW_SIZE}"`));
    }
    assert.notStrictEqual(buildStillSvg('sit', 'orange').svg, buildStillSvg('sleep', 'orange').svg);
  });

  it('paints in the companion coat (a bad value gives the default coat)', () => {
    for (const coat of COATS.map((c) => c.id)) {
      assert.ok(buildStillSvg('sit', coat).svg.includes(coatVars(coat)));
      assert.ok(buildBurstSvg(burstSteps('blink'), coat).svg.includes(coatVars(coat)));
    }
    assert.strictEqual(buildStillSvg('sit', 'nope').svg, buildStillSvg('sit', 'orange').svg);
    assert.ok(buildStillSvg('sit', 'nope').svg.includes(companionCoatVars('orange')));
    assert.notStrictEqual(buildStillSvg('sit', 'black').svg, buildStillSvg('sit', 'white').svg);
  });

  it('uses only the art that exists', () => {
    for (const kind of BURST_KINDS) {
      for (const s of burstSteps(kind)) {
        assert.ok(isCell(s.cell), `${kind}: ${s.cell}`);
      }
    }
    for (const s of [...hopOutSteps(), ...hopInSteps()]) {
      assert.ok(isCell(s.cell), s.cell);
    }
  });

  it('plays every burst once, never in a loop', () => {
    for (const kind of BURST_KINDS) {
      const built = buildBurstSvg(burstSteps(kind), 'orange');
      assert.ok(!/infinite|repeatCount|<animate|<set/.test(built.svg), `${kind}: no looping`);
      const animations = built.svg.match(/animation:[^;}]*/g) ?? [];
      assert.ok(animations.length >= 1, kind);
      for (const a of animations) {
        assert.match(a, / 1 forwards$/, `${kind}: one iteration, stays on its last frame: ${a}`);
        assert.match(a, /step-end/, 'cells change on the tick, they do not blend');
      }
      assert.strictEqual(built.durationMs, stepsDurationMs(burstSteps(kind)));
    }
  });

  it('keeps bursts short: 3 to 4 seconds (a hop is two halves of about a second)', () => {
    for (const kind of BURST_KINDS) {
      const ms = stepsDurationMs(burstSteps(kind));
      if (kind === 'hop') {
        assert.ok(ms > 1000 && ms <= 2000, `hop ${ms}`);
        assert.ok(stepsDurationMs(hopOutSteps()) <= 1000 && stepsDurationMs(hopInSteps()) <= 1000);
      } else {
        assert.ok(ms >= 3000 && ms <= 4000, `${kind} ${ms}`);
      }
    }
    assert.strictEqual(TICK_MS, 1000 / SCENE_TICK_HZ);
  });

  it('starts in the pose it rests in and ends in the pose it rests in afterwards, so the still picture takes over unseen', () => {
    const rest = (pose: Pose) => REST_CELLS[pose];
    const startsFrom: Record<BurstKind, Pose> = { blink: 'sit', tail: 'sit', stretch: 'sit', groom: 'sit', hop: 'sit', sleep: 'sit', wake: 'sleep', doze: 'sleep' };
    for (const kind of BURST_KINDS) {
      const steps = burstSteps(kind);
      assert.strictEqual(steps[0].cell, rest(startsFrom[kind]), `${kind} starts at rest`);
      const after = POSE_AFTER[kind] ?? startsFrom[kind];
      const last = steps[steps.length - 1];
      assert.strictEqual(last.cell, rest(after), `${kind} ends at rest`);
      assert.strictEqual(last.y, 0, `${kind} ends in place`);
    }
  });

  it('hops by leaving the picture upward and coming into the next one from above', () => {
    const out = hopOutSteps();
    const last = out[out.length - 1];
    assert.ok(out[0].y === 0 && last.y <= -WINDOW_SIZE, 'the cat is wholly out of the window at the end');
    const inn = hopInSteps();
    assert.ok(inn[0].y <= -WINDOW_SIZE, 'it starts out of the window');
    assert.strictEqual(inn[inn.length - 1].cell, 'sitA');
    assert.strictEqual(inn[inn.length - 1].y, 0);
    assert.ok(inn.some((s) => s.cell === 'jumpLand'));
    const built = buildBurstSvg(out, 'orange').svg;
    assert.match(built, /@keyframes m\{/, 'the move animation exists');
    assert.ok(!/@keyframes m\{/.test(buildBurstSvg(burstSteps('blink'), 'orange').svg), 'a burst on the spot has no move animation');
  });

  it('puts the picture in a data URI the editor takes as a gutter icon', () => {
    const built = buildBurstSvg(burstSteps('groom'), 'calico');
    const uri = gutterImageUri(built);
    assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'));
    assert.strictEqual(decode(uri), built.svg);
    assert.ok(!uri.includes("'"), 'no quote that could end the CSS url() early');
  });

  it('has a still picture per pose and a burst per kind, no more art than that', () => {
    assert.deepStrictEqual(Object.keys(REST_CELLS).sort(), ['sit', 'sleep']);
    assert.strictEqual(BURST_KINDS.length, 8);
  });
});
