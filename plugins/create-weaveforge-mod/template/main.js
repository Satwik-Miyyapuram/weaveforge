// A WeaveForge mod: plain JavaScript, loaded as an ES module.
// `api` is the mod API (see docs/using/mods.md); every register call is
// undone for you when the mod is turned off.

/** @param {import("@weaveforge/mod-api").ModApi} api */
export function onload(api) {
  api.ui.registerPage({
    id: "main",
    label: "My mod",
    mount(el) {
      el.innerHTML = `<div class="my-mod"><h2>Hello from ${api.id}</h2><p>Edit main.js, then press Reload mods in Settings → Mods.</p></div>`;
    },
  });
}
