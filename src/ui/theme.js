// PearCare design tokens: the suite's variable names (PearList, PearCircle,
// PearCal) with the Kitchen Note palette from DESIGN.md. Light paper is the
// look; dark is warm browns. Text is large (body 20px, never below 17px) and
// buttons are at least 60px tall, for older eyes and hands.

import { FONT_CSS } from './fonts.js'

export const FONT = "'Manrope', -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
export const SERIF = "'Literata', Georgia, serif"
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

export const spacing = { xs: 4, sm: 8, md: 12, base: 16, lg: 20, xl: 24, xxl: 32, xxxl: 48 }
export const radius = { sm: 4, md: 8, lg: 10, xl: 14, sheet: 20, full: 9999 }

const v = (n) => `var(--color-${n})`
export const colors = {
  primary: v('primary'), primaryDark: v('primary-dark'), primaryTint: v('primary-tint'),
  error: v('error'), warn: v('warn'), warnBg: v('warn-bg'), success: v('success'), note: v('note'),
  text: { primary: v('text-primary'), secondary: v('text-secondary'), muted: v('text-muted'), onPrimary: v('text-on-primary') },
  surface: { base: v('surface-base'), card: v('surface-card'), elevated: v('surface-elevated'), input: v('surface-input') },
  border: v('border'), divider: v('divider'), edge: v('edge'),
}

// Light (the paper) is the plain :root, so a page with no data-theme yet is
// still readable.
const THEME_VARS = `
:root, :root[data-theme="light"]{
  --color-primary:#2f5a3e; --color-primary-dark:#1f3f2a; --color-primary-tint:#e3ece4;
  --color-error:#a3271d; --color-warn:#8a4f00; --color-warn-bg:#fbecc8; --color-success:#2f5a3e; --color-note:#c98b4a;
  --color-text-primary:#2a2620; --color-text-secondary:#5e5546; --color-text-muted:#6b6152; --color-text-on-primary:#ffffff;
  --color-surface-base:#f4efe4; --color-surface-card:#fffdf8; --color-surface-elevated:#efe7d7; --color-surface-input:#fffdf8;
  --color-border:#ddd4c2; --color-divider:#e6ddcb; --color-edge:#94815b;
  --note-shadow:0 1px 0 #d9cfbd, 0 8px 22px rgba(60,45,20,0.12); --scrim:rgba(42,38,32,0.55);
}
:root[data-theme="dark"]{
  --color-primary:#93cfa0; --color-primary-dark:#6fae80; --color-primary-tint:#24382b;
  --color-error:#f0897c; --color-warn:#f0c070; --color-warn-bg:#3a2e1a; --color-success:#93cfa0; --color-note:#c98b4a;
  --color-text-primary:#f1ece2; --color-text-secondary:#bdb29f; --color-text-muted:#9e9381; --color-text-on-primary:#10261a;
  --color-surface-base:#1c1915; --color-surface-card:#28231d; --color-surface-elevated:#332d25; --color-surface-input:#221e19;
  --color-border:#3d362c; --color-divider:#3a332a; --color-edge:#847664;
  --note-shadow:0 1px 0 #14110e, 0 8px 22px rgba(0,0,0,0.35); --scrim:rgba(0,0,0,0.6);
}`

const RESET = `
:root{--pear-safe-top:env(safe-area-inset-top,0px);--pear-safe-bottom:env(safe-area-inset-bottom,0px);--pear-safe-left:env(safe-area-inset-left,0px);--pear-safe-right:env(safe-area-inset-right,0px)}
*,*::before,*::after{box-sizing:border-box}
*{-webkit-tap-highlight-color:transparent}
html,body,#root{min-height:100%;margin:0}
/* The shell paints a background before JS runs (app/index.tsx buildHtml); the
   theme background must win on all three, or the overscroll area shows it. */
html,body,#root{background:var(--color-surface-base)}
body{color:var(--color-text-primary);font:400 20px/1.45 ${FONT};-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
button{font-family:${FONT};transition:transform 120ms cubic-bezier(0.2,0,0,1)}
button:active{transform:scale(0.97)}
button:disabled:active{transform:none}
`

