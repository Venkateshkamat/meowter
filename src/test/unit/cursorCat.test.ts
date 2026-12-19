import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { COATS, coatVars, FRAME_SIZE } from '../../catArt';
import {
  companionCoatVars,
  companionVisible,
  COMPANION_COAT_IDS,
  DEFAULT_COMPANION_COAT,
  normalizeCompanionCoat,
  parseCursorCat
} from '../../companion';
import {
  buildHopSvg,
  buildRestSvg,
  catImageUri,
  catScaleFor,
  cursorCatCss,
  DROP_LINES,
  FAR_COLUMNS,
  FAR_LINES,
  gapPx,
  hopDurationMs,
  hopSteps,
  isFar,
  REST_CELL,
  spriteBounds,
  stepAt,
  TICK_MS
} from '../../cursorCatLayout';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'));
const props = pkg.contributes.configuration.properties;

describe('cursor cat settings', () => {
  it('is off by default and only a real true switches it on', () => {
    assert.strictEqual(props['meowter.cursorCat'].type, 'boolean');
    assert.strictEqual(props['meowter.cursorCat'].default, false);
    assert.strictEqual(parseCursorCat(true), true);
    for (const v of [false, undefined, null, 'true', 1, {}, []]) {
      assert.strictEqual(parseCursorCat(v), false, String(v));
    }
  });

  it('has a coat setting that lists exactly the existing coats, orange by default', () => {
    const p = props['meowter.companionCoat'];
    assert.strictEqual(p.type, 'string');
    assert.strictEqual(p.default, 'orange');
    assert.deepStrictEqual(p.enum, COATS.map((c) => c.id));
    assert.deepStrictEqual(p.enum, [...COMPANION_COAT_IDS]);
    assert.deepStrictEqual(p.enumItemLabels, COATS.map((c) => c.name));
    assert.strictEqual(DEFAULT_COMPANION_COAT, p.default);
    assert.strictEqual(COMPANION_COAT_IDS.length, 8);
  });

  it('describes both settings', () => {
    assert.match(props['meowter.cursorCat'].description, /small cat .*end of the line your text cursor is on/);
    assert.match(props['meowter.companionCoat'].description, /Coat of the small cats that keep you company/);
  });

  it('normalizes the coat: a known id stays, anything else is the default', () => {
    for (const id of COMPANION_COAT_IDS) {
      assert.strictEqual(normalizeCompanionCoat(id), id);
    }
    for (const v of ['', 'purple', 'ORANGE', undefined, null, 3, {}]) {
      assert.strictEqual(normalizeCompanionCoat(v), 'orange', String(v));
    }
  });

  it('paints in the companion coat (a bad value gives the default coat)', () => {
    assert.strictEqual(companionCoatVars('siamese'), coatVars('siamese'));
    assert.strictEqual(companionCoatVars('nope'), coatVars('orange'));
    assert.notStrictEqual(companionCoatVars('black'), companionCoatVars('white'));
  });
});

describe('cursor cat visibility', () => {
  it('shows only when the setting is on and no break is running', () => {
    assert.strictEqual(companionVisible(true, false), true);
    assert.strictEqual(companionVisible(true, true), false, 'hidden during a break');
    assert.strictEqual(companionVisible(false, false), false, 'off means off');
    assert.strictEqual(companionVisible(false, true), false);
  });
});

