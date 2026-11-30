// PearCare's characters and pictures for setup and the tour
// (proposals/2026-11-30-owner-name-onboarding.md; mockup
// https://claude.ai/artifact/PwE3q2Ezv9CECGJqY4Vjc4). Inline SVG, no image
// files. Each has one small motion: steam from the mug, a beating heart, a
// floppy ear, a wave, a ringing bell, ticks drawing, a blinking eye. Motion
// plays only inside an element with the class `moving`, never under
// "reduce motion".

const SVG = {
  self: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-sage)"/>\n<path d="M18 96C20 72 32 63 48 63s28 9 30 33Z" fill="#7d9b80"/><path d="M48 63v33" stroke="#5f7d63" stroke-width="2"/>\n<circle cx="48" cy="40" r="16" fill="#f1c9a5"/><path d="M31 40c-1-15 35-15 34 0-4-8-30-8-34 0Z" fill="#e5e0d8"/><circle cx="48" cy="21" r="6" fill="#e5e0d8"/>\n<g fill="none" stroke="#2a2620" stroke-width="1.8"><circle cx="42" cy="41" r="4.2"/><circle cx="54" cy="41" r="4.2"/><path d="M46 41h2M43 49q5 4 10 0"/></g>\n<rect x="58" y="70" width="15" height="15" rx="3" fill="#fffdf8" stroke="#2a2620" stroke-width="1.6"/><path d="M73 74h3a3 3 0 0 1 0 7h-3" fill="none" stroke="#2a2620" stroke-width="1.6"/>\n<g fill="none" stroke="var(--color-text-secondary)" stroke-width="1.8" stroke-linecap="round"><path class="steam" d="M62 66q-3-4 0-8"/><path class="steam b" d="M68 66q3-4 0-8"/></g></svg>',
  other: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-peach)"/>\n<path class="heart" d="M48 26c-4-7-14-4-12 3 1 5 12 11 12 11s11-6 12-11c2-7-8-10-12-3Z" fill="#d1694f"/>\n<path d="M58 96c1-17 9-24 19-24s16 8 16 24Z" fill="#b5a28a"/><circle cx="74" cy="60" r="11" fill="#f1c9a5"/><path d="M63 59c0-12 22-12 22 0-3-5-19-5-22 0Z" fill="#e5e0d8"/><path d="M70 64q4 3 8 0" fill="none" stroke="#2a2620" stroke-width="1.6"/>\n<path d="M6 96c1-20 12-29 26-29s24 9 25 29Z" fill="#c98b4a"/><circle cx="31" cy="53" r="13" fill="#c98f63"/><path d="M18 52c-1-15 27-16 26 0-2-6-9-9-13-9-6 0-11 4-13 9Z" fill="#4a3426"/><path d="M27 58q4 3 8 0" fill="none" stroke="#2a2620" stroke-width="1.6"/>\n<path d="M48 78c6-8 13-10 18-9" fill="none" stroke="#c98b4a" stroke-width="7" stroke-linecap="round"/></svg>',
  pet: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-butter)"/>\n<path class="ear" d="M30 34c-12 2-16 22-8 30 6 1 10-12 12-24Z" fill="#8a5a33"/><path d="M66 34c12 2 16 22 8 30-6 1-10-12-12-24Z" fill="#8a5a33"/>\n<circle cx="48" cy="50" r="22" fill="#d39a5c"/><ellipse cx="48" cy="61" rx="13" ry="10" fill="#f3dcbc"/>\n<ellipse cx="48" cy="55" rx="5" ry="3.6" fill="#2a2620"/><path d="M48 59v4M43 64q5 4 10 0" fill="none" stroke="#2a2620" stroke-width="1.6"/><path d="M46 66q2 6 4 0Z" fill="#e57a86"/>\n<circle cx="40" cy="45" r="2.6" fill="#2a2620"/><circle cx="56" cy="45" r="2.6" fill="#2a2620"/><circle cx="41" cy="44" r=".9" fill="#fff"/><circle cx="57" cy="44" r=".9" fill="#fff"/>\n<path d="M30 76q18 8 36 0" fill="none" stroke="#2f5a3e" stroke-width="5" stroke-linecap="round"/><circle cx="48" cy="82" r="4" fill="#e8c34a" stroke="#a8842a"/></svg>',
  child: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-sky)"/>\n<path d="M24 96c1-18 11-26 24-26s23 8 24 26Z" fill="#7fa7d6"/><path d="M27 84h42M25 91h46" stroke="#fffdf8" stroke-width="3" opacity=".7"/>\n<g class="wave"><path d="M70 80l10-16" stroke="#7fa7d6" stroke-width="8" stroke-linecap="round"/><circle cx="81" cy="62" r="5" fill="#f1c9a5"/></g>\n<circle cx="48" cy="46" r="18" fill="#f1c9a5"/><path d="M44 29c2-6 10-6 9 0-2-2-5-2-6 1" fill="none" stroke="#8a5a33" stroke-width="3" stroke-linecap="round"/>\n<circle cx="41" cy="46" r="2.4" fill="#2a2620"/><circle cx="55" cy="46" r="2.4" fill="#2a2620"/><circle cx="37" cy="52" r="3.4" fill="#f2a5a0" opacity=".8"/><circle cx="59" cy="52" r="3.4" fill="#f2a5a0" opacity=".8"/><path d="M43 54q5 5 10 0" fill="none" stroke="#2a2620" stroke-width="1.8" stroke-linecap="round"/></svg>',
  log: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-butter)"/><rect x="26" y="18" width="44" height="60" rx="6" fill="#fffdf8" stroke="#2a2620" stroke-width="2"/><rect x="38" y="13" width="20" height="10" rx="3" fill="#c98b4a"/>\n<g stroke="#2a2620" stroke-width="2" stroke-linecap="round" fill="none"><path class="tk1" d="M33 36l4 4 7-8"/><path class="tk2" d="M33 52l4 4 7-8"/></g><g stroke="var(--color-text-secondary)" stroke-width="3" stroke-linecap="round"><path d="M50 36h12M50 52h12M50 66h10"/></g><circle cx="38" cy="66" r="4" fill="none" stroke="#2a2620" stroke-width="2"/></svg>',
  team: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-peach)"/>\n<g class="sync"><path d="M30 30a26 26 0 0 1 36 0" fill="none" stroke="#2f5a3e" stroke-width="3" stroke-linecap="round" stroke-dasharray="4 6"/></g>\n<rect x="12" y="34" width="22" height="38" rx="5" fill="#2a2620"/><rect x="15" y="39" width="16" height="26" rx="2" fill="#dfe9de"/><path d="M19 52l3 3 5-6" stroke="#2f5a3e" stroke-width="2.4" fill="none" stroke-linecap="round"/>\n<rect x="62" y="34" width="22" height="38" rx="5" fill="#2a2620"/><rect x="65" y="39" width="16" height="26" rx="2" fill="#dfe9de"/><path d="M69 52l3 3 5-6" stroke="#2f5a3e" stroke-width="2.4" fill="none" stroke-linecap="round" class="tk2"/>\n<circle cx="48" cy="58" r="12" fill="#f1c9a5"/><path d="M37 57c0-12 22-12 22 0-3-5-19-5-22 0Z" fill="#e5e0d8"/><path d="M44 62q4 3 8 0" fill="none" stroke="#2a2620" stroke-width="1.6"/><path d="M34 96c1-14 6-20 14-20s13 6 14 20Z" fill="#7d9b80"/></svg>',
  eye: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-sky)"/><rect x="30" y="16" width="36" height="64" rx="7" fill="#2a2620"/><rect x="34" y="23" width="28" height="48" rx="3" fill="#fffdf8"/>\n<path class="blink" d="M38 47q10-10 20 0q-10 10-20 0Z" fill="#dce8f4" stroke="#2f5a3e" stroke-width="2"/><circle class="blink" cx="48" cy="47" r="4" fill="#2f5a3e"/><path d="M38 62h20" stroke="var(--color-text-secondary)" stroke-width="3" stroke-linecap="round"/></svg>',
  bell: '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--char-sage)"/><g class="bell"><path d="M48 20c-13 0-19 10-19 22v12l-6 9h50l-6-9V42c0-12-6-22-19-22Z" fill="#2f5a3e"/><circle cx="48" cy="18" r="4" fill="#2f5a3e"/></g><circle cx="48" cy="70" r="6" fill="#c98b4a"/></svg>',
}
// The phone owner, before they say who they care for: no mug.
SVG.me = SVG.self.replace(/<rect x="58"[\s\S]*?<\/g>/, '')

