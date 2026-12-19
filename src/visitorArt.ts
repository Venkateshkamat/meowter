/**
 * The rare visitor: a white rabbit that takes the place of the cats for a whole break now and then.
 *
 * Same sprite system as the cats (see catArt.ts): 32 x 32 grids of palette characters, painted from reusable
 * parts with a generated 1-pixel outline, content inside CONTENT_MIN_COL..CONTENT_MAX_COL, feet on the floor row
 * (FEET_ROWS - 1). All frames face RIGHT. This module must stay free of Node/DOM APIs: the break webview bundles it.
 *
 * Palette characters (the rabbit has its own palette, see VISITOR_PALETTE)
 *   o  outline    b  fur       d  fur shade (far ear, underside)   c  belly / muzzle   f  feet and paws
 *   e  ear (outer)  p  ear inside, nose   k  eye   w  white (eye glint, tail puff)
 *   n/N clover leaf / vein    v  carrot   i/I  dirt / dark dirt    j  gold sparkle    h/a  dust light / shade
 */
import { blankCanvas, FRAME_SIZE, Grid, gridRgba, classedPaths, Layer, paint, render, RgbaImage } from './catArt';

// ---------------------------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------------------------

/** Colours of the visitor's palette characters. */
export const VISITOR_PALETTE: Readonly<Record<string, string>> = {
  o: '#4a3a40',
  b: '#f6f2ec',
  d: '#d5ccc0',
  c: '#f6f2ec',
  f: '#f6f2ec',
  e: '#f6f2ec',
  p: '#f7a1ae',
  k: '#2c1a2e',
  w: '#ffffff',
  n: '#3fb950',
  N: '#1f7a3a',
  v: '#f08a24',
  i: '#8a5a34',
  I: '#5e3b20',
  j: '#ffd23f',
  h: '#f1ece2',
  a: '#c9c1b2'
};

// ---------------------------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------------------------

type Pts = Array<[number, number]>;

/** A layer made from a hand-drawn grid. */
function P(g: Grid, x: number, y: number, o: Partial<Layer> = {}): Layer {
  return { g, x, y, ...o };
}

/** Builds a full-frame layer by drawing on a blank canvas (for limbs that are easier to draw as lines). */
function drawLayer(draw: (cv: string[][]) => void, o: Partial<Layer> = {}): Layer {
  const cv = blankCanvas();
  draw(cv);
  return { g: cv.map((r) => r.join('')), x: 0, y: 0, ...o };
}

/** A limb: a 2-pixel-thick line through the points. */
function limb(cv: string[][], pts: Pts, ch: string, thick = 2): void {
  for (let s = 0; s + 1 < pts.length; s++) {
    const [x0, y0] = pts[s];
    const [x1, y1] = pts[s + 1];
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) {
      const x = Math.round(x0 + ((x1 - x0) * i) / n);
      const y = Math.round(y0 + ((y1 - y0) * i) / n);
      for (let a = 0; a < thick; a++) for (let b = 0; b < thick; b++) cv[y + b][x + a] = ch;
    }
  }
}

/** Paints a grid onto a canvas with transparent '.' and ' ' cells (no outline, no ink). */
function stamp(cv: string[][], g: Grid, x: number, y: number): void {
  for (let j = 0; j < g.length; j++) {
    for (let i = 0; i < g[j].length; i++) {
      const ch = g[j][i];
      if (ch === '.' || ch === ' ') continue;
      const px = x + i;
      const py = y + j;
      if (px < 0 || py < 0 || px >= FRAME_SIZE || py >= FRAME_SIZE) throw new Error(`stamp out of frame at ${px},${py}`);
      cv[py][px] = ch;
    }
  }
}

function mirror(g: Grid): Grid {
  return g.map((r) => [...r].reverse().join(''));
}

// ---------------------------------------------------------------------------------------------
// Parts: round body, long ears with a pink inside, big hind feet, white puff tail
// ---------------------------------------------------------------------------------------------

