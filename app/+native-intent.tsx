// "Can see" invite links (https://peerloomllc.com/care/see#... and
// pear://pearcare/see#...) are not pages. app/index.tsx reads them through
// Linking and hands them to the UI. Left to the router, a link that arrives
// while the app runs is an unknown page, so +not-found redirects to / and
// remounts the shell, which reloads the WebView. While running, returning
// nothing makes the router ignore the link; at launch it must return a path,
// so it starts at /.
export function redirectSystemPath ({ path, initial }: { path: string, initial: boolean }) {
  if (/^(https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/see/i.test(path) || /^\/?care\/see/.test(path) || /^\/?see([#?/]|$)/.test(path)) {
    return initial ? '/' : null
  }
  return path
}
