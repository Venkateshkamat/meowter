/**
 * What the gutter cat does and when: it rests (a still picture, no cost) and now and then plays a short burst, then
 * rests again. This file is the pure part (no vscode, no DOM, timers and randomness injected), so it is unit-tested:
 * the choice of bursts, the scheduler that alternates rest and bursts, and the choice of lines. src/gutterCat.ts puts
 * it in the editor and gutterCatLayout.ts draws it.
 */

/** What the cat is doing while it rests: sitting, or curled up asleep. */
export type Pose = 'sit' | 'sleep';

/** The short things it does now and then (see gutterCatLayout.ts for the pictures). */
export type BurstKind = 'blink' | 'tail' | 'stretch' | 'groom' | 'hop' | 'sleep' | 'wake' | 'doze';

export const BURST_KINDS: readonly BurstKind[] = ['blink', 'tail', 'stretch', 'groom', 'hop', 'sleep', 'wake', 'doze'];

/** The pose after a burst; a kind that is not listed leaves the pose as it was. */
export const POSE_AFTER: Readonly<Partial<Record<BurstKind, Pose>>> = {
  hop: 'sit',
  sleep: 'sleep',
  wake: 'sit'
};

/** How likely each burst is, by pose. A sleeping cat mostly dozes; it has to wake up before it can do anything else. */
const WEIGHTS: Readonly<Record<Pose, ReadonlyArray<readonly [BurstKind, number]>>> = {
  sit: [
    ['blink', 3],
    ['tail', 3],
    ['groom', 2],
    ['stretch', 1],
    ['hop', 3],
    ['sleep', 1]
  ],
  sleep: [
    ['doze', 3],
    ['wake', 1]
  ]
};

export function burstWeights(pose: Pose): ReadonlyArray<readonly [BurstKind, number]> {
  return WEIGHTS[pose];
}

/** The rest between two bursts is a random time between these (so about 20 s on average). */
export const REST_MIN_MS = 14000;
export const REST_MAX_MS = 26000;

export type Random = () => number;

export function restDelayMs(rand: Random): number {
  return Math.round(REST_MIN_MS + rand() * (REST_MAX_MS - REST_MIN_MS));
}

/**
 * The next burst for a pose: by weight, never the same one twice in a row (it keeps the cat varied), and never one in
 * `excluded` (a kind that cannot play right now). Undefined when nothing is left to pick.
 */
export function pickBurst(pose: Pose, rand: Random, last?: BurstKind, excluded: ReadonlySet<BurstKind> = new Set()): BurstKind | undefined {
  let options = WEIGHTS[pose].filter(([kind]) => !excluded.has(kind));
  const others = options.filter(([kind]) => kind !== last);
  if (others.length > 0) {
    options = others;
  }
  const total = options.reduce((sum, [, w]) => sum + w, 0);
  if (total <= 0) {
    return undefined;
  }
  let roll = Math.min(Math.max(rand(), 0), 0.999999) * total;
  for (const [kind, w] of options) {
    roll -= w;
    if (roll < 0) {
      return kind;
    }
  }
  return options[options.length - 1][0];
}

// ---------------------------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------------------------

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

export interface BurstHooks {
  /** Starts the burst now; returns how long it plays (ms), or undefined if it cannot play (another one is picked). */
  begin(kind: BurstKind): number | undefined;
  /** The burst is over and the cat rests in `pose` from now on. */
  end(kind: BurstKind, pose: Pose): void;
}

export type Phase = 'stopped' | 'rest' | 'burst';

/**
 * Alternates rest and bursts: a rest of REST_MIN_MS to REST_MAX_MS (one timer, nothing else running), then a burst for
 * as long as `begin` says, then rest again. At most one timer exists at any time, and none once it is stopped.
 */
export class BurstScheduler {
  private timer: unknown;
  private current: BurstKind | undefined;
  private last: BurstKind | undefined;
  private phaseNow: Phase = 'stopped';
  private poseNow: Pose;
  private played = 0;

  constructor(
    private readonly timers: Timers,
    private readonly rand: Random,
    private readonly hooks: BurstHooks,
    pose: Pose = 'sit'
  ) {
    this.poseNow = pose;
  }

  get phase(): Phase {
    return this.phaseNow;
  }

  get pose(): Pose {
    return this.poseNow;
  }

  /** The burst being played (undefined when resting or stopped). */
  get burst(): BurstKind | undefined {
    return this.current;
  }

  /** How many bursts have been played. */
  get burstsPlayed(): number {
    return this.played;
  }

  /** Whether a timer is pending. */
  get hasTimer(): boolean {
    return this.timer !== undefined;
  }

  /** Starts resting (the first burst comes after a rest). Restarts the rest if already running. */
  start(pose?: Pose): void {
    this.cancel();
    if (pose) {
      this.poseNow = pose;
    }
    this.phaseNow = 'rest';
    this.arm();
  }

  stop(): void {
    this.cancel();
    this.phaseNow = 'stopped';
  }

  /** Ends a running burst at once (the pose stays as it was) and rests for a full delay again. */
  interrupt(): void {
    if (this.phaseNow !== 'stopped') {
      this.start();
    }
  }

  /** Changes the pose the cat rests in (when something moved it: a new spot always starts sitting). */
  setPose(pose: Pose): void {
    this.poseNow = pose;
  }

