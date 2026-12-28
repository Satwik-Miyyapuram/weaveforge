import { existsSync, readFileSync } from "node:fs";

/**
 * Parse a `.env` file into key/value pairs and populate missing keys on `target`
 * without overwriting values already set.
 *
 * @param {string} filePath
 * @param {{ target?: Record<string, string | undefined>; skipEmpty?: boolean }} [options]
 * @returns {boolean} true if the file existed and was read
 */
export function loadEnvFile(filePath, { target = process.env, skipEmpty = false } = {}) {
  if (!existsSync(filePath)) return false;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    if (!key) continue;
    let val = t.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (skipEmpty && val === "") continue;
    if (skipEmpty ? !target[key] : target[key] === undefined) {
      target[key] = val;
    }
  }
  return true;
}
