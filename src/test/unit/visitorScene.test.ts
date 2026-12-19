import * as assert from 'assert';
import { FEET_ROWS, FRAME_SIZE, SCENE_TICK_HZ } from '../../catArt';
import { buildSceneSvg, mulberry32, planScene, stepKeys } from '../../catScene';
import { VISITOR_ACTIONS, VISITOR_ANIMATIONS, VISITOR_PALETTE, VisitorAction, visitorCycleSeconds } from '../../visitorArt';
import {
  buildVisitorSvg,
  HOP_STEP,
  planVisitor,
  visitorCells,
  visitorCycleTicksOf,
  visitorSceneDataUri,
  visitorTimeline,
  ZOOM_SPEED
} from '../../visitorScene';

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

describe('visitor scene plan', () => {
  it('is repeatable: the same seed gives the same plan and the same picture', () => {
    for (const seed of [1, 2, 3]) {
      assert.deepStrictEqual(planVisitor(mulberry32(seed)), planVisitor(mulberry32(seed)));
      assert.strictEqual(buildVisitorSvg(planVisitor(mulberry32(seed)), 4), buildVisitorSvg(planVisitor(mulberry32(seed)), 4));
    }
    assert.notDeepStrictEqual(planVisitor(mulberry32(1)), planVisitor(mulberry32(2)));
  });

  it('tells a story of eight actions only, and over a few plans uses every one of them', () => {
    const seen = new Set<string>();
    for (const seed of SEEDS) {
      for (const s of planVisitor(mulberry32(seed)).segs) {
        assert.ok(VISITOR_ACTIONS.includes(s.action), s.action);
        seen.add(s.action);
      }
    }
    assert.deepStrictEqual([...seen].sort(), [...VISITOR_ACTIONS].sort());
  });

  it('is a seamless loop: segments follow each other, it ends where and how it began', () => {
    for (const seed of SEEDS) {
      const plan = planVisitor(mulberry32(seed));
      assert.strictEqual(plan.segs[0].t0, 0);
      assert.strictEqual(plan.segs[0].action, 'sit', 'it starts by sitting');
      plan.segs.forEach((s, i) => {
        assert.ok(s.t1 > s.t0, `segment ${i} has length`);
        if (i > 0) assert.ok(Math.abs(s.t0 - plan.segs[i - 1].t1) < 1e-9, `segment ${i} follows the one before`);
      });
      assert.ok(Math.abs(plan.segs[plan.segs.length - 1].t1 - plan.duration) < 1e-9);
      const first = plan.keys[0];
      const last = plan.keys[plan.keys.length - 1];
      assert.ok(Math.abs(first.p - last.p) < 1e-9, `seed ${seed}: starts at ${first.p}, ends at ${last.p}`);
      assert.strictEqual(plan.segs[0].flip, plan.segs[plan.segs.length - 1].flip, 'same facing at the start and the end');
      assert.ok(plan.duration >= 20 && plan.duration <= 60, `cycle of ${plan.duration}s`);
      assert.ok(plan.phase >= 0 && plan.phase <= plan.duration);
    }
  });

  it('keeps inside the box, on the floor, and keys are in time order', () => {
    for (const seed of SEEDS) {
      const plan = planVisitor(mulberry32(seed));
      plan.keys.forEach((k, i) => {
        assert.ok(k.p >= 0 && k.p <= 1, `p ${k.p}`);
        assert.strictEqual(k.y, 0, 'always on the floor: the hops are drawn in the frames');
        if (i > 0) assert.ok(k.t >= plan.keys[i - 1].t - 1e-9, 'time goes forward');
      });
    }
  });

  it('stays put while sitting, looking, eating, digging, thumping and holding up the clover', () => {
    for (const seed of SEEDS) {
      const plan = planVisitor(mulberry32(seed));
      for (const s of plan.segs) {
        if (['hop', 'zoom'].includes(s.action)) continue;
        const inside = plan.keys.filter((k) => k.t >= s.t0 - 1e-9 && k.t <= s.t1 + 1e-9);
        const ps = inside.map((k) => k.p);
        assert.ok(Math.max(...ps) - Math.min(...ps) < 1e-9, `${s.action} at ${s.t0} moves`);
      }
    }
  });

  it('plays whole passes of each animation', () => {
    for (const seed of SEEDS) {
      for (const s of planVisitor(mulberry32(seed)).segs) {
        const passes = (s.t1 - s.t0) / visitorCycleSeconds(s.action, true);
        assert.ok(Math.abs(passes - Math.round(passes)) < 1e-9 && passes >= 1, `${s.action}: ${passes} passes`);
      }
    }
  });

  it('hops and sprints at a believable speed, travelling in the direction it faces', () => {
    for (const seed of SEEDS) {
      const plan = planVisitor(mulberry32(seed));
      for (const s of plan.segs) {
        if (s.action !== 'hop' && s.action !== 'zoom') continue;
        const before = plan.keys.filter((k) => k.t <= s.t0 + 1e-9).pop();
        const after = plan.keys.find((k) => k.t >= s.t1 - 1e-9);
        assert.ok(before && after);
        const moved = after.p - before.p;
        if (s.action === 'hop') {
          assert.ok(Math.abs(moved) <= HOP_STEP[1] + 1e-9, `a hop of ${moved}`);
        } else {
          assert.ok(Math.abs(moved) / (s.t1 - s.t0) <= ZOOM_SPEED + 1e-9, `a sprint at ${Math.abs(moved) / (s.t1 - s.t0)} widths/s`);
        }
        if (Math.abs(moved) > 1e-9) assert.strictEqual(moved < 0, s.flip, `${s.action} faces its way (moved ${moved})`);
      }
    }
  });

  it('a hop travels in the air only: the crouch and the landing stay on the spot', () => {
    const plan = planVisitor(mulberry32(5));
    const hop = plan.segs.find((s) => s.action === 'hop');
    assert.ok(hop);
    const dur = hop.t1 - hop.t0;
    const sampled = stepKeys(plan.keys, visitorCycleTicksOf(plan));
    const at = (t: number): number => [...sampled].filter((k) => k.t <= t + 1e-9).pop()?.p ?? 0;
    assert.strictEqual(at(hop.t0 + dur * 0.1), at(hop.t0), 'still crouching');
  });

  it('shows only frames of the action it is playing, every tick, facing as planned', () => {
    for (const seed of [1, 2, 3, 4]) {
      const plan = planVisitor(mulberry32(seed));
      const timeline = visitorTimeline(plan);
      assert.strictEqual(timeline.length, visitorCycleTicksOf(plan));
      timeline.forEach((cell, i) => {
        const t = i / SCENE_TICK_HZ;
        const seg = plan.segs.find((s) => t >= s.t0 - 1e-9 && t < s.t1 - 1e-9) ?? plan.segs[plan.segs.length - 1];
        assert.ok(VISITOR_ANIMATIONS[seg.action].frames.includes(cell.name), `tick ${i}: ${cell.name} is not a frame of ${seg.action}`);
        assert.strictEqual(cell.flip, seg.flip);
      });
      assert.deepStrictEqual(visitorCells(plan), [...new Set(timeline.map((c) => c.name))].sort());
    }
  });

  it('starts every action on its first frame', () => {
    const plan = planVisitor(mulberry32(8));
    const timeline = visitorTimeline(plan);
    for (const s of plan.segs) {
      const i = Math.round(s.t0 * SCENE_TICK_HZ);
      assert.strictEqual(timeline[i].name, VISITOR_ANIMATIONS[s.action].frames[0], `${s.action} at tick ${i}`);
    }
  });
});

