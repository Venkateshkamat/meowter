import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { pairBand } from '../../catStyles';
import { BECKON_FPS, BECKON_FRAMES, BECKON_SECONDS, COATS, CONTENT_MAX_COL, CONTENT_MIN_COL, FEET_ROWS, FRAME_SIZE, frameNames, frameRgba, isBeckonFront } from '../../catArt';
import { VISITOR_ACTIONS, VISITOR_ANIMATIONS, visitorFrameNames, visitorRgba } from '../../visitorArt';

interface FakeEl {
  tag: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  className: string;
  width: number;
  height: number;
  removed?: boolean;
  puts: number;
  /** Checksums of every image this element was given, and of the latest one. */
  shown: Set<string>;
  current: string;
  throwOnPut?: boolean;
  children: FakeEl[];
}

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Track {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  dirs: Set<string>;
}

interface BootOpts {
  /** performance.now() at script load. */
  loadTime?: number;
  /** Timestamp of the first requestAnimationFrame callback (can precede loadTime, as in a real webview). */
  firstFrame?: number;
  /** The enabled styles, as the page passes them in data-styles (all styles when omitted). */
  styles?: string;
  /** The page of a break that brings the visitor (data-visitor="1"). */
  visitor?: boolean;
  /** Tests only: every wanderer beckons as its first move (data-beckon="1"). */
  beckon?: boolean;
}

/** A checksum of pixel data, to tell which sprite frame an element is showing. */
function checksum(data: ArrayLike<number>): string {
  let h = 2166136261;
  for (let i = 0; i < data.length; i++) {
    h = Math.imul(h ^ data[i], 16777619);
  }
  return String(h >>> 0);
}

/** Checksums of a frame in every coat, so a cat's frame can be recognised whatever its coat. */
function frameChecksums(...names: string[]): Set<string> {
  const out = new Set<string>();
  for (let coat = 0; coat < COATS.length; coat++) {
    for (const name of names) out.add(checksum(frameRgba(coat, name).data));
  }
  return out;
}

const TRANSFORM = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scaleX\((-?1)\)/;

/** Boots the bundled webview script (out/webview/cats.js) against a tiny fake DOM and drives its rAF loop. */
function boot(width: number, height: number, catCount: number, opts: BootOpts = {}) {
  const code = fs.readFileSync(path.resolve(__dirname, '../../../out/webview/cats.js'), 'utf8');
  const loadTime = opts.loadTime ?? 0;
  let perfNow = loadTime;
  let frameTime = opts.firstFrame ?? loadTime;
  let raf: ((t: number) => void) | undefined;
  let resizeListener: (() => void) | undefined;
  const els: FakeEl[] = [];
  const posted: Array<{ type: string; cats?: number; styles?: string[]; visitors?: number }> = [];
  const errors: unknown[] = [];
  const mk = (tag: string): FakeEl & Record<string, unknown> => {
    const e = {
      tag,
      style: {},
      dataset: {},
      className: '',
      width: 0,
      height: 0,
      puts: 0,
      shown: new Set<string>(),
      current: '',
      throwOnPut: false,
      children: [] as FakeEl[],
      appendChild(c: FakeEl) {
        e.children.push(c);
      },
      remove() {
        e.removed = true;
      },
      addEventListener() {},
      getContext() {
        return {
          putImageData(img: { data: Uint8ClampedArray }) {
            if (e.throwOnPut) {
              throw new Error('boom');
            }
            e.puts++;
            e.current = checksum(img.data);
            e.shown.add(e.current);
          }
        };
      }
    } as unknown as FakeEl & Record<string, unknown>;
    els.push(e);
    return e;
  };
  const stage = mk('div');
  const body = mk('body');
  body.dataset.catCount = String(catCount);
  if (opts.styles !== undefined) body.dataset.styles = opts.styles;
  if (opts.visitor) body.dataset.visitor = '1';
  if (opts.beckon) body.dataset.beckon = '1';
  const math = Object.create(Math) as Math;
  math.random = seeded(42);
  const win = {
    innerWidth: width,
    innerHeight: height,
    addEventListener(type: string, fn: () => void) {
      if (type === 'resize') resizeListener = fn;
    }
  };
  const sandbox = {
    document: { getElementById: (id: string) => (id === 'stage' ? stage : null), createElement: mk, body },
    window: win,
    performance: { now: () => perfNow },
    requestAnimationFrame: (cb: (t: number) => void) => {
      raf = cb;
    },
    console: { error: (...a: unknown[]) => errors.push(a), log() {} },
    ImageData: class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number
      ) {}
    },
    acquireVsCodeApi: () => ({ postMessage: (m: { type: string; cats?: number; styles?: string[]; visitors?: number }) => posted.push(m) }),
    Math: math,
    Map,
    Set,
    WeakSet,
    Array,
    Number,
    parseInt,
    String,
    Object
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const cats = els.filter((e) => e.className === 'cat');
  const track: Track[] = cats.map(() => ({ minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, dirs: new Set<string>() }));

  const pos = (c: FakeEl): { x: number; y: number; dir: number } | undefined => {
    const m = TRANSFORM.exec(c.style.transform ?? '');
    return m ? { x: +m[1], y: +m[2], dir: +m[3] } : undefined;
  };

  function advance(seconds: number): void {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      const cb = raf;
      raf = undefined;
      assert.ok(cb, 'the animation loop keeps requesting frames');
      // The very first callback gets exactly `firstFrame` (which may precede loadTime).
      cb(frameTime);
      perfNow += 1000 / 60;
      frameTime += 1000 / 60;
      cats.forEach((c, k) => {
        const p = pos(c);
        assert.ok(p, 'cat has a transform');
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'finite position');
        const t = track[k];
        t.minX = Math.min(t.minX, p.x);
        t.maxX = Math.max(t.maxX, p.x);
        t.minY = Math.min(t.minY, p.y);
        t.maxY = Math.max(t.maxY, p.y);
        t.dirs.add(String(p.dir));
      });
    }
  }

  function resize(w: number, h: number): void {
    win.innerWidth = w;
    win.innerHeight = h;
    assert.ok(resizeListener, 'resize listener registered');
    resizeListener();
  }

  return { cats, track, posted, els, errors, advance, resize, pos };
}

