import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import Copied from './Copied.jsx'
import LinkConfirm from './LinkConfirm.jsx'
import { injectGlobalStyles, setTheme, loadTheme } from './theme.js'

injectGlobalStyles()
setTheme(loadTheme())

function fatal (what, err) {
  const root = document.getElementById('root')
  if (!root || root.firstChild) return
  const msg = (err && (err.message || err)) || 'unknown error'
  root.innerHTML = '<div style="font:20px/1.5 system-ui,sans-serif;color:var(--color-text-primary);padding:32px 24px"><b>PearCare could not open.</b><p>Close the app completely and open it again.</p><pre style="white-space:pre-wrap;font:13px monospace">' +
    String(what) + ': ' + String(msg).replace(/[&<>]/g, '') + '</pre></div>'
}
window.addEventListener('error', (e) => fatal('error', e && (e.error || e.message)))

try {
  createRoot(document.getElementById('root')).render(window.__pearCopied ? <Copied /> : <><App /><LinkConfirm /></>)
} catch (e) {
  fatal('mount', e)
}