/** An ear along a path (canvas coordinates). Mostly vertical paths get a horizontal brush, mostly horizontal ones a vertical brush. */
function earPath(cv: string[][], pts: Pts, shade = false): void {
  const outer = shade ? 'd' : 'e';
  const cells: Array<[number, number, number]> = []; // x, y, orientation (0 vertical path, 1 horizontal path)
  for (let s = 0; s + 1 < pts.length; s++) {
    const [x0, y0] = pts[s];
    const [x1, y1] = pts[s + 1];
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = s === 0 ? 0 : 1; i <= n; i++) {
      cells.push([Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), Math.abs(y1 - y0) >= Math.abs(x1 - x0) ? 0 : 1]);
    }
  }
  const last = cells.length - 1;
  cells.forEach(([x, y, o], i) => {
    const taper = i >= last - 1;
    const brush = taper ? [outer, outer] : [outer, 'p', 'p', outer];
    brush.forEach((ch, k) => {
      const bx = o === 0 ? x + k - (taper ? 0 : 1) : x;
      const by = o === 0 ? y : y + k - (taper ? 0 : 1);
      if (bx >= 0 && by >= 0 && bx < FRAME_SIZE && by < FRAME_SIZE) cv[by][bx] = ch;
    });
  });
}

type RHead = 'open' | 'blink' | 'chew' | 'happy' | 'wide';

/** The rabbit head in profile facing right: short muzzle, big dark eye with a glint, pink nose. 8 x 7. */
function rHead(kind: RHead = 'open'): Grid {
  const g = [
    '..bbbbb.',
    '.bbbbbbb',
    'bbbbwkbb',
    'bbbbkkcp',
    'bbbbbccc',
    '.bbbcccc',
    '..bbbbc.'
  ];
  if (kind === 'blink') (g[2] = 'bbbbbbbb'), (g[3] = 'bbbboocp');
  if (kind === 'happy') (g[3] = 'bbbbkkcp'), (g[5] = '.bbbcppc');
  if (kind === 'chew') (g[5] = '.bbbccpc'), (g[6] = '..bbbcc.');
  if (kind === 'wide') g[2] = 'bbbwkkbb';
  return g;
}

/** Sitting body 14 x 10: round back, light chest at the front, a thigh arc. */
const R_BODY: Grid = [
  '...bbbbbbbb...',
  '..bbbbbbbbbbb.',
  '.bbbbbbbbbbbcc',
  'bbbbbbbbbbbccc',
  'bbbbbbbbbbbccc',
  'bbbbbbdddbbccc',
  'bbbbbdbbbdbccc',
  'bbbbdbbbbbdbcc',
  '.bbbdbbbbbbdb.',
  '..bbbbbbbbbbb.'
];
const R_PUFF: Grid = ['.ww', 'www', 'ww.'];
const R_FOOT: Grid = ['.fffffff', 'ffffffff'];
const R_PAW: Grid = ['ff'];

interface RabbitPose {
  body?: Grid;
  bx?: number;
  by?: number;
  puff?: [number, number] | null;
  foot?: [number, number] | null;
  paw?: [number, number] | null;
  head: Grid;
  hx: number;
  hy: number;
  earFar: Pts;
  earNear: Pts;
  /** Drawn after the body, before the head (arms, carrot). */
  mid?: Layer[];
  /** Drawn last (sparkles, dust). */
  top?: Layer[];
}

/** A rabbit composed of the far ear, tail, body, feet, near ear and head (in that order). */
function rabbitLayers(p: RabbitPose): Layer[] {
  const layers: Layer[] = [drawLayer((cv) => earPath(cv, p.earFar, true))];
  const puff = p.puff === undefined ? [6, 23] : p.puff;
  if (puff) layers.push(P(R_PUFF, puff[0], puff[1]));
  layers.push(P(p.body ?? R_BODY, p.bx ?? 8, p.by ?? 19));
  const foot = p.foot === undefined ? [10, 27] : p.foot;
  if (foot) layers.push(P(R_FOOT, foot[0], foot[1], { ink: true }));
  const paw = p.paw === undefined ? [21, 28] : p.paw;
  if (paw) layers.push(P(R_PAW, paw[0], paw[1], { ink: true }));
  layers.push(...(p.mid ?? []));
  layers.push(drawLayer((cv) => earPath(cv, p.earNear), { ink: true }));
  layers.push(P(p.head, p.hx, p.hy, { ink: true }));
  layers.push(...(p.top ?? []));
  return layers;
}