describe('cursor cat size and gap', () => {
  it('measures the painted pixels of the sitting pose (and mirrors them when it faces left)', () => {
    const b = spriteBounds(REST_CELL);
    assert.deepStrictEqual(b, { left: 3, right: 24, top: 11, bottom: 30 });
    const f = spriteBounds(REST_CELL, true);
    assert.strictEqual(f.right - f.left, b.right - b.left);
    assert.strictEqual(f.left, FRAME_SIZE - b.right);
    assert.strictEqual(f.right, FRAME_SIZE - b.left);
    assert.strictEqual(f.bottom, b.bottom);
  });

  it('is drawn at 1x for the default line height and doubles for double-size text', () => {
    assert.strictEqual(catScaleFor(21), 1);
    assert.strictEqual(catScaleFor(19), 1);
    assert.strictEqual(catScaleFor(16), 1);
    assert.strictEqual(catScaleFor(36), 2);
    assert.strictEqual(catScaleFor(54), 3);
    assert.strictEqual(catScaleFor(NaN), 1);
    assert.strictEqual(catScaleFor(0), 1);
  });

  it('is about one line of text tall: 0.9x to 1.3x the line height at common sizes (19 painted px at 1x on the default 21 px line)', () => {
    const painted = spriteBounds(REST_CELL);
    assert.strictEqual(painted.bottom - painted.top, 19);
    assert.ok(Math.abs((19 * catScaleFor(21)) / 21 - 0.905) < 0.001, 'the default line: 0.9x');
    for (const lh of [16, 18, 19, 21, 30, 36, 42, 54]) {
      const ratio = ((painted.bottom - painted.top) * catScaleFor(lh)) / lh;
      assert.ok(ratio >= 0.9 && ratio <= 1.3, `line height ${lh}: ${ratio}`);
    }
  });

  it('leaves a gap of half a character', () => {
    assert.strictEqual(gapPx(8.4), 4);
    assert.strictEqual(gapPx(10), 5);
    assert.strictEqual(gapPx(0), 4, 'a bad width falls back to an 8 px character');
    assert.strictEqual(gapPx(1), 1, 'never touches the text');
  });
});

describe('cursor cat hop', () => {
  const base = { scale: 1, lineHeight: 21, charWidth: 8.4, flip: false };

  it('ends sitting still on the new spot and starts where the old spot is', () => {
    const steps = hopSteps({ ...base, dx: 50, dy: -42 });
    assert.deepStrictEqual(steps[0], { x: 50, y: -42, cell: REST_CELL, flip: false });
    const last = steps[steps.length - 1];
    assert.deepStrictEqual(last, { x: 0, y: 0, cell: REST_CELL, flip: true });
    assert.ok(steps.some((s) => s.cell === 'jumpUp') && steps.some((s) => s.cell === 'jumpFall') && steps.some((s) => s.cell === 'jumpLand'));
    assert.ok(hopDurationMs(steps) <= 1500, 'a short animation');
    assert.strictEqual(hopDurationMs(steps), steps.length * TICK_MS);
  });

  it('arcs above the straight line between the spots', () => {
    const steps = hopSteps({ ...base, dx: 0, dy: 63 });
    const middle = steps[Math.floor(steps.length / 3)];
    assert.ok(middle.y < 63 * (1 - 0.3), 'rises above the straight line');
    assert.ok(steps.every((s) => Number.isInteger(s.x) && Number.isInteger(s.y)), 'whole pixels');
  });

  it('turns toward the new spot (or keeps its facing when it is straight above or below)', () => {
    assert.strictEqual(hopSteps({ ...base, dx: 40, dy: 21 }).pop()?.flip, true, 'old spot to the right: moves left');
    assert.strictEqual(hopSteps({ ...base, dx: -40, dy: 21, flip: true }).pop()?.flip, false);
    assert.strictEqual(hopSteps({ ...base, dx: 0, dy: 21, flip: true }).pop()?.flip, true);
    assert.strictEqual(hopSteps({ ...base, dx: 0, dy: 21, flip: false }).pop()?.flip, false);
  });

  it('drops in from above when the old spot is far away', () => {
    assert.strictEqual(isFar(0, FAR_LINES * 21, 21, 8.4), false);
    assert.strictEqual(isFar(0, FAR_LINES * 21 + 1, 21, 8.4), true);
    assert.strictEqual(isFar(FAR_COLUMNS * 8.4 + 1, 0, 21, 8.4), true);
    const steps = hopSteps({ ...base, dx: 300, dy: 9 * 21 });
    assert.deepStrictEqual([steps[0].x, steps[0].y, steps[0].cell], [0, -DROP_LINES * 21, 'jumpFall']);
    assert.ok(steps.every((s) => s.y <= 0 && s.x === 0));
    assert.deepStrictEqual(steps[steps.length - 1], { x: 0, y: 0, cell: REST_CELL, flip: true });
  });

  it('carries on from the pose it was cut short in', () => {
    const steps = hopSteps({ ...base, dx: 10, dy: 20, startCell: 'jumpFall' });
    assert.strictEqual(steps[0].cell, 'jumpFall');
  });

  it('knows where the cat is part way through, and clamps at the end', () => {
    const steps = hopSteps({ ...base, dx: 40, dy: 21 });
    assert.strictEqual(stepAt(steps, 0), steps[0]);
    assert.strictEqual(stepAt(steps, -5), steps[0]);
    assert.strictEqual(stepAt(steps, TICK_MS * 2 + 1), steps[2]);
    assert.strictEqual(stepAt(steps, 999999), steps[steps.length - 1]);
  });
});

