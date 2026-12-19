import * as assert from 'assert';
import * as crypto from 'crypto';
import { CONTENT_MAX_COL, CONTENT_MIN_COL, FEET_ROWS, FRAME_SIZE, frameNames, SCENE_TICK_HZ } from '../../catArt';
import {
  pickAction,
  VISITOR_ACTIONS,
  VISITOR_ANIMATIONS,
  VISITOR_LOOPS,
  VISITOR_PALETTE,
  visitorCellMarkup,
  visitorCycleSeconds,
  visitorFrameGrid,
  visitorFrameNames,
  visitorRgba,
  visitorStyle,
  VisitorAction
} from '../../visitorArt';

/**
 * The approved artwork, pinned: the first 12 hex digits of the SHA-1 of every frame (its 32 rows joined by newlines).
 * They were taken from the approved mockup's rendered frames, not from this code, so a change to the art, the parts
 * or the outline step shows up here.
 */
const APPROVED: Record<string, string> = {
  rabbitClover0: 'a98ac64c3e96',
  rabbitClover1: '280ac3245602',
  rabbitClover2: 'd312f9a4334e',
  rabbitClover3: '3d905fc1b5c6',
  rabbitDig0: '6d1b0359b1c8',
  rabbitDig1: '3e82f228475a',
  rabbitDig2: '42b52b7246ea',
  rabbitDig3: '94d3ba0cb683',
  rabbitDig4: 'db387594f59b',
  rabbitDig5: 'f33afc70139f',
  rabbitDig6: '2f25f67cd650',
  rabbitHop0: '71377854d1e0',
  rabbitHop1: '011d106bd979',
  rabbitHop2: 'cf7a62ce75f8',
  rabbitHop3: '98df8d6a5498',
  rabbitMunch0a: '5e451f05485e',
  rabbitMunch0b: 'fbade7ffaf00',
  rabbitMunch1a: 'e9ed07619483',
  rabbitMunch1b: '9e78eb279b1f',
  rabbitMunch2a: '404b4919c460',
  rabbitMunch2b: '62479b94f944',
  rabbitMunch3a: '4a16d3d0d912',
  rabbitMunch3b: 'fe7f9658da19',
  rabbitPeek0: '3ad9bf9eb3a3',
  rabbitPeek1: 'bc042e4e54fb',
  rabbitPeek2: '876a535278b9',
  rabbitPeek3: '36bf3a0eafb1',
  rabbitSit0: 'b6ebc569ae5c',
  rabbitSit1: '1482f3e76f5c',
  rabbitSit2: '954952c8bcdb',
  rabbitSit3: '8566cba84142',
  rabbitSit4: '69735d052744',
  rabbitThump0: '59fc98fdd4a1',
  rabbitThump1: '908e52ab17b2',
  rabbitThump2: '02b7166e0d6d',
  rabbitZoom0: '85585a545eec',
  rabbitZoom1: '8828b6651701',
  rabbitZoom2: '85585a545eec'
};

