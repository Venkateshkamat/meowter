/**
 * Meowter cat art: small chunky pixel-art cats drawn entirely in code (original artwork).
 *
 * Sprites are DATA: string grids of palette characters (see `Palette characters` below). Frames are
 * composed from reusable body parts, a 1-pixel dark outline is generated automatically, and the
 * result is rendered either
 *  - to RGBA pixels (`frameRgba`) for the break webview's <canvas>, or
 *  - to a standalone, self-animating SVG string (`buildCatSvg`): crisp <path> pixels, frames
 *    switched with SMIL discrete animation, no scripts, no CSS, no external references. The
 *    extension host can use it (e.g. as an editor decoration image) via `svgToDataUri`.
 *
 * This module must stay free of Node/DOM APIs so it runs in both places. All cats face RIGHT.
 *
 * Palette characters in sprite grids
 *   .  transparent            o  outline (added automatically)
 *   b  base fur               d  shade (underside, far legs)
 *   l  light (muzzle)         p  pink (inner ear, nose, tongue)
 *   k  eye                    w  white
 *   m  tabby stripe           x  calico patch A (orange)   y  calico patch B (black)
 *   c  belly / chest          f  feet                      e  ear (outer)
 *   g  face centre / blaze    t  tail tip                  u  tail body
 *   z  sleeping "z"           r/q/s  yarn base / dark / light
 *   h/a  dust cloud light / shade (same for every coat)     j  fight star (yellow, same for every coat)
 *   R  collar red   G/H  gold shade / light (j is the gold in between)   I  dark brown (the koban's markings):
 *      the colours of the lucky gold cat, the same for every coat
 */

export const FRAME_SIZE = 32;

/** Painted pixels (including the outline) of every cat frame stay inside these columns. */
export const CONTENT_MIN_COL = 3;
export const CONTENT_MAX_COL = 28;

/** Row (exclusive) where the feet end, outline included: the floor sits just below it. */
export const FEET_ROWS = 30;

export type CoatPattern = 'tabby' | 'solid' | 'calico' | 'tuxedo' | 'points';

export interface Coat {
  id: string;
  name: string;
  pattern: CoatPattern;
  base: string;
  dark: string;
  light: string;
  /** Tabby stripe colour. */
  stripe: string;
  /** Calico patch A / B, siamese points colour. */
  patchA: string;
  patchB: string;
  point: string;
  eye: string;
  pink: string;
  outline: string;
  /** Whether chest and belly are lighter than the back. */
  lightBelly: boolean;
}

export const COATS: readonly Coat[] = [
  {
    id: 'orange', name: 'Orange tabby', pattern: 'tabby',
    base: '#eb9a45', dark: '#c2702a', light: '#ffdba5', stripe: '#b3541a',
    patchA: '#eb9a45', patchB: '#eb9a45', point: '#eb9a45',
    eye: '#2a1b10', pink: '#f7a1ae', outline: '#2b1710', lightBelly: true
  },
  {
    id: 'grey', name: 'Grey tabby', pattern: 'tabby',
    base: '#9aa5b8', dark: '#6c788e', light: '#e6ebf2', stripe: '#4f5a70',
    patchA: '#9aa5b8', patchB: '#9aa5b8', point: '#9aa5b8',
    eye: '#1c2230', pink: '#f4a3b5', outline: '#1c2230', lightBelly: true
  },
  {
    id: 'black', name: 'Black', pattern: 'solid',
    base: '#4a4a5c', dark: '#34343f', light: '#6a6a80', stripe: '#34343f',
    patchA: '#4a4a5c', patchB: '#4a4a5c', point: '#4a4a5c',
    eye: '#f6d33f', pink: '#d98aa0', outline: '#101016', lightBelly: false
  },
  {
    id: 'white', name: 'White', pattern: 'solid',
    base: '#f8f5ef', dark: '#d2cabc', light: '#ffffff', stripe: '#d2cabc',
    patchA: '#f8f5ef', patchB: '#f8f5ef', point: '#f8f5ef',
    eye: '#2a3f6b', pink: '#f7a7b4', outline: '#3a2c2c', lightBelly: false
  },
  {
    id: 'calico', name: 'Calico', pattern: 'calico',
    base: '#f8f5ef', dark: '#d2cabc', light: '#ffffff', stripe: '#d2cabc',
    patchA: '#eb9a45', patchB: '#3f3f4d', point: '#f8f5ef',
    eye: '#2a1b10', pink: '#f7a7b4', outline: '#2b1710', lightBelly: false
  },
  {
    id: 'tuxedo', name: 'Tuxedo', pattern: 'tuxedo',
    base: '#43434f', dark: '#2e2e38', light: '#fbfaf5', stripe: '#2e2e38',
    patchA: '#43434f', patchB: '#43434f', point: '#43434f',
    eye: '#8fe05a', pink: '#f09ab0', outline: '#101016', lightBelly: true
  },
  {
    id: 'brown', name: 'Brown', pattern: 'tabby',
    base: '#96623b', dark: '#6b4224', light: '#dcb78a', stripe: '#6b4224',
    patchA: '#96623b', patchB: '#96623b', point: '#96623b',
    eye: '#1d120a', pink: '#e99aa0', outline: '#24140a', lightBelly: true
  },
  {
    id: 'siamese', name: 'Siamese', pattern: 'points',
    base: '#efe2c9', dark: '#cdb792', light: '#fbf4e6', stripe: '#cdb792',
    patchA: '#efe2c9', patchB: '#efe2c9', point: '#5e4538',
    eye: '#4aa8ff', pink: '#c98e8b', outline: '#2b1c14', lightBelly: true
  }
];

export const YARN_COLORS: ReadonlyArray<{ base: string; dark: string; light: string }> = [
  { base: '#e5484d', dark: '#a4262c', light: '#ff8f92' },
  { base: '#3b82f6', dark: '#1e4fb0', light: '#8fb8ff' },
  { base: '#f5b301', dark: '#b07f00', light: '#ffe083' },
  { base: '#a855f7', dark: '#6a2fb0', light: '#d3a4ff' },
  { base: '#22c55e', dark: '#12803b', light: '#7ee8a2' }
];

export function resolveCoat(coat: Coat | string | number): Coat {
  if (typeof coat === 'number') {
    return COATS[((Math.floor(coat) % COATS.length) + COATS.length) % COATS.length];
  }
  if (typeof coat === 'string') {
    return COATS.find((c) => c.id === coat) ?? COATS[0];
  }
  return coat;
}

/** Every character a sprite grid may contain. */
export const PALETTE_CHARS = '.obdlpkwmxycfegtuzrqshajRGHI';