/** A 3 x 3 plus-shaped gold sparkle centred on (x, y). */
function sparkle(x: number, y: number, big = false): Layer {
  const g: Grid = big ? ['..j..', '..j..', 'jjjjj', '..j..', '..j..'] : ['.j.', 'jjj', '.j.'];
  const r = big ? 2 : 1;
  return P(g, x - r, y - r);
}

const SIT_EARS = { earFar: [[22, 15], [23, 10], [23, 5]] as Pts, earNear: [[19, 15], [18, 10], [17, 5]] as Pts };

/** Paints the layers, moves the result down by dy and cuts it off at row `clip` (the ground it sinks into). */
function sunk(layers: Layer[], dy: number, clip: number): Layer {
  const cv = paint(layers);
  const out = blankCanvas();
  for (let y = 0; y < FRAME_SIZE; y++) {
    for (let x = 0; x < FRAME_SIZE; x++) {
      const ny = y + dy;
      if (cv[y][x] !== '.' && ny < clip) out[ny][x] = cv[y][x];
    }
  }
  return P(
    out.map((r) => r.join('')),
    0,
    0
  );
}

const CLOVER: Grid = ['nn.nn', 'nnNnn', '.NNN.', 'nnNnn', 'nn.nn', '..N..'];

// ---------------------------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------------------------

const FRAMES: Record<string, string[]> = {};

function defFrame(name: string, layers: Layer[]): void {
  FRAMES[name] = render(layers);
}

// ----- sit: idle (nose twitch, ear flick, blink, a lucky twinkle) -----
function rHeadTwitch(): Grid {
  const g = [...rHead('open')];
  g[3] = 'bbbbkkcc';
  g[4] = 'bbbbbcpc';
  return g;
}
defFrame('rabbitSit0', rabbitLayers({ ...SIT_EARS, head: rHead('open'), hx: 17, hy: 15 }));
defFrame('rabbitSit1', rabbitLayers({ ...SIT_EARS, head: rHeadTwitch(), hx: 17, hy: 15 }));
defFrame('rabbitSit2', rabbitLayers({ earFar: [[22, 15], [23, 10], [23, 5]], earNear: [[19, 15], [20, 11], [23, 8]], head: rHead('open'), hx: 17, hy: 15 }));
defFrame('rabbitSit3', rabbitLayers({ ...SIT_EARS, head: rHead('blink'), hx: 17, hy: 15 }));
defFrame('rabbitSit4', rabbitLayers({ ...SIT_EARS, head: rHead('open'), hx: 17, hy: 15, top: [sparkle(26, 12)] }));

// ----- hop: crouch, push off stretched, airborne tucked, land -----
const R_CROUCH: Grid = R_BODY.slice(2);
const R_STRETCH: Grid = [
  '...bbbbbbbbbbb..',
  '.bbbbbbbbbbbbbb.',
  'bbbbbbbbbbbbbbcc',
  'bbbbbbbbbbbbbccc',
  '.bbbbbbbbbbbbcc.',
  '..bddddddddbb...'
];
const hopLeg = (cv: string[][], a: [number, number], b: [number, number], foot: [number, number], big = true): void => {
  limb(cv, [a, b], 'b');
  stamp(cv, big ? ['.fff', 'ffff'] : ['ff'], foot[0], foot[1]);
};

// crouch: gathered, ears back
defFrame('rabbitHop0', rabbitLayers({ body: R_CROUCH, by: 21, puff: [6, 25], foot: [10, 27], head: rHead('open'), hx: 18, hy: 18, earFar: [[22, 18], [18, 14], [13, 13]], earNear: [[20, 18], [16, 14], [11, 12]] }));
// push off: stretched, hind toes still on the floor, ears streaming back
defFrame('rabbitHop1', rabbitLayers({
  body: R_STRETCH, bx: 9, by: 14, puff: [6, 16], foot: null, paw: null,
  head: rHead('open'), hx: 20, hy: 11,
  earFar: [[23, 11], [18, 8], [13, 7]], earNear: [[21, 11], [16, 8], [10, 8]],
  mid: [drawLayer((cv) => { hopLeg(cv, [10, 18], [6, 26], [4, 27]); hopLeg(cv, [23, 18], [26, 21], [26, 22], false); }, { ink: true })]
}));
// airborne, tucked into a ball
defFrame('rabbitHop2', rabbitLayers({ body: R_BODY, bx: 8, by: 13, puff: [6, 17], foot: [11, 22], paw: [20, 23], head: rHead('open'), hx: 17, hy: 9, earFar: [[22, 9], [18, 5], [13, 3]], earNear: [[19, 9], [15, 5], [10, 3]] }));
// landing: ears whip forward, dust
defFrame('rabbitHop3', rabbitLayers({
  body: R_CROUCH, by: 21, puff: [6, 25], foot: [10, 27], head: rHead('open'), hx: 18, hy: 19,
  earFar: [[22, 19], [24, 15], [27, 16]], earNear: [[20, 19], [22, 14], [26, 14]],
  top: [P(['h.h', '.h.'], 5, 26), P(['h', 'h'], 4, 27)]
}));

