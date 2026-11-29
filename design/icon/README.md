# PearCare icon

Chosen 2026-11-28 (idea 1 of three, mockups at
https://claude.ai/artifact/WZGx6YdfhGYzJ2ST7LigCa): the suite's two-tone pear
(lit half rgb(170,202,58), as PearOffice) with a cream heart, on PearCare's
deep green #1f3f2a. Hand-written SVG, 100x100 view box.

- `pearcare.svg` - full bleed, for phones and stores (each system adds its own
  corners). Rendered to `assets/images/icon.png`.
- `pearcare-foreground.svg` - the pear alone at 68%, inside the Android
  adaptive icon safe zone (background `#1f3f2a` in `app.json`). Rendered to
  `assets/images/adaptive-icon.png`, also used by the splash screen.
- `pearcare-monochrome.svg` - white silhouette with the heart cut out, for
  Android themed icons. Rendered to `assets/images/monochrome-icon.png`.
- `pearcare-notification.svg` - the same silhouette, 96 px, for the status
  bar. Rendered to `assets/images/notification-icon.png`.

Re-render: `magick -background none -density 300 <file>.svg -resize 1024x1024 <out>.png`
(96x96 for the notification icon).