/** Colour (#rrggbb) for a palette character, or undefined for transparent / yarn characters. */
export function colorFor(coat: Coat, ch: string): string | undefined {
  const pat = coat.pattern;
  switch (ch) {
    case 'o': return coat.outline;
    case 'b': return coat.base;
    case 'd': return coat.dark;
    case 'l': return pat === 'points' ? coat.point : coat.light;
    case 'p': return coat.pink;
    case 'k': return coat.eye;
    case 'w': return '#ffffff';
    case 'm': return pat === 'tabby' ? coat.stripe : coat.base;
    case 'x': return pat === 'calico' ? coat.patchA : coat.base;
    case 'y': return pat === 'calico' ? coat.patchB : coat.base;
    case 'c': return coat.lightBelly ? coat.light : coat.base;
    case 'f': return pat === 'tuxedo' ? coat.light : pat === 'points' ? coat.point : coat.base;
    case 'e': return pat === 'points' ? coat.point : coat.base;
    case 'g': return pat === 'tuxedo' ? coat.light : pat === 'points' ? coat.point : coat.base;
    case 't': return pat === 'points' ? coat.point : pat === 'calico' ? coat.patchB : pat === 'tabby' ? coat.stripe : pat === 'tuxedo' ? coat.light : coat.base;
    case 'u': return pat === 'points' ? coat.point : pat === 'calico' ? coat.patchA : coat.base;
    case 'z': return '#a9bcff';
    case 'h': return '#f1ece2';
    case 'a': return '#c9c1b2';
    case 'j': return '#ffd23f';
    case 'R': return '#e5484d';
    case 'G': return '#c8941a';
    case 'H': return '#fff0a8';
    case 'I': return '#5e3b20';
    default: return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Parts (string grids)
// ---------------------------------------------------------------------------------------------

export type Grid = readonly string[];

const HEAD: Grid = [
  '.e.....e.',
  'epe...epe',
  'xxbbmbbyy',
  'xxbbgbbyy',
  'bbkgggkbb',
  'bbkgggkbb',
  'bbllpllbb',
  '.bblllbb.'
];

function headVariant(kind: 'open' | 'blink' | 'happy'): Grid {
  const g = [...HEAD];
  if (kind === 'blink') {
    g[4] = 'bbbgggbbb';
  } else if (kind === 'happy') {
    g[7] = '.bbpppbb.';
  }
  return g;
}

const TORSO: Grid = [
  '..bmbbmbbmb..',
  '.bbmxxmbbmbb.',
  'yyymxxmyymbbb',
  'yyyyxxxyyybxx',
  'yyybxxxbbbxxx',
  '.bbcccccccbb.',
  '..ddddddddd..'
];

const TAIL_A: Grid = [
  'tt....',
  'tu....',
  'uu....',
  '.uu...',
  '.umu..',
  '..uu..',
  '..umu.',
  '...uuu'
];

const TAIL_B: Grid = [
  '.tt...',
  '.tu...',
  '.uu...',
  '..uu..',
  '..umu.',
  '...uu.',
  '...umu',
  '....uu'
];

const TAIL_RUN: Grid = [
  'tuumuuu',
  '.uuuuuu'
];

function legDown(h: number): Grid {
  const rows: string[] = [];
  for (let i = 0; i < h - 1; i++) rows.push('bb.');
  rows.push('fff');
  return rows;
}

const LEG_DIAG_FWD: Grid = ['bb..', '.bb.', '..bf', '...f'];
const LEG_DIAG_BACK: Grid = ['..bb', '.bb.', 'fb..', 'f...'];

// ---------------------------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------------------------

export interface Layer {
  g: Grid;
  x: number;
  y: number;
  /** Paint everything in the shade colour (far legs). */
  shade?: boolean;
  /** Draw an outline around the part where it overlaps what is already there. */
  ink?: boolean;
}

export function render(layers: Layer[]): string[] {
  return outline(paint(layers));
}

export function blankCanvas(): string[][] {
  return Array.from({ length: FRAME_SIZE }, () => Array<string>(FRAME_SIZE).fill('.'));
}

/** Paints the layers in order onto `cv` (a blank canvas by default), without the outer outline. */
export function paint(layers: Layer[], cv: string[][] = blankCanvas()): string[][] {
  const put = (x: number, y: number, ch: string): void => {
    if (x < 0 || y < 0 || x >= FRAME_SIZE || y >= FRAME_SIZE) {
      throw new Error(`sprite pixel out of frame at ${x},${y}`);
    }
    cv[y][x] = ch;
  };
  for (const layer of layers) {
    const { g, x: ox, y: oy } = layer;
    if (layer.ink) {
      for (let y = -1; y <= g.length; y++) {
        for (let x = -1; x <= g[0].length; x++) {
          const inside = y >= 0 && y < g.length && x >= 0 && x < g[0].length && g[y][x] !== '.';
          if (inside) continue;
          const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
            const gx = x + dx;
            const gy = y + dy;
            return gy >= 0 && gy < g.length && gx >= 0 && gx < g[0].length && g[gy][gx] !== '.';
          });
          const px = ox + x;
          const py = oy + y;
          if (near && px >= 0 && py >= 0 && px < FRAME_SIZE && py < FRAME_SIZE && cv[py][px] !== '.') {
            cv[py][px] = 'o';
          }
        }
      }
    }
    for (let y = 0; y < g.length; y++) {
      for (let x = 0; x < g[y].length; x++) {
        const ch = g[y][x];
        if (ch === '.') continue;
        put(ox + x, oy + y, layer.shade && ch !== 'k' ? 'd' : ch);
      }
    }
  }
  return cv;
}

/** Adds the 1-pixel outline around everything painted. */
export function outline(cv: string[][]): string[] {
  const out = cv.map((row) => row.slice());
  for (let y = 0; y < FRAME_SIZE; y++) {
    for (let x = 0; x < FRAME_SIZE; x++) {
      if (cv[y][x] !== '.') continue;
      const touch = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx >= 0 && ny >= 0 && nx < FRAME_SIZE && ny < FRAME_SIZE && cv[ny][nx] !== '.' && cv[ny][nx] !== 'z';
      });
      const touchZ = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx >= 0 && ny >= 0 && nx < FRAME_SIZE && ny < FRAME_SIZE && cv[ny][nx] === 'z';
      });
      if (touch || touchZ) out[y][x] = 'o';
    }
  }
  return out.map((r) => r.join(''));
}

/** Four-legged side view used for standing, walking and running. */
interface QuadLeg {
  g: Grid;
  dx?: number;
  dy?: number;
}

interface QuadOpts {
  tx?: number;
  ty?: number;
  head?: Grid;
  tail?: Grid;
  tailAt?: [number, number];
  /** [hindNear, hindFar, frontFar, frontNear] */
  legs?: [QuadLeg, QuadLeg, QuadLeg, QuadLeg];
  headDy?: number;
}

function quad(o: QuadOpts): Layer[] {
  const tx = o.tx ?? 10;
  const ty = o.ty ?? 17;
  const legs = o.legs ?? [{ g: legDown(7) }, { g: legDown(7) }, { g: legDown(7) }, { g: legDown(7) }];
  const [hn, hf, ff, fn] = legs;
  const leg = (l: QuadLeg, x: number, shade = false): Layer => ({ g: l.g, x: tx + x + (l.dx ?? 0), y: ty + 5 + (l.dy ?? 0), shade });
  const tailAt = o.tailAt ?? [tx - 4, ty - 6];
  return [
    leg(hf, 4, true),
    leg(ff, 7, true),
    { g: o.tail ?? TAIL_A, x: tailAt[0], y: tailAt[1] },
    { g: TORSO, x: tx, y: ty },
    leg(hn, 1),
    leg(fn, 10),
    { g: o.head ?? headVariant('open'), x: tx + 7, y: ty - 5 + (o.headDy ?? 0), ink: true }
  ];
}