// ----- peek: stands tall on its hind legs, ears up, looks around -----
const R_UP: Grid = [
  '..bbbbbb.',
  '.bbbbbbbc',
  'bbbbbbbcc',
  'bbbbbbbcc',
  'bbbbbbbcc',
  'bbbbbbbcc',
  'bbbbbbbcc',
  'bbbbbbbbc',
  'bbbbdddbb',
  'bbbdbbbdb',
  'bbdbbbbbd',
  '.bdbbbbbb',
  '..bbbbbb.'
];
const peekBase = { body: R_UP, bx: 9, by: 15, puff: [6, 22] as [number, number], foot: [10, 27] as [number, number], paw: null };
const PEEK_PAWS = P(['ff', 'ff'], 16, 19, { ink: true });
defFrame('rabbitPeek0', rabbitLayers({ ...peekBase, mid: [PEEK_PAWS], head: rHead('wide'), hx: 13, hy: 8, earFar: [[18, 8], [19, 5], [19, 1]], earNear: [[16, 8], [15, 5], [15, 1]] }));
defFrame('rabbitPeek1', rabbitLayers({ ...peekBase, mid: [PEEK_PAWS], head: rHead('wide'), hx: 14, hy: 7, earFar: [[19, 7], [17, 4], [14, 2]], earNear: [[17, 7], [14, 4], [11, 2]] }));
defFrame('rabbitPeek2', rabbitLayers({ ...peekBase, mid: [PEEK_PAWS], head: mirror(rHead('wide')), hx: 9, hy: 8, earFar: [[13, 8], [12, 5], [12, 1]], earNear: [[15, 8], [16, 5], [16, 1]] }));
defFrame('rabbitPeek3', rabbitLayers({ ...peekBase, mid: [PEEK_PAWS], head: rHead('blink'), hx: 13, hy: 8, earFar: [[18, 8], [19, 5], [19, 1]], earNear: [[16, 8], [18, 5], [21, 3]] }));

// ----- munch: eats a carrot that gets shorter bite by bite -----
function carrotLayers(stage: number): Layer[] {
  const top = [17, 18, 20, 22][stage];
  const orange: Grid = ['vvv', 'vvv', 'vvv', '.vv', '.vv', '.vv', '.v.', '.v.'];
  const rows = orange.slice(top - 17);
  if (stage > 0) rows[0] = rows[0].replace(/^v/, '.'); // a slanted bite
  const layers: Layer[] = [P(rows, 25, top)];
  if (stage === 0) layers.push(P(['n.n', 'nNn', '.n.', '.n.'], 25, 13));
  layers.push(P(['ff', 'ff'], 23, Math.max(top + 2, 22), { ink: true }));
  return layers;
}
function munchFrame(stage: number, chew: boolean): string[] {
  return render(rabbitLayers({
    ...SIT_EARS, head: rHead(chew ? 'chew' : 'open'), hx: 17, hy: 15 + stage, paw: null,
    earFar: [[22, 15 + stage], [23, 10 + stage], [23, 5 + stage]], earNear: [[19, 15 + stage], [18, 10 + stage], [17, 5 + stage]],
    mid: carrotLayers(stage)
  }));
}
for (let st = 0; st < 4; st++) {
  FRAMES[`rabbitMunch${st}a`] = munchFrame(st, false);
  FRAMES[`rabbitMunch${st}b`] = munchFrame(st, true);
}

