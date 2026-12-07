// Overleaf's IDE fetches its server's routes on its own origin (`/project/...`,
// `/user/...`) and compiled PDFs from Overleaf's output host. The host has no
// such routes, so the bridge hands those requests to the host, which sends them
// on to Overleaf. Every other request goes to the page's own fetch.

/** First path segments of the Overleaf server routes the IDE calls. */
const OVERLEAF_PATHS = [
  '/project/',
  '/user/',
  '/spelling/',
  '/system/messages',
  '/notifications/',
  '/editingSession/',
  '/tutorial/',
  '/error/client',
]

/** Where Overleaf serves compiled output. */
const OUTPUT_HOST = 'compiles.overleafusercontent.com'

export type ForwardRequest = {
  method: string
  /** A path on our origin, or the full address on Overleaf's output host. */
  url: string
  /** Lower-case names. */
  headers: Record<string, string>
  body: Uint8Array | null
}

export type ForwardResponse = {
  status: number
  headers: Record<string, string>
  body: Uint8Array<ArrayBuffer>
}

export type Forward = (request: ForwardRequest) => Promise<ForwardResponse>

type FetchWindow = { fetch: typeof fetch; location: { origin: string } }

export function isOverleafUrl(url: URL, origin: string): boolean {
  if (url.host === OUTPUT_HOST) return true
  if (url.origin !== origin) return false
  return OVERLEAF_PATHS.some(p => url.pathname.startsWith(p))
}

/** Statuses a Response may not carry a body with. */
const NO_BODY = new Set([101, 204, 205, 304])

/** The project a request names, as Overleaf's routes and output paths put it. */
const PROJECT_IN_PATH = /\/(?:project|editingSession)\/([^/]+)/

type Bridge = { own: typeof fetch; ides: { projectId: string; forward: Forward }[] }

/** One bridge per window: kept-alive tabs leave several IDEs mounted at once. */
const bridges = new WeakMap<FetchWindow, Bridge>()

/**
 * Replaces `win.fetch` while any IDE is mounted; returns a function that
 * unmounts this one, and puts the original back when none are left.
 */
export function installFetchBridge(win: FetchWindow, projectId: string, forward: Forward) {
  let bridge = bridges.get(win)
  if (!bridge) {
    bridge = { own: win.fetch, ides: [] }
    bridges.set(win, bridge)
    win.fetch = bridgedFetch(win, bridge)
  }
  const ide = { projectId, forward }
  bridge.ides.push(ide)

  return () => {
    const b = bridges.get(win)
    if (!b) return
    b.ides = b.ides.filter(i => i !== ide)
    if (b.ides.length) return
    win.fetch = b.own
    bridges.delete(win)
  }
}

function bridgedFetch(win: FetchWindow, bridge: Bridge): typeof fetch {
  const { own } = bridge
  const origin = win.location.origin

  return async (input, init) => {
    const request = new Request(
      input instanceof Request ? input : new URL(String(input), origin),
      init
    )
    const url = new URL(request.url)
    if (!isOverleafUrl(url, origin)) return own(input, init)

    // A request names its project; else it belongs to the IDE mounted last.
    const named = PROJECT_IN_PATH.exec(url.pathname)?.[1]
    const ide =
      bridge.ides.find(i => i.projectId === named) ?? bridge.ides[bridge.ides.length - 1]
    // A caller that kept this fetch after every IDE closed.
    if (!ide) return own(input, init)

    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => {
      headers[name] = value
    })
    const body =
      request.method === 'GET' || request.method === 'HEAD'
        ? null
        : new Uint8Array(await request.arrayBuffer())
    const res = await ide.forward({
      method: request.method,
      url: url.host === OUTPUT_HOST ? url.href : url.pathname + url.search,
      headers,
      body,
    })
    return new Response(NO_BODY.has(res.status) ? null : res.body, {
      status: res.status,
      headers: res.headers,
    })
  }
}
