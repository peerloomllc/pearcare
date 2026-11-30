// Whether the swarm should stay up while the app is in the background.
//
// src/bare.js suspends the swarm when bare-kit suspends the worklet (PR #36).
// "Stay connected in the background" (lib/keepConnected.ts) resumes the worklet
// at once, but the swarm stayed suspended, so nothing arrived while PearCare
// was closed. The shell sets this flag while its service runs, and the suspend
// hook then leaves the swarm alone.
let _awake = false
module.exports = {
  get: () => _awake,
  set: (on) => { _awake = !!on; return _awake },
}
