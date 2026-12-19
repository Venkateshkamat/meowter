/**
 * The small cat that sits at the end of the line the text cursor is on: sizes, the hop between lines, and the SVG
 * and CSS that draw it. Pure (no vscode, no DOM), so it is unit-tested; src/cursorCat.ts puts it in the editor.
 *
 * The cat is an `after` decoration on the end of the caret line, so the editor itself puts it right after the last
 * character (word wrap and horizontal scrolling included). Its box takes no height and no width in the
 * line, so it never moves the text or changes where a line wraps. It reuses the existing sprite frames at
 * whole-pixel scales: the sitting pose at rest, and the jump frames for the hop between lines.
 */
import { cellMarkup, FRAME_SIZE, frameGrid, SCENE_TICK_HZ, sceneStyle, svgToDataUri } from './catArt';
import { companionCoatVars } from './companion';
import { OVERLAY_Z_INDEX } from './overlayLayout';

/** The still pose the cat rests in. */
export const REST_CELL = 'sitA';
const HOP_UP = 'jumpUp';
const HOP_FALL = 'jumpFall';
const HOP_LAND = 'jumpLand';

/** Painted pixels of a sprite cell (`right` and `bottom` are exclusive), mirrored when the cat faces left. */
export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function spriteBounds(cell: string, flip = false): Bounds {
  const grid = frameGrid(cell);
  let left = FRAME_SIZE;
  let right = -1;
  let top = FRAME_SIZE;
  let bottom = -1;
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== '.') {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  });
  if (right < 0) {
    return { left: 0, right: 0, top: 0, bottom: 0 };
  }
  return flip
    ? { left: FRAME_SIZE - 1 - right, right: FRAME_SIZE - left, top, bottom: bottom + 1 }
    : { left, right: right + 1, top, bottom: bottom + 1 };
}

/** The cat is drawn about this many times as tall as a line of text (its painted height over the line height). */
export const TARGET_HEIGHT_RATIO = 1.1;

/**
 * Pixels per sprite pixel: the whole-number scale that makes the sitting cat's painted height closest to
 * TARGET_HEIGHT_RATIO line heights (the default 21 px line gives 1; double-sized text gives 2).
 */
export function catScaleFor(lineHeight: number): number {
  const lh = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 21;
  const b = spriteBounds(REST_CELL);
  const painted = b.bottom - b.top;
  let best = 1;
  for (let s = 2; s <= 8; s++) {
    if (Math.abs((s * painted) / lh - TARGET_HEIGHT_RATIO) < Math.abs(((s - 1) * painted) / lh - TARGET_HEIGHT_RATIO)) {
      best = s;
    } else {
      break;
    }
  }
  return best;
}

/** The gap between the last character and the cat: about half a character. */
export function gapPx(charWidth: number): number {
  const w = Number.isFinite(charWidth) && charWidth > 0 ? charWidth : 8;
  return Math.max(1, Math.round(w / 2));
}

// ---------------------------------------------------------------------------------------------
// The hop between lines
// ---------------------------------------------------------------------------------------------

/** One tick of the hop (it plays on the same clock as the scenes of a break). */
export const TICK_MS = 1000 / SCENE_TICK_HZ;
/** Hops of more lines than this (or further sideways than FAR_COLUMNS characters) become a drop from above instead. */
export const FAR_LINES = 8;
export const FAR_COLUMNS = 40;
/** A drop starts this many lines above the cat's spot. */
export const DROP_LINES = 6;
const ARC_STEPS = 5;

/** The cat at one tick of the hop: its sprite's top-left corner relative to where it ends up, the cell, the facing. */
export interface HopStep {
  x: number;
  y: number;
  cell: string;
  flip: boolean;
}

/** Whether the old spot is too far away for an arc: `dx`/`dy` are the start's offset from the new spot in px. */
export function isFar(dx: number, dy: number, lineHeight: number, charWidth: number): boolean {
  return Math.abs(dy) > FAR_LINES * lineHeight || Math.abs(dx) > FAR_COLUMNS * charWidth;
}

export interface HopOptions {
  /** Offset of the cat's old spot from its new one, in px (positive: the old spot is further right / lower). */
  dx: number;
  dy: number;
  scale: number;
  lineHeight: number;
  charWidth: number;
  /** The facing the cat had; it turns toward the new spot when that is sideways. */
  flip: boolean;
  /** The cell shown at the start: the resting pose, or the pose of a hop that was cut short. */
  startCell?: string;
}