function walkLayers(phase: number): Layer[] {
  // Diagonal gait: (hindNear, frontFar) vs (frontNear, hindFar).
  const table: Array<{ a: [number, number]; b: [number, number] }> = [
    { a: [-1, 0], b: [1, 1] },
    { a: [0, 0], b: [1, 0] },
    { a: [1, 1], b: [-1, 0] },
    { a: [1, 0], b: [0, 0] }
  ];
  const { a, b } = table[phase];
  const bob = phase === 1 || phase === 3 ? -1 : 0;
  // Legs grow by the bob so the planted feet stay on the floor while the body rises.
  const mk = (p: [number, number]): QuadLeg => ({ g: legDown(7 - p[1] - bob), dx: p[0] });
  return quad({
    ty: 17 + bob,
    legs: [mk(a), mk(b), mk(a), mk(b)],
    tail: phase % 2 === 0 ? TAIL_A : TAIL_B,
    tailAt: [6, 11 + bob]
  });
}

function walkFrame(phase: number): string[] {
  return render(walkLayers(phase));
}

function runFrame(phase: number): string[] {
  const ty = 20;
  const tx = 11;
  const head = headVariant('happy');
  // 0 extended, 1 gather front, 2 gathered, 3 gather hind
  const L = (g: Grid, x: number, y: number, shade = false): Layer => ({ g, x, y, shade });
  let legs: Layer[];
  if (phase === 0) {
    legs = [
      L(LEG_DIAG_BACK, tx - 2, ty + 4, true),
      L(LEG_DIAG_FWD, tx + 11, ty + 4, true),
      L(LEG_DIAG_BACK, tx - 4, ty + 4),
      L(LEG_DIAG_FWD, tx + 12, ty + 4)
    ];
  } else if (phase === 1) {
    legs = [
      L(legDown(3), tx + 1, ty + 5, true),
      L(LEG_DIAG_FWD, tx + 11, ty + 4, true),
      L(legDown(4), tx + 2, ty + 5),
      L(legDown(3), tx + 9, ty + 5)
    ];
  } else if (phase === 2) {
    legs = [
      L(legDown(3), tx + 3, ty + 5, true),
      L(legDown(3), tx + 7, ty + 5, true),
      L(legDown(3), tx + 4, ty + 5),
      L(legDown(3), tx + 8, ty + 5)
    ];
  } else {
    legs = [
      L(LEG_DIAG_BACK, tx - 2, ty + 4, true),
      L(legDown(3), tx + 8, ty + 5, true),
      L(LEG_DIAG_BACK, tx - 4, ty + 4),
      L(legDown(4), tx + 10, ty + 5)
    ];
  }
  const rise = phase === 2 ? -1 : 0;
  return render([
    legs[0],
    legs[1],
    { g: TAIL_RUN, x: tx - 6, y: ty - 1 + rise },
    { g: TORSO, x: tx, y: ty + rise },
    legs[2],
    legs[3],
    { g: head, x: tx + 8, y: ty - 5 + rise, ink: true }
  ]);
}

function standLayers(tail: Grid, headKind: 'open' | 'blink'): Layer[] {
  return quad({ tail, head: headVariant(headKind) });
}

function standFrame(tail: Grid, headKind: 'open' | 'blink'): string[] {
  return render(standLayers(tail, headKind));
}

// ----- sit / swipe -----

const SIT_TORSO: Grid = [
  '...bbbbbb.',
  '..bmbbbbbb',
  '.bbmbbbbcc',
  '.bbbbmbbcc',
  'bbxxbbbbcc',
  'bbxxbbbbcc',
  'bybbbbbbcc',
  'bbbbbbbbcc',
  'bbbbbbbbbb',
  'dbbbbbbbbd',
  '.dddddddd.'
];

const SIT_TAIL_A: Grid = [
  'tu......',
  'uu......',
  '.u......',
  '.uu.....',
  '..uuuuuu'
];
const SIT_TAIL_B: Grid = [
  '.tu.....',
  '.uu.....',
  '.uu.....',
  '..uu....',
  '..uuuuuu'
];

function sitLayers(tail: Grid, head: Grid, arm?: Layer): Layer[] {
  const tx = 11;
  const ty = 18;
  const layers: Layer[] = [
    { g: tail, x: tx - 7, y: ty + 6 },
    { g: SIT_TORSO, x: tx, y: ty },
    { g: ['ffffff'], x: tx + 3, y: ty + 10 },
    { g: ['.fff'], x: tx + 6, y: ty + 10 }
  ];
  if (arm) layers.push(arm);
  layers.push({ g: head, x: tx + 3, y: ty - 6, ink: true });
  return layers;
}

function sitFrame(tail: Grid, headKind: 'open' | 'blink'): string[] {
  return render(sitLayers(tail, headVariant(headKind)));
}

const ARM_UP: Grid = ['.ff', '.bf', 'bb.', 'bb.'];
const ARM_FWD: Grid = ['..bff', 'bbbff', 'bb...'];

function swipeFrame(phase: number): string[] {
  const tx = 11;
  const ty = 18;
  // The grounded front leg is part of the torso; the swiping arm is drawn over the chest.
  const arm: Layer =
    phase === 0
      ? { g: ARM_UP, x: tx + 9, y: ty + 3, ink: true }
      : phase === 1
        ? { g: ARM_FWD, x: tx + 10, y: ty + 3, ink: true }
        : { g: ARM_UP, x: tx + 10, y: ty + 5, ink: true };
  return render(sitLayers(phase === 1 ? SIT_TAIL_B : SIT_TAIL_A, headVariant(phase === 1 ? 'happy' : 'open'), arm));
}

// ----- lie / sleep -----

const LIE_TORSO: Grid = [
  '...bmbbmbbmb...',
  '..bbmxxmbbmbb..',
  '.bbbmxxmyymbbb.',
  'bbbbxbbbyybxxbb',
  'bbbbbbbbbbbbbbb',
  '.ddddddddddddd.'
];

function lieFrame(tail: Grid, headKind: 'open' | 'blink'): string[] {
  const tx = 10;
  const ty = 23;
  return render([
    { g: tail, x: tx - 6, y: ty + 3 },
    { g: LIE_TORSO, x: tx, y: ty },
    { g: headVariant(headKind), x: tx + 9, y: ty - 3, ink: true },
    { g: ['.bfff', 'fffff'], x: tx + 12, y: ty + 4, ink: true }
  ]);
}

const LIE_TAIL_A: Grid = ['tuuuuuu'];
const LIE_TAIL_B: Grid = ['tuumuuu', '.......'];

const Z_SMALL: Grid = ['zzz', '..z', '.z.', 'z..', 'zzz'];
const Z_BIG: Grid = ['zzzz', '...z', '..z.', '.z..', 'zzzz'];

/** A bread loaf: no limb and no tail on show, only the rump, back and belly. */
const SLEEP_BODY: Grid = [
  '....bbbbbbbb....',
  '..bbmbbmbbmbbb..',
  '.bbbmxxmyymbbbb.',
  'bbbbxxbbyybbbbbb',
  'bbbbbbbbbbbbbbbb',
  'bbbbbbbbbbbbbbbb',
  '.bbbbbbbbbbbbbb.',
  '..dddddddddddd..'
];

