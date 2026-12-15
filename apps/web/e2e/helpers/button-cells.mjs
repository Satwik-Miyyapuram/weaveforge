// Button cells (.agents/ui-buttons.md): .wf-btn + at most one look
// (.wf-primary, none, .wf-ghost), tone (.wf-danger), size (.wf-sm, .wf-lg) and shape
// (.wf-icon); .wf-tool takes none of them. Plain .mjs so the Dev sweep, the
// design guards and the lab script share one rule.

// Small by design and spaced apart instead, so the 44px coarse floor skips them.
export const COARSE_EXEMPT = ".wf-chip-x, .wf-swatch, .wf-check, .wf-radio";

const BTN_PARTS = new Set(["wf-primary", "wf-ghost", "wf-danger", "wf-sm", "wf-lg", "wf-icon"]);

/**
 * @param {string[]} classList
 * @returns {{kind: "btn" | "tool", look: "primary" | "default" | "ghost" | null,
 *   tone: "normal" | "danger", size: "sm" | "default" | "lg", shape: "text" | "icon"} | null}
 *   null when the classes are off the system.
 */
export function classifyButton(classList) {
  const wf = new Set(classList.filter((c) => c.startsWith("wf-")));
  const isBtn = wf.delete("wf-btn");
  const isTool = wf.delete("wf-tool");
  if (isBtn === isTool) return null;
  if (isTool) {
    return wf.size ? null : { kind: "tool", look: null, tone: "normal", size: "default", shape: "icon" };
  }
  for (const c of wf) if (!BTN_PARTS.has(c)) return null;
  if (wf.has("wf-primary") && wf.has("wf-ghost")) return null;
  if (wf.has("wf-sm") && wf.has("wf-lg")) return null;
  const shape = wf.has("wf-icon") ? "icon" : "text";
  const look = wf.has("wf-primary") ? "primary" : wf.has("wf-ghost") || shape === "icon" ? "ghost" : "default";
  return {
    kind: "btn",
    look,
    tone: wf.has("wf-danger") ? "danger" : "normal",
    size: wf.has("wf-sm") ? "sm" : wf.has("wf-lg") ? "lg" : "default",
    shape,
  };
}