  /** Plays `kind` now instead of waiting for the rest to end. False if the scheduler is stopped or the burst cannot play. */
  playNow(kind: BurstKind): boolean {
    if (this.phaseNow === 'stopped') {
      return false;
    }
    this.cancel();
    const duration = this.hooks.begin(kind);
    if (duration === undefined) {
      this.phaseNow = 'rest';
      this.arm();
      return false;
    }
    this.run(kind, duration);
    return true;
  }

  private cancel(): void {
    if (this.timer !== undefined) {
      this.timers.clear(this.timer);
      this.timer = undefined;
    }
    this.current = undefined;
  }

  private arm(): void {
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      this.fire();
    }, restDelayMs(this.rand));
  }

  private fire(): void {
    const excluded = new Set<BurstKind>();
    for (;;) {
      const kind = pickBurst(this.poseNow, this.rand, this.last, excluded);
      if (kind === undefined) {
        this.arm();
        return;
      }
      const duration = this.hooks.begin(kind);
      if (duration !== undefined) {
        this.run(kind, duration);
        return;
      }
      excluded.add(kind);
    }
  }

  private run(kind: BurstKind, duration: number): void {
    this.phaseNow = 'burst';
    this.current = kind;
    this.last = kind;
    this.played++;
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      this.current = undefined;
      this.poseNow = POSE_AFTER[kind] ?? this.poseNow;
      this.phaseNow = 'rest';
      try {
        this.hooks.end(kind, this.poseNow);
      } finally {
        this.arm();
      }
    }, duration);
  }
}

// ---------------------------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------------------------

/** A range of lines (both ends included), like the editor's visible ranges. */
export interface LineRange {
  start: number;
  end: number;
}

/**
 * The lines the cat may be on: every line of the visible ranges (a fold leaves a gap between two ranges), without the
 * first and last, which can be cut off at the edge of the editor (when more than a few lines are visible).
 */
export function visibleLines(ranges: readonly LineRange[], lineCount: number): number[] {
  const lines: number[] = [];
  for (const r of ranges) {
    for (let l = Math.max(0, r.start); l <= Math.min(r.end, lineCount - 1); l++) {
      if (lines[lines.length - 1] !== l) {
        lines.push(l);
      }
    }
  }
  return lines.length > 4 ? lines.slice(1, -1) : lines;
}

export interface ChooseLineOptions {
  /** The line the cat is on now (it hops somewhere else); leave out for a first placement. */
  current?: number;
  /** Lines it may go to. */
  candidates: readonly number[];
  /** Lines it prefers not to be on (breakpoints, the cursor line). Used only while any other line is left. */
  avoid?: ReadonlySet<number>;
  rand: Random;
  /** A hop goes no further than this many lines, when there is such a line. */
  maxDistance?: number;
}

/** A hop to the next line looks like a wobble: it goes at least this far, when there is such a line. */
export const MIN_HOP_LINES = 2;
export const MAX_HOP_LINES = 6;

/**
 * Where the cat goes: a random line among the candidates, not its current one, preferably not an avoided one, and for a
 * hop preferably 2 to 6 lines away. A first placement lands in the middle of what is visible. Undefined when no line
 * but the current one is available.
 */
export function chooseLine(o: ChooseLineOptions): number | undefined {
  const avoid = o.avoid ?? new Set<number>();
  let pool = o.candidates.filter((l) => l !== o.current);
  if (pool.length === 0) {
    return undefined;
  }
  const free = pool.filter((l) => !avoid.has(l));
  if (free.length > 0) {
    pool = free;
  }
  if (o.current === undefined) {
    const from = Math.floor(pool.length * 0.2);
    const to = Math.max(from + 1, Math.ceil(pool.length * 0.8));
    pool = pool.slice(from, to);
  } else {
    const current = o.current;
    const near = pool.filter((l) => Math.abs(l - current) >= MIN_HOP_LINES && Math.abs(l - current) <= (o.maxDistance ?? MAX_HOP_LINES));
    if (near.length > 0) {
      pool = near;
    } else {
      const within = pool.filter((l) => Math.abs(l - current) <= (o.maxDistance ?? MAX_HOP_LINES));
      if (within.length > 0) {
        pool = within;
      }
    }
  }
  return pool[Math.min(pool.length - 1, Math.floor(Math.min(Math.max(o.rand(), 0), 0.999999) * pool.length))];
}

/** One edit of a document as the editor reports it (ranges refer to the text before the edit). */
export interface LineChange {
  startLine: number;
  startCharacter: number;
  endLine: number;
  text: string;
}

const newlines = (text: string): number => (text.match(/\n/g) ?? []).length;

/**
 * Where the cat's line is after some edits: an edit wholly above it moves it by the lines it added or removed, new
 * lines typed in front of its line's text push it down, and an edit that swallows its line leaves it where the edit
 * starts. (The editor moves the decoration itself; this only keeps the extension's idea of the line the same.)
 */
export function shiftLine(line: number, changes: readonly LineChange[]): number {
  let result = line;
  for (const c of changes) {
    const added = newlines(c.text);
    if (c.endLine < line) {
      result += added - (c.endLine - c.startLine);
    } else if (c.startLine < line && line <= c.endLine) {
      result = Math.min(result, c.startLine);
    } else if (c.startLine === line && c.endLine === line && c.startCharacter === 0 && added > 0) {
      result += added;
    }
  }
  return Math.max(0, result);
}