/** The head with its eyes shut in the outline colour, so no coat sleeps with bright slits. */
const SLEEP_HEAD: Grid = [
  '.e.....e.',
  'epe...epe',
  'xxbbmbbyy',
  'xxbbgbbyy',
  'bbbgggbbb',
  'boogggoob',
  'bbllpllbb',
  '.bblllbb.'
];

function sleepFrame(phase: number): string[] {
  const tx = 6;
  const breath = phase % 2;
  const layers: Layer[] = [
    // The body breathes by losing its top row; the bottom stays on the floor and the head stays put.
    { g: breath ? SLEEP_BODY.slice(1) : SLEEP_BODY, x: tx, y: 21 + breath },
    { g: SLEEP_HEAD, x: tx + 9, y: 20, ink: true },
    // Tiny paw tips peek out under the chin.
    { g: ['ff.ff'], x: tx + 12, y: 28, ink: true }
  ];
  if (phase === 0) layers.push({ g: Z_SMALL, x: 24, y: 14 });
  else if (phase === 1) layers.push({ g: Z_SMALL, x: 24, y: 13 }, { g: Z_SMALL, x: 20, y: 6 });
  else layers.push({ g: Z_BIG, x: 21, y: 4 }, { g: Z_SMALL, x: 25, y: 11 });
  return render(layers);
}

// ----- jump -----

function jumpFrame(kind: 'up' | 'fall' | 'land'): string[] {
  if (kind === 'up') {
    const tx = 11;
    const ty = 17;
    const L = (g: Grid, x: number, y: number, shade = false): Layer => ({ g, x, y, shade });
    return render([
      L(LEG_DIAG_BACK, tx - 2, ty + 5, true),
      L(LEG_DIAG_FWD, tx + 11, ty + 5, true),
      { g: TAIL_RUN, x: tx - 6, y: ty + 1 },
      { g: TORSO, x: tx, y: ty },
      L(LEG_DIAG_BACK, tx - 4, ty + 5),
      L(LEG_DIAG_FWD, tx + 12, ty + 5),
      { g: headVariant('happy'), x: tx + 8, y: ty - 6, ink: true }
    ]);
  }
  if (kind === 'fall') {
    return render(
      quad({
        ty: 16,
        tx: 10,
        head: headVariant('happy'),
        legs: [{ g: legDown(4), dx: -1 }, { g: legDown(4), dx: -1 }, { g: legDown(4), dx: 1 }, { g: legDown(4), dx: 1 }],
        tail: TAIL_B,
        tailAt: [6, 10]
      })
    );
  }
  // land: crouched, legs bent
  return render(
    quad({
      ty: 23,
      tx: 10,
      head: headVariant('open'),
      headDy: 1,
      legs: [{ g: ['fff'], dx: 0 }, { g: ['fff'], dx: 0 }, { g: ['fff'], dx: 1 }, { g: ['fff'], dx: 1 }],
      tail: TAIL_B,
      tailAt: [6, 17]
    })
  );
}

// ----- wall climbing (cat hugging a wall on its right) -----

/**
 * A floor pose turned onto the wall on the cat's right: the body, legs and tail are rotated a quarter turn
 * anticlockwise, so the cat points up with its paws on the wall, and the head (the last layer) is drawn upright on
 * the shoulders, looking out. The result is moved so the paws touch the wall column and the lowest pixel sits on the
 * floor line. So the climbers walk up and down the wall on the same legs they walk on the floor with.
 */
function wallFrame(layers: Layer[]): string[] {
  const head = layers[layers.length - 1];
  const flat = paint(layers.slice(0, -1));
  const n = FRAME_SIZE;
  const cv = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => flat[x][n - 1 - y]));
  // The head's centre goes where the rotation takes it, nudged towards the wall so it sits on the shoulders.
  const w = head.g[0].length;
  const h = head.g.length;
  const cx = head.x + w / 2;
  const cy = head.y + h / 2;
  paint([{ ...head, x: Math.round(cy - w / 2) + 1, y: Math.round(n - 1 - cx - h / 2) }], cv);
  let maxCol = 0;
  let maxRow = 0;
  cv.forEach((row, y) =>
    row.forEach((ch, x) => {
      if (ch !== '.') {
        maxCol = Math.max(maxCol, x);
        maxRow = Math.max(maxRow, y);
      }
    })
  );
  // (the outline adds one more pixel on every side)
  const dx = CONTENT_MAX_COL - 1 - maxCol;
  const dy = FEET_ROWS - 2 - maxRow;
  const moved = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => cv[y - dy]?.[x - dx] ?? '.'));
  return outline(moved);
}

// ----- hiss (arched back, puffed tail, flat ears, open mouth) -----

/** A head with the ears laid flat, narrowed eyes and an open, hissing mouth; `wide` opens it further. */
function hissHead(wide: boolean): Grid {
  return [
    '.........',
    'eee...eee',
    'xxbbmbbyy',
    'xxbbgbbyy',
    'bbkbgbkbb',
    'bbkgggkbb',
    wide ? 'bbwpppwbb' : 'bblwpwlbb',
    wide ? '.bbpppbb.' : '.bblpllb.'
  ];
}

const ARCH_TORSO: Grid = [
  '.....bmb.....',
  '...bbmbbmb...',
  '..bbmxxmbmb..',
  '.bbmyxxxmybb.',
  '.bbbyxxxbbbb.',
  '.bbbbbbbbbbb.',
  '..bbcccccbb..',
  '...ddddddd...'
];

/** A tail fluffed up like a bottle brush. */
const TAIL_PUFF_A: Grid = [
  '.tt.',
  'tuut',
  'uuuu',
  'umuu',
  'uuuu',
  'uumu',
  'uuuu',
  '.uuu',
  '..uu'
];
const TAIL_PUFF_B: Grid = [
  '.t.t',
  'tutt',
  'uuuu',
  'uumu',
  'uuuu',
  'umuu',
  'uuuu',
  'uuu.',
  'uu..'
];

function hissFrame(phase: number): string[] {
  const tx = 8;
  const ty = 16 - phase; // the back rises a little with every hiss
  const legH = 28 - (ty + 8) + 1;
  return render([
    { g: legDown(legH), x: tx + 2, y: ty + 8, shade: true },
    { g: legDown(legH), x: tx + 9, y: ty + 8, shade: true },
    { g: phase === 0 ? TAIL_PUFF_A : TAIL_PUFF_B, x: tx - 3, y: ty - 3 },
    { g: ARCH_TORSO, x: tx, y: ty },
    { g: legDown(legH), x: tx + 1, y: ty + 8 },
    { g: legDown(legH), x: tx + 8, y: ty + 8 },
    { g: hissHead(phase === 1), x: tx + 10, y: ty + 2, ink: true }
  ]);
}

// ----- fight cloud: a tumbling ball of dust with paws, tails and stars poking out -----

