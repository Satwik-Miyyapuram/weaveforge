// A WeaveForge mod: plain JavaScript, loaded as an ES module.
// `api` is the mod API (see docs/using/mods.md); every register call is
// undone for you when the mod is turned off.

/** @param {import("@weaveforge/mod-api").ModApi} api */
export function onload(api) {
  api.ui.registerPage({
    id: "main",
    label: "My mod",
    mount(el) {
      el.textContent = "";
      const wrap = document.createElement("div");
      wrap.className = "my-mod";
      const heading = document.createElement("h2");
      heading.textContent = `Hello from ${api.id}`;
      const body = document.createElement("p");
      body.textContent = "Edit main.js, then press Reload mods in Settings → Mods.";
      wrap.append(heading, body);
      el.append(wrap);
    },
  });
}