describe('cursor cat picture', () => {
  it('rests as a still picture: no animation of any kind', () => {
    const { svg, image, durationMs } = buildRestSvg('orange', 1, false);
    assert.ok(!/<animate|@keyframes|animation/.test(svg), 'nothing moves, so resting costs no CPU');
    assert.deepStrictEqual(image, { minX: 0, minY: 0, width: 32, height: 32 });
    assert.strictEqual(durationMs, 0);
    assert.ok(svg.includes(coatVars('orange').split(';')[0]), 'carries the coat colours');
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"'));
  });

  it('is a different picture for each coat, and bigger at a bigger scale', () => {
    const pictures = new Set(COMPANION_COAT_IDS.map((id) => buildRestSvg(id, 1, false).svg));
    assert.strictEqual(pictures.size, COMPANION_COAT_IDS.length);
    assert.strictEqual(buildRestSvg('grey', 2, false).image.width, 64);
  });

  it('mirrors the picture when the cat faces left', () => {
    assert.ok(!buildRestSvg('orange', 1, false).svg.includes('scale(-1 1)'));
    assert.ok(buildRestSvg('orange', 1, true).svg.includes('scale(-1 1)'));
  });

  it('plays the hop once on two CSS animations that hold their last keyframe', () => {
    const steps = hopSteps({ dx: 60, dy: -42, scale: 1, lineHeight: 21, charWidth: 8.4, flip: false });
    const built = buildHopSvg(steps, 'calico', 1);
    assert.strictEqual(built.durationMs, hopDurationMs(steps));
    assert.ok(built.svg.includes('@keyframes m{') && built.svg.includes('@keyframes f{'));
    const forwards = built.svg.match(/animation:[^;}]*step-end forwards/g) ?? [];
    assert.strictEqual(forwards.length, 2, 'both animations run once and stay on the last frame');
    assert.ok(!/infinite|<animate/.test(built.svg), 'never loops');
    assert.ok(built.svg.includes('#cell-jumpUp') && built.svg.includes('#cell-jumpLand') && built.svg.includes('id="cell-sitA"'));
    assert.ok(built.svg.includes(coatVars('calico').split(';')[0]));
  });

  it('makes the hop picture big enough for the whole path, with the final spot inside it', () => {
    const steps = hopSteps({ dx: 60, dy: -42, scale: 1, lineHeight: 21, charWidth: 8.4, flip: false });
    const { image } = buildHopSvg(steps, 'orange', 1);
    for (const s of steps) {
      assert.ok(s.x >= image.minX && s.x + 32 <= image.minX + image.width, 'inside horizontally');
      assert.ok(s.y >= image.minY && s.y + 32 <= image.minY + image.height, 'inside vertically');
    }
    assert.ok(image.minX <= 0 && image.minY <= 0);
  });

  it('turns the picture into a data URI', () => {
    const built = buildRestSvg('orange', 1, false);
    assert.ok(catImageUri(built).startsWith('data:image/svg+xml;charset=utf-8,'));
    assert.strictEqual(decodeURIComponent(catImageUri(built).split(',')[1]), built.svg);
  });
});