// ----- dig: digs, dirt flies, sinks into a hole (only ears show), pops up with a clover -----
/** The dug hole: mounds of dirt either side, dark hole between (back wall), front rim drawn over the rabbit. */
function holeBack(): Layer {
  return drawLayer((cv) => {
    stamp(cv, ['..iii...', '.iiiiii.'], 6, 26);
    stamp(cv, ['IIIIIIIIIIIII', 'IIIIIIIIIIIII'], 13, 26);
    stamp(cv, ['.ii', 'iii'], 25, 26);
  });
}
function holeFront(): Layer {
  return drawLayer((cv) => {
    stamp(cv, ['iiiiiiiiiiiiiiiiiiiiii'], 6, 28);
    stamp(cv, ['iiiiii...........ii'], 6, 27);
  }, { ink: true });
}
const DIRT = (x: number, y: number): Layer => P(['i.i', '.i.', 'i..'], x, y);

// scratching with the front paws, dirt flying out behind
defFrame('rabbitDig0', rabbitLayers({
  body: R_CROUCH, by: 21, puff: [6, 25], foot: [10, 27], head: rHead('open'), hx: 18, hy: 19, paw: null,
  earFar: [[22, 19], [21, 14], [20, 9]], earNear: [[20, 19], [18, 14], [16, 9]],
  mid: [P(['ff', 'ff'], 25, 24, { ink: true })], top: [DIRT(5, 20), P(['i'], 9, 18)]
}));
defFrame('rabbitDig1', rabbitLayers({
  body: R_CROUCH, by: 21, puff: [6, 25], foot: [10, 27], head: rHead('chew'), hx: 18, hy: 20, paw: null,
  earFar: [[22, 20], [21, 15], [20, 10]], earNear: [[20, 20], [18, 15], [16, 10]],
  mid: [P(['ff', 'ff'], 26, 25, { ink: true })], top: [DIRT(4, 17), DIRT(8, 14), P(['i', 'i'], 4, 23), drawLayer((cv) => stamp(cv, ['IIII', 'IIII'], 22, 27))]
}));
// sinking: head and ears, then only the ears
const SINK = (dy: number, head: RHead = 'open'): Layer[] => [
  holeBack(),
  sunk(rabbitLayers({ ...SIT_EARS, head: rHead(head), hx: 17, hy: 15, puff: null, foot: null, paw: null }), dy, 28),
  holeFront(),
  DIRT(4, 20),
  P(['i', 'i'], 4, 24)
];
defFrame('rabbitDig2', SINK(5));
defFrame('rabbitDig3', SINK(10));
defFrame('rabbitDig4', SINK(13));
// pop up with a clover, sparkles
defFrame('rabbitDig5', [
  holeBack(),
  sunk(rabbitLayers({ ...SIT_EARS, head: rHead('happy'), hx: 17, hy: 15, puff: null, foot: null, paw: null }), 7, 28),
  holeFront(),
  DIRT(4, 19), DIRT(8, 15), P(['i'], 12, 17)
]);
defFrame('rabbitDig6', [
  holeBack(),
  sunk(rabbitLayers({ ...SIT_EARS, head: rHead('happy'), hx: 17, hy: 15, puff: null, foot: null, paw: null }), 5, 28),
  P(CLOVER, 23, 17),
  P(['ff', 'ff'], 24, 22, { ink: true }),
  holeFront(),
  sparkle(8, 12), sparkle(25, 9), P(['i', 'i'], 5, 22)
]);

// ----- thump: stamps a hind foot, little impact lines -----
function thumpFrame(k: number): string[] {
  // 0 rears up (all four feet off the ground), 1 slams down with impact lines, 2 sits alert
  const base = rabbitLayers({ ...SIT_EARS, head: rHead('wide'), hx: 17, hy: 15 });
  if (k === 0) return render([sunk(base, -3, FRAME_SIZE)]);
  const layers: Layer[] = k === 1
    ? rabbitLayers({ ...SIT_EARS, body: R_BODY.slice(1), by: 20, head: rHead('wide'), hx: 17, hy: 16, earFar: [[22, 16], [23, 11], [23, 6]], earNear: [[19, 16], [18, 11], [17, 6]], foot: [10, 27], top: [P(['..h..', 'h.h.h', '.h.h.'], 23, 25), P(['h.h', '.h.'], 4, 26)] })
    : base;
  return render(layers);
}
for (let k = 0; k < 3; k++) FRAMES[`rabbitThump${k}`] = thumpFrame(k);

