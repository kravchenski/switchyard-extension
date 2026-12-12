---
name: design-polish
description: Improve the look of the Switchyard extension (side panel, settings) or any Switchyard UI in measured rounds - ground in the design system, shoot before, score against a fixed checklist, subtract, apply tokens, shoot after, repeat until nothing scores 0. Use when asked to redesign, restyle, polish, "make it look better", match the desktop app, or when a page looks generic, inconsistent or unfinished.
---

# Design polish

A design pass is a loop of evidence, not taste. Every change answers a finding, and every finding comes from a screenshot.

## 1. Ground

- Read the design system first: `~/Projects/own/switchyard/desktop/DESIGN.md` (tokens live in `desktop/src/ui.rs`). One sentence holds it: a rail yard on a dot-matrix display, four colors, one monospace font, red only for traffic or trouble.
- Compare it with `static/theme.css`. Write a drift table: token, desktop value, extension value. Drift is a finding.
- Name the page's single job (side panel: talk to the agent and approve its actions; settings: connect to the gateway). Whatever does not serve that job is a candidate to remove.

## 2. Shoot before

```
bun run shoot <dir>/before
```

It builds the extension, serves `dist/` with `chrome.*` stubbed (`scripts/shoot.ts`), and saves light and dark shots of the empty panel, a chat with tools, a question and a table, the permission prompt, a wide panel and the settings page. Put them in one sheet with `magick montage` and look at it. Never screenshot the user's screen.

## 3. Score

Give each item 0 (broken), 1 (passable) or 2 (right), with the file:line or the shot that shows it:

1. **Tokens.** Colors, radii and fonts come from `theme.css` variables. No raw hex in page CSS.
2. **Accent.** Red appears only on the primary action, failures, and live traffic. Never on decoration or on more than one thing that competes for attention.
3. **Type.** One family (Fliege Mono), at most four sizes, weight for emphasis. No second font sneaking in through code or inputs.
4. **Shape.** The radius scale is tiles 28, keys 18, inner 16–20, chips square or pill, used the same way everywhere. Frames are 1 px.
5. **Space.** Spacing steps of 4 (4, 8, 12, 16, 24). Equal things are equally apart. Nothing touches an edge.
6. **Hierarchy.** What to read first is the biggest or the most isolated thing, not the most colorful.
7. **States.** Hover, focus-visible, disabled, running, error, empty, offline. Each is visible and distinct, in both themes.
8. **Parity.** Dark and light carry the same hierarchy. Contrast for text is at least 4.5:1.
9. **Width.** It works at 360 px and at 720 px: no clipping, no lonely stretched lines.
10. **Slop.** No gradients, glows, soft drop shadows, pastel icon tiles, emoji, or colored left-border callouts. Run `node ~/.claude/skills/kill-ai-slop/scripts/scan.mjs static src` and triage each hit.
11. **Copy.** Labels say what happens ("Allow on example.com"), not marketing.
12. **Craft.** Icons share one stroke width and grid, and every aligned element shares an edge.

## 4. Plan

- **Subtract before adding.** Remove what scored 0 because it should not exist, before fixing what should.
- Change tokens in `theme.css` before touching a page. Change a component's class before a single instance of it.
- List each planned change next to the item number it fixes. Drop any change that fixes nothing.

## 5. Apply

Make small commits, one concern each (`style(theme): ...`, `style(panel): ...`). Run `bun run ci` after each.

## 6. Shoot after and compare

```
bun run shoot <dir>/after
magick montage <dir>/before/<shot>.png <dir>/after/<shot>.png -tile 2x1 -geometry +8+8 compare.png
```

Look at every pair. Re-score. Stop when no item is 0 and a round changes no score, or after three rounds. Then list what is left.

## 7. Report

Give the before and after sheets, the score table before and after, and what was deliberately left. A passing build is not proof that it looks right; the screenshots are.
