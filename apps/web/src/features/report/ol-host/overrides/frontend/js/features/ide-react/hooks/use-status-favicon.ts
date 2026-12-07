// WeaveForge override (next.config.mjs swaps it in): the IDE is one pane of the app, so it leaves the app's
// favicon alone. Upstream removed the page's svg favicons and added compile-status ones under
// `ol-baseAssetPath`, which the workshop does not set, so the app lost its icon to a 404.
export const useStatusFavicon = () => {}
