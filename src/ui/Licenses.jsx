// About > Open source licenses: the packages in the app with the full text of their
// licenses, one row per license. The list comes from scripts/licenses.mjs.

import { useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { BottomSheet } from './components.jsx'
import { colors as c } from './theme.js'

const LICENSES = typeof __LICENSES__ === 'object' ? __LICENSES__ : []

export default function Licenses ({ open, onClose }) {
  const [shown, setShown] = useState(null)
  return (
    <BottomSheet open={open} onClose={onClose} title='Open source licenses'>
      {LICENSES.map(({ license, texts }) => {
        const on = shown === license
        return (
          <div key={license} className='section'>
            <button className='list-row' style={{ borderBottom: 0 }} aria-expanded={on} onClick={() => setShown(on ? null : license)}>
              <span className='label'>{license}</span>
              <span className='when'>{texts.reduce((n, t) => n + t.packages.length, 0)}</span>
              {on ? <CaretDown size={24} color={c.text.secondary} /> : <CaretRight size={24} color={c.text.secondary} />}
            </button>
            {on && texts.map((t) => (
              <div key={t.packages[0]} className='license'>
                <b>{t.packages.join('\n')}</b>
                {t.text}
              </div>
            ))}
          </div>
        )
      })}
      <button className='btn' onClick={onClose}>OK</button>
    </BottomSheet>
  )
}