function run(width: number, height: number, catCount: number, seconds: number, styles?: string) {
  const b = boot(width, height, catCount, { styles });
  b.advance(seconds);
  return b;
}

describe('bundled webview script', () => {
  it('bundles the shared cat art and the engine into one classic script', () => {
    const code = fs.readFileSync(path.resolve(__dirname, '../../../out/webview/cats.js'), 'utf8');
    assert.ok(code.includes('var CatArt = (function'));
    assert.ok(!/^\s*(import|export) /m.test(code));
    assert.ok(!/\brequire\(/.test(code));
  });

  it('creates the requested number of pixel-art cats and reports ready', () => {
    const { cats, posted } = run(1000, 700, 8, 1);
    assert.strictEqual(cats.length, 8);
    assert.strictEqual(JSON.stringify(posted), JSON.stringify([{ type: 'ready', cats: 8, styles: ['wanderer', 'climber', 'bouncer', 'yarnChaser', 'fighters', 'fighters', 'wanderer', 'climber'] }]));
    for (const c of cats) {
      assert.strictEqual(c.width, FRAME_SIZE);
      assert.strictEqual(c.height, FRAME_SIZE);
      assert.ok(c.puts >= 1, 'a sprite frame was drawn');
      assert.match(c.style.width, /^\d+px$/);
      assert.ok(parseInt(c.style.width, 10) >= FRAME_SIZE * 4, 'sprites are scaled up clearly');
    }
  });

  it('has no pause button: the script neither creates one nor posts a pause message', () => {
    const code = fs.readFileSync(path.resolve(__dirname, '../../../out/webview/cats.js'), 'utf8');
    assert.ok(!/getElementById\(['"]pause['"]\)/.test(code));
    assert.ok(!/['"]pause['"]/.test(code));
    const { els, posted } = run(1000, 700, 8, 1);
    assert.ok(!els.some((e) => e.tag === 'button'));
    assert.ok(posted.every((m) => m.type === 'ready'));
  });

  it('clamps the cat count to 2..30 (two, so a fighting pair always works)', () => {
    assert.strictEqual(run(900, 600, 100, 1).cats.length, 30);
    assert.strictEqual(run(900, 600, 0, 1).cats.length, 2);
    assert.strictEqual(run(900, 600, 1, 1).cats.length, 2);
  });

  it('keeps every cat inside the pane, on the floor or above it, and they all move', () => {
    const W = 1000;
    const H = 700;
    const { cats, track } = run(W, H, 12, 90);
    const scale = parseInt(cats[0].style.width, 10) / FRAME_SIZE;
    const floor = H - FEET_ROWS * scale;
    for (const t of track) {
      assert.ok(t.minX >= -CONTENT_MIN_COL * scale - 1, `left bound ${t.minX}`);
      assert.ok(t.maxX <= W - (CONTENT_MAX_COL + 1) * scale + 1, `right bound ${t.maxX}`);
      assert.ok(t.maxY <= floor + 1, `floor ${t.maxY}`);
      assert.ok(t.minY >= -1, `top ${t.minY}`);
    }
    const moved = track.filter((t) => t.maxX - t.minX > 50 || t.maxY - t.minY > 50);
    assert.ok(moved.length >= 10, 'most cats move around');
  });

  it('about a quarter of the cats (at least one) bounce across the middle of the screen', () => {
    const H = 700;
    const { cats, track } = run(1000, H, 8, 60);
    const scale = parseInt(cats[0].style.width, 10) / FRAME_SIZE;
    const floor = H - FEET_ROWS * scale;
    const high = track.filter((t) => t.minY < floor * 0.5);
    assert.ok(high.length >= 2, `bouncers reach the middle of the screen (${high.length})`);
    assert.ok(high.length <= 6, 'most cats stay near the floor and walls');
    const lone = run(1000, H, 1, 30, 'bouncer');
    assert.ok(lone.track[0].minY < floor * 0.7, 'a single Bouncer still bounces');
  });

  it('flips the sprite for both directions of travel', () => {
    const { track } = run(1000, 700, 8, 60);
    assert.ok(track.some((t) => t.dirs.size === 2), 'a cat faced both ways');
  });

  it('creates and removes yarn balls while chasing, and some cat climbs a wall', () => {
    const { els, cats, track } = run(1000, 700, 12, 180);
    const balls = els.filter((e) => e.className === 'ball');
    assert.ok(balls.length >= 1, 'yarn balls appeared');
    assert.ok(balls.every((b) => b.puts >= 1));
    assert.ok(balls.some((b) => b.removed), 'balls are cleaned up after the chase');
    const scale = parseInt(cats[0].style.width, 10) / FRAME_SIZE;
    const floor = 700 - FEET_ROWS * scale;
    const maxX = 1000 - (CONTENT_MAX_COL + 1) * scale;
    const climbers = track.filter((t) => t.minY < floor * 0.8 && (t.minX <= -CONTENT_MIN_COL * scale + 1 || t.maxX >= maxX - 1));
    assert.ok(climbers.length >= 1, 'wall climbing happened');
  });

  describe('movement styles (fallback cat tab)', () => {
    const H = 700;
    const W = 1000;
    const geometry = (cats: ReturnType<typeof run>['cats']) => {
      const scale = parseInt(cats[0].style.width, 10) / FRAME_SIZE;
      return { scale, floor: H - FEET_ROWS * scale, maxX: W - (CONTENT_MAX_COL + 1) * scale, minX: -CONTENT_MIN_COL * scale };
    };

    it('deals the cats out to the enabled styles like the over-code scene: round-robin, fixed order', () => {
      // Two enabled styles, four cats: climber, bouncer, climber, bouncer. Bouncers leave the floor early and often.
      const { cats, track } = run(W, H, 4, 40, 'climber,bouncer');
      const { floor } = geometry(cats);
      const flying = track.filter((t) => t.minY < floor * 0.5);
      assert.ok(flying.length >= 2, `the bouncers (cats 1 and 3) fly (${flying.length})`);
      assert.ok(track[1].minY < floor * 0.5 && track[3].minY < floor * 0.5, 'cats 1 and 3 are the bouncers');
    });

    it('a small count gets one of each style first: 2 cats are a Wanderer and a Climber (no bouncing)', () => {
      const { cats, track } = run(W, H, 2, 60);
      const { floor, scale } = geometry(cats);
      assert.ok(track[0].minY > floor - 40 * scale, 'cat 0, the Wanderer, stays near the floor');
    });

    it('wanderer: stays on the floor (hops only), never climbs, never has a yarn ball', () => {
      const { cats, track, els } = run(W, H, 8, 240, 'wanderer');
      const { floor, scale } = geometry(cats);
      for (const t of track) {
        assert.ok(t.minY > floor - 36 * scale, `only hops leave the floor (${floor - t.minY}px up)`);
      }
      assert.strictEqual(els.filter((e) => e.className === 'ball').length, 0, 'no yarn');
      assert.ok(track.filter((t) => t.maxX - t.minX > 100).length >= 4, 'wanderers walk about');
      assert.ok(track.some((t) => t.maxY - t.minY > 10), 'and hop');
    });

    it('climber: reaches a wall and climbs it, and also walks on the floor', () => {
      const { cats, track } = run(W, H, 6, 120, 'climber');
      const { floor, minX, maxX } = geometry(cats);
      const climbers = track.filter((t) => t.minY < floor * 0.8 && (t.minX <= minX + 1 || t.maxX >= maxX - 1));
      assert.ok(climbers.length >= 4, `most climbers climbed a wall (${climbers.length} of 6)`);
      assert.ok(track.every((t) => t.maxX - t.minX > 50), 'all of them also move on the floor');
    });

    it('climbers use both walls and different heights instead of stacking up', () => {
      const { cats, track } = run(W, H, 4, 40, 'climber');
      const { floor, minX, maxX } = geometry(cats);
      assert.ok(track.some((t) => t.minX <= minX + 1), 'someone climbs the left wall');
      assert.ok(track.some((t) => t.maxX >= maxX - 1), 'someone climbs the right wall');
      const heights = new Set(track.map((t) => Math.round(t.minY / 30)));
      assert.ok(heights.size >= 3 && track.every((t) => t.minY < floor * 0.85), `heights ${[...heights]}`);
    });

    it('the default six cats are one of each style: four singles and a fighting pair', () => {
      const { posted } = run(W, H, 6, 1);
      assert.deepStrictEqual(Array.from(posted[0].styles ?? []), ['wanderer', 'climber', 'bouncer', 'yarnChaser', 'fighters', 'fighters']);
    });

    it('Fighters only: pairs, and an odd extra cat is a Wanderer', () => {
      const { posted, cats } = run(W, H, 5, 1, 'fighters');
      assert.deepStrictEqual(Array.from(posted[0].styles ?? []), ['fighters', 'fighters', 'fighters', 'fighters', 'wanderer']);
      assert.strictEqual(cats.length, 5);
    });

    describe('fighting pair', () => {
      const hiss = frameChecksums('hiss0', 'hiss1');
      const cloud = frameChecksums('fight0', 'fight1', 'fight2', 'fight3');
      const swipe = frameChecksums('swipe0', 'swipe1', 'swipe2');
      const walk = frameChecksums('walk0', 'walk1', 'walk2', 'walk3');
      const land = frameChecksums('jumpLand');

      /** Plays a 2-cat Fighters tab for `seconds`, sampling both cats every 0.1 s. */
      function watch(seconds: number) {
        const b = boot(W, H, 2, { styles: 'fighters' });
        const samples: Array<{ a: ReturnType<typeof b.pos>; b: ReturnType<typeof b.pos>; fa: string; fb: string }> = [];
        for (let i = 0; i < seconds * 10; i++) {
          b.advance(0.1);
          samples.push({ a: b.pos(b.cats[0]), b: b.pos(b.cats[1]), fa: b.cats[0].current, fb: b.cats[1].current });
        }
        return { ...b, samples };
      }

      it('squares up, hisses, swats, brawls in a cloud, breaks apart and starts again', () => {
        const { cats, samples, errors } = watch(120);
        assert.strictEqual(errors.length, 0, JSON.stringify(errors));
        for (const cat of cats) {
          const shown = [...cat.shown];
          const saw = (set: Set<string>): boolean => shown.some((h) => set.has(h));
          assert.ok(saw(walk), 'stalks');
          assert.ok(saw(hiss), 'hisses with an arched back');
          assert.ok(saw(swipe), 'swats');
          assert.ok(saw(cloud), 'is in the fight cloud');
          assert.ok(saw(land), 'breaks apart and lands');
        }
        const cloudRounds = samples.filter((x) => cloud.has(x.fa) && cloud.has(x.fb)).length;
        assert.ok(cloudRounds >= 20, `the cloud lasts a few seconds (${cloudRounds / 10}s)`);
        // Another round after the first one: the fight cloud comes and goes.
        let changes = 0;
        for (let i = 1; i < samples.length; i++) {
          if (cloud.has(samples[i].fa) !== cloud.has(samples[i - 1].fa)) changes++;
        }
        assert.ok(changes >= 4, `the brawl starts and stops again and again (${changes})`);
      });

      it('both stay on the floor (only the break-apart hop leaves it) and inside the pane', () => {
        const { cats, samples } = watch(90);
        const scale = parseInt(cats[0].style.width, 10) / FRAME_SIZE;
        const floor = H - FEET_ROWS * scale;
        for (const x of samples) {
          for (const p of [x.a, x.b]) {
            assert.ok(p, 'positioned');
            assert.ok(p.y >= floor - 31 * scale && p.y <= floor + 1, `near the floor (${floor - p.y}px up)`);
            assert.ok(p.x >= -CONTENT_MIN_COL * scale - 1 && p.x <= W - (CONTENT_MAX_COL + 1) * scale + 1, 'inside the pane');
          }
        }
      });

      it('face each other while hissing and fighting; they come together in the cloud and then move apart', () => {
        const { samples } = watch(120);
        let hissing = 0;
        let together = 0;
        let apart = 0;
        for (const x of samples) {
          if (!x.a || !x.b) continue;
          if (hiss.has(x.fa) && hiss.has(x.fb)) {
            hissing++;
            const rightOf = x.b.x > x.a.x;
            assert.strictEqual(x.a.dir, rightOf ? 1 : -1, 'A looks at B');
            assert.strictEqual(x.b.dir, rightOf ? -1 : 1, 'B looks at A');
          }
          if (cloud.has(x.fa) && cloud.has(x.fb)) {
            // (at the very end the cloud bursts and the two pull out of it a little way apart)
            if (Math.abs(x.a.x - x.b.x) < 3) together++;
            else assert.ok(Math.abs(x.a.x - x.b.x) < 0.12 * W, 'a burst, not a flight');
            assert.strictEqual(x.a.dir * x.b.dir, -1, 'mirrored, so paws and tails stick out on both sides');
          }
          if (Math.abs(x.a.x - x.b.x) > 150) apart++;
        }
        assert.ok(hissing >= 20 && together >= 20 && apart >= 50, `hiss ${hissing}, cloud ${together}, apart ${apart}`);
      });

      it('some rounds end with one cat chasing the other a short way', () => {
        // Over several pairs and a long time: both run in the same direction at once at least once.
        const b = boot(W, H, 8, { styles: 'fighters' });
        let chases = 0;
        let prev: Array<number | undefined> = [];
        for (let i = 0; i < 1500; i++) {
          b.advance(0.1);
          const xs = b.cats.map((c) => b.pos(c)?.x);
          for (let k = 0; k < 8; k += 2) {
            const [x0, x1] = [xs[k], xs[k + 1]];
            const [p0, p1] = [prev[k], prev[k + 1]];
            if (x0 !== undefined && x1 !== undefined && p0 !== undefined && p1 !== undefined) {
              const d0 = x0 - p0;
              const d1 = x1 - p1;
              if (Math.abs(d0) > 3 && Math.abs(d1) > 3 && Math.sign(d0) === Math.sign(d1)) chases++;
            }
          }
          prev = xs;
        }
        assert.ok(chases >= 3, `a chase happened (${chases} samples)`);
      });

      it('in a face-off the two sprites never overlap (snouts do not touch), at any pane width', () => {
        for (const width of [420, 600, 1000, 1600]) {
          const b = boot(width, H, 2, { styles: 'fighters' });
          const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
          const content = (CONTENT_MAX_COL - CONTENT_MIN_COL + 1) * scale;
          let faceOffs = 0;
          for (let i = 0; i < 1200; i++) {
            b.advance(0.1);
            const [pa, pb] = [b.pos(b.cats[0]), b.pos(b.cats[1])];
            if (pa && pb && hiss.has(b.cats[0].current) && hiss.has(b.cats[1].current)) {
              faceOffs++;
              assert.ok(Math.abs(pb.x - pa.x) >= content * 1.1, `width ${width}: boxes ${Math.abs(pb.x - pa.x).toFixed(1)}px apart, sprites ${content}px wide`);
            }
          }
          assert.ok(faceOffs > 20, `hissing happened at ${width}px`);
        }
      });

      it('after a cloud the cats are clear of each other soon after the jump', () => {
        const b = boot(W, H, 2, { styles: 'fighters' });
        const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
        const content = (CONTENT_MAX_COL - CONTENT_MIN_COL + 1) * scale;
        let prevCloud = false;
        let sinceCloud = -1;
        let checked = 0;
        for (let i = 0; i < 2400; i++) {
          b.advance(0.05);
          const inCloud = cloud.has(b.cats[0].current);
          if (prevCloud && !inCloud) sinceCloud = 0;
          else if (sinceCloud >= 0) sinceCloud += 0.05;
          prevCloud = inCloud;
          const [pa, pb] = [b.pos(b.cats[0]), b.pos(b.cats[1])];
          if (pa && pb && sinceCloud >= 0.7 && sinceCloud < 0.8) {
            checked++;
            assert.ok(Math.abs(pb.x - pa.x) >= content * 0.9, `${(Math.abs(pb.x - pa.x)).toFixed(0)}px apart 0.7s after the cloud (sprites ${content}px wide)`);
          }
        }
        assert.ok(checked >= 3, `checked ${checked} breaks`);
      });

      it('two pairs keep to their own halves of the pane (no crowding), the cloud included', () => {
        const b = boot(W, H, 4, { styles: 'fighters' });
        const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
        const minX = -CONTENT_MIN_COL * scale;
        const maxX = W - (CONTENT_MAX_COL + 1) * scale;
        const span = maxX - minX;
        const bands = [pairBand(0, 2), pairBand(1, 2)];
        for (let i = 0; i < 1200; i++) {
          b.advance(0.1);
          b.cats.forEach((c, k) => {
            const p = b.pos(c);
            assert.ok(p, 'positioned');
            const [lo, hi] = bands[k < 2 ? 0 : 1];
            assert.ok(p.x >= minX + lo * span - 1 && p.x <= minX + hi * span + 1, `cat ${k} at ${p.x.toFixed(0)}px left its half`);
          });
        }
        // They really were fighting there, both pairs.
        for (const c of b.cats) assert.ok([...c.shown].some((h) => cloud.has(h)));
      });

      it('four Fighters are two independent pairs', () => {
        const b = boot(W, H, 4, { styles: 'fighters' });
        b.advance(120);
        for (const c of b.cats) {
          assert.ok([...c.shown].some((h) => cloud.has(h)), 'every cat has been in a brawl');
        }
        assert.strictEqual(b.errors.length, 0);
      });
    });

    it('bouncer: every cat bounces up to the middle of the screen', () => {
      const { cats, track } = run(W, H, 5, 60, 'bouncer');
      const { floor } = geometry(cats);
      assert.ok(track.every((t) => t.minY < floor * 0.5), 'all reach mid-height');
    });

    it('yarn chaser: has a ball, stays on the floor, never climbs', () => {
      const { cats, track, els } = run(W, H, 4, 120, 'yarnChaser');
      const { floor, scale } = geometry(cats);
      const balls = els.filter((e) => e.className === 'ball');
      assert.ok(balls.length >= 4, `every chaser got a ball (${balls.length})`);
      assert.ok(balls.every((b) => b.puts >= 1), 'balls are drawn');
      assert.ok(balls.some((b) => b.removed), 'and cleaned up between chases');
      for (const t of track) {
        assert.ok(t.minY >= floor - 1, `stays on the floor (${floor - t.minY}px up)`);
        assert.ok(t.maxX - t.minX > 100 * (scale / 4), 'covers ground chasing');
      }
    });

    it('an unknown or empty style list in the page still gives a working scene (all styles)', () => {
      for (const styles of ['', 'nonsense,fighters']) {
        const { cats, errors } = run(W, H, 8, 30, styles);
        assert.strictEqual(cats.length, 8);
        assert.strictEqual(errors.length, 0);
      }
    });

    it('cats of one style differ from each other (not robotic)', () => {
      const { track } = run(W, H, 12, 25, 'climber');
      const heights = new Set(track.map((t) => Math.round(t.minY / 40)));
      assert.ok(heights.size >= 3, `the climbs reach different heights (${heights.size})`);
    });
  });

  describe('animation loop robustness', () => {
    it('survives a first frame timestamp earlier than performance.now() at load', () => {
      // Measured in a real webview: first rAF 14.70 while performance.now() was 21.00 at load.
      const b = boot(1000, 700, 8, { loadTime: 21, firstFrame: 14.7 });
      b.advance(0.02);
      assert.strictEqual(b.errors.length, 0, 'no error on the very first frame');
      b.advance(20);
      assert.strictEqual(b.errors.length, 0, `errors: ${JSON.stringify(b.errors)}`);
      for (const c of b.cats) {
        assert.ok(b.pos(c), 'every cat is positioned');
        assert.ok(c.puts >= 1, 'every cat is drawn');
      }
      const moved = b.track.filter((t) => t.maxX - t.minX > 30 || t.maxY - t.minY > 30);
      assert.ok(moved.length >= 6, `cats move (${moved.length} of 8)`);
    });

    it('positions and draws every cat even before the first frame runs', () => {
      const b = boot(1000, 700, 8, { loadTime: 21, firstFrame: 14.7 });
      for (const c of b.cats) {
        assert.ok(b.pos(c), 'positioned at load');
        assert.ok(c.puts >= 1, 'drawn at load');
      }
    });

    it('also copes with a frozen, huge or non-monotonic clock', () => {
      const b = boot(900, 600, 6, { loadTime: 5000, firstFrame: 0 });
      b.advance(3);
      assert.strictEqual(b.errors.length, 0);
      assert.ok(b.cats.every((c) => b.pos(c)));
    });

    it('a cat that throws does not freeze the others, and the error is logged once', () => {
      const b = boot(1000, 700, 8);
      b.advance(1);
      const victim = b.cats[0];
      victim.throwOnPut = true;
      const before = b.track.map((t) => ({ ...t }));
      b.advance(20);
      assert.ok(b.errors.length >= 1, 'the failure was logged');
      assert.ok(b.errors.length <= 2, `logged once (and no loop death): ${b.errors.length}`);
      const others = b.track.slice(1).filter((t, i) => t.maxX - t.minX > before[i + 1].maxX - before[i + 1].minX || t.maxY !== before[i + 1].maxY);
      assert.ok(others.length >= 4, 'the other cats kept moving');
    });
  });

  describe('resize', () => {
    it('re-snaps wall climbers and floor cats to the new pane size', () => {
      const W = 1000;
      const H = 700;
      const geo = (w: number, h: number): { scale: number; floor: number; minX: number; maxX: number } => {
        const scale = Math.max(4, Math.min(6, Math.floor(Math.min(w / 170, h / 115))));
        return {
          scale,
          floor: h - FEET_ROWS * scale,
          minX: -CONTENT_MIN_COL * scale,
          maxX: w - (CONTENT_MAX_COL + 1) * scale
        };
      };
      const g0 = geo(W, H);
      for (const [w, h] of [[700, 500], [1300, 900], [1000, 400]] as const) {
        // Fresh (seeded, so identical) run each time: advance until a cat hangs on a wall.
        const b = boot(W, H, 12);
        let climber = -1;
        const onWall = (c: FakeEl): boolean => {
          const p = b.pos(c);
          return !!p && (p.x === Math.round(g0.minX) || p.x === Math.round(g0.maxX)) && p.y < g0.floor - 60;
        };
        for (let step = 0; step < 4000 && climber < 0; step++) {
          // Clinging means staying on the wall column for several samples (a falling cat leaves it at once).
          const seen = b.cats.map(onWall);
          for (let k = 0; k < 3; k++) {
            b.advance(0.1);
          }
          climber = b.cats.findIndex((c, i) => seen[i] && onWall(c));
        }
        assert.ok(climber >= 0, 'a cat climbed a wall');
        const side = b.pos(b.cats[climber])!.x === Math.round(g0.maxX) ? 'right' : 'left';

        b.resize(w, h);
        const g = geo(w, h);
        assert.strictEqual(parseInt(b.cats[0].style.width, 10), FRAME_SIZE * g.scale, 'sprites rescale');
        const p = b.pos(b.cats[climber])!;
        assert.strictEqual(p.x, Math.round(side === 'right' ? g.maxX : g.minX), `climber stays glued to the ${side} wall at ${w}x${h}`);
        assert.ok(p.y <= g.floor, 'climber is not below the new floor');
        for (const c of b.cats) {
          const q = b.pos(c)!;
          assert.ok(q.x >= g.minX - 1 && q.x <= g.maxX + 1, `inside new width (${q.x})`);
          assert.ok(q.y <= g.floor + 1, `above new floor (${q.y} > ${g.floor})`);
        }
        b.advance(5);
        assert.strictEqual(b.errors.length, 0);
      }
    });

    it('moves floor-standing cats onto the new floor line', () => {
      const b = boot(1000, 700, 8);
      b.advance(2);
      b.resize(1000, 400);
      const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
      const floor = 400 - FEET_ROWS * scale;
      const onFloor = b.cats.filter((c) => b.pos(c)!.y === Math.round(floor));
      assert.ok(onFloor.length >= 3, `grounded cats sit on the new floor (${onFloor.length})`);
      assert.ok(b.cats.every((c) => b.pos(c)!.y <= floor + 1));
    });
  });

  describe('wanderers beckon (fallback cat tab)', () => {
    const W = 1000;
    const H = 700;
    /** Every frame of the cats (all coats), by checksum -> frame name. */
    const nameOf = new Map<string, string>();
    for (const name of frameNames()) for (const c of frameChecksums(name)) nameOf.set(c, name);
    const beckonOnly = frameChecksums('beckonTurn', 'beckonSit', 'beckonSitGold', 'beckonSitFlash', 'beckonRest', 'beckon0', 'beckon1', 'beckon2');

    /** Plays `seconds` of a forced tab, noting for the first cat every change of frame (name, frame number it started on) and its transform. */
    function watch(seconds: number, opts: BootOpts, count = 1) {
      const b = boot(W, H, count, { styles: 'wanderer', beckon: true, ...opts });
      const log: Array<Array<{ name: string; at: number; x: number; y: number; dir: number }>> = b.cats.map(() => []);
      const frames = Math.round(seconds * 60);
      for (let i = 0; i < frames; i++) {
        b.advance(1 / 60);
        b.cats.forEach((c, k) => {
          const name = nameOf.get(c.current) ?? '?';
          const p = b.pos(c)!;
          const last = log[k][log[k].length - 1];
          if (name !== '?' && (!last || last.name !== name)) log[k].push({ name, at: i, x: p.x, y: p.y, dir: p.dir });
          else if (name !== '?' && last) {
            // (keep the latest position of this frame to see whether the cat moves while it is shown)
            last.x = last.x === p.x ? last.x : NaN;
          }
        });
      }
      return { ...b, log };
    }

    it('says so when a cat starts to beckon: one message each, for the cats that beckon', () => {
      const b = watch(14, {}, 3);
      assert.strictEqual(b.errors.length, 0, JSON.stringify(b.errors));
      const msgs = b.posted.filter((m) => m.type === 'beckon');
      assert.strictEqual(msgs.length, 3, 'every wanderer beckons once as its first move');
      assert.strictEqual(b.posted.filter((m) => m.type === 'ready').length, 1);
      assert.strictEqual(b.posted[0].type, 'ready', 'ready first');
    });

    it('walks up, then plays the approved sequence at 5 fps: own coat, gold flash, three beckons, own coat again', () => {
      const b = watch(14, {}, 2);
      for (const log of b.log) {
        const names = log.map((l) => l.name);
        // the beckon sequence appears in one piece (no frame of another pose in the middle)
        const at = names.findIndex((n, i) => n === 'standA' && names[i + 1] === 'sitA' && names[i + 2] === 'beckonTurn');
        assert.ok(at > 0, `a beckon starts after the stroll (${names.slice(0, 12)})`);
        assert.ok(names.slice(0, at).some((n) => n.startsWith('walk')), 'it walked up first');
        assert.deepStrictEqual(names.slice(at, at + BECKON_FRAMES.length), [...BECKON_FRAMES]);
        // 5 frames per second: every frame is on for 12 of the 60 frames a second (give or take one)
        for (let i = at; i < at + BECKON_FRAMES.length - 1; i++) {
          const len = log[i + 1].at - log[i].at;
          assert.ok(len >= 11 && len <= 13, `${log[i].name} #${i - at} is on for ${len} frames`);
        }
        const whole = log[at + BECKON_FRAMES.length].at - log[at].at;
        assert.ok(Math.abs(whole / 60 - BECKON_SECONDS) < 0.1, `the sequence takes ${whole / 60} s, not ${BECKON_SECONDS}`);
        assert.strictEqual(BECKON_FPS, 5);
        // the cat's own coat before (the sit up) and after it: the same pictures
        assert.strictEqual(log[at + 3].name, 'beckonSit');
        assert.strictEqual(log[at + BECKON_FRAMES.length - 4].name, 'beckonSit');
      }
    });

    it('stands still on the floor while it beckons, facing front (the front frames are never mirrored)', () => {
      const b = watch(14, {}, 2);
      const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
      for (const log of b.log) {
        const at = log.findIndex((l, i) => l.name === 'standA' && log[i + 1]?.name === 'sitA' && log[i + 2]?.name === 'beckonTurn');
        const seq = log.slice(at, at + BECKON_FRAMES.length);
        assert.ok(seq.every((l) => l.y === Math.round(H - FEET_ROWS * scale)), 'on the floor');
        assert.ok(seq.every((l) => !Number.isNaN(l.x)), 'it does not move while a frame is shown');
        assert.strictEqual(new Set(seq.map((l) => l.x)).size, 1, 'on one spot for the whole sequence');
        for (const l of seq) if (isBeckonFront(l.name)) assert.strictEqual(l.dir, 1, `${l.name} is not mirrored`);
        const side = seq.filter((l) => !isBeckonFront(l.name) && l.name !== 'beckonTurn');
        assert.strictEqual(new Set(side.map((l) => l.dir)).size, 1, 'the side sit faces the way it walked');
      }
    });

    it('goes back to normal afterwards: the cat walks, sits and plays again, and does not beckon again at once', () => {
      const b = watch(40, {}, 2);
      for (const log of b.log) {
        const at = log.findIndex((l, i) => l.name === 'standA' && log[i + 1]?.name === 'sitA' && log[i + 2]?.name === 'beckonTurn');
        const after = log.slice(at + BECKON_FRAMES.length).map((l) => l.name);
        assert.ok(after.length >= 10, 'goes on doing things');
        assert.ok(after.some((n) => /^(walk|run|sleep|sit|stand|lie|swipe|jump)/.test(n)), `ordinary frames again (${after.slice(0, 8)})`);
      }
      assert.strictEqual(b.errors.length, 0);
    });

    it('only the first move is forced: after that the cats choose by weight', () => {
      const forced = watch(120, {}, 4);
      const beckons = forced.posted.filter((m) => m.type === 'beckon').length;
      assert.ok(beckons >= 4 && beckons <= 4 + 4 * 4, `${beckons} beckons by 4 cats in two minutes`);
    });

    it('beckons now and then without being forced: about once in two minutes for each wanderer', function () {
      this.timeout(60000);
      const cats = 10;
      const minutes = 10;
      const b = boot(W, H, cats, { styles: 'wanderer' });
      b.advance(minutes * 60);
      assert.strictEqual(b.errors.length, 0);
      const beckons = b.posted.filter((m) => m.type === 'beckon').length;
      const perCatMinute = beckons / cats / minutes;
      assert.ok(perCatMinute > 0.2 && perCatMinute < 1.2, `${perCatMinute.toFixed(2)} beckons per cat and minute (${beckons})`);
      // the sequence was really drawn
      let drawn = 0;
      for (const c of b.cats) for (const h of c.shown) if (beckonOnly.has(h)) drawn++;
      assert.ok(drawn >= 10, 'the beckon frames were drawn');
    });

    it('only wanderers beckon: no other style, not even forced, and never a fighting pair', function () {
      this.timeout(60000);
      for (const styles of ['climber', 'bouncer', 'yarnChaser', 'climber,bouncer,yarnChaser', 'fighters']) {
        const b = boot(W, H, styles === 'fighters' ? 4 : 6, { styles, beckon: true });
        b.advance(180);
        assert.strictEqual(b.posted.filter((m) => m.type === 'beckon').length, 0, styles);
        for (const c of b.cats) for (const h of c.shown) assert.ok(!beckonOnly.has(h), `${styles}: a beckon frame`);
      }
    });

    it('a lone fighter (an odd one out) wanders and so may beckon', () => {
      const b = boot(W, H, 3, { styles: 'fighters', beckon: true });
      b.advance(14);
      assert.deepStrictEqual(Array.from(b.posted[0].styles ?? []), ['fighters', 'fighters', 'wanderer']);
      assert.strictEqual(b.posted.filter((m) => m.type === 'beckon').length, 1);
      const shown = b.cats[2].shown;
      assert.ok([...shown].some((h) => beckonOnly.has(h)));
      for (const c of b.cats.slice(0, 2)) for (const h of c.shown) assert.ok(!beckonOnly.has(h));
    });

    it('is not forced when the page does not say so', () => {
      const b = boot(W, H, 4, { styles: 'wanderer' });
      b.advance(6);
      assert.strictEqual(b.posted.filter((m) => m.type === 'beckon').length, 0);
    });

    it('survives a resize in the middle of a beckon', () => {
      const b = boot(W, H, 2, { styles: 'wanderer', beckon: true });
      for (let i = 0; i < 60 * 8; i++) {
        b.advance(1 / 60);
        if (b.posted.some((m) => m.type === 'beckon') && b.cats.some((c) => beckonOnly.has(c.current))) break;
      }
      assert.ok(b.cats.some((c) => beckonOnly.has(c.current)), 'a cat is beckoning');
      b.resize(700, 400);
      const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
      for (const c of b.cats) assert.ok(b.pos(c)!.y <= 400 - FEET_ROWS * scale + 1);
      b.advance(15);
      assert.strictEqual(b.errors.length, 0);
    });

    it('survives a drawing error in the middle of a beckon and goes on', () => {
      const b = boot(W, H, 1, { styles: 'wanderer', beckon: true });
      for (let i = 0; i < 60 * 8 && !beckonOnly.has(b.cats[0].current); i++) b.advance(1 / 60);
      assert.ok(beckonOnly.has(b.cats[0].current));
      b.cats[0].throwOnPut = true;
      b.advance(15);
      b.cats[0].throwOnPut = false;
      const puts = b.cats[0].puts;
      b.advance(10);
      assert.ok(b.cats[0].puts > puts);
      assert.strictEqual(b.errors.length, 1, 'the error is logged once');
    });
  });
  describe('the visitor page (a break that brings the visitor instead of the cats)', () => {
    /** Checksums of every frame of one action. */
    const actionChecksums = (action: (typeof VISITOR_ACTIONS)[number]): Set<string> => {
      const out = new Set<string>();
      for (const f of VISITOR_ANIMATIONS[action].frames) out.add(checksum(visitorRgba(f).data));
      return out;
    };
    const allCatFrames = (): Set<string> => frameChecksums(...frameNames());
    const visitorBoot = (w = 1000, h = 700) => boot(w, h, 6, { visitor: true });

    it('is one animal and no cats, and says so when it is ready', () => {
      const b = visitorBoot();
      b.advance(1);
      assert.strictEqual(b.cats.length, 1, 'one sprite on the page');
      assert.strictEqual(JSON.stringify(b.posted), JSON.stringify([{ type: 'ready', cats: 0, styles: [], visitors: 1 }]));
      assert.strictEqual(b.cats[0].width, FRAME_SIZE);
      assert.strictEqual(b.cats[0].height, FRAME_SIZE);
      assert.ok(b.cats[0].puts >= 1, 'a frame was drawn');
      assert.ok(parseInt(b.cats[0].style.width, 10) >= FRAME_SIZE * 4, 'scaled up like a cat');
      assert.strictEqual(b.els.filter((e) => e.className === 'ball').length, 0, 'no yarn');
      assert.strictEqual(b.errors.length, 0);
    });

    it('ignores the cat count and the styles (they are for the cats)', () => {
      const b = boot(1000, 700, 30, { visitor: true, styles: 'climber,bouncer' });
      b.advance(2);
      assert.strictEqual(b.cats.length, 1);
      assert.deepStrictEqual(b.posted.map((m) => m.cats), [0]);
    });

    it('a page that is not the visitor\'s shows no visitor', () => {
      const b = boot(1000, 700, 6);
      b.advance(30);
      assert.strictEqual(b.cats.length, 6);
      const rabbit = new Set(visitorFrameNames().map((f) => checksum(visitorRgba(f).data)));
      for (const c of b.cats) for (const shown of c.shown) assert.ok(!rabbit.has(shown), 'a rabbit frame on a cat page');
      assert.strictEqual(b.posted[0].visitors, undefined);
    });

    it('only ever draws its own frames: never a cat', () => {
      const b = visitorBoot();
      b.advance(120);
      const rabbit = new Set(visitorFrameNames().map((f) => checksum(visitorRgba(f).data)));
      const cats = allCatFrames();
      for (const shown of b.cats[0].shown) {
        assert.ok(rabbit.has(shown), 'a frame that is not the rabbit\'s');
        assert.ok(!cats.has(shown), 'a cat frame');
      }
    });

    it('does all eight actions, one after the other, and nothing else', () => {
      const b = visitorBoot();
      b.advance(600);
      const shown = b.cats[0].shown;
      for (const action of VISITOR_ACTIONS) {
        // every frame that belongs to the action alone (sit and zoom share none with each other)
        const own = [...actionChecksums(action)].filter((c) => VISITOR_ACTIONS.every((o) => o === action || !actionChecksums(o).has(c)));
        assert.ok(own.some((c) => shown.has(c)), `${action} was played`);
      }
      assert.strictEqual(b.errors.length, 0);
    });

    it('moves about inside the pane, on the floor, facing both ways', () => {
      const W = 1000;
      const H = 700;
      const b = visitorBoot(W, H);
      b.advance(240);
      const t = b.track[0];
      const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
      assert.ok(t.minX >= -CONTENT_MIN_COL * scale - 1 && t.maxX <= W - (CONTENT_MAX_COL + 1) * scale + 1, `x ${t.minX}..${t.maxX}`);
      assert.strictEqual(t.minY, t.maxY, 'always on the same floor line (the hops are drawn in the frames)');
      assert.strictEqual(t.maxY, Math.round(H - FEET_ROWS * scale));
      assert.ok(t.maxX - t.minX > 300, 'it travels across the pane');
      assert.strictEqual(t.dirs.size, 2, 'it faces both ways');
    });

    it('never does the same thing twice in a row', () => {
      const b = visitorBoot();
      const sequence: string[] = [];
      const frameAction = new Map<string, string>();
      for (const a of VISITOR_ACTIONS) for (const f of VISITOR_ANIMATIONS[a].frames) frameAction.set(checksum(visitorRgba(f).data), a);
      const cat = b.cats[0];
      for (let i = 0; i < 60 * 300; i++) {
        b.advance(1 / 60);
        const a = frameAction.get(cat.current);
        if (a && sequence[sequence.length - 1] !== a) sequence.push(a);
      }
      assert.ok(sequence.length > 20, `${sequence.length} actions in five minutes`);
      // (zoom and sit share frames between neighbours only through their own names, so every change is a real change)
      for (let i = 1; i < sequence.length; i++) assert.notStrictEqual(sequence[i], sequence[i - 1]);
    });

    it('follows the pane when it is resized, and stays on the new floor', () => {
      const b = visitorBoot();
      b.advance(5);
      for (const [w, h] of [[700, 500], [1300, 900], [1000, 400]] as const) {
        b.resize(w, h);
        const scale = parseInt(b.cats[0].style.width, 10) / FRAME_SIZE;
        const p = b.pos(b.cats[0])!;
        assert.strictEqual(p.y, Math.round(h - FEET_ROWS * scale), `on the floor at ${w}x${h}`);
        assert.ok(p.x >= -CONTENT_MIN_COL * scale - 1 && p.x <= w - (CONTENT_MAX_COL + 1) * scale + 1, `inside at ${w}x${h}`);
        b.advance(20);
        assert.strictEqual(b.errors.length, 0);
      }
    });

    it('survives a drawing error and goes on (the error is logged once)', () => {
      const b = visitorBoot();
      b.advance(1);
      b.cats[0].throwOnPut = true;
      b.advance(20);
      assert.strictEqual(b.errors.length, 1);
      b.cats[0].throwOnPut = false;
      const puts = b.cats[0].puts;
      b.advance(5);
      assert.ok(b.cats[0].puts > puts, 'drawing goes on once the problem is gone');
    });

    it('has no pause button either', () => {
      const b = visitorBoot();
      b.advance(1);
      assert.ok(!b.els.some((e) => e.tag === 'button'));
      assert.ok(b.posted.every((m) => m.type === 'ready'));
    });
  });
});
