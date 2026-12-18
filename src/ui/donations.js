// Suite-wide donation settings (the same values as PearPetal) and the switch
// that hides every donation surface on iPhone.
//
// SHOW_DONATIONS_IOS was false for PearCare's first iOS release: an external
// donation link is an App Store Guideline 3.1.1 risk (Apple cited it against
// PearPetal build 13). It is on now that the app is approved, so iOS shows the
// "Support development" section, the donation sheet and the two-week nudge,
// as Android always has. Set it to false to hide them again.

const SHOW_DONATIONS_IOS = true

const LIGHTNING_ADDRESS = 'peerloomllc@strike.me'
// Hosted Strike tip page (Lightning invoice QR + web pay).
const STRIKE_TIP_URL = 'https://strike.me/peerloomllc/'
// Static on-chain BTC address (a Strike deposit address).
const BTC_ONCHAIN_ADDRESS = 'bc1q0kksenz3j4u9ppe6f4krclvzwxk7sjy00cc9cf'
const BUYMEACOFFEE_URL = 'https://buymeacoffee.com/peerloomllc'
const LIGHTNING_WALLETS = [
  { name: 'Strike', url: 'https://strike.me', desc: 'Simple Lightning payments' },
  { name: 'Cash App', url: 'https://cash.app', desc: 'Send Bitcoin via Lightning' },
  { name: 'Wallet of Satoshi', url: 'https://walletofsatoshi.com', desc: 'Beginner-friendly Lightning wallet' },
  { name: 'Phoenix', url: 'https://phoenix.acinq.co', desc: 'Self-custodial Lightning wallet' },
]

// Whether donation surfaces show on this platform ('android' | 'ios' | other).
function showDonations (platform, showOnIos = SHOW_DONATIONS_IOS) {
  if (platform === 'ios') return !!showOnIos
  return true
}

module.exports = { SHOW_DONATIONS_IOS, LIGHTNING_ADDRESS, STRIKE_TIP_URL, BTC_ONCHAIN_ADDRESS, BUYMEACOFFEE_URL, LIGHTNING_WALLETS, showDonations }