function fightFrame(phase: number): string[] {
  const cx = 16;
  const cy = 22;
  const lowest = FEET_ROWS - 2; // the dust rests on the floor
  const turn = (phase * Math.PI) / 2;
  const cv: string[][] = Array.from({ length: FRAME_SIZE }, () => Array<string>(FRAME_SIZE).fill('.'));
  const put = (x: number, y: number, ch: string): void => {
    // (clipped so that the outline stays inside the columns the cats use)
    if (x >= CONTENT_MIN_COL + 1 && x <= CONTENT_MAX_COL - 1 && y >= 1 && y <= lowest) cv[y][x] = ch;
  };
  // The dust ball: a lumpy disc with swirling shade streaks that turn from frame to frame.
  for (let y = 0; y < FRAME_SIZE; y++) {
    for (let x = 0; x < FRAME_SIZE; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.sqrt(dx * dx + dy * dy);
      const ang = Math.atan2(dy, dx);
      const limit = 7.2 + 1.1 * Math.cos(3 * ang + turn) + 0.7 * Math.cos(5 * ang - 2 * turn);
      if (r <= limit) {
        const band = Math.floor((ang + r * 0.5 + turn) / (Math.PI / 3));
        put(x, y, ((band % 2) + 2) % 2 === 0 ? 'a' : 'h');
      }
    }
  }
  const polar = (angle: number, radius: number): [number, number] => [Math.round(cx + Math.cos(angle) * radius), Math.round(cy + Math.sin(angle) * radius)];
  const blob = (x: number, y: number, ch: string): void => {
    put(x, y, ch);
    put(x + 1, y, ch);
    put(x, y + 1, ch);
    put(x + 1, y + 1, ch);
  };
  // One cat's paw and tail poke out of the cloud (the other cat is this one mirrored).
  const pawAngle = turn + 3.6;
  for (let k = 0; k < 5; k++) {
    const [x, y] = polar(pawAngle, 5 + k);
    blob(x, y, k < 3 ? 'b' : 'f');
  }
  const tailAngle = turn + 5.3;
  for (let k = 0; k < 6; k++) {
    const [x, y] = polar(tailAngle + Math.sin(k * 0.9) * 0.28, 6 + k);
    put(x, y, k >= 4 ? 't' : k % 3 === 2 ? 'm' : 'u');
    put(x + 1, y, k >= 4 ? 't' : 'u');
  }
  // Little stars (sparkles) that jump around.
  for (const [angle, radius] of [[turn + 0.4, 10], [turn + 2.5, 9]] as const) {
    const [x, y] = polar(angle, radius);
    put(x, y, 'j');
    put(x - 1, y, 'j');
    put(x + 1, y, 'j');
    put(x, y - 1, 'j');
    put(x, y + 1, 'j');
  }
  return render([{ g: cv.map((r) => r.join('')), x: 0, y: 0 }]);
}

// ----- the lucky cat: a wanderer stops, turns to face front, flashes gold and beckons -----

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

/** A limb: a thick line through the points, drawn on a canvas. */
function limb(cv: string[][], pts: Array<[number, number]>, ch: string, thick = 2): void {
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

/** A full-frame layer made by drawing on a blank canvas (for limbs that are easier to draw as lines). */
function drawLayer(draw: (cv: string[][]) => void, o: Partial<Layer> = {}): Layer {
  const cv = blankCanvas();
  draw(cv);
  return { g: cv.map((r) => r.join('')), x: 0, y: 0, ...o };
}

/** Big round head seen from the front, 12 x 11: ears with pink insides, patches (x, y), forehead stripes (m), blaze (g), muzzle (l). `happy` shuts the eyes. */
function frontHead(happy: boolean): Grid {
  const g = [
    '.ee......ee.',
    'eppe....eppe',
    'epxbbmbbbype',
    'xxxbbmbbbbyy',
    'xxbbbggbbbyy',
    'bbwkbggbwkbb',
    'bbkkbggbkkbb',
    'bbbllppllbbb',
    'bbblobbolbbb',
    '.bbbboobbbb.',
    '..bbbbbbbb..'
  ];
  if (happy) {
    g[5] = 'bbbobggbobbb';
    g[6] = 'bboboggobobb';
  }
  return g;
}

/** Upright bean body seen from the front, 14 x 13. */
const FRONT_BODY: Grid = [
  '....bbbbbb....',
  '..bbbbbbbbbb..',
  '.bxxbbbbbbbbb.',
  '.bxxbbbbbbbbb.',
  'bbbbccccccbbbb',
  'bbbccccccccbbb',
  'bbbcccccccyybb',
  'bbbccccccccyyb',
  'bbbccccccccbbb',
  'bbbbccccccbbbb',
  '.bbbbccccbbbb.',
  '.bbbbbbbbbbbb.',
  'ffffddddddffff'
];

/** The gold bell (suzu) and the koban coin. */
const BELL: Grid = ['.jj.', 'jHjj', 'jjjj', '.oo.'];
const KOBAN: Grid = ['.jjj.', 'jjjjj', 'jIIIj', 'jjjjj', 'jjIjj', '.jjj.'];

/** An arm resting at the side with a round paw; `x` is its column. */
function restArm(x: number): Layer {
  return drawLayer(
    (cv) => {
      limb(cv, [[x, 19], [x, 23]], 'b', 3);
      stamp(cv, ['.ff.', 'ffff', 'ffff'], x + 1, 24);
    },
    { ink: true }
  );
}

/** The raised arm: short, bowing out from the shoulder in one smooth curve. */
const CURVE_ARM: Grid = [
  '....fffd.',
  '....ffffd',
  '....ffffd',
  '...fffffd',
  '..fffffd.',
  '.fffffd..',
  'ffffffd..',
  'ffffdd...'
];

/** The round paw beside the ear per beckon pose: 0 up, 1 folding at the fingertips, 2 folded down. */
const CURVE_PAW: ReadonlyArray<{ x: number; y: number; g: Grid }> = [
  { x: 21, y: 8, g: ['..fff..', '.Hffffd', 'HfGGGfd', 'ffGGGfd', '.fffffd', '..ffdd.'] },
  { x: 21, y: 9, g: ['..ddd..', '.Hffffd', 'HfGGffd', '.fffffd', '..ffdd.'] },
  { x: 21, y: 10, g: ['..fff..', '.Hffffd', 'Hfffffd', 'fdfdfdd', '..ffdd.'] }
];

/** The whole picture in gold tones: fur gold, light parts pale gold, shade dark gold. Eyes and ear insides turn dark, the outline stays. */
function goldify(frame: string[]): string[] {
  const map: Record<string, string> = { b: 'j', c: 'H', d: 'G', f: 'j', e: 'j', m: 'G', x: 'j', y: 'j', g: 'H', l: 'H', t: 'j', u: 'j', w: 'H', k: 'o', p: 'G' };
  return frame.map((r) => [...r].map((ch) => map[ch] ?? ch).join(''));
}

/** Sitting up facing front in the cat's own coat: red collar, gold bell, a paw on each side. */
function frontSitFrame(): string[] {
  return render([
    { g: ['..tt', '.tuu', 'tuu.', 'uuu.', 'uuuu'], x: 20, y: 24 },
    { g: FRONT_BODY, x: 6, y: 16 },
    { g: ['RRRRRRRRRR', '.RRRRRRRR.'], x: 8, y: 18 },
    { g: BELL, x: 11, y: 20, ink: true },
    restArm(4),
    restArm(19),
    { g: frontHead(false), x: 7, y: 7, ink: true }
  ]);
}

/** Halfway through turning from the side sit to the front sit. */
function frontTurnFrame(): string[] {
  return render([
    { g: ['tu.....', 'uu.....', '.u.....', '.uu....', '..uuuu'], x: 4, y: 24 },
    { g: FRONT_BODY.map((r) => r.slice(2, 12)), x: 8, y: 16 },
    { g: ['.RRRRRRRR.', '..RRRRRR..'], x: 8, y: 18 },
    { g: BELL, x: 11, y: 20, ink: true },
    { g: ['ff', 'ff'], x: 8, y: 26, ink: true },
    { g: frontHead(false), x: 7, y: 7, ink: true }
  ]);
}

/** The front sit in gold, with little plus-shaped twinkles around the cat when `sparkles`. */
function goldSitFrame(sparkles: boolean): string[] {
  const gold = goldify(frontSitFrame());
  if (!sparkles) return gold;
  const cv = gold.map((r) => [...r]);
  for (const [x, y] of [[4, 8], [27, 14], [24, 5]]) {
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) cv[y + dy][x + dx] = 'j';
  }
  return cv.map((r) => r.join(''));
}