describe('visitor scene svg', () => {
  const plan = planVisitor(mulberry32(11));
  const svg = buildVisitorSvg(plan, 4);

  it('is ONE animal: one moving box, one strip, no cat variables and no yarn', () => {
    assert.strictEqual((svg.match(/<g class="m\d+">/g) ?? []).length, 1);
    assert.ok(svg.includes('class="m0"'));
    assert.ok(!svg.includes('class="m1"'));
    assert.strictEqual((svg.match(/@keyframes/g) ?? []).length, 2, 'two animations: where, and which frame');
    assert.ok(!svg.includes('var('), 'fixed colours, no coat variables');
    assert.ok(!/class="y/.test(svg), 'no yarn');
    assert.ok(!svg.includes('chase'));
  });

  it('defines exactly the cells it shows, sized like a cat sprite sitting on the floor', () => {
    const cells = [...svg.matchAll(/<g id="cell-([A-Za-z0-9]+)">/g)].map((m) => m[1]).sort();
    assert.deepStrictEqual(cells, visitorCells(plan));
    assert.ok(svg.includes(`<svg width="${FRAME_SIZE * 4}" height="${FRAME_SIZE * 4}">`));
    assert.ok(svg.includes(`${FEET_ROWS * 4}px)`), 'the feet end on the floor, as a cat does');
  });

  it('paints with the white palette only', () => {
    const colours = new Set([...svg.matchAll(/fill:(#[0-9a-f]{6})/g)].map((m) => m[1]));
    for (const c of colours) assert.ok(Object.values(VISITOR_PALETTE).includes(c), c);
    assert.ok(colours.has('#f6f2ec'));
  });

  it('is a self-contained image: no script, no external reference, 100% of the box', () => {
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"'));
    assert.ok(!/<script|href="http|xlink|url\(/.test(svg));
    const uri = visitorSceneDataUri(plan, 4);
    assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'));
    assert.strictEqual(decodeURIComponent(uri.slice('data:image/svg+xml;charset=utf-8,'.length)), svg);
  });

  it('scales with the line height like the cats do', () => {
    const small = buildVisitorSvg(plan, 3);
    assert.ok(small.includes(`<svg width="${FRAME_SIZE * 3}" height="${FRAME_SIZE * 3}">`));
    assert.notStrictEqual(small, svg);
  });

  it('is lighter than a normal scene of six cats (one animal per editor)', () => {
    const cats = buildSceneSvg(planScene({ scale: 4, heightPx: 400, cats: 6, seed: 5 }), 4);
    assert.ok(svg.length < cats.length, `${svg.length} < ${cats.length}`);
  });

  it('is correct for the action list it was built from', () => {
    const actions: VisitorAction[] = [...new Set(plan.segs.map((s) => s.action))];
    for (const a of actions) {
      for (const f of VISITOR_ANIMATIONS[a].frames) assert.ok(svg.includes(`id="cell-${f}"`), `${a}: ${f}`);
    }
  });
});