/** What the approved mockup played, per action: frame order and frames per second. */
const APPROVED_ANIMATIONS: Record<VisitorAction, { frames: string[]; fps: number }> = {
  sit: { frames: ['rabbitSit0', 'rabbitSit0', 'rabbitSit1', 'rabbitSit0', 'rabbitSit2', 'rabbitSit0', 'rabbitSit3', 'rabbitSit0', 'rabbitSit4', 'rabbitSit0'], fps: 3 },
  hop: { frames: ['rabbitHop0', 'rabbitHop1', 'rabbitHop2', 'rabbitHop3'], fps: 6 },
  peek: { frames: ['rabbitPeek0', 'rabbitPeek0', 'rabbitPeek1', 'rabbitPeek0', 'rabbitPeek2', 'rabbitPeek2', 'rabbitPeek0', 'rabbitPeek3'], fps: 3 },
  munch: { frames: ['rabbitMunch0a', 'rabbitMunch0b', 'rabbitMunch0a', 'rabbitMunch1b', 'rabbitMunch1a', 'rabbitMunch1b', 'rabbitMunch2a', 'rabbitMunch2b', 'rabbitMunch2a', 'rabbitMunch3b', 'rabbitMunch3a', 'rabbitMunch3b'], fps: 4 },
  dig: { frames: ['rabbitDig0', 'rabbitDig1', 'rabbitDig0', 'rabbitDig1', 'rabbitDig2', 'rabbitDig3', 'rabbitDig4', 'rabbitDig4', 'rabbitDig5', 'rabbitDig6', 'rabbitDig6'], fps: 4 },
  thump: { frames: ['rabbitThump0', 'rabbitThump1', 'rabbitThump2', 'rabbitThump1', 'rabbitThump0', 'rabbitThump0'], fps: 6 },
  clover: { frames: ['rabbitClover0', 'rabbitClover1', 'rabbitClover2', 'rabbitClover3', 'rabbitClover2', 'rabbitClover1'], fps: 5 },
  zoom: { frames: ['rabbitZoom0', 'rabbitZoom1', 'rabbitZoom2', 'rabbitZoom1'], fps: 10 }
};

/** Frames that are in the air (or rearing up) on purpose: their lowest painted row is above the floor row. */
const AIRBORNE = ['rabbitHop2', 'rabbitThump0', 'rabbitZoom1'];
/** Sparkles, dust, flying dirt and their outline may float apart from the body. */
const EFFECT = new Set('jhaiIo');

function painted(grid: readonly string[]): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  grid.forEach((row, y) => [...row].forEach((ch, x) => ch !== '.' && out.push([x, y, ch])));
  return out;
}

/** The 8-connected groups of painted pixels (their characters), biggest first. */
function components(grid: readonly string[]): string[][] {
  const seen = new Set<string>();
  const comps: string[][] = [];
  for (const [x, y] of painted(grid)) {
    if (seen.has(`${x},${y}`)) continue;
    const stack: Array<[number, number]> = [[x, y]];
    seen.add(`${x},${y}`);
    const cells: string[] = [];
    while (stack.length) {
      const [cx, cy] = stack.pop() as [number, number];
      cells.push(grid[cy][cx]);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!seen.has(`${nx},${ny}`) && grid[ny]?.[nx] !== undefined && grid[ny][nx] !== '.') {
            seen.add(`${nx},${ny}`);
            stack.push([nx, ny]);
          }
        }
      }
    }
    comps.push(cells);
  }
  return comps.sort((a, b) => b.length - a.length);
}