/** The lucky gold cat sitting up, a koban in its left paw and the right paw at rest (`pose` undefined) or raised (0, 1, 2). */
function luckyFrame(pose?: number): string[] {
  const layers: Layer[] = [
    { g: FRONT_BODY, x: 6, y: 16 },
    { g: ['RRRRRRRRRR', '.RRRRRRRR.'], x: 8, y: 18 },
    { g: BELL, x: 11, y: 20, ink: true },
    { g: KOBAN, x: 8, y: 23, ink: true },
    restArm(4)
  ];
  if (pose === undefined) {
    layers.push(restArm(19));
  } else {
    const paw = CURVE_PAW[pose];
    layers.push({ g: CURVE_ARM, x: 19, y: 14, ink: true }, { g: paw.g, x: paw.x, y: paw.y, ink: true });
  }
  layers.push({ g: frontHead(true), x: 7, y: 7, ink: true });
  return goldify(render(layers));
}

// ---------------------------------------------------------------------------------------------
// Frames and animations
// ---------------------------------------------------------------------------------------------

const FRAMES: Record<string, string[]> = {
  standA: standFrame(TAIL_A, 'open'),
  standB: standFrame(TAIL_B, 'open'),
  standBlink: standFrame(TAIL_A, 'blink'),
  sitA: sitFrame(SIT_TAIL_A, 'open'),
  sitB: sitFrame(SIT_TAIL_B, 'open'),
  sitBlink: sitFrame(SIT_TAIL_A, 'blink'),
  walk0: walkFrame(0),
  walk1: walkFrame(1),
  walk2: walkFrame(2),
  walk3: walkFrame(3),
  run0: runFrame(0),
  run1: runFrame(1),
  run2: runFrame(2),
  run3: runFrame(3),
  jumpUp: jumpFrame('up'),
  jumpFall: jumpFrame('fall'),
  jumpLand: jumpFrame('land'),
  lieA: lieFrame(LIE_TAIL_A, 'open'),
  lieB: lieFrame(LIE_TAIL_B, 'open'),
  lieBlink: lieFrame(LIE_TAIL_A, 'blink'),
  sleep0: sleepFrame(0),
  sleep1: sleepFrame(1),
  sleep2: sleepFrame(2),
  swipe0: swipeFrame(0),
  swipe1: swipeFrame(1),
  swipe2: swipeFrame(2),
  hiss0: hissFrame(0),
  hiss1: hissFrame(1),
  fight0: fightFrame(0),
  fight1: fightFrame(1),
  fight2: fightFrame(2),
  fight3: fightFrame(3),
  beckonTurn: frontTurnFrame(),
  beckonSit: frontSitFrame(),
  beckonSitGold: goldSitFrame(false),
  beckonSitFlash: goldSitFrame(true),
  beckonRest: luckyFrame(),
  beckon0: luckyFrame(0),
  beckon1: luckyFrame(1),
  beckon2: luckyFrame(2)
};
// Climbing is walking on the wall; hanging on it is standing on it.
FRAMES.climb0 = wallFrame(walkLayers(0));
FRAMES.climb1 = wallFrame(walkLayers(1));
FRAMES.climb2 = wallFrame(walkLayers(2));
FRAMES.climb3 = wallFrame(walkLayers(3));
FRAMES.grab0 = wallFrame(standLayers(TAIL_A, 'open'));
FRAMES.grab1 = wallFrame(standLayers(TAIL_A, 'blink'));
FRAMES.grab2 = wallFrame(standLayers(TAIL_B, 'open'));

export type AnimName =
  | 'idle'
  | 'sit'
  | 'lie'
  | 'sleep'
  | 'swipe'
  | 'walk'
  | 'run'
  | 'jump'
  | 'fall'
  | 'land'
  | 'climb'
  | 'grab'
  | 'hiss'
  | 'fight';

export interface Animation {
  frames: readonly string[];
  fps: number;
}

export const ANIMATIONS: Readonly<Record<AnimName, Animation>> = {
  idle: { frames: ['standA', 'standA', 'standA', 'standB', 'standB', 'standB', 'standBlink', 'standA'], fps: 3 },
  sit: { frames: ['sitA', 'sitA', 'sitA', 'sitB', 'sitB', 'sitB', 'sitBlink', 'sitA'], fps: 3 },
  lie: { frames: ['lieA', 'lieA', 'lieA', 'lieB', 'lieB', 'lieBlink', 'lieA', 'lieA'], fps: 2 },
  sleep: { frames: ['sleep0', 'sleep0', 'sleep1', 'sleep1', 'sleep2', 'sleep2'], fps: 2 },
  swipe: { frames: ['swipe0', 'swipe1', 'swipe0', 'swipe1', 'swipe2'], fps: 5 },
  walk: { frames: ['walk0', 'walk1', 'walk2', 'walk3'], fps: 6 },
  run: { frames: ['run0', 'run1', 'run2', 'run3'], fps: 10 },
  jump: { frames: ['jumpUp'], fps: 1 },
  fall: { frames: ['jumpFall'], fps: 1 },
  land: { frames: ['jumpLand'], fps: 1 },
  climb: { frames: ['climb0', 'climb1', 'climb2', 'climb3'], fps: 6 },
  grab: { frames: ['grab0', 'grab0', 'grab1', 'grab0', 'grab2'], fps: 3 },
  hiss: { frames: ['hiss0', 'hiss0', 'hiss1', 'hiss0', 'hiss1', 'hiss1'], fps: 4 },
  fight: { frames: ['fight0', 'fight1', 'fight2', 'fight3'], fps: 8 }
};

export const ANIM_NAMES = Object.keys(ANIMATIONS) as AnimName[];

/** Names of all distinct frames (for tests and tooling). */
export function frameNames(): string[] {
  return Object.keys(FRAMES);
}

