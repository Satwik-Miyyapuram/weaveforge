// Overleaf's "Download PDF" button links to `/download/project/<id>/build/...`
// on its own origin. The host has no such route, and the desktop app forwards
// only the open project's `/project/<id>/...` routes; Overleaf serves the same
// PDF there. So the host catches the click, fetches the PDF through the fetch
// bridge and saves it.

const DOWNLOAD = /^\/download(\/project\/[^/]+\/build\/[^/]+\/output\/output\.pdf)$/

/** The bridge path of a PDF download link on our origin, else null. */
export function pdfOutputPath(href: string, origin: string): string | null {
  let url: URL
  try {
    url = new URL(href, origin)
  } catch {
    return null
  }
  if (url.origin !== origin) return null
  const path = DOWNLOAD.exec(url.pathname)?.[1]
  return path ? path + url.search : null
}

type Listener = (event: unknown) => void
type Target = {
  addEventListener: (type: 'click', listener: Listener, capture: boolean) => void
  removeEventListener: (type: 'click', listener: Listener, capture: boolean) => void
}
type ClickEvent = {
  target: { closest?: (selector: string) => { href: string } | null } | null
  preventDefault: () => void
}

export type PdfDownloadOptions = {
  origin: string
  fetch: (url: string) => Promise<Response>
  save: (blob: Blob, filename: string) => void | Promise<void>
  onError?: (error: unknown) => void
}

/** Catches clicks on PDF download links under `target`; returns the uninstaller. */
export function installPdfDownload(target: Target, { origin, fetch, save, onError = console.error }: PdfDownloadOptions) {
  const listener: Listener = (raw) => {
    const event = raw as ClickEvent
    const anchor = event.target?.closest?.('a[href]')
    const path = anchor ? pdfOutputPath(anchor.href, origin) : null
    if (!path) return
    event.preventDefault()
    void (async () => {
      const res = await fetch(path)
      if (!res.ok) throw new Error(`The PDF download failed (${res.status}).`)
      await save(await res.blob(), 'output.pdf')
    })().catch(onError)
  }
  target.addEventListener('click', listener, true)
  return () => target.removeEventListener('click', listener, true)
}

/** Hands a blob to the browser as a download. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
