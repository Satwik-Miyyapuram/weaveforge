import { readFileSync } from "node:fs";
for (const l of readFileSync(process.argv[2], "utf8").split(/\r?\n/)) {
  const m = l.match(/^dump (\S+) (.*)$/); if (!m) continue;
  for (const p of JSON.parse(m[2])) {
    if (!/Renderer|GPU/.test(p.process)) continue;
    const top = Object.entries(p.allocatorsMB).filter(([k]) => !k.includes("/") || /tile_memory|resource_memory|gpu_resources|shared_images|main$/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.log(m[1].padEnd(16), p.process.padEnd(12), p.privateFootprintMB, top.map(([k, v]) => k + "=" + v).join(" "));
  }
}
