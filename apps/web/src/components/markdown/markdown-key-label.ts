/**
 * A shortcut as a menu prints it. The Rust core lists accelerators as Windows spellings
 * ("Ctrl+Shift+V"); on a Mac they read with the platform's own modifier symbols.
 */
const MAC_MODIFIERS: ReadonlyArray<[string, string]> = [
  ["Ctrl+", "⌘"],
  ["Alt+", "⌥"],
  ["Shift+", "⇧"],
];

export function keyLabel(key: string, isMac: boolean): string {
  if (!isMac) return key;
  let out = key;
  for (const [from, to] of MAC_MODIFIERS) out = out.split(from).join(to);
  return out;
}
