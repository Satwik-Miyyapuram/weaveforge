/** A project's colour as a card tint and as a solid edge colour. Small: the projects screen loads it eagerly. */
import type { CSSProperties } from "react";

/** Fallback per tone, as in card-tint.css, for themes without tag colours. */
const TONE_BASE = ["--s-info", "--s-good", "--s-warn", "--s-danger", "--accent", "--s-neutral"] as const;
const HEX = /^#[0-9a-f]{3,8}$/i;

/**
 * A project's colour is "1".."6" (a theme tone), "#hex" (Other…) or unset.
 * Returns the card's `data-tag-tone` and, for a custom colour, its tint vars.
 */
export function projectTint(color: string | undefined): { tone?: string; style?: CSSProperties } {
  if (!color) return {};
  if (/^[1-6]$/.test(color)) return { tone: color };
  if (HEX.test(color)) {
    return {
      tone: "custom",
      style: { "--status-chip": color, "--status-tint": `color-mix(in srgb, ${color} 24%, var(--surface))` } as CSSProperties,
    };
  }
  return {};
}

/** The solid colour for a dot or edge, or undefined when the project has none. */
export function projectColour(color: string | undefined): string | undefined {
  if (!color) return undefined;
  if (/^[1-6]$/.test(color)) return `var(--tag-${color}-chip, var(${TONE_BASE[Number(color) - 1]}))`;
  return HEX.test(color) ? color : undefined;
}