/**
 * The cat's moves from its old spot to the new one, one entry per tick, always ending in the resting pose at (0, 0):
 * an arc through the air for a near spot, a drop from above for a far one.
 */
export function hopSteps(o: HopOptions): HopStep[] {
  const flip = o.dx > 0 ? true : o.dx < 0 ? false : o.flip;
  const round = (n: number): number => Math.round(n);
  const steps: HopStep[] = [];
  if (isFar(o.dx, o.dy, o.lineHeight, o.charWidth)) {
    const top = -DROP_LINES * o.lineHeight;
    for (let i = 0; i < 4; i++) {
      steps.push({ x: 0, y: round(top * (1 - i / 4)), cell: HOP_FALL, flip });
    }
  } else {
    // (it starts the way it was sitting and turns toward the new spot as it jumps)
    steps.push({ x: round(o.dx), y: round(o.dy), cell: o.startCell ?? REST_CELL, flip: o.flip });
    const rise = Math.max(10 * o.scale, Math.abs(o.dy) * 0.4 + 8 * o.scale);
    for (let i = 1; i < ARC_STEPS; i++) {
      const u = i / ARC_STEPS;
      steps.push({
        x: round(o.dx * (1 - u)),
        y: round(o.dy * (1 - u) - rise * 4 * u * (1 - u)),
        cell: u <= 0.5 ? HOP_UP : HOP_FALL,
        flip
      });
    }
  }
  steps.push({ x: 0, y: 0, cell: HOP_LAND, flip }, { x: 0, y: 0, cell: HOP_LAND, flip }, { x: 0, y: 0, cell: REST_CELL, flip });
  return steps;
}

export function hopDurationMs(steps: readonly HopStep[]): number {
  return steps.length * TICK_MS;
}

/** Where a hop is `elapsedMs` after it started (the cat rests at the end). Used to carry on from a hop cut short. */
export function stepAt(steps: readonly HopStep[], elapsedMs: number): HopStep {
  const i = Math.floor(Math.max(0, elapsedMs) / TICK_MS);
  return steps[Math.min(i, steps.length - 1)];
}

// ---------------------------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------------------------

/** The picture's rectangle relative to the sprite box the cat ends up in (a still cat: the box itself). */
export interface CatImage {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export interface BuiltCat {
  svg: string;
  image: CatImage;
  /** How long the picture animates; 0 for a still cat. */
  durationMs: number;
}

const r3 = (v: number): string => String(Math.round(v * 1000) / 1000);

function flipPlace(col: number, flip: boolean): string {
  return flip ? `translate(${(col + 1) * FRAME_SIZE} 0) scale(-1 1)` : `translate(${col * FRAME_SIZE} 0)`;
}

/** The resting cat: one still picture, nothing animated (it costs nothing while it sits there). */
export function buildRestSvg(coat: unknown, scale: number, flip: boolean): BuiltCat {
  const box = FRAME_SIZE * scale;
  const place = flip ? `translate(${FRAME_SIZE} 0) scale(-1 1)` : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}" shape-rendering="crispEdges" style="${companionCoatVars(coat)}">` +
    sceneStyle() +
    `<g transform="scale(${scale})"><g${place ? ` transform="${place}"` : ''}>${cellMarkup(REST_CELL)}</g></g></svg>`;
  return { svg, image: { minX: 0, minY: 0, width: box, height: box }, durationMs: 0 };
}

/**
 * The hop as one picture big enough for the whole path. It plays once, on two CSS animations that stay on their last
 * keyframe afterwards (so a finished hop is a still picture): one moves the sprite, the other picks the cell.
 */
