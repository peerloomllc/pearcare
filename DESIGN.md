# PearCare design

Direction chosen 2026-11-28: **Kitchen Note**. Warm paper colors, a serif for
headings and for the voice, and the reminder shown as a note on the fridge.
Mockups (light and dark):
https://claude.ai/artifact/WZGx6YdfhGYzJ2ST7LigCa

PearCare follows the suite's shared style (PearList, PearCircle, PearCal) so it
feels like part of the same family, and changes it only where older eyes and
hands need it. Each change from the suite is listed under "Where PearCare
differs".

## Kept from the suite

- **Manrope** for all interface text, bundled in the app (`fonts.js`, base64
  `@font-face`) like PearList. No font is fetched from the network.
- **Theme variables** with the suite's names: `--color-primary`,
  `--color-primary-dark`, `--color-text-primary|secondary|muted|on-primary`,
  `--color-surface-base|card|elevated|input`, `--color-border`,
  `--color-divider`, `--color-error|warn|success`, switched by
  `[data-theme="light"|"dark"]` on `<html>`.
- **Theme picker**: Phone / Light / Dark, the same segmented control as
  PearList; "Phone" follows the system setting.
- **Spacing scale** 4, 8, 12, 16, 20, 24, 32, 48 and **radius scale** 4, 8,
  10, 14, 20 (sheets), full.
- **Bottom tab bar**: Today, Settings, About, as in PearList (icon over label,
  filled icon in the primary color when selected).
- **Bottom sheets** for pickers and editors (PearList's `BottomSheet`: tap
  outside, the X or drag down to close).
- **Phosphor icons** (`@phosphor-icons/react`), regular weight, fill when
  selected.
- **Button press**: scale to 0.97 for 120 ms, haptics on the main actions.
- **Safe areas** through `--pear-safe-*` variables.
- **About page** with the suite's Support Development tab and donation
  reminder (already built).
- No ads, no tracking, plain English, no em dashes.

## Where PearCare differs, and why

| | Suite | PearCare | Why |
| --- | --- | --- | --- |
| Default theme | Dark | Light (paper) | Older eyes read dark text on light paper more easily; dark stays one tap away. |
| Body text | 14-16 px, weight 300 | 20 px, weight 400 | Thin small text is hard to read with age. Never below 17 px. |
| Headings | Manrope 400 | Literata 600 (serif) | The warm, personal feel of the direction. Bundled like Manrope. |
| Buttons | 48 px tall | at least 60 px; tap targets at least 48 px | Less precise fingers. |
| Accent | Bright green #9FE15A / #5BAF3A | Deep green #2f5a3e (light), #93cfa0 (dark) | Same family as the suite green, dark enough for white text (7.9:1). |
| Voice line | n/a | Literata 24 px on a "note" card | The voice is the product; it gets the most room. |

## Palette

| Token | Light | Dark |
| --- | --- | --- |
| surface-base (the paper) | #f4efe4 | #1c1915 |
| surface-card (the note) | #fffdf8 | #28231d |
| text-primary | #2a2620 | #f1ece2 |
| text-secondary | #5e5546 | #bdb29f |
| border | #ddd4c2 | #3d362c |
| divider | #e6ddcb | #3a332a |
| edge (text fields, a switch that is off) | #94815b | #847664 |
| primary | #2f5a3e | #93cfa0 |
| text-on-primary | #ffffff | #10261a |
| note edge (accent) | #c98b4a | #c98b4a |

All text pairs pass 4.5:1, and field edges, the off switch and its knob pass 3:1. Done and to-do never rely on color alone: a ticked
box and a line through the text.

## Rules for new screens

1. One main action per screen, full width, at the bottom or in the note card.
2. Lists are rows on one card, divided by thin lines, time on the right.
3. The voice line appears on Today and in reminders; everywhere else the app
   speaks plainly.
4. No screen needs scrolling to reach its main button on a 720x1600 phone.
5. Dark mode is designed, not inverted: warm browns, never pure black.
6. Buttons side by side are the same width and height (Took it and Later
   split 50/50); stacked buttons are full width.
7. Text is centered wherever its block is centered (sheet titles, sheet text,
   button labels, empty states); icon and label share one line.
8. Every tap buzzes: one listener in `App` sends `shell:haptic` for any button
   or tappable. `data-haptic="success"` on completing actions (Took it, Done,
   Save), `data-haptic="warn"` on destructive ones (Delete).
9. Nothing scrolls visibly under the status bar: the page color covers that
   strip.
