# Meowter

[![VS Marketplace downloads](https://vsmarketplacebadges.dev/downloads-short/venkateshkamat.meowter-cats.svg?label=VS%20Marketplace%20downloads)](https://marketplace.visualstudio.com/items?itemName=venkateshkamat.meowter-cats)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/venkateshkamat/meowter-cats?label=Open%20VSX%20downloads&color=a60ee5)](https://open-vsx.org/extension/venkateshkamat/meowter-cats)
[![Release](https://img.shields.io/github/v/release/Venkateshkamat/meowter?label=release)](https://github.com/Venkateshkamat/meowter/releases/latest)
[![License: MIT](https://img.shields.io/github/license/Venkateshkamat/meowter)](LICENSE)

> Pixel-art cats take over your editor when it's time for a break.

![Meowter: two cats face off, hiss and fight in a dust cloud, while a third climbs the side of the editor and a fourth jumps across the code](media/demo.gif)

## What it does

- Counts only the time you are actively using the editor, shared across all your windows.
- When the break is due, small pixel cats play on top of your code. They never block typing or clicking.
- Click **🐱 I took a break ⏸** in the status bar (or the notification) to send them away and restart the timer.
- The timer starts over every day at 12 am local time (a break still showing then ends too).
- If no editor is open, the cats play in a tab instead.
- Works in VS Code and Cursor.

## Cat styles

| Style | What the cat does |
| --- | --- |
| Wanderer | Walks, runs, sits, sleeps and swipes along the floor, and now and then stops, turns lucky gold and beckons like a lucky cat. |
| Climber | Climbs the side edges, hangs and grabs, then comes down. |
| Bouncer | Bounces in big arcs across the middle. |
| Yarn chaser | Chases and bats a ball of yarn. |
| Fighters | A pair that squares up, hisses and brawls in a dust cloud. |

Cats are dealt out to the enabled styles in turn, so the default 6 cats are one of each style. Fighters always take two cats, so a pair appears from 6 cats.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `meowter.breakIntervalMinutes` | 50 | Minutes of active use before a break. |
| `meowter.idleThresholdMinutes` | 5 | Minutes without input after which time stops counting. |
| `meowter.catCount` | 6 | Cats in each window (2 to 30), shared out over its visible editors. |
| `meowter.styles` | all on | Turn each style on or off: `wanderer`, `climber`, `bouncer`, `yarnChaser`, `fighters`. |
| `meowter.cursorCat` | off | Show a small cat that sits at the end of the line your text cursor is on. It hops when the cursor moves to another line, and steps aside during a break. |
| `meowter.gutterCat` | off | Show a small cat that sits in the margin beside the line numbers and now and then plays. It sits or sleeps, and every 20 seconds or so plays for a few seconds (a blink, a groom, a stretch, a hop to another line). It lives in the active editor only and stays during a break. |
| `meowter.companionCoat` | `orange` | Coat of the small cats that keep you company (the cursor cat and the gutter cat): `orange`, `grey`, `black`, `white`, `calico`, `tuxedo`, `brown` or `siamese`. |

Command: **Meowter: Set Break Interval**.

## Known limitations

- Cats move with the text when you scroll sideways.
- The cursor cat sits just after the last character, so at the end of a long line that is not wrapped it can be partly under the scrollbar when the editor first scrolls to the cursor; scroll right a little to bring all of it into view.
- The gutter cat needs the editor's margin (`editor.glyphMargin`, on by default). Where a breakpoint shares the cat's line, the margin widens to fit both; the cat moves to another line when you set one on its line, and likewise when your text cursor arrives on its line (the quick-fix lightbulb would widen the margin there too).
- Very long lines can make the cats' area narrower than the editor (not with word wrap on).
- When you scroll fast, the cats can vanish for a moment until they catch up with the new lines.

## Feedback and contributing

Found a bug, or have an idea for a new cat? [Open an issue](https://github.com/Venkateshkamat/meowter/issues/new) and I will look into it. For bugs, please include your editor (VS Code or Cursor), its version and your operating system.

Want to fix or add something yourself? [Pull requests](https://github.com/Venkateshkamat/meowter/pulls) are welcome. Run `npm run compile` and `npm run test:unit` before you open one.

## Development

```sh
npm ci
npm run compile
npm test
npx vsce package
```

## Releasing

Publishing is automatic: creating a GitHub release publishes the extension to the VS Code Marketplace and to Open VSX (for Cursor), and attaches the `.vsix` to the release.

1. Bump `version` in `package.json` and add a `CHANGELOG.md` entry; run `npm test` locally (CI runs only the unit tests); push to `main`.
2. Create a GitHub release with the tag `vX.Y.Z` (it must match `version`). Pre-releases are skipped and publish nothing.
3. If a store failed (outage, expired token), fix it and re-run: Actions, Publish, "Run workflow" with the tag. A version a store already has is skipped.

Needs two repository secrets (Settings, Secrets and variables, Actions): `VSCE_PAT` (Marketplace token) and `OVSX_PAT` (Open VSX token). The Open VSX namespace must exist once (`npx ovsx create-namespace <publisher> -p <token>`).

## License

MIT, see [LICENSE](LICENSE).

## Compatibility

![VS Code 1.90+](https://img.shields.io/badge/VS%20Code-1.90%2B-0078d7)
![Cursor supported](https://img.shields.io/badge/Cursor-supported-000000)
![Platforms: macOS, Windows, Linux](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)