export function buildHopSvg(steps: readonly HopStep[], coat: unknown, scale: number): BuiltCat {
  const box = FRAME_SIZE * scale;
  const xs = steps.map((s) => s.x);
  const ys = steps.map((s) => s.y);
  const minX = Math.floor(Math.min(0, ...xs));
  const minY = Math.floor(Math.min(0, ...ys));
  const width = Math.ceil(Math.max(0, ...xs)) - minX + box;
  const height = Math.ceil(Math.max(0, ...ys)) - minY + box;
  const total = steps.length;
  const seconds = total / SCENE_TICK_HZ;
  const pct = (i: number): string => r3((i / total) * 100);

  const columns = new Map<string, number>();
  for (const s of steps) {
    const key = `${s.cell}|${s.flip}`;
    if (!columns.has(key)) {
      columns.set(key, columns.size);
    }
  }
  const colOf = (s: HopStep): number => columns.get(`${s.cell}|${s.flip}`) as number;

  const move = steps.map((s, i) => `${pct(i)}%{transform:translate(${s.x - minX}px,${s.y - minY}px)}`);
  const last = steps[total - 1];
  move.push(`100%{transform:translate(${last.x - minX}px,${last.y - minY}px)}`);
  const slide: string[] = [];
  let prev = -1;
  steps.forEach((s, i) => {
    if (colOf(s) !== prev) {
      prev = colOf(s);
      slide.push(`${pct(i)}%{transform:translate(${-prev * box}px,0)}`);
    }
  });
  slide.push(`100%{transform:translate(${-colOf(last) * box}px,0)}`);

  const strip = [...columns.keys()]
    .map((key, col) => {
      const [cell, flip] = key.split('|');
      return `<use href="#cell-${cell}" transform="${flipPlace(col, flip === 'true')}"/>`;
    })
    .join('');
  const defs = [...new Set(steps.map((s) => s.cell))].sort().map((c) => `<g id="cell-${c}">${cellMarkup(c)}</g>`).join('');
  const css =
    `@keyframes m{${move.join('')}}.m{animation:m ${r3(seconds)}s step-end forwards}` +
    `@keyframes f{${slide.join('')}}.f{animation:f ${r3(seconds)}s step-end forwards}`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" shape-rendering="crispEdges">` +
    sceneStyle().replace('</style>', `${css}</style>`) +
    `<defs>${defs}</defs>` +
    `<g class="m"><svg width="${box}" height="${box}" style="${companionCoatVars(coat)}"><g class="f">` +
    `<g transform="scale(${scale})">${strip}</g></g></svg></g></svg>`;
  return { svg, image: { minX, minY, width, height }, durationMs: hopDurationMs(steps) };
}

// ---------------------------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------------------------

export interface CssOptions {
  image: CatImage;
  imageUri: string;
  scale: number;
  charWidth: number;
  /** The facing the cat rests in (decides which edge of the sprite is measured from the text). */
  flip: boolean;
}

/**
 * The CSS that turns the `after` decoration at the end of the line into the cat, injected through the decoration's
 * `backgroundColor` like the break overlay does (the raw text lands in the decoration's CSS rule, so the first token
 * is a valid colour).
 *
 * It is an inline-block sitting on the text's baseline, with no height in the line (`margin-top` cancels it), so the
 * lines are laid out exactly as without it. Its first painted pixel is a half-character gap after the last character,
 * and the feet of the resting pose stand on the baseline. It takes no width in the line either (`margin-right`
 * cancels it). A picture bigger than the sprite (the hop) extends up and sideways from there; `pointer-events:none` keeps clicks and typing
 * going to the editor; the z-index paints it above the lines it hops over.
 */
export function cursorCatCss(o: CssOptions): string {
  const rest = spriteBounds(REST_CELL, o.flip);
  const { minX, minY, width, height } = o.image;
  const lowest = minY + height - FRAME_SIZE * o.scale;
  const feet = (FRAME_SIZE - rest.bottom) * o.scale;
  // The margin box has no width: two cats of the same spot (one is being replaced by the other for a moment) are drawn
  // on top of each other, never side by side, and the text is never pushed.
  const left = gapPx(o.charWidth) - rest.left * o.scale + minX;
  const right = -width - left;
  return [
    'transparent',
    'pointer-events:none',
    'display:inline-block',
    'position:relative',
    `top:${feet + lowest}px`,
    `width:${width}px`,
    `height:${height}px`,
    `margin:${-height}px ${right}px 0 ${left}px`,
    'vertical-align:baseline',
    `z-index:${OVERLAY_Z_INDEX}`,
    `background-image:url("${o.imageUri}")`,
    'background-repeat:no-repeat',
    'background-size:100% 100%'
  ].join('; ');
}

/** The picture as a `data:` URI for the CSS above. */
export function catImageUri(built: BuiltCat): string {
  return svgToDataUri(built.svg);
}