const APP = `
.app{display:flex;flex-direction:column;height:100vh;height:100dvh}
/* Content scrolls under a transparent status bar; cover that strip with the page color. */
.app::before{content:'';position:fixed;top:0;left:0;right:0;height:var(--pear-safe-top);background:var(--color-surface-base);z-index:50;pointer-events:none}
/* At the largest text size, side-by-side choices stack so every word fits and
   the buttons stay the same size (DESIGN.md rule 6). */
[data-textsize="140"] .segmented{flex-direction:column}
.app>.scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.screen{min-height:100%;padding:calc(var(--pear-safe-top) + 24px) calc(var(--pear-safe-right) + 20px) calc(var(--pear-safe-bottom) + 28px) calc(var(--pear-safe-left) + 20px);max-width:640px;margin:0 auto}
.app .screen{min-height:0;padding-bottom:28px}
h1{font-family:${SERIF};font-weight:600;font-size:34px;line-height:1.15;margin:4px 0 16px}
h2{font-family:${SERIF};font-weight:600;font-size:22px;line-height:1.25;margin:28px 4px 12px}
.notes{margin-bottom:20px}.notes h2{text-align:center;margin:28px 0 0}.notes h3{text-align:center;font-size:19px;margin:18px 0 8px;color:var(--color-primary)}.notes ul{margin:0;padding-left:24px}.notes li{margin-bottom:10px;line-height:1.45}
.license{padding:0 16px 24px;font-size:17px;line-height:1.45;white-space:pre-line;overflow-wrap:anywhere;color:var(--color-text-secondary)}.license b{display:block;margin-bottom:8px;color:var(--color-text-primary)}
p{margin:0 0 16px}
b{font-weight:700}
.muted{color:var(--color-text-secondary)}
.small{font-size:19px}
.row{display:flex;gap:12px;align-items:center}
.spread{justify-content:space-between}
.step{color:var(--color-text-secondary);font-size:19px;font-weight:500;margin:0 0 4px}
.kicker{display:block;color:var(--color-text-secondary);font-size:19px;font-weight:500}

.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:60px;border-radius:14px;border:2px solid var(--color-primary);background:var(--color-primary);color:var(--color-text-on-primary);font:700 21px/1.2 ${FONT};padding:12px 18px;margin:12px 0;text-align:center;cursor:pointer}
.btn.secondary{background:transparent;color:var(--color-primary)}
.btn.plain{background:transparent;border-color:transparent;color:var(--color-primary);text-decoration:underline;text-underline-offset:4px;min-height:52px;font-weight:600}
.btn.danger{background:transparent;border-color:var(--color-error);color:var(--color-error)}
.btn.danger.solid{background:var(--color-error);color:var(--color-surface-card)}
.btn.inline{display:inline-flex;width:auto;min-height:60px;margin:0;padding:8px 18px;font-size:19px;flex-shrink:0}
.btn:disabled{background:var(--color-surface-elevated);border-color:var(--color-border);color:var(--color-text-secondary);cursor:default}

.choice{display:flex;align-items:center;gap:12px;width:100%;text-align:left;min-height:72px;border-radius:14px;border:2px solid var(--color-border);background:var(--color-surface-card);color:var(--color-text-primary);font:inherit;padding:14px 18px;margin:12px 0;cursor:pointer}
.choice .body{flex:1;min-width:0}
.choice.on{border-color:var(--color-primary);background:var(--color-primary-tint);box-shadow:0 0 0 1px var(--color-primary) inset}
.choice:disabled{color:var(--color-text-secondary);background:var(--color-surface-elevated);cursor:default}
.choice .sub{display:block;font-size:19px;color:var(--color-text-secondary);margin-top:4px}
.choice.on .sub{color:var(--color-text-primary)}
.btn.secondary.on{background:var(--color-primary-tint);border-color:var(--color-primary);box-shadow:0 0 0 1px var(--color-primary) inset}

.foot{position:sticky;bottom:0;background:var(--color-surface-base);margin:0 -20px calc(-28px - var(--pear-safe-bottom));padding:0 20px calc(var(--pear-safe-bottom) + 8px);border-top:1px solid var(--color-border)}
.foot .btn{margin:8px 0}
.pair{display:flex;gap:12px}
.pair .btn{flex:1 1 0;min-width:0;margin:0;padding-left:10px;padding-right:10px}
.foot .pair{padding-top:12px}
.btn.secondary:disabled{background:transparent;border-color:var(--color-border);color:var(--color-text-muted)}

/* First run and setup: the page fills the screen, so the footer sits at the
   bottom even when the step is short, and the status bar strip is covered. */
.setup{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}
.setup::before{content:'';position:fixed;top:0;left:0;right:0;height:var(--pear-safe-top);background:var(--color-surface-base);z-index:50;pointer-events:none}
.setup>.foot{margin-top:auto;position:static}
.setup>.stage{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:18px;text-align:center;padding:16px 8px}
.setup>.bottom .btn:first-child{margin-top:0}
.disc{border-radius:50%;background:var(--color-primary-tint);color:var(--color-primary);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.progress{display:flex;align-items:center;gap:12px;margin:0 0 12px}
.progress .track{flex:1;height:8px;border-radius:4px;background:var(--color-border);overflow:hidden}
.progress .fill{height:100%;background:var(--color-primary);transition:width 200ms ease}
.progress .count{font-size:19px;font-weight:600;color:var(--color-text-secondary);flex-shrink:0}
.pic-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:4px 0 8px}
.pic-card{position:relative;display:grid;grid-template-rows:96px auto auto;justify-items:center;align-content:start;gap:6px;padding:14px 8px 12px;border:2px solid var(--color-border);border-radius:16px;background:var(--color-surface-card);color:var(--color-text-primary);font:inherit;text-align:center;cursor:pointer;transition:transform .25s,border-color .25s,box-shadow .25s}
.pic-card .char{align-self:center}
.pic-card.on{border-color:var(--color-primary);transform:translateY(-4px);box-shadow:var(--note-shadow)}
.pic-label{font-weight:700;font-size:19px;line-height:1.2}
.pic-sub{display:block;font-size:19px;line-height:1.35;color:var(--color-text-secondary)}
.pic-tick{position:absolute;top:8px;right:8px;width:30px;height:30px;border-radius:50%;background:var(--color-primary);color:var(--color-text-on-primary);display:flex;align-items:center;justify-content:center;animation:pc-pop .35s cubic-bezier(.3,1.6,.5,1)}
.pic-row{display:grid;grid-template-columns:72px minmax(0,1fr);gap:14px;align-items:center;padding:14px;border:2px solid var(--color-border);border-radius:16px;background:var(--color-surface-card);color:var(--color-text-primary);font:inherit;text-align:left;cursor:pointer}
.pic-row b{display:block;font-size:19px;margin-bottom:2px}
@media (prefers-reduced-motion:reduce){.pic-card,.pic-card.on{transition:none;transform:none}.pic-tick{animation:none}}
.preview{background:var(--color-surface-card);border-radius:6px;border-top:8px solid var(--color-note);box-shadow:var(--note-shadow);padding:14px 16px;margin:20px 0 8px}
.preview .tag{display:block;font-size:19px;font-weight:600;color:var(--color-text-secondary);letter-spacing:0.04em;text-transform:uppercase}
.preview .voice{margin:4px 0 0;font-family:${SERIF};font-size:21px;line-height:1.4;font-weight:500}

.card{background:var(--color-surface-card);border:1px solid var(--color-border);border-radius:10px;padding:16px 18px;margin:12px 0}
.card.flush{padding:0;overflow:hidden}

.note{background:var(--color-surface-card);border-radius:6px;border-top:10px solid var(--color-note);box-shadow:var(--note-shadow);transform:rotate(-0.6deg);padding:20px 20px 18px;margin:8px 2px 8px;display:flex;flex-direction:column;gap:12px}
.note .voice{margin:0;font-family:${SERIF};font-size:24px;line-height:1.35;font-weight:500}
.note .due{font-size:19px;color:var(--color-text-secondary)}
.note .acts{display:flex;gap:12px}
.note .names{margin:0;padding:0 0 0 24px;font-size:20px}
.note .names li{padding:3px 0}
.note .acts .btn{margin:0}
.note .acts .btn{flex:1 1 0;min-width:0;padding-left:8px;padding-right:8px}

.list-row{display:flex;align-items:center;gap:14px;width:100%;min-height:60px;padding:14px 16px;border:0;border-bottom:1px solid var(--color-divider);background:transparent;color:var(--color-text-primary);font:inherit;text-align:left;cursor:pointer}
.list-row:last-child{border-bottom:0}
.list-row .label{flex:1;min-width:0}
.list-row .label .sub{display:block;font-size:19px;color:var(--color-text-secondary)}
.list-row .when{font-size:19px;color:var(--color-text-secondary);flex-shrink:0;text-align:right}
.list-row.done .name{color:var(--color-text-secondary);text-decoration:line-through}
.list-row.skipped .name{color:var(--color-text-secondary)}

.banner{border:2px solid var(--color-warn);background:var(--color-warn-bg);color:var(--color-warn);border-radius:14px;padding:14px 16px;margin:12px 0}
.banner .btn{margin-bottom:0}
.notice{border:1px solid var(--color-border);border-left:6px solid var(--color-note);background:var(--color-surface-card);border-radius:10px;padding:14px 16px;margin:12px 0}

label{display:block;font-weight:700;margin:18px 4px 8px}
.days{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:12px 0 8px}
.days button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:76px;padding:8px 0;border:2px solid var(--color-edge);border-radius:12px;background:var(--color-surface-card);color:var(--color-text-primary);font-size:19px;font-weight:500;cursor:pointer}
.days button.on{border-color:var(--color-primary);background:var(--color-primary-tint);color:var(--color-primary);font-weight:700}
input[type=text],input[type=password],input[type=time],input[type=number],input[type=date],select,textarea{width:100%;min-height:60px;font:400 22px/1.3 ${FONT};padding:8px 14px;border:2px solid var(--color-edge);border-radius:10px;background:var(--color-surface-input);color:var(--color-text-primary);outline:none;-webkit-user-select:text;user-select:text}
input[type=text]:focus,input[type=password]:focus,input[type=time]:focus,input[type=number]:focus,input[type=date]:focus,select:focus,textarea:focus{border-color:var(--color-primary)}
input::placeholder,textarea::placeholder{color:var(--color-text-muted)}

.section+.section{border-top:1px solid var(--color-divider)}
.toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:60px}
.setting-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:60px;margin:4px 0}
`

