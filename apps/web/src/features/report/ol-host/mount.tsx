// Mounts Overleaf's IDE, as its own `pages/ide.tsx` does, into a container the
// host owns. Before any IDE module loads, the host installs what Overleaf's
// server page would have provided: the socket.io global and the meta values.

import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { installFetchBridge, type Forward } from './fetch-bridge'
import { createIoBridge, type LiveTransport } from './io-bridge'
import { buildMeta, installMeta, isRestrictedMember } from './meta'
import { oneAtATime } from './one-at-a-time'
import { installPdfDownload, saveBlob } from './pdf-download'

import { createToolbarTarget, ToolbarTargetContext } from './toolbar-target'

export type MountOptions = {
  projectId: string
  transport: LiveTransport
  forward: Forward
}

// window.io and the project id meta are globals the IDE reads while it first
// renders. Two editors opening at once (a restored session) would each install
// theirs across the awaits below, and the first could join the second's
// project; so mounts run one at a time and render synchronously.
const serial = oneAtATime()

/** Returns the IDE's handle: where its top bar goes, and how to unmount it. */
export function mountOverleafIde(container: HTMLElement, options: MountOptions) {
  return serial(() => mount(container, options))
}

async function mount(container: HTMLElement, { projectId, transport, forward }: MountOptions) {
  // Set before the IDE hears of the join, so it reads the right value when the project arrives.
  const joined: LiveTransport = {
    ...transport,
    open: async () => {
      const result = await transport.open()
      if (result.ok) {
        window.metaAttributesCache?.set('ol-isRestrictedTokenMember', isRestrictedMember(result.join))
      }
      return result
    },
  }
  const io = createIoBridge(() => joined)
  window.io = io
  const uninstallFetch = installFetchBridge(window, projectId, forward)
  const uninstallDownload = installPdfDownload(document, {
    origin: window.location.origin,
    fetch: (url) => window.fetch(url),
    save: saveBlob,
  })
  // Overleaf's stylesheet, built by `scripts/build-overleaf-assets.mjs`; linked
  // only while the IDE is up so Bootstrap never styles the rest of the app.
  const style = document.createElement('link')
  style.rel = 'stylesheet'
  style.href = '/overleaf/ide.css'
  document.head.appendChild(style)
  // The stylesheet is scoped to `.ol-ide`: the container, and the overlays the
  // IDE appends to document.body while it is up.
  container.classList.add('ol-ide')
  const overlays = tagOverlays(document.body)
  let root: ReturnType<typeof createRoot> | null = null
  const teardown = () => {
    root?.unmount()
    // Else each closed editor stays joined and Overleaf lists you once more.
    io.closeAll()
    overlays.disconnect()
    container.classList.remove('ol-ide')
    style.remove()
    // Set by Overleaf's useThemedPage while the IDE is up.
    delete document.body.dataset.theme
    uninstallDownload()
    uninstallFetch()
  }
  try {
    window.metaAttributesCache = window.metaAttributesCache || new Map()
    const { defaultSettings } = await import('@/shared/context/user-settings-context')
    installMeta(
      buildMeta({
        projectId,
        dark: document.documentElement.dataset.mode === 'dark',
        settings: defaultSettings,
      }),
      window.metaAttributesCache,
    )

    // Loaded only now: the socket shim reads window.io when its module runs.
    const { default: IdeRoot } = await import('@/features/ide-react/components/ide-root')
    const toolbar = createToolbarTarget()
    root = createRoot(container)
    flushSync(() =>
      root!.render(
        <ToolbarTargetContext.Provider value={toolbar}>
          <IdeRoot />
        </ToolbarTargetContext.Provider>,
      ),
    )
    return { setToolbarTarget: toolbar.set, stop: teardown }
  } catch (err) {
    teardown()
    throw err
  }
}

const OVERLAY = /^(modal|modal-backdrop|tooltip|popover|dropdown-menu|context-menu)$/

function tagOverlays(body: HTMLElement) {
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLElement && [...node.classList].some((c) => OVERLAY.test(c))) {
          node.classList.add('ol-ide')
        }
      }
    }
  })
  observer.observe(body, { childList: true })
  return observer
}
