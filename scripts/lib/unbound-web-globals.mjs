/**
 * Finds bare WebIDL global method references (`globalThis.fetch`, `window.fetch`,
 * `self.setTimeout`, ...) passed as unbound function values instead of invoked
 * directly or wrapped in an arrow function.
 *
 * Node.js (Undici) allows calling a detached `globalThis.fetch` through another
 * receiver (`opts.fetchFn(...)`, `this.fetchFn(...)`), whereas Chromium and
 * WebView2 enforce WebIDL receiver brand checks and throw
 * `TypeError: Illegal invocation` at runtime.
 */

const WEB_GLOBAL_CALL =
  /\b(?:globalThis|window|self)\.(fetch|setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|cancelAnimationFrame)\b/g;

/**
 * Strips line comments (`// ...`) and block comments (`/* ... *\/`) while
 * preserving newlines so line numbers stay accurate. String literals are left
 * untouched except that double slashes inside quotes are not treated as comments.
 */
function stripComments(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c === "\n" ? "\n" : " ";
        i += 1;
        if (c === "\\" && i < n) {
          out += source[i] === "\n" ? "\n" : " ";
          i += 1;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < n && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n) {
        if (source[i] === "*" && source[i + 1] === "/") {
          out += "  ";
          i += 2;
          break;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Returns 1-based line numbers and snippets where a WebIDL global method is
 * referenced as an unbound value rather than invoked (`(...)`), bound
 * (`.bind(...)`), assigned (`=`), or inspected in a `typeof` type expression.
 *
 * @param {string} source
 * @returns {{ line: number; match: string }[]}
 */
export function findUnboundWebGlobals(source) {
  const cleaned = stripComments(source);
  const hits = [];
  const lines = cleaned.split("\n");
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    WEB_GLOBAL_CALL.lastIndex = 0;
    let m;
    while ((m = WEB_GLOBAL_CALL.exec(line)) !== null) {
      const before = line.slice(0, m.index);
      const after = line.slice(m.index + m[0].length);
      // Type-only reference (`typeof globalThis.fetch`) is erased at compile time.
      if (/\btypeof\s+$/.test(before)) continue;
      // Direct invocation (`window.fetch(...)`, `globalThis.setTimeout(...)`),
      // explicit `.bind(...)` / `.call(...)` / `.apply(...)`, or assignment (`window.fetch = ...`).
      if (/^\s*(?:\?\.)?\s*\(/.test(after)) continue;
      if (/^\s*\.\s*(?:bind|call|apply)\s*\(/.test(after)) continue;
      if (/^\s*=(?!=)/.test(after)) continue;
      hits.push({ line: idx + 1, match: m[0] });
    }
  }
  return hits;
}