/** The raw frame grid (with outline, still in palette characters). */
export function frameGrid(name: string): readonly string[] {
  const g = FRAMES[name];
  if (!g) {
    throw new Error(`unknown frame ${name}`);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Yarn ball
// ---------------------------------------------------------------------------------------------

export const YARN_SIZE = 9;

function yarnGrid(phase: number): string[] {
  // A disc with diagonal winding bands; the band angle turns with the phase so it looks like it rolls.
  const theta = (phase * Math.PI) / 4 + 0.35;
  const c = (YARN_SIZE - 1) / 2;
  const rows: string[] = [];
  for (let y = 0; y < YARN_SIZE; y++) {
    let row = '';
    for (let x = 0; x < YARN_SIZE; x++) {
      const dx = x - c;
      const dy = y - c;
      if (dx * dx + dy * dy > 4.6 * 4.6) {
        row += '.';
        continue;
      }
      const d = dx * Math.cos(theta) + dy * Math.sin(theta);
      const band = (((Math.floor(d / 1.5 + 8) % 4) + 4) % 4);
      row += band === 0 ? 'q' : band === 2 ? 's' : 'r';
    }
    rows.push(row);
  }
  return rows;
}

export const YARN_FRAME_COUNT = 4;

/** Yarn ball frame grid, with outline, in a (YARN_SIZE+2) square. */
export function yarnFrameGrid(phase: number): string[] {
  const g = yarnGrid(((phase % 4) + 4) % 4);
  const n = YARN_SIZE + 2;
  const cv: string[][] = Array.from({ length: n }, () => Array<string>(n).fill('.'));
  for (let y = 0; y < YARN_SIZE; y++) {
    for (let x = 0; x < YARN_SIZE; x++) {
      cv[y + 1][x + 1] = g[y][x];
    }
  }
  const out = cv.map((r) => r.slice());
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (cv[y][x] !== '.') continue;
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => cv[y + dy]?.[x + dx] !== undefined && cv[y + dy][x + dx] !== '.')) {
        out[y][x] = 'o';
      }
    }
  }
  return out.map((r) => r.join(''));
}