// ----- clover: holds up a four-leaf clover, gold sparkles burst -----
const CLOVER_EARS = { earFar: [[21, 15], [17, 11], [12, 9]] as Pts, earNear: [[19, 15], [15, 12], [10, 11]] as Pts };
function cloverFrame(k: number): string[] {
  const arm = drawLayer((cv) => limb(cv, [[19, 23], [24, 22], [26, 16]], 'b'), { ink: true });
  const sp: Layer[] = [];
  if (k === 1) sp.push(sparkle(21, 8), sparkle(26, 4));
  if (k === 2) sp.push(sparkle(20, 7, true), sparkle(26, 3), sparkle(14, 5), sparkle(22, 3));
  if (k === 3) sp.push(sparkle(19, 6), sparkle(25, 3));
  return render(rabbitLayers({
    ...CLOVER_EARS, head: rHead(k >= 2 ? 'happy' : 'open'), hx: 17, hy: 15, paw: null,
    mid: [arm],
    top: [P(CLOVER, 23, 6), P(['ff', 'ff'], 25, 13, { ink: true }), P(['bb', 'bb'], 25, 15), ...sp]
  }));
}
for (let k = 0; k < 4; k++) FRAMES[`rabbitClover${k}`] = cloverFrame(k);

// ----- zoom: flat-out sprint, ears streaming back, dust puffs -----
function zoomFrame(k: number): string[] {
  const ears = { earFar: [[24, 16], [18, 15], [12, 15]] as Pts, earNear: [[22, 16], [16, 16], [10, 17]] as Pts };
  if (k === 1) {
    // gathered in the air
    return render(rabbitLayers({
      ...ears, body: R_STRETCH, bx: 8, by: 17, puff: [5, 19], foot: [10, 22], paw: [22, 23], head: rHead('happy'), hx: 19, hy: 14
    }));
  }
  return render(rabbitLayers({
    ...ears, body: R_STRETCH, bx: 9, by: 19, puff: [6, 21], foot: null, paw: null, head: rHead('happy'), hx: 19, hy: 16,
    mid: [drawLayer((cv) => { hopLeg(cv, [11, 23], [8, 27], [6, 27]); hopLeg(cv, [22, 23], [26, 27], [25, 27], false); }, { ink: true })],
    top: [P(['h.', 'hh', '.a'], 4, 26)]
  }));
}
for (let k = 0; k < 3; k++) FRAMES[`rabbitZoom${k}`] = zoomFrame(k);

// ---------------------------------------------------------------------------------------------
// Animations and the choice of action
// ---------------------------------------------------------------------------------------------

export const VISITOR_ACTIONS = ['sit', 'hop', 'peek', 'munch', 'dig', 'thump', 'clover', 'zoom'] as const;
export type VisitorAction = (typeof VISITOR_ACTIONS)[number];

export interface VisitorAnimation {
  frames: readonly string[];
  /** Frames per second where time is free (the break tab). */
  fps: number;
  /** Frames per second inside a scene, whose clock ticks SCENE_TICK_HZ times a second (divides it). */
  sceneFps: number;
}

export const VISITOR_ANIMATIONS: Readonly<Record<VisitorAction, VisitorAnimation>> = {
  sit: { frames: ['rabbitSit0', 'rabbitSit0', 'rabbitSit1', 'rabbitSit0', 'rabbitSit2', 'rabbitSit0', 'rabbitSit3', 'rabbitSit0', 'rabbitSit4', 'rabbitSit0'], fps: 3, sceneFps: 4 },
  hop: { frames: ['rabbitHop0', 'rabbitHop1', 'rabbitHop2', 'rabbitHop3'], fps: 6, sceneFps: 4 },
  peek: { frames: ['rabbitPeek0', 'rabbitPeek0', 'rabbitPeek1', 'rabbitPeek0', 'rabbitPeek2', 'rabbitPeek2', 'rabbitPeek0', 'rabbitPeek3'], fps: 3, sceneFps: 4 },
  munch: { frames: ['rabbitMunch0a', 'rabbitMunch0b', 'rabbitMunch0a', 'rabbitMunch1b', 'rabbitMunch1a', 'rabbitMunch1b', 'rabbitMunch2a', 'rabbitMunch2b', 'rabbitMunch2a', 'rabbitMunch3b', 'rabbitMunch3a', 'rabbitMunch3b'], fps: 4, sceneFps: 4 },
  dig: { frames: ['rabbitDig0', 'rabbitDig1', 'rabbitDig0', 'rabbitDig1', 'rabbitDig2', 'rabbitDig3', 'rabbitDig4', 'rabbitDig4', 'rabbitDig5', 'rabbitDig6', 'rabbitDig6'], fps: 4, sceneFps: 4 },
  thump: { frames: ['rabbitThump0', 'rabbitThump1', 'rabbitThump2', 'rabbitThump1', 'rabbitThump0', 'rabbitThump0'], fps: 6, sceneFps: 4 },
  clover: { frames: ['rabbitClover0', 'rabbitClover1', 'rabbitClover2', 'rabbitClover3', 'rabbitClover2', 'rabbitClover1'], fps: 5, sceneFps: 4 },
  zoom: { frames: ['rabbitZoom0', 'rabbitZoom1', 'rabbitZoom2', 'rabbitZoom1'], fps: 10, sceneFps: 8 }
};

