/**
 * The pictures of the gutter cat: a still one for resting, and a short animated one per burst. Pure (no vscode, no
 * DOM), so it is unit-tested; src/gutterCat.ts puts them in the editor.
 *
 * The cat is a `gutterIconPath` decoration: the editor draws the picture in the margin beside the line number, scaled
 * to fit the margin (`gutterIconSize: 'contain'`, a square about one line tall). So each picture is a window of
 * WINDOW_SIZE sprite pixels around the sitting cat, whatever the size of the editor's text: at the default 21 px
 * line height one sprite pixel is one screen pixel. It reuses the existing frames only. A picture that animates plays
 * once (each CSS animation runs one time and then stays on its last frame), so nothing ever loops.
 */
import { cellMarkup, FRAME_SIZE, SCENE_TICK_HZ, sceneStyle, svgToDataUri } from './catArt';
import { companionCoatVars } from './companion';
import { spriteBounds, TICK_MS } from './cursorCatLayout';
import { BurstKind, Pose } from './gutterCatPlan';

/** The part of a sprite cell that is shown: a square, sized so the sitting cat just fits (and a lying one is clipped). */
export const WINDOW_LEFT = 3;
export const WINDOW_TOP = 10;
export const WINDOW_SIZE = 21;

/** The cell the cat rests in, by pose. */
export const REST_CELLS: Readonly<Record<Pose, string>> = { sit: 'sitA', sleep: 'sleep0' };

/** One tick of a burst (ticks run at SCENE_TICK_HZ, like the scenes of a break): the cell shown, and how far up it is. */
export interface GutterStep {
  cell: string;
  /** Sprite pixels from where the cat stands; negative is up. Used by the hop, to leave and enter the picture. */
  y: number;
}

/**
 * How far a cell is moved sideways so its painted pixels fit the window, keeping the right edge (the head) in
 * view: a lying cat is wider than the window, so its tail end is what gets clipped.
 */
export function cellShift(cell: string): number {
  const b = spriteBounds(cell);
  const right = WINDOW_LEFT + WINDOW_SIZE;
  if (b.right > right) {
    return right - b.right;
  }
  return b.left < WINDOW_LEFT ? WINDOW_LEFT - b.left : 0;
}

const rep = (cell: string, n: number, y = 0): GutterStep[] => Array.from({ length: n }, () => ({ cell, y }));
const seq = (...parts: GutterStep[][]): GutterStep[] => parts.flat();

/** Rows the jump rises before it is out of the picture (the window is WINDOW_SIZE tall). */
const OUT = -(WINDOW_SIZE + 1);

/** The cat leaves the picture by jumping up (the first half of a hop: it is out of this line). */
export function hopOutSteps(): GutterStep[] {
  return [
    ...rep('sitA', 2),
    { cell: 'jumpUp', y: 0 },
    { cell: 'jumpUp', y: -5 },
    { cell: 'jumpUp', y: -12 },
    { cell: 'jumpUp', y: OUT }
  ];
}

/** The cat comes into the picture from above and lands (the second half of a hop, and how it re-appears elsewhere). */
export function hopInSteps(): GutterStep[] {
  return [
    { cell: 'jumpFall', y: OUT },
    { cell: 'jumpFall', y: -13 },
    { cell: 'jumpFall', y: -5 },
    ...rep('jumpLand', 2),
    ...rep('sitA', 2)
  ];
}

/**
 * The picture of a burst, one step per tick; it starts in the pose the cat was resting in and ends in the pose it
 * rests in afterwards, so the still picture that follows is the same as the last step. A hop has two halves, on two
 * lines (see hopOutSteps and hopInSteps), which the cat plays one after the other.
 */
export function burstSteps(kind: BurstKind): GutterStep[] {
  switch (kind) {
    case 'blink':
      return seq(rep('sitA', 7), rep('sitBlink', 2), rep('sitA', 9), rep('sitBlink', 2), rep('sitA', 4));
    case 'tail':
      return seq(rep('sitA', 4), rep('sitB', 3), rep('sitA', 2), rep('sitB', 3), rep('sitA', 2), rep('sitB', 3), rep('sitA', 15));
    case 'stretch':
      return seq(rep('sitA', 3), rep('standA', 4), rep('standB', 4), rep('standA', 4), rep('standB', 3), rep('sitA', 6));
    case 'groom':
      return seq(
        rep('sitA', 2),
        ...[0, 1, 2, 3].map(() => seq(rep('swipe0', 2), rep('swipe1', 2))),
        rep('swipe2', 3),
        rep('sitA', 3),
        rep('sitBlink', 2),
        rep('sitA', 6)
      );
    case 'sleep':
      return seq(rep('sitA', 3), rep('sitBlink', 2), rep('sitA', 2), rep('sitBlink', 3), rep('lieA', 3), rep('lieBlink', 3), rep('lieB', 2), rep('sleep0', 6));
    case 'wake':
      return seq(rep('sleep0', 5), rep('lieBlink', 3), rep('lieA', 4), rep('sitBlink', 3), rep('sitA', 9));
    case 'doze':
      return seq(rep('sleep0', 4), rep('sleep1', 4), rep('sleep0', 3), rep('sleep1', 4), rep('sleep0', 9));
    case 'hop':
      return [...hopOutSteps(), ...hopInSteps()];
  }
}

