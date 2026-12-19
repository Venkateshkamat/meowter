import * as fs from 'fs';
import * as path from 'path';

/**
 * Now and then a break brings a different visitor instead of the cats.
 *
 * Whether a break does is DERIVED from data every window already shares, so all windows agree without talking to
 * each other, a re-render or a window reload in the middle of a break cannot flip it, and no extra state has to be
 * written: the break's id (see SharedState) mixed with a per-install salt kept in a small file next to the shared
 * state file (every window of the install reads the same one).
 */

/** About one break in this many brings the visitor. */
export const VISITOR_ODDS = 10;

/** File name of the salt, in the same directory as the shared state file. */
export const SALT_FILE = 'visitor.salt';

/** A 32-bit integer hash with good avalanche (the finalizer of MurmurHash3), so ids close together are not related. */
function mix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The hash of one break under one salt (an unsigned 32-bit integer). */
export function breakHash(breakId: number, salt: number): number {
  return mix32(mix32((salt | 0) ^ 0x9e3779b9) ^ mix32((breakId | 0) + 0x7f4a7c15));
}

/** Whether the break with this id brings the visitor, for the install whose salt this is. */
export function isVisitorBreak(breakId: number, salt: number): boolean {
  return breakHash(breakId, salt) % VISITOR_ODDS === 0;
}

function parseSalt(text: string): number | undefined {
  const trimmed = text.trim();
  const value = /^\d{1,10}$/.test(trimmed) ? Number(trimmed) : NaN; // (an empty file is not a salt)
  return Number.isInteger(value) && value <= 0xffffffff ? value : undefined;
}

async function readSalt(file: string): Promise<number | undefined> {
  try {
    return parseSalt(await fs.promises.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The salt of this install, created on first use. Windows starting at the same moment must end up with the SAME
 * salt: it is written to a temp file first and then hard-linked into place, which fails if the file already exists,
 * so exactly one writer wins and nobody ever reads a half-written file. Returns undefined when the directory cannot
 * be used (then the visitor simply never comes: windows could not agree anyway).
 */
export async function ensureSalt(dir: string, random: () => number = Math.random): Promise<number | undefined> {
  const file = path.join(dir, SALT_FILE);
  const existing = await readSalt(file);
  if (existing !== undefined) {
    return existing;
  }
  const mine = Math.floor(random() * 0x100000000) >>> 0;
  const tmp = `${file}.${process.pid}.${Math.floor(random() * 1e9)}.tmp`;
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(tmp, String(mine), 'utf8');
    try {
      await fs.promises.link(tmp, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        // No hard links here (some network or removable file systems): create the file exclusively instead.
        await fs.promises.writeFile(file, String(mine), { encoding: 'utf8', flag: 'wx' });
      }
    }
  } catch {
    // fall through: another window may have made the file, or it cannot be made
  } finally {
    await fs.promises.unlink(tmp).catch(() => undefined);
  }
  return readSalt(file);
}
