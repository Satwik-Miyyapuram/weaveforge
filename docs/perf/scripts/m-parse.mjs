// Medians from m-run.log: boot phases, per-process memory, tab switches, per-screen memory.
import { readFileSync } from "node:fs";
const lines = readFileSync(process.argv[2], "utf8").split(/\r?\n/);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const acc = {};
const add = (k, v) => ((acc[k] ??= []).push(v));
let run = 0, json = null;
for (const l of lines) {
  let m;
  if ((m = l.match(/^=== RUN (\d+) .*cdp_up (\d+)/))) { run = +m[1]; add("cdp_up", +m[2]); continue; }
  if ((m = l.match(/^webview_doc_start_after_launch (\d+)/))) add("doc_start", +m[1]);
  if ((m = l.match(/^content_ready_after_launch (\d+)/))) add("content_ready", +m[1]);
  if ((m = l.match(/^phase (\S+) (\d+)/))) add("phase " + m[1], +m[2]);
  if ((m = l.match(/^mem (.+?)\s+ws\s+([\d.]+) private\s+([\d.]+)/))) { add("ws " + m[1].trim(), +m[2]); add("pv " + m[1].trim(), +m[3]); }
  if (l === "{") json = "";
  if (json !== null) { json += l; if (l === "}") { const j = JSON.parse(json); for (const k of ["htmlEnd", "dcl", "fcp", "load", "lastJs", "heapMB", "dom"]) add("doc " + k, j[k]); const s = /dashboard:shown@(\d+)/.exec(j.marks); if (s) add("doc shown", +s[1]); json = null; } }
  if ((m = l.match(/^tab (\d+) (\{.*\})/))) { const t = JSON.parse(m[2]); if (+m[1] >= 2) { add("tabApp " + t.label, t.appMs); add("tabPaint " + t.label, t.clickToPaintMs); } }
}
for (const [k, v] of Object.entries(acc)) console.log(`${k.padEnd(40)} med ${med(v)}  [${v.join(", ")}]`);
for (const l of lines) if (/^(screenmem|tab 1 )/.test(l)) console.log(l.slice(0, 400));