export function injectGlobalStyles () {
  if (typeof document === 'undefined') return
  if (document.getElementById('pearcare-styles')) return
  const el = document.createElement('style')
  el.id = 'pearcare-styles'
  el.textContent = FONT_CSS + THEME_VARS + RESET + APP
  document.head.appendChild(el)
}

const THEME_KEY = 'pearcare:theme'
// The saved choice is 'auto', 'light' or 'dark'. 'auto' follows the phone: the
// shell reports its scheme, and until it does the WebView's own
// prefers-color-scheme is the best guess.
let systemScheme = (() => {
  try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' } catch { return 'light' }
})()
let themeMode = 'auto'
export function resolveTheme (mode, system) {
  if (mode === 'auto') return system === 'dark' ? 'dark' : 'light'
  return mode === 'dark' ? 'dark' : 'light'
}
export function currentTheme () { return resolveTheme(themeMode, systemScheme) }
function applyTheme () {
  if (typeof document === 'undefined') return
  const t = currentTheme()
  document.documentElement.setAttribute('data-theme', t)
  // So native form controls and the iOS keyboard match the page.
  document.documentElement.style.colorScheme = t
}
export function setTheme (mode) {
  themeMode = mode === 'light' || mode === 'dark' ? mode : 'auto'
  applyTheme()
  try { localStorage.setItem(THEME_KEY, themeMode) } catch {}
}
export function setSystemScheme (scheme) {
  systemScheme = scheme === 'dark' ? 'dark' : 'light'
  applyTheme()
}
// A fresh install follows the phone.
export function loadTheme () {
  try { const s = localStorage.getItem(THEME_KEY); if (s === 'light' || s === 'dark' || s === 'auto') return s } catch {}
  return 'auto'
}