describe('visitor art', () => {
  it('has exactly the approved frames, pixel for pixel', () => {
    assert.deepStrictEqual(visitorFrameNames().sort(), Object.keys(APPROVED).sort());
    for (const [name, sha] of Object.entries(APPROVED)) {
      const got = crypto.createHash('sha1').update(visitorFrameGrid(name).join('\n')).digest('hex').slice(0, 12);
      assert.strictEqual(got, sha, `frame ${name} differs from the approved artwork`);
    }
  });

  it('plays the approved frame order and speed for each of the eight actions, and no other action', () => {
    assert.deepStrictEqual([...VISITOR_ACTIONS].sort(), ['clover', 'dig', 'hop', 'munch', 'peek', 'sit', 'thump', 'zoom']);
    for (const action of VISITOR_ACTIONS) {
      assert.deepStrictEqual([...VISITOR_ANIMATIONS[action].frames], APPROVED_ANIMATIONS[action].frames, action);
      assert.strictEqual(VISITOR_ANIMATIONS[action].fps, APPROVED_ANIMATIONS[action].fps, action);
    }
    assert.deepStrictEqual(Object.keys(VISITOR_ANIMATIONS).sort(), [...VISITOR_ACTIONS].sort());
  });

  it('draws no frame of the actions that were not approved (groom, flop, sleep, binky)', () => {
    for (const name of visitorFrameNames()) {
      assert.ok(!/Groom|Flop|Sleep|Binky/.test(name), name);
    }
  });

  it('every animation uses frames that exist, and every frame is used by an animation', () => {
    const used = new Set<string>();
    for (const action of VISITOR_ACTIONS) {
      for (const f of VISITOR_ANIMATIONS[action].frames) {
        assert.ok(visitorFrameNames().includes(f), `${action} uses ${f}`);
        used.add(f);
      }
    }
    assert.deepStrictEqual([...used].sort(), visitorFrameNames().sort());
  });

  it('has no frame name in common with the cats', () => {
    const cats = new Set(frameNames());
    for (const name of visitorFrameNames()) assert.ok(!cats.has(name), name);
  });

  it('is white: fur, ears, paws and belly are all off-white, the ear insides and nose pink', () => {
    for (const ch of 'bcfe') assert.strictEqual(VISITOR_PALETTE[ch], '#f6f2ec');
    assert.strictEqual(VISITOR_PALETTE.w, '#ffffff');
    assert.strictEqual(VISITOR_PALETTE.p, '#f7a1ae');
    assert.strictEqual(VISITOR_PALETTE.o, '#4a3a40');
  });

  describe('every frame', () => {
    for (const name of Object.keys(APPROVED)) {
      it(`${name} fits the 32x32 grid, the content columns and the floor, and floats nowhere`, () => {
        const grid = visitorFrameGrid(name);
        assert.strictEqual(grid.length, FRAME_SIZE);
        for (const row of grid) assert.strictEqual(row.length, FRAME_SIZE);
        const px = painted(grid);
        for (const [, , ch] of px) assert.ok(VISITOR_PALETTE[ch], `colour for "${ch}"`);
        const xs = px.map((p) => p[0]);
        assert.ok(Math.min(...xs) >= CONTENT_MIN_COL && Math.max(...xs) <= CONTENT_MAX_COL, `columns ${Math.min(...xs)}..${Math.max(...xs)}`);
        const bottom = Math.max(...px.map((p) => p[1]));
        if (AIRBORNE.includes(name)) {
          assert.ok(bottom < FEET_ROWS - 1, `${name} is in the air`);
        } else {
          assert.strictEqual(bottom, FEET_ROWS - 1, `${name} stands on the floor row`);
        }
        assert.ok(px.some((p) => p[2] === 'o'), 'has an outline');
        for (const [x, y, ch] of px) {
          if (ch !== 'o') continue;
          const near = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]].some(([dx, dy]) => (grid[y + dy]?.[x + dx] ?? '.') !== '.');
          assert.ok(near, `stray outline pixel at ${x},${y}`);
        }
        for (const cells of components(grid).slice(1)) {
          assert.ok(cells.every((c) => EFFECT.has(c)), `a floating piece of ${cells.length}px (${[...new Set(cells)].join('')})`);
        }
      });
    }
  });

  it('renders RGBA pixels in the palette colours, transparent where the grid is empty', () => {
    const img = visitorRgba('rabbitSit0');
    assert.strictEqual(img.width, FRAME_SIZE);
    assert.strictEqual(img.height, FRAME_SIZE);
    assert.strictEqual(img.data.length, FRAME_SIZE * FRAME_SIZE * 4);
    const grid = visitorFrameGrid('rabbitSit0');
    for (let y = 0; y < FRAME_SIZE; y++) {
      for (let x = 0; x < FRAME_SIZE; x++) {
        const i = (y * FRAME_SIZE + x) * 4;
        const ch = grid[y][x];
        if (ch === '.') {
          assert.strictEqual(img.data[i + 3], 0);
        } else {
          const hex = VISITOR_PALETTE[ch];
          const want = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
          assert.deepStrictEqual([img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]], want);
        }
      }
    }
  });

  it('paints scene cells with classes the scene style defines (fixed colours, no CSS variables)', () => {
    const style = visitorStyle();
    const cell = visitorCellMarkup('rabbitDig6');
    for (const m of cell.matchAll(/class="c(.)"/g)) {
      assert.ok(style.includes(`.c${m[1]}{fill:${VISITOR_PALETTE[m[1]]}}`), `class c${m[1]}`);
    }
    assert.ok(!style.includes('var('));
  });

  describe('scene timing', () => {
    it('every scene frame rate divides the scene clock, so a pass is a whole number of ticks', () => {
      for (const action of VISITOR_ACTIONS) {
        const a = VISITOR_ANIMATIONS[action];
        assert.strictEqual(SCENE_TICK_HZ % a.sceneFps, 0, `${action} ${a.sceneFps} fps`);
        const ticks = visitorCycleSeconds(action, true) * SCENE_TICK_HZ;
        assert.ok(Math.abs(ticks - Math.round(ticks)) < 1e-9, `${action} pass is ${ticks} ticks`);
      }
    });

    it('a scene plays at the nearest rate the 8 Hz clock allows to the approved one (as the cats do)', () => {
      const expected: Record<VisitorAction, number> = { sit: 4, hop: 4, peek: 4, munch: 4, dig: 4, thump: 4, clover: 4, zoom: 8 };
      for (const action of VISITOR_ACTIONS) {
        const a = VISITOR_ANIMATIONS[action];
        assert.strictEqual(a.sceneFps, expected[action], action);
        assert.ok(Math.abs(a.sceneFps - a.fps) <= 2, `${action}: ${a.fps} fps approved, ${a.sceneFps} in a scene`);
      }
    });
  });
});

