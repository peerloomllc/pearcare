// Google Play feature graphic (1024x500), drawn from PearCare's own pieces:
// the paper and note colors (DESIGN.md), the bundled Literata and Manrope
// fonts (src/ui/fonts.js) and the setup characters (src/ui/Characters.jsx).
// Renders an HTML page with headless Chrome.
//
// Usage: node scripts/feature-graphic.mjs
// Output: metadata/android/play-listing/feature-1024x500.png

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

// The fonts: fonts.js is one `export const FONT_CSS = "..."` line.
const fontCss = JSON.parse(read('src/ui/fonts.js').match(/export const FONT_CSS = (".*")/)[1])

// The characters: the SVG object literal at the top of Characters.jsx.
const charSrc = read('src/ui/Characters.jsx')
const svgBlock = charSrc.slice(charSrc.indexOf('const SVG = {') + 'const SVG = '.length, charSrc.indexOf('\n}\n') + 2)
const SVG = Function('return ' + svgBlock)()
const charCss = charSrc.match(/:root,:root\[data-theme="light"\]\{[^}]*\}/)[0]

const icon = readFileSync(join(root, 'assets/images/icon.png')).toString('base64')
const pic = (k, label) => `<figure><div class="pic">${SVG[k]}</div><figcaption>${label}</figcaption></figure>`

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
${fontCss}
${charCss}
html,body{margin:0;width:1024px;height:500px;overflow:hidden;background:#f4efe4;--color-text-secondary:#5e5546}
body{display:flex;align-items:center;justify-content:space-between;padding:0 56px 0 60px;box-sizing:border-box;font-family:'Manrope',sans-serif;color:#2a2620}
.note{width:440px;background:#fffdf8;border-top:14px solid #c98b4a;border-radius:8px;box-shadow:0 12px 30px rgba(60,45,20,.14);padding:30px 34px 32px;transform:rotate(-1.2deg);box-sizing:border-box}
.brand{display:flex;align-items:center;gap:16px;margin-bottom:18px}
.brand img{width:64px;height:64px;border-radius:15px}
h1{font-family:'Literata',serif;font-weight:600;font-size:56px;line-height:1;margin:0}
.lead{font-family:'Literata',serif;font-weight:600;font-size:27px;line-height:1.3;margin:0 0 12px}
.sub{font-size:19px;color:#5e5546;margin:0}
.grid{display:grid;grid-template-columns:repeat(2,170px);gap:18px 26px}
figure{margin:0;text-align:center}
.pic{width:132px;height:132px;margin:0 auto 8px}.pic svg{width:100%;height:100%}
figcaption{font-size:18px;font-weight:700;color:#2f5a3e}
</style></head><body>
<section class="note">
  <div class="brand"><img src="data:image/png;base64,${icon}" alt=""><h1>PearCare</h1></div>
  <p class="lead">Care reminders in a voice you choose</p>
  <p class="sub">For you, family, kids and pets.<br>No account and no ads.</p>
</section>
<section class="grid">${pic('self', 'Yourself')}${pic('other', 'Someone else')}${pic('pet', 'A pet')}${pic('child', 'A child')}</section>
</body></html>`

const dir = mkdtempSync(join(tmpdir(), 'pearcare-feature-'))
const page = join(dir, 'feature.html')
writeFileSync(page, html)
const out = join(root, 'metadata/android/play-listing/feature-1024x500.png')
const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find((c) => { try { execFileSync('which', [c], { stdio: 'ignore' }); return true } catch { return false } })
if (!chrome) throw new Error('needs google-chrome or chromium')
execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1024,500', '--screenshot=' + out, 'file://' + page], { stdio: 'ignore' })
rmSync(dir, { recursive: true, force: true })
console.log('wrote ' + out)