/** Names of all visitor frames (for tests and tooling). */
export function visitorFrameNames(): string[] {
  return Object.keys(FRAMES);
}

/** The raw frame grid (with outline, still in palette characters). */
export function visitorFrameGrid(name: string): readonly string[] {
  const g = FRAMES[name];
  if (!g) {
    throw new Error(`unknown visitor frame ${name}`);
  }
  return g;
}

/** Seconds one pass of an action's animation takes (in a scene when `inScene`, else in the break tab). */
export function visitorCycleSeconds(action: VisitorAction, inScene: boolean): number {
  const a = VISITOR_ANIMATIONS[action];
  return a.frames.length / (inScene ? a.sceneFps : a.fps);
}

/** How many passes of its animation an action plays in a row (a hop is one hop, so this is "how many hops"). */
export const VISITOR_LOOPS: Readonly<Record<VisitorAction, readonly [number, number]>> = {
  sit: [1, 2],
  hop: [1, 3],
  peek: [1, 2],
  munch: [1, 2],
  dig: [1, 1],
  thump: [1, 2],
  clover: [1, 2],
  zoom: [1, 1]
};

/** How often each action is picked, relative to the others: hops and zooms are how the visitor gets about. */
const WEIGHTS: Readonly<Record<VisitorAction, number>> = {
  sit: 20,
  hop: 24,
  peek: 12,
  munch: 12,
  dig: 7,
  thump: 8,
  clover: 8,
  zoom: 14
};

/**
 * The next thing the visitor does. Picked by weight, never the same twice in a row (a second roll, then simply the
 * next action in the list), so it does not look stuck in a loop.
 */
export function pickAction(rand: () => number, last?: VisitorAction): VisitorAction {
  const total = VISITOR_ACTIONS.reduce((n, a) => n + WEIGHTS[a], 0);
  const roll = (): VisitorAction => {
    let r = rand() * total;
    for (const a of VISITOR_ACTIONS) {
      r -= WEIGHTS[a];
      if (r < 0) return a;
    }
    return VISITOR_ACTIONS[VISITOR_ACTIONS.length - 1];
  };
  let next = roll();
  if (next === last) next = roll();
  if (next === last) next = VISITOR_ACTIONS[(VISITOR_ACTIONS.indexOf(next) + 1) % VISITOR_ACTIONS.length];
  return next;
}

// ---------------------------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------------------------

/** RGBA pixels (FRAME_SIZE x FRAME_SIZE) of one frame, ready for `new ImageData(data, w, h)`. */
export function visitorRgba(frame: string): RgbaImage {
  return gridRgba(visitorFrameGrid(frame), (ch) => VISITOR_PALETTE[ch]);
}

/** `<style>` that paints the classed pixels of a scene cell (`.c<char>`), with the fixed colours of the palette. */
export function visitorStyle(): string {
  return `<style>${Object.entries(VISITOR_PALETTE)
    .map(([ch, col]) => `.c${ch}{fill:${col}}`)
    .join('')}</style>`;
}

/** The art of one scene strip cell (a FRAME_SIZE square), painted by the classes of visitorStyle(). */
export function visitorCellMarkup(cell: string): string {
  return classedPaths(visitorFrameGrid(cell), 'c');
}
