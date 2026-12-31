// Build the WebView UI bundle, and also emit a single self-contained
// assets/index.html (JS inlined) so the design preview opens from anywhere over
// file:// with no separate-file or MIME pitfalls. The shell inlines
// assets/app-ui.bundle itself (see app/index.tsx); this index.html is only the
// browser preview.

import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { licenses } from './licenses.mjs'

// app.json is the release version of record (it drives the store builds); the
// About footer is stamped from it here so the two can't drift.
const { expo: { version } } = JSON.parse(readFileSync('app.json', 'utf8'))
if (!version) throw new Error('app.json has no expo.version to stamp into the UI')

await build({
  entryPoints: ['src/ui/main.jsx'],
  bundle: true,
  format: 'iife',
  jsx: 'automatic',
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.APP_VERSION': JSON.stringify(version),
    __LICENSES__: JSON.stringify(licenses()),
  },
  outfile: 'assets/app-ui.bundle',
  legalComments: 'none',
})

const js = readFileSync('assets/app-ui.bundle', 'utf8').replace(/<\/script>/g, '<\\/script>')
// Only this script runs, and the page loads nothing from the internet (the
// phone's page has the same policy, app/index.tsx).
const hash = createHash('sha256').update(js).digest('base64')
const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
  <meta name="theme-color" content="#f4efe4">
  <title>PearCare preview</title>
  <style>html,body,#root{height:100%;margin:0;background:#f4efe4}</style>
</head>
<body>
  <div id="root"></div>
  <script>${js}</script>
</body>
</html>
`
writeFileSync('assets/index.html', html)
console.log('built assets/app-ui.bundle + self-contained assets/index.html')