const CSS = `
:root,:root[data-theme="light"]{--char-sage:#dfe9de;--char-peach:#f7dfcf;--char-butter:#f6e7bf;--char-sky:#dce8f4}
:root[data-theme="dark"]{--char-sage:#2c3a2e;--char-peach:#43312a;--char-butter:#423a24;--char-sky:#26313d}
.char{display:inline-block;line-height:0;flex-shrink:0}.char svg{width:100%;height:100%}
.char .steam{opacity:0}
.moving .steam{animation:pc-steam 2.4s ease-in-out infinite}.moving .steam.b{animation-delay:1.2s}
@keyframes pc-steam{0%{opacity:0;transform:translateY(4px)}40%{opacity:.8}100%{opacity:0;transform:translateY(-10px)}}
.char .heart{transform-origin:48px 20px}.moving .heart{animation:pc-beat 1.6s ease-in-out infinite}
@keyframes pc-beat{0%,60%,100%{transform:scale(1)}20%{transform:scale(1.25)}40%{transform:scale(.95)}}
.char .ear{transform-origin:30px 38px}.moving .ear{animation:pc-flop 2.2s ease-in-out infinite}
@keyframes pc-flop{0%,70%,100%{transform:rotate(0)}80%{transform:rotate(-16deg)}90%{transform:rotate(6deg)}}
.char .wave{transform-origin:72px 74px}.moving .wave{animation:pc-wave 1.8s ease-in-out infinite}
@keyframes pc-wave{0%,50%,100%{transform:rotate(0)}15%{transform:rotate(-24deg)}30%{transform:rotate(10deg)}}
.char .bell{transform-origin:48px 22px}.moving .bell{animation:pc-ring 2.4s ease-in-out infinite}
@keyframes pc-ring{0%,40%,100%{transform:rotate(0)}5%{transform:rotate(16deg)}10%{transform:rotate(-14deg)}15%{transform:rotate(10deg)}20%{transform:rotate(-6deg)}}
.char .tk1,.char .tk2{stroke-dasharray:20}.moving .tk2{animation:pc-draw 2.6s ease-in-out infinite}.moving .tk1{animation:pc-draw 2.6s ease-in-out -1.3s infinite}
@keyframes pc-draw{0%{stroke-dashoffset:20}30%,100%{stroke-dashoffset:0}}
.moving .sync{animation:pc-sync 2s ease-in-out infinite}@keyframes pc-sync{50%{opacity:.35}}
.char .blink{transform-origin:48px 47px}.moving .blink{animation:pc-blink 3.2s ease-in-out infinite}
@keyframes pc-blink{0%,88%,100%{transform:scaleY(1)}93%{transform:scaleY(.1)}}
.pc-pop{animation:pc-pop .6s cubic-bezier(.3,1.6,.5,1)}@keyframes pc-pop{from{transform:scale(.4);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.char *,.pc-pop{animation:none!important}.char .steam{opacity:.6}}
`
let injected = false
function inject () {
  if (injected || typeof document === 'undefined') return
  injected = true
  const el = document.createElement('style')
  el.textContent = CSS
  document.head.appendChild(el)
}

// kind: self, other, pet, child, log, team, eye, bell
export function Character ({ kind, size = 96, moving = false, pop = false, style }) {
  inject()
  const svg = SVG[kind] || SVG.self
  return <span className={'char' + (moving ? ' moving' : '') + (pop ? ' pc-pop' : '')} style={{ width: size, height: size, ...style }} dangerouslySetInnerHTML={{ __html: svg }} />
}
