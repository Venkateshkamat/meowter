import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { breakHash, ensureSalt, isVisitorBreak, SALT_FILE, VISITOR_ODDS } from '../../visitor';

const SALTS = [0, 1, 42, 12345, 0xdeadbeef, 0xffffffff, 2718281828];

/** The ids (1..n) of the breaks that bring the visitor under one salt. */
function hits(salt: number, n: number): number[] {
  const out: number[] = [];
  for (let id = 1; id <= n; id++) if (isVisitorBreak(id, salt)) out.push(id);
  return out;
}

describe('which breaks bring the visitor', () => {
  it('is about one break in ten: between 8% and 12% over 10,000 break ids, for every salt tried', () => {
    assert.strictEqual(VISITOR_ODDS, 10);
    for (const salt of SALTS) {
      const share = hits(salt, 10000).length / 10000;
      assert.ok(share >= 0.08 && share <= 0.12, `salt ${salt}: ${(share * 100).toFixed(2)}%`);
    }
  });

  it('is about one in ten for random salts too, over a long run of ids', () => {
    let state = 12345;
    const next = (): number => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
    let total = 0;
    let count = 0;
    for (let s = 0; s < 40; s++) {
      const salt = next();
      for (let id = 1; id <= 1000; id++) {
        total++;
        if (isVisitorBreak(id, salt)) count++;
      }
    }
    const share = count / total;
    assert.ok(share > 0.09 && share < 0.11, `${(share * 100).toFixed(2)}% of ${total}`);
  });

  it('is the same every time for the same break and salt (all windows, any re-render or reload)', () => {
    for (const salt of SALTS) {
      for (let id = 0; id < 300; id++) {
        const first = isVisitorBreak(id, salt);
        for (let again = 0; again < 3; again++) assert.strictEqual(isVisitorBreak(id, salt), first);
        assert.strictEqual(breakHash(id, salt), breakHash(id, salt));
      }
    }
  });

  it('has no fixed period: not every tenth break, and not periodic at any small period', () => {
    for (const salt of SALTS) {
      const run = 10000;
      const seq = Array.from({ length: run }, (_, i) => isVisitorBreak(i + 1, salt));
      const ids = hits(salt, run);
      // The gaps between visitors vary a lot (a fixed interval would have a single gap value).
      const gaps = new Set<number>();
      for (let i = 1; i < ids.length; i++) gaps.add(ids[i] - ids[i - 1]);
      assert.ok(gaps.size >= 15, `salt ${salt}: only ${gaps.size} different gaps`);
      // No residue class takes the visitors: they do not fall on "every n-th" break for any n up to 60.
      for (let n = 2; n <= 60; n++) {
        const byResidue = new Array<number>(n).fill(0);
        for (const id of ids) byResidue[id % n]++;
        const biggest = Math.max(...byResidue) / ids.length;
        assert.ok(biggest < 1.6 / n + 0.05, `salt ${salt}: residue class of ${n} holds ${(biggest * 100).toFixed(1)}%`);
      }
      // Not a repeating pattern either: the sequence does not match itself shifted by any small period.
      for (let period = 1; period <= 200; period++) {
        let same = 0;
        for (let i = period; i < run; i++) if (seq[i] === seq[i - period]) same++;
        // Independent draws agree about 0.9*0.9 + 0.1*0.1 = 82% of the time; a periodic sequence agrees 100%.
        assert.ok(same / (run - period) < 0.86, `salt ${salt}: period ${period} agrees ${((same / (run - period)) * 100).toFixed(1)}%`);
      }
    }
  });

  it('does not come in streaks: two visitor breaks in a row are rare, and a long run without one is rare too', () => {
    for (const salt of SALTS) {
      const ids = hits(salt, 10000);
      let back = 0;
      let longest = 0;
      for (let i = 1; i < ids.length; i++) {
        if (ids[i] - ids[i - 1] === 1) back++;
        longest = Math.max(longest, ids[i] - ids[i - 1]);
      }
      assert.ok(back / ids.length < 0.2, `salt ${salt}: ${back} of ${ids.length} follow directly`);
      assert.ok(longest < 120, `salt ${salt}: ${longest} breaks without a visitor`);
    }
  });

  it('differs between installs: another salt picks other breaks', () => {
    const a = new Set(hits(1, 5000));
    const b = hits(2, 5000);
    const shared = b.filter((id) => a.has(id)).length;
    assert.ok(shared / b.length < 0.3, `${shared} of ${b.length} breaks are the same`);
  });

  it('handles any break id and salt without throwing (a deleted state file starts the ids over)', () => {
    for (const id of [0, 1, 2, 2 ** 31 - 1, 2 ** 31, 2 ** 32 + 5, Number.MAX_SAFE_INTEGER]) {
      assert.strictEqual(typeof isVisitorBreak(id, 7), 'boolean');
    }
    assert.strictEqual(isVisitorBreak(5, 3), isVisitorBreak(5, 3));
  });
});