/** How long a list of steps plays. */
export function stepsDurationMs(steps: readonly GutterStep[]): number {
  return steps.length * TICK_MS;
}

// ---------------------------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------------------------

export interface BuiltGutterCat {
  svg: string;
  /** How long the picture animates; 0 for a still cat. */
  durationMs: number;
}

const r3 = (v: number): string => String(Math.round(v * 1000) / 1000);

function open(coat: unknown): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WINDOW_SIZE}" height="${WINDOW_SIZE}" ` +
    `viewBox="${WINDOW_LEFT} ${WINDOW_TOP} ${WINDOW_SIZE} ${WINDOW_SIZE}" shape-rendering="crispEdges" style="${companionCoatVars(coat)}">`
  );
}

/** The resting cat: one still picture, nothing animated (it costs nothing while it sits there). */
export function buildStillSvg(pose: Pose, coat: unknown): BuiltGutterCat {
  const cell = REST_CELLS[pose];
  const shift = cellShift(cell);
  const svg = open(coat) + sceneStyle() + `<g${shift ? ` transform="translate(${shift} 0)"` : ''}>${cellMarkup(cell)}</g></svg>`;
  return { svg, durationMs: 0 };
}

/**
 * A burst as one picture that plays once. Two CSS animations (each with one iteration, kept on the last keyframe
 * afterwards, so a finished burst is a still picture): one slides a strip of the cells under the window to pick the
 * cell of each tick, the other moves the strip up and down (only when a step has a height).
 */
export function buildBurstSvg(steps: readonly GutterStep[], coat: unknown): BuiltGutterCat {
  const total = steps.length;
  const seconds = r3(total / SCENE_TICK_HZ);
  const pct = (i: number): string => r3((i / total) * 100);

  const cells = [...new Set(steps.map((s) => s.cell))];
  const colOf = (cell: string): number => cells.indexOf(cell);

  const slide: string[] = [];
  let prev = -1;
  steps.forEach((s, i) => {
    if (colOf(s.cell) !== prev) {
      prev = colOf(s.cell);
      slide.push(`${pct(i)}%{transform:translate(${-prev * FRAME_SIZE}px,0)}`);
    }
  });
  slide.push(`100%{transform:translate(${-colOf(steps[total - 1].cell) * FRAME_SIZE}px,0)}`);

  const moves = steps.some((s) => s.y !== 0);
  const move: string[] = [];
  let prevY: number | undefined;
  steps.forEach((s, i) => {
    if (s.y !== prevY) {
      prevY = s.y;
      move.push(`${pct(i)}%{transform:translate(0,${s.y}px)}`);
    }
  });
  move.push(`100%{transform:translate(0,${steps[total - 1].y}px)}`);

  const defs = cells.map((c) => `<g id="cell-${c}">${cellMarkup(c)}</g>`).join('');
  const strip = cells.map((c, col) => `<use href="#cell-${c}" transform="translate(${col * FRAME_SIZE + cellShift(c)} 0)"/>`).join('');
  const css =
    `@keyframes f{${slide.join('')}}.f{animation:f ${seconds}s step-end 1 forwards}` +
    (moves ? `@keyframes m{${move.join('')}}.m{animation:m ${seconds}s step-end 1 forwards}` : '');
  const svg =
    open(coat) +
    sceneStyle().replace('</style>', `${css}</style>`) +
    `<defs>${defs}</defs>` +
    `<g${moves ? ' class="m"' : ''}><g class="f">${strip}</g></g></svg>`;
  return { svg, durationMs: stepsDurationMs(steps) };
}

/** The picture as a `data:` URI, which the editor accepts as a gutter icon. */
export function gutterImageUri(built: BuiltGutterCat): string {
  return svgToDataUri(built.svg);
}