describe('cursor cat css', () => {
  const rest = (flip: boolean, scale = 1, charWidth = 8.4) =>
    cursorCatCss({ image: buildRestSvg('orange', scale, flip).image, imageUri: 'data:x', scale, charWidth, flip });
  const decl = (css: string, name: string): string => {
    const m = css.match(new RegExp(`(?:^|; )${name}:([^;]*)`));
    assert.ok(m, `${name} is set in ${css}`);
    return m[1].trim();
  };

  it('starts with a valid colour (the rest is injected through backgroundColor)', () => {
    assert.ok(rest(false).startsWith('transparent; '));
  });

  it('is a click-through inline box on the baseline that adds no height to the line', () => {
    const css = rest(false);
    assert.strictEqual(decl(css, 'pointer-events'), 'none');
    assert.strictEqual(decl(css, 'display'), 'inline-block');
    assert.strictEqual(decl(css, 'vertical-align'), 'baseline');
    assert.strictEqual(decl(css, 'width'), '32px');
    assert.strictEqual(decl(css, 'height'), '32px');
    assert.ok(decl(css, 'margin').startsWith('-32px '), 'the top margin cancels the height');
    assert.ok(css.includes('background-image:url("data:x")'));
  });

  it('puts the feet of the sitting pose on the baseline and the first painted pixel half a character from the text', () => {
    for (const flip of [false, true]) {
      const css = rest(flip);
      const b = spriteBounds(REST_CELL, flip);
      assert.strictEqual(decl(css, 'top'), `${FRAME_SIZE - b.bottom}px`, 'feet 2 px above the picture bottom, so move it down');
      const [, right, , left] = decl(css, 'margin').split(' ').map((v) => parseFloat(v));
      assert.strictEqual(left + b.left, 4, 'the first painted pixel is gapPx after the text');
      // no width in the line: a second cat at the same spot lands on top of the first, not beside it
      assert.strictEqual(left + 32 + right, 0);
    }
  });

  it('scales the offsets with the cat', () => {
    const css = rest(false, 2, 16.8);
    const b = spriteBounds(REST_CELL);
    assert.strictEqual(decl(css, 'top'), `${(FRAME_SIZE - b.bottom) * 2}px`);
    const [, , , left] = decl(css, 'margin').split(' ').map((v) => parseFloat(v));
    assert.strictEqual(left + b.left * 2, gapPx(16.8));
  });

  it('keeps the final spot in place when the picture is a bigger hop picture', () => {
    const steps = hopSteps({ dx: 60, dy: -42, scale: 1, lineHeight: 21, charWidth: 8.4, flip: false });
    const built = buildHopSvg(steps, 'orange', 1);
    const css = cursorCatCss({ image: built.image, imageUri: 'data:x', scale: 1, charWidth: 8.4, flip: true });
    const restCss = rest(true);
    const m = decl(css, 'margin').split(' ').map((v) => parseFloat(v));
    const r = decl(restCss, 'margin').split(' ').map((v) => parseFloat(v));
    assert.strictEqual(m[0], -built.image.height);
    // the first painted pixel of the FINAL sprite is at the same place whatever the picture size
    assert.strictEqual(m[3] - built.image.minX, r[3]);
    // the picture's bottom is below the final sprite's bottom by exactly the extra it reaches down
    assert.strictEqual(parseFloat(decl(css, 'top')) - parseFloat(decl(restCss, 'top')), built.image.minY + built.image.height - 32);
    // and neither takes any width in the line, so the two never push each other
    assert.strictEqual(m[3] + built.image.width + m[1], 0);
    assert.strictEqual(r[3] + 32 + r[1], 0);
  });
});
