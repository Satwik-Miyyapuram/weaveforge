/**
 * Reuses the last graph build when a remount hands in fresh arrays of the same
 * items (T2): the build costs ~150 ms in wasm, so returning to the graph skips it.
 */

/** Holds the arguments and result of the last build. */
export type LastBuild<R> = { args: readonly unknown[] | null; result: R | undefined };

export function lastBuild<R>(): LastBuild<R> {
  return { args: null, result: undefined };
}

/** Returns the last result when every argument matches; otherwise builds and remembers. */
export function reuseLast<R>(slot: LastBuild<R>, args: readonly unknown[], build: () => R): R {
  const last = slot.args;
  if (last && last.length === args.length && args.every((arg, i) => sameArg(arg, last[i]))) {
    return slot.result as R;
  }
  const result = build();
  slot.args = args;
  slot.result = result;
  return result;
}

/**
 * Arrays by item identity, Maps by key and value identity, plain objects field
 * by field by value: settings come back from each load as fresh nested arrays.
 */
function sameArg(a: unknown, b: unknown): boolean {
  if (sameList(a, b)) return true;
  if (a instanceof Map && b instanceof Map) {
    return a.size === b.size && [...a].every(([key, value]) => b.has(key) && b.get(key) === value);
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue(a[key], b[key]));
}

function sameList(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]);
}

/** Equal by value for arrays and plain objects (small settings fields only). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue(a[key], b[key]));
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}
