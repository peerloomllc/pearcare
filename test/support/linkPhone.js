// `phone` opens the code of `old` and the person taps Link on `old`.

async function linkPhone (old, phone, url) {
  if (!url) url = (await old.call('device:startPairing', {})).url
  let done = false
  const joined = phone.call('device:consumePairLink', { url, phoneName: 'Tablet' }).finally(() => { done = true })
  joined.catch(() => {})
  let ask = null
  while (!ask && !done) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    ask = (await old.call('device:pairingStatus', {})).confirm
  }
  if (ask) await old.call('device:answerPairing', { id: ask.id, yes: true })
  const r = await joined
  if (!ask) throw new Error('linked without asking')
  return r
}

module.exports = { linkPhone }
