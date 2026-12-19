/**
 * Settings and rules shared by the small "companion" cats that keep you company while you work (the cat at the end
 * of your cursor line and the cat in the gutter), as opposed to the big cats of a break. Pure (no vscode, no DOM).
 */
import { coatVars, COATS } from './catArt';

/** Keep in step with the `meowter.companionCoat` enum and default in package.json (a unit test checks it). */
export const COMPANION_COAT_IDS: readonly string[] = COATS.map((c) => c.id);
export const DEFAULT_COMPANION_COAT = 'orange';

/** The coat id from the `meowter.companionCoat` setting value; anything that is not one of the coats is the default. */
export function normalizeCompanionCoat(value: unknown): string {
  return typeof value === 'string' && COMPANION_COAT_IDS.includes(value) ? value : DEFAULT_COMPANION_COAT;
}

/** The `meowter.cursorCat` setting value: only a real `true` switches the cat on (off by default). */
export function parseCursorCat(value: unknown): boolean {
  return value === true;
}

/** The `meowter.gutterCat` setting value: only a real `true` switches the cat on (off by default). */
export function parseGutterCat(value: unknown): boolean {
  return value === true;
}

/**
 * Whether the cursor cat is drawn: the setting is on and no break is running (the big cats are out, so the small
 * one steps aside, and comes back when the break ends). The gutter cat does not use this: it stays during a break,
 * except one that brings a visitor (see gutterCatVisible).
 */
export function companionVisible(enabled: boolean, breakActive: boolean): boolean {
  return enabled && !breakActive;
}

/**
 * Whether the gutter cat is drawn: the setting is on, and it is not a break that brings a visitor in place of the
 * cats (in an ordinary break it stays). `visitor` is the very decision the break's surfaces were opened with.
 */
export function gutterCatVisible(enabled: boolean, breakActive: boolean, visitor: boolean): boolean {
  return enabled && !(breakActive && visitor);
}

/** CSS variables that paint a sprite in the companion coat (put them on an ancestor of the sprite's paths). */
export function companionCoatVars(coat: unknown): string {
  return coatVars(normalizeCompanionCoat(coat));
}
