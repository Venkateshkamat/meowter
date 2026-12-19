/**
 * The visitor's scene: ONE animal in a standalone, self-animating SVG sized in percentages (see catScene.ts, whose
 * sprite playback it shares), so it can be the background image of an overlay of any width.
 *
 * Planned here (pure, seeded, no vscode/DOM): the visitor cycles through its actions in a random order, now and then
 * hopping or sprinting to another spot, and the cycle ends back where it began so it loops without a jump.
 */
import { SCENE_TICK_HZ, svgToDataUri } from './catArt';
import { Cell, Keyframe, spriteMarkup } from './catScene';
import {
  pickAction,
  VISITOR_ANIMATIONS,
  VisitorAction,
  visitorCellMarkup,
  visitorCycleSeconds,
  visitorStyle,
  VISITOR_LOOPS
} from './visitorArt';

export interface VisitorSegment {
  t0: number;
  t1: number;
  action: VisitorAction;
  /** Facing left. */
  flip: boolean;
}

export interface VisitorPlan {
  /** Seconds of one cycle. */
  duration: number;
  keys: Keyframe[];
  segs: VisitorSegment[];
  /** Seconds the whole cycle is shifted by, so the animal does not always start in the same pose. */
  phase: number;
}

/** How fast a sprint is, as fractions of the free width per second. */
export const ZOOM_SPEED = 0.35;
/** How far one hop takes the visitor (fractions of the free width). */
export const HOP_STEP: readonly [number, number] = [0.04, 0.1];
/** Share of a hop's seconds spent crouching before the push-off, and landing after it (the travel is in between). */
const HOP_CROUCH = 1 / 4;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Plans one looping cycle of the visitor's day. `rand` gives numbers in [0, 1). */
export function planVisitor(rand: () => number, opts: { target?: number } = {}): VisitorPlan {
  const range = (a: number, b: number): number => a + rand() * (b - a);
  const p0 = range(0.1, 0.9);
  const target = opts.target ?? range(26, 40);
  const keys: Keyframe[] = [{ t: 0, p: p0, y: 0 }];
  const segs: VisitorSegment[] = [];
  let t = 0;
  let p = p0;
  let flip = rand() < 0.5;

  /** The way with more room, now and then the other one when that has room enough for `need`. */
  const direction = (need: number): 1 | -1 => {
    const roomRight = 1 - p;
    const roomLeft = p;
    let dir: 1 | -1 = roomRight >= roomLeft ? 1 : -1;
    if (rand() < 0.3 && (dir === 1 ? roomLeft : roomRight) >= need) dir = dir === 1 ? -1 : 1;
    return dir;
  };

  const seg = (action: VisitorAction, dur: number): void => {
    segs.push({ t0: t, t1: t + dur, action, flip });
  };
  const key = (): void => {
    keys.push({ t, p, y: 0 });
  };

  /** Stays where it is for `loops` passes of the animation. */
  const hold = (action: VisitorAction, loops: number): void => {
    const dur = loops * visitorCycleSeconds(action, true);
    seg(action, dur);
    t += dur;
    key();
  };

  /** One hop: crouch, travel while in the air, land. The facing follows the way it goes. */
  const hop = (dir: 1 | -1, wanted = range(HOP_STEP[0], HOP_STEP[1])): void => {
    const step = Math.min(wanted, dir === 1 ? 1 - p : p);
    flip = dir === -1;
    const dur = visitorCycleSeconds('hop', true);
    seg('hop', dur);
    const crouch = dur * HOP_CROUCH;
    keys.push({ t: t + crouch, p, y: 0 });
    p = clamp(p + dir * step, 0, 1);
    keys.push({ t: t + dur - crouch, p, y: 0 });
    t += dur;
    key();
  };

  /** A flat-out sprint of `dist` (fractions of the width) in the given direction, whole passes of the animation. */
  const zoom = (dir: 1 | -1, dist: number): void => {
    const pass = visitorCycleSeconds('zoom', true);
    const dur = Math.max(pass * 2, Math.ceil(dist / ZOOM_SPEED / pass) * pass);
    flip = dir === -1;
    seg('zoom', dur);
    t += dur;
    p = clamp(p + dir * dist, 0, 1);
    key();
  };

  const loops = (action: VisitorAction): number => {
    const [lo, hi] = VISITOR_LOOPS[action];
    return lo + Math.floor(rand() * (hi - lo + 1));
  };

  hold('sit', 1);
  let last: VisitorAction = 'sit';
  while (t < target) {
    const action = pickAction(rand, last);
    last = action;
    if (action === 'hop') {
      let dir = direction(HOP_STEP[1]);
      for (let i = 0, n = loops('hop'); i < n; i++) {
        // Turn around instead of hopping into a wall.
        if ((dir === 1 ? 1 - p : p) < HOP_STEP[0]) dir = dir === 1 ? -1 : 1;
        hop(dir);
      }
    } else if (action === 'zoom') {
      const dir = direction(0.3);
      const room = dir === 1 ? 1 - p : p;
      zoom(dir, Math.min(range(0.3, 0.6), room));
    } else {
      // Now and then it looks the other way first.
      if (rand() < 0.25) flip = !flip;
      hold(action, loops(action));
    }
  }
  // Close the loop: back to where the cycle started, by a few hops when it is near, else by a sprint.
  const back = Math.abs(p0 - p);
  if (back > 1e-9) {
    const dir = p0 > p ? 1 : -1;
    if (back <= HOP_STEP[1] * 2) {
      const n = Math.ceil(back / HOP_STEP[1]);
      for (let i = 0; i < n; i++) hop(dir, back / n);
    } else {
      zoom(dir, back);
    }
    p = p0;
    keys[keys.length - 1].p = p0;
  }
  // The cycle starts in the pose it ends in: same facing at the start position.
  segs[0].flip = flip;
  return { duration: t, keys, segs, phase: range(0, t) };
}

