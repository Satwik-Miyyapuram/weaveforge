# WeaveForge Browser Clipper (Manifest V3)

1-click browser extension for **Chrome, Edge, Brave, and Firefox** that saves scholarly papers (arXiv, DOI, Semantic Scholar, OpenAlex, PubMed) and webpage clips directly into **WeaveForge Desktop** over `localhost:27123`.

## Load unpacked in Chrome / Edge / Brave
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and choose `apps/browser-clipper/`.
4. Open WeaveForge Desktop → **Settings → AI & MCP** → **Connect**, copy your local token, and paste it into the extension's **Connection** panel.

## Load temporarily in Firefox
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `apps/browser-clipper/manifest.json`.
