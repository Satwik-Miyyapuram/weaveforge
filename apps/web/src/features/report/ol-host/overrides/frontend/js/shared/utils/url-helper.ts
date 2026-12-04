// WeaveForge override (next.config.mjs swaps it in): with no detach role the URL is left as is. The IDE writes it back with history.replaceState on mount, and upstream's trailing-slash trim changed the app's route, so Next re-routed and the open project fell back to the list (first click lost).
export function buildUrlWithDetachRole(mode: string | null) {
  return cleanURL(new URL(window.location.href), mode)
}

export function cleanURL(url: URL, mode: string | null) {
  let cleanPathname = url.pathname.replace(/\/(detached|detacher)\/?$/, '')
  if (mode) {
    cleanPathname = cleanPathname.replace(/\/$/, '') + `/${mode}`
  }
  url.pathname = cleanPathname
  return url
}
