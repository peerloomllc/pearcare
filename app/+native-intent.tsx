// Invite links (https://peerloomllc.com/care/see#..., .../care/help#... and
// the pear://pearcare/ and pearcare:// forms, plus the own-device link
// pearcare://pair?...) are not pages. app/index.tsx reads them through
// Linking and hands them to the UI. Left to the router, a link that arrives
// while the app runs is an unknown page, so +not-found redirects to / and
// remounts the shell, which reloads the WebView. While running, returning
// nothing makes the router ignore the link; at launch it must return a path,
// so it starts at /.
export function redirectSystemPath ({ path, initial }: { path: string, initial: boolean }) {
  if (/^(https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/(see|help)/i.test(path) || /^\/?care\/(see|help)/.test(path) || /^\/?(see|help)([#?/]|$)/.test(path) ||
    /^(pear:\/\/pearcare|pearcare:\/)\/pair/i.test(path) || /^\/?pair([#?/]|$)/.test(path)) {
    return initial ? '/' : null
  }
  return path
}