export function yarnColorFor(colorIndex: number, ch: string): string | undefined {
  const c = YARN_COLORS[((Math.floor(colorIndex) % YARN_COLORS.length) + YARN_COLORS.length) % YARN_COLORS.length];
  if (ch === 'r') return c.base;
  if (ch === 'q') return c.dark;
  if (ch === 's') return c.light;
  if (ch === 'o') return '#1a1018';
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** RGBA pixels (FRAME_SIZE x FRAME_SIZE) of one frame, ready for `new ImageData(data, w, h)`. */
export function frameRgba(coat: Coat | string | number, frame: string): RgbaImage {
  return gridRgba(frameGrid(frame), (ch) => colorFor(resolveCoat(coat), ch));
}

export function yarnRgba(colorIndex: number, phase: number): RgbaImage {
  return gridRgba(yarnFrameGrid(phase), (ch) => yarnColorFor(colorIndex, ch));
}

export function gridRgba(grid: readonly string[], color: (ch: string) => string | undefined): RgbaImage {
  const height = grid.length;
  const width = grid[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = color(grid[y][x]);
      if (!c) continue;
      const [r, g, b] = hexToRgb(c);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Pixel runs of a grid as an SVG path per colour (horizontal runs merged). */
function gridPaths(grid: readonly string[], color: (ch: string) => string | undefined): string {
  const byColor = new Map<string, string[]>();
  for (let y = 0; y < grid.length; y++) {
    let x = 0;
    while (x < grid[y].length) {
      const c = color(grid[y][x]);
      if (!c) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < grid[y].length && color(grid[y][end]) === c) end++;
      const list = byColor.get(c) ?? [];
      list.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
      byColor.set(c, list);
      x = end;
    }
  }
  return [...byColor.entries()].map(([c, runs]) => `<path fill="${c}" d="${runs.join('')}"/>`).join('');
}

export interface CatSvgOptions {
  coat: Coat | string | number;
  anim: AnimName;
  /** Pixels per sprite pixel (default 4). */
  scale?: number;
  /** Draw the cat facing left. */
  flip?: boolean;
}

/**
 * Builds a standalone, self-animating SVG for one animation: every frame is a group of crisp
 * pixel paths and SMIL discrete animation switches between them. No scripts, no CSS.
 */
export function buildCatSvg(o: CatSvgOptions): string {
  const coat = resolveCoat(o.coat);
  const anim = ANIMATIONS[o.anim];
  const scale = o.scale ?? 4;
  const size = FRAME_SIZE * scale;
  const groups = frameGroups(anim.frames, anim.fps, (name) => gridPaths(frameGrid(name), (ch) => colorFor(coat, ch)));
  const inner = o.flip ? `<g transform="translate(${FRAME_SIZE} 0) scale(-1 1)">${groups}</g>` : groups;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${FRAME_SIZE} ${FRAME_SIZE}" shape-rendering="crispEdges">` +
    inner +
    `</svg>`
  );
}

/**
 * One <g> per DISTINCT frame, switched with SMIL discrete `visibility` animation following the
 * frame sequence (repeated frames in a sequence share one group). A single frame needs no animation.
 */
function frameGroups(frames: readonly string[], fps: number, paint: (frame: string) => string): string {
  const n = frames.length;
  const dur = Math.round((n / fps) * 10000) / 10000;
  const times = frames.map((_, i) => String(Math.round((i / n) * 10000) / 10000)).join(';');
  const distinct = [...new Set(frames)];
  return distinct
    .map((name) => {
      const paths = paint(name);
      if (distinct.length === 1) {
        return `<g>${paths}</g>`;
      }
      const values = frames.map((f) => (f === name ? 'visible' : 'hidden')).join(';');
      return (
        `<g visibility="${frames[0] === name ? 'visible' : 'hidden'}">${paths}` +
        `<animate attributeName="visibility" calcMode="discrete" values="${values}" keyTimes="${times}" dur="${dur}s" repeatCount="indefinite"/></g>`
      );
    })
    .join('');
}

// ---------------------------------------------------------------------------------------------
// Building blocks for scenes (many cats in one SVG, see catScene.ts)
// ---------------------------------------------------------------------------------------------

/** Characters that get a CSS variable / class in scene sprites (everything except transparent). */
const SCENE_CHARS = PALETTE_CHARS.replace('.', '').replace(/[RGHI]/g, '');

/**
 * The colours only the lucky gold cat uses (red collar, two golds, koban ink). They are the same for every coat, so a
 * scene that shows the lucky cat declares them once, as fixed fills (`sceneStyle(true)`), and every other scene is
 * left exactly as it was.
 */
const LUCKY_CHARS = 'RGHI';

/** Whether a strip cell is painted with the lucky cat's colours (and its scene needs `sceneStyle(true)`). */
export function needsLuckyStyle(cell: string): boolean {
  return !CHASE_CELLS.includes(cell) && [...frameGrid(cell).join('')].some((ch) => LUCKY_CHARS.includes(ch));
}

/**
 * Animation clock of scenes: every scene frame rate divides it, so all changes of a scene happen on the same
 * ticks and the overlay repaints at most this many times per second (8 suits pixel art and is cheap).
 */
export const SCENE_TICK_HZ = 8;

/** Frame rates of the animations when played in a scene (each divides SCENE_TICK_HZ). */
export const SCENE_FPS: Readonly<Record<AnimName, number>> = {
  idle: 4,
  sit: 4,
  lie: 2,
  sleep: 2,
  swipe: 4,
  walk: 4,
  run: 8,
  jump: 1,
  fall: 1,
  land: 1,
  climb: 4,
  grab: 4,
  hiss: 4,
  fight: 8
};

// ---------------------------------------------------------------------------------------------
// The beckon: a wanderer stops, sits up facing front, flashes lucky gold, beckons three times, goes back to its coat
// and walks on. It is a sequence of frames played once, not a looping animation (see ANIMATIONS).
// ---------------------------------------------------------------------------------------------

/** Frames per second of the beckon sequence where the display can show it exactly (the break tab). */
export const BECKON_FPS = 5;

/** Standing, sitting, the half turn, the front sit in the coat, the gold flash with sparkles, in gold, and the gold cat at rest. */
const BECKON_ENTER: readonly string[] = ['standA', 'sitA', 'beckonTurn', 'beckonSit', 'beckonSitFlash', 'beckonSitGold', 'beckonRest'];
/** One beckon: paw up, the fingertips folding down, folded, and back up again. */
const BECKON_WAVE: readonly string[] = ['beckon0', 'beckon1', 'beckon2', 'beckon1'];
/** How many times the cat beckons. */
export const BECKON_WAVES = 3;

/** The whole sequence at BECKON_FPS: the way in, three beckons, and the way back out (the way in in reverse). */
export const BECKON_FRAMES: readonly string[] = [
  ...BECKON_ENTER,
  ...Array.from({ length: BECKON_WAVES }, () => BECKON_WAVE).flat(),
  ...[...BECKON_ENTER].reverse()
];

/** Seconds the sequence takes in the break tab. */
export const BECKON_SECONDS = BECKON_FRAMES.length / BECKON_FPS;

/** The frames drawn facing front are never mirrored, whichever way the cat was walking (the raised paw stays on the right). */
export function isBeckonFront(frame: string): boolean {
  return frame.startsWith('beckon') && frame !== 'beckonTurn';
}

/**
 * The same sequence on the scene clock (SCENE_TICK_HZ = 8, which 5 fps does not divide): the way in and out show
 * each frame for two ticks (4 fps), and a beckon is two ticks up, one folding, two folded, one folding, so it takes
 * 6 ticks (0.75 s, about 5.3 fps; the exact 5 fps would be 0.8 s). The frame to show at every tick of the sequence.
 */
export const BECKON_SCENE_FRAMES: readonly string[] = ((): string[] => {
  const twice = (frames: readonly string[]): string[] => frames.flatMap((f) => [f, f]);
  const wave = BECKON_WAVE.flatMap((f, i) => (i % 2 === 0 ? [f, f] : [f]));
  return [...twice(BECKON_ENTER), ...Array.from({ length: BECKON_WAVES }, () => wave).flat(), ...twice([...BECKON_ENTER].reverse())];
})();

/** Seconds the sequence takes in a scene (a whole number of ticks). */
export const BECKON_SCENE_SECONDS = BECKON_SCENE_FRAMES.length / SCENE_TICK_HZ;

/** `<style>` that paints classed sprite pixels from per-instance CSS variables (--b, --d, ..., --yr for yarn). */
export function sceneStyle(lucky = false): string {
  const cat = [...SCENE_CHARS].map((c) => `.c${c}{fill:var(--${c})}`);
  if (lucky) cat.push(...[...LUCKY_CHARS].map((c) => `.c${c}{fill:${colorFor(COATS[0], c)}}`));
  const yarn = ['r', 'q', 's', 'o'].map((c) => `.y${c}{fill:var(--y${c})}`);
  return `<style>${cat.join('')}${yarn.join('')}</style>`;
}

/** Inline style declaring the CSS variables of a coat (set it on any ancestor of a sprite `<use>`). */
export function coatVars(coat: Coat | string | number): string {
  const c = resolveCoat(coat);
  return [...SCENE_CHARS]
    .map((ch) => {
      const col = colorFor(c, ch);
      return col ? `--${ch}:${col}` : '';
    })
    .filter(Boolean)
    .join(';');
}

/** Inline style declaring the CSS variables of a yarn ball colour (`--yr`, `--yq`, `--ys`, `--yo`). */
export function yarnVars(colorIndex: number): string {
  return ['r', 'q', 's', 'o'].map((ch) => `--y${ch}:${yarnColorFor(colorIndex, ch)}`).join(';');
}

/** Pixel runs as one path per palette character, painted by the `.<prefix><char>` classes. */
export function classedPaths(grid: readonly string[], prefix: string): string {
  const byChar = new Map<string, string[]>();
  for (let y = 0; y < grid.length; y++) {
    let x = 0;
    while (x < grid[y].length) {
      const ch = grid[y][x];
      if (ch === '.') {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < grid[y].length && grid[y][end] === ch) end++;
      const list = byChar.get(ch) ?? [];
      list.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
      byChar.set(ch, list);
      x = end;
    }
  }
  return [...byChar.entries()].map(([ch, runs]) => `<path class="${prefix}${ch}" d="${runs.join('')}"/>`).join('');
}

/** Cells of a scene's sprite strip: every frame, plus `chase0..3` (running with a yarn ball in front). */
export const CHASE_CELLS: readonly string[] = ['chase0', 'chase1', 'chase2', 'chase3'];

export function isCell(name: string): boolean {
  return CHASE_CELLS.includes(name) || frameNames().includes(name);
}

/**
 * The art of one strip cell (a FRAME_SIZE square), painted by the `.c<char>` / `.y<char>` classes. Recolour it by
 * setting coatVars()/yarnVars() on an ancestor of the `<use>` that instances it.
 */
export function cellMarkup(cell: string): string {
  const k = CHASE_CELLS.indexOf(cell);
  if (k < 0) {
    return classedPaths(frameGrid(cell), 'c');
  }
  const ball = `<g transform="translate(${CONTENT_MAX_COL + 3} ${FEET_ROWS - YARN_SIZE - 2})">${classedPaths(yarnFrameGrid(k), 'y')}</g>`;
  return classedPaths(frameGrid(`run${k}`), 'c') + ball;
}

export interface YarnSvgOptions {
  colorIndex?: number;
  scale?: number;
}

/** Standalone rolling yarn ball SVG (4 frames, SMIL discrete). */
export function buildYarnSvg(o: YarnSvgOptions = {}): string {
  const scale = o.scale ?? 4;
  const n = YARN_SIZE + 2;
  const groups = [0, 1, 2, 3]
    .map((i) => {
      const paths = gridPaths(yarnFrameGrid(i), (ch) => yarnColorFor(o.colorIndex ?? 0, ch));
      const values = [0, 1, 2, 3].map((j) => (j === i ? 'visible' : 'hidden')).join(';');
      return (
        `<g visibility="${i === 0 ? 'visible' : 'hidden'}">${paths}` +
        `<animate attributeName="visibility" calcMode="discrete" values="${values}" keyTimes="0;0.25;0.5;0.75" dur="0.5s" repeatCount="indefinite"/></g>`
      );
    })
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n * scale}" height="${n * scale}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">` +
    groups +
    `</svg>`
  );
}

/** `data:` URI for an SVG string, usable as an <img> source or editor decoration image. */
export function svgToDataUri(svg: string): string {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
