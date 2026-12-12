// Full-screen QR scanner for invite links, PearList's ScannerView on PearCare's
// look. The camera runs only while this is open, frames are read on the phone
// with jsQR and nothing is recorded or sent anywhere.
import { useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { X } from '@phosphor-icons/react'
import { call } from './ipc.js'
import { useBackLayer } from './components.jsx'

export default function Scanner ({ open, onClose, onDecode }) {
  useBackLayer(open, onClose)
  const videoRef = useRef(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (!open) return undefined
    setError(null)
    let stream = null
    let raf = null
    let cancelled = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const stop = () => { cancelled = true; if (raf) cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach((t) => t.stop()) }
    ;(async () => {
      try {
        const allow = await call('shell:camera:allow', {}).catch(() => ({ granted: false }))
        if (!allow.granted) throw new Error('PearCare needs the camera to scan. You can allow it in the phone settings, or paste the link instead.')
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('The camera is not available here. Paste the link instead.')
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return }
        const v = videoRef.current
        v.srcObject = stream
        await v.play()
        const tick = () => {
          if (cancelled) return
          if (v.readyState >= 2 && v.videoWidth) {
            canvas.width = v.videoWidth
            canvas.height = v.videoHeight
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
            let img = null
            try { img = ctx.getImageData(0, 0, canvas.width, canvas.height) } catch {}
            if (img) {
              const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
              if (found?.data) { stop(); onDecode(found.data); return }
            }
          }
          raf = requestAnimationFrame(tick)
        }
        tick()
      } catch (e) {
        setError(e?.name === 'NotAllowedError' ? 'PearCare needs the camera to scan. You can allow it in the phone settings, or paste the link instead.' : (e?.message || 'Could not open the camera. Paste the link instead.'))
      }
    })()
    return stop
  }, [open])
  if (!open) return null
  return (
    <div role='dialog' aria-label='Scan a QR code' style={{ position: 'fixed', inset: 0, zIndex: 130, background: '#000' }}>
      <video ref={videoRef} muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      <div aria-hidden='true' style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
        <div style={{ width: 250, height: 250, border: '4px solid #93cfa0', borderRadius: 14 }} />
      </div>
      <button onClick={onClose} aria-label='Close the scanner' style={{ position: 'absolute', top: 'calc(var(--pear-safe-top) + 16px)', right: 16, width: 56, height: 56, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.6)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><X size={30} /></button>
      <p style={{ position: 'absolute', bottom: 0, left: 0, right: 0, margin: 0, textAlign: 'center', color: '#fff', fontSize: 20, padding: '32px 20px calc(var(--pear-safe-bottom) + 32px)', background: 'linear-gradient(transparent, rgba(0,0,0,0.8))' }}>
        {error || 'Point the camera at the QR code on their phone'}
      </p>
    </div>
  )
}