describe('choice of action', () => {
  /** A seeded generator, so the tests are repeatable. */
  function seeded(seed: number): () => number {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('picks every one of the eight actions, and nothing else', () => {
    const rand = seeded(1);
    const seen = new Map<string, number>();
    let last: VisitorAction | undefined;
    for (let i = 0; i < 4000; i++) {
      last = pickAction(rand, last);
      seen.set(last, (seen.get(last) ?? 0) + 1);
    }
    assert.deepStrictEqual([...seen.keys()].sort(), [...VISITOR_ACTIONS].sort());
    // lively: no action takes over, none is rare to the point of never being seen
    for (const [a, n] of seen) assert.ok(n > 4000 * 0.04 && n < 4000 * 0.35, `${a} was picked ${n} times`);
  });

  it('never picks the same action twice in a row, whatever the dice say', () => {
    for (const roll of [0, 0.0001, 0.2, 0.5, 0.9, 0.999999]) {
      for (const last of VISITOR_ACTIONS) {
        assert.notStrictEqual(
          pickAction(() => roll, last),
          last,
          `roll ${roll} after ${last}`
        );
      }
    }
    const rand = seeded(7);
    let last: VisitorAction | undefined;
    for (let i = 0; i < 5000; i++) {
      const next = pickAction(rand, last);
      assert.notStrictEqual(next, last);
      last = next;
    }
  });

  it('is repeatable: the same dice give the same actions', () => {
    const run = (): string => {
      const rand = seeded(99);
      const out: string[] = [];
      let last: VisitorAction | undefined;
      for (let i = 0; i < 50; i++) out.push((last = pickAction(rand, last)));
      return out.join(',');
    };
    assert.strictEqual(run(), run());
  });

  it('moves about: hops and sprints are common, and it sits and looks around in between', () => {
    const rand = seeded(3);
    let moving = 0;
    let last: VisitorAction | undefined;
    for (let i = 0; i < 3000; i++) {
      last = pickAction(rand, last);
      if (last === 'hop' || last === 'zoom') moving++;
    }
    assert.ok(moving > 3000 * 0.25 && moving < 3000 * 0.5, `moving ${moving}/3000`);
  });

  it('plays each action for at least one whole pass of its animation', () => {
    for (const action of VISITOR_ACTIONS) {
      const [lo, hi] = VISITOR_LOOPS[action];
      assert.ok(Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && hi >= lo, action);
    }
  });
});
