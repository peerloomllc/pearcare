// One high-contrast light theme: large text, large tap targets. PearCare's first
// users are older people who use little tech, so nothing here is small or faint.

const CSS = `
:root {
  --bg: #fffdf7;
  --card: #ffffff;
  --text: #111111;
  --muted: #3d3d3d;
  --line: #1f1f1f;
  --primary: #1f5f8b;
  --primary-text: #ffffff;
  --good: #1c6b35;
  --good-bg: #e4f4e8;
  --warn: #7a4a00;
  --warn-bg: #fff1cc;
  --danger: #a3221a;
  --safe-top: 0px;
  --safe-bottom: 0px;
}
* { box-sizing: border-box; }
html, body { background: var(--bg); color: var(--text); }
body { font: 22px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif; }
.screen { min-height: 100%; padding: calc(var(--safe-top) + 20px) 20px calc(var(--safe-bottom) + 28px); max-width: 640px; margin: 0 auto; }
h1 { font-size: 34px; line-height: 1.15; margin: 8px 0 16px; }
h2 { font-size: 26px; margin: 28px 0 12px; }
p { margin: 0 0 16px; }
.muted { color: var(--muted); }
.row { display: flex; gap: 12px; align-items: center; }
.spread { justify-content: space-between; }
.btn { display: block; width: 100%; min-height: 64px; border-radius: 14px; border: 3px solid var(--primary); background: var(--primary); color: var(--primary-text); font: inherit; font-weight: 700; padding: 12px 18px; margin: 12px 0; text-align: center; cursor: pointer; }
.btn.secondary { background: var(--card); color: var(--primary); }
.btn.plain { background: transparent; border-color: transparent; color: var(--primary); text-decoration: underline; min-height: 56px; }
.btn.danger { background: var(--card); border-color: var(--danger); color: var(--danger); }
.btn.small { display: inline-block; width: auto; min-height: 56px; margin: 0; padding: 8px 16px; }
.btn:disabled { background: #e6e6e6; border-color: #9a9a9a; color: #555; cursor: default; }
.choice { display: block; width: 100%; text-align: left; min-height: 72px; border-radius: 14px; border: 3px solid var(--line); background: var(--card); color: var(--text); font: inherit; padding: 14px 18px; margin: 12px 0; }
.choice.on { border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary) inset; }
.foot { position: sticky; bottom: 0; background: var(--bg); margin: 0 -20px calc(-28px - var(--safe-bottom)); padding: 0 20px calc(var(--safe-bottom) + 8px); border-top: 2px solid var(--line); }
.foot .btn { margin: 8px 0; }
.choice:disabled { color: #555; border-color: #9a9a9a; background: #f0f0f0; }
.choice .sub { display: block; font-size: 19px; color: var(--muted); margin-top: 4px; }
.card { background: var(--card); border: 3px solid var(--line); border-radius: 16px; padding: 16px 18px; margin: 14px 0; }
.card.done { border-color: var(--good); background: var(--good-bg); }
.card .time { font-size: 30px; font-weight: 800; }
.card .name { font-size: 26px; font-weight: 700; }
.status { font-weight: 700; color: var(--good); }
.banner { border: 3px solid var(--warn); background: var(--warn-bg); color: var(--warn); border-radius: 14px; padding: 14px 16px; margin: 12px 0; }
.banner .btn { margin-bottom: 0; }
label { display: block; font-weight: 700; margin: 18px 0 8px; }
input[type=text], input[type=time] { width: 100%; min-height: 64px; font: inherit; font-size: 26px; padding: 8px 14px; border: 3px solid var(--line); border-radius: 12px; background: #fff; color: var(--text); }
.toggle { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 64px; }
.toggle button { min-width: 120px; }
.step { color: var(--muted); font-size: 19px; }
.topbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
`

export function injectStyles () {
  const el = document.createElement('style')
  el.textContent = CSS
  document.head.appendChild(el)
}
