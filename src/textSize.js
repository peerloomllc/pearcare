// The text size until the person picks one in Settings: the phone's own text size,
// on the nearest of PearCare's sizes. At the phone's normal size that is Medium for
// someone looking after themselves (the first own profile is 'self') and Small, the
// suite's usual size, for everyone else, a phone that only follows or helps included.

const TEXT_SIZES = [90, 100, 120, 140]

//   status      the reply to care:status
//   phoneScale  the phone's font scale, 1 is normal
function defaultTextSize (status, phoneScale) {
  const first = (status?.profiles || []).find((p) => p.own)
  // Rounded: Android's 1.3 arrives as 1.2999999523162842.
  const want = Math.round((first && first.kind === 'self' ? 100 : 90) * (phoneScale > 0 ? phoneScale : 1))
  // Halfway between two sizes, the larger one.
  return TEXT_SIZES.reduce((a, b) => (Math.abs(b - want) <= Math.abs(a - want) ? b : a))
}

module.exports = { defaultTextSize }