/** Cycle length in clock ticks (the plan is played as a whole number of ticks). */
export function visitorCycleTicksOf(plan: VisitorPlan): number {
  return Math.max(2, Math.ceil(plan.duration * SCENE_TICK_HZ));
}

/** The strip cell shown at every tick of the cycle (the animation's frames advance with the clock). */
export function visitorTimeline(plan: VisitorPlan): Cell[] {
  const ticks = visitorCycleTicksOf(plan);
  const out: Cell[] = [];
  let si = 0;
  for (let i = 0; i < ticks; i++) {
    const t = i / SCENE_TICK_HZ;
    while (si < plan.segs.length - 1 && t >= plan.segs[si].t1 - 1e-9) si++;
    const seg = plan.segs[si];
    const local = Math.max(0, i - Math.round(seg.t0 * SCENE_TICK_HZ));
    const anim = VISITOR_ANIMATIONS[seg.action];
    const idx = Math.floor((local * anim.sceneFps) / SCENE_TICK_HZ) % anim.frames.length;
    out.push({ name: anim.frames[idx], flip: seg.flip });
  }
  return out;
}

/** Cell names a plan needs (for the shared definitions). */
export function visitorCells(plan: VisitorPlan): string[] {
  return [...new Set(visitorTimeline(plan).map((c) => c.name))].sort();
}

/** One standalone SVG (`width="100%" height="100%"`) with the visitor, animated by CSS only. */
export function buildVisitorSvg(plan: VisitorPlan, scale: number): string {
  const defs = visitorCells(plan)
    .map((c) => `<g id="cell-${c}">${visitorCellMarkup(c)}</g>`)
    .join('');
  const { markup, css } = spriteMarkup(
    { keys: plan.keys, ticks: visitorCycleTicksOf(plan), phase: plan.phase, timeline: visitorTimeline(plan) },
    scale,
    0
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" shape-rendering="crispEdges">` +
    visitorStyle().replace('</style>', `${css}</style>`) +
    `<defs>${defs}</defs>` +
    markup +
    `</svg>`
  );
}

export function visitorSceneDataUri(plan: VisitorPlan, scale: number): string {
  return svgToDataUri(buildVisitorSvg(plan, scale));
}