describe('the install salt', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meowter-salt-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is made on first use and read back afterwards', async () => {
    const first = await ensureSalt(dir);
    assert.ok(first !== undefined && Number.isInteger(first) && first >= 0 && first <= 0xffffffff);
    assert.strictEqual(await ensureSalt(dir), first);
    assert.strictEqual(fs.readFileSync(path.join(dir, SALT_FILE), 'utf8'), String(first));
  });

  it('is the same in every window that starts at the same moment', async () => {
    for (let round = 0; round < 8; round++) {
      const sub = path.join(dir, `r${round}`);
      const salts = await Promise.all(Array.from({ length: 16 }, () => ensureSalt(sub)));
      assert.ok(salts[0] !== undefined);
      assert.deepStrictEqual(new Set(salts).size, 1, `round ${round}: ${salts.join(',')}`);
      assert.strictEqual(await ensureSalt(sub), salts[0]);
      // Two windows therefore agree on every break.
      for (let id = 1; id <= 50; id++) {
        assert.strictEqual(isVisitorBreak(id, salts[0] as number), isVisitorBreak(id, salts[15] as number));
      }
    }
  });

  it('leaves nothing but the salt file behind (no temp files)', async () => {
    await Promise.all(Array.from({ length: 6 }, () => ensureSalt(dir)));
    assert.deepStrictEqual(fs.readdirSync(dir), [SALT_FILE]);
  });

  it('creates the directory if it is missing', async () => {
    const deep = path.join(dir, 'a', 'b');
    assert.ok((await ensureSalt(deep)) !== undefined);
    assert.ok(fs.existsSync(path.join(deep, SALT_FILE)));
  });

  it('never reads an empty or half-written file as the salt, and never overwrites a file it cannot read', async () => {
    fs.writeFileSync(path.join(dir, SALT_FILE), '');
    assert.strictEqual(await ensureSalt(dir), undefined);
    fs.writeFileSync(path.join(dir, SALT_FILE), 'not a number');
    assert.strictEqual(await ensureSalt(dir), undefined);
    assert.strictEqual(fs.readFileSync(path.join(dir, SALT_FILE), 'utf8'), 'not a number');
    fs.writeFileSync(path.join(dir, SALT_FILE), '99999999999');
    assert.strictEqual(await ensureSalt(dir), undefined);
    fs.writeFileSync(path.join(dir, SALT_FILE), ' 123 \n');
    assert.strictEqual(await ensureSalt(dir), 123);
  });

  it('gives up quietly when the directory cannot be used (the visitor then simply never comes)', async () => {
    const blocker = path.join(dir, 'file');
    fs.writeFileSync(blocker, 'x');
    assert.strictEqual(await ensureSalt(path.join(blocker, 'sub')), undefined);
  });

  it('uses the random numbers it is given (a salt of 0 is allowed)', async () => {
    assert.strictEqual(await ensureSalt(dir, () => 0), 0);
    assert.strictEqual(await ensureSalt(dir, () => 0.5), 0);
  });
});
