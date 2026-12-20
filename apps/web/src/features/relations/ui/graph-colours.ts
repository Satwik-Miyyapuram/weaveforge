"use client";

import { useEffect, useMemo, useState } from "react";
import { NODE_COLOR_KEYS, type ColorBy, type GraphViewSettings, type NodeColorKey } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { THEME_CHANGE_EVENT } from "@/lib/theme/theme-events";
import { readStampStyle, type StampStyle } from "./graph-stamp";

/**
 * The colour each node actually gets on screen.
 *
 * The graph builder colours nodes with the classic palette constants, which
 * double as keys here: every constant a person can recolour maps to whatever
 * the palette setting, the theme and their overrides make of it. The canvas
 * and the legend both read this one map, so a swatch never disagrees with the
 * node it names. Shapes are not in here on purpose: they mean the same thing
 * in every theme.
 */
export function classicNodeColors(): Record<NodeColorKey, string> {
  const palette = readyCore().graphPalette();
  return {
    paper: palette.paper,
    ...palette.readingStatus,
    note: palette.note,
    report: palette.report,
    experiment: palette.experiment,
  } as Record<NodeColorKey, string>;
}

const THEME_VARS: Record<NodeColorKey, string> = {
  paper: "--chip-reading",
  to_read: "--chip-to-read",
  reading: "--chip-reading",
  read: "--chip-read",
  skimmed: "--chip-skimmed",
  note: "--accent",
  report: "--chip-to-read",
  experiment: "--chip-read",
};

export const NODE_COLOR_LABELS: Record<NodeColorKey, string> = {
  paper: "Paper",
  to_read: "To read",
  reading: "Reading",
  read: "Read",
  skimmed: "Skimmed",
  note: "Note",
  report: "Report",
  experiment: "Experiment",
};

const KINDS: NodeColorKey[] = ["note", "report", "experiment"];
const STATUSES: NodeColorKey[] = ["to_read", "reading", "read", "skimmed"];

/**
 * The keys a colour mode paints with, so the settings offer no swatch that
 * changes nothing. Mirrors `paper_colour` in the Rust graph builder: tag mode
 * gives papers their tag's hue, list mode falls back to status.
 */
export function kindColourKeys(colorBy: ColorBy): NodeColorKey[] {
  switch (colorBy) {
    case "status":
    case "list":
      return [...STATUSES, ...KINDS];
    case "type":
      return ["paper", ...KINDS];
    case "tag":
      return [...KINDS];
    default:
      return [];
  }
}

export interface GraphColours {
  /** Colour per key, after palette, theme and overrides. */
  byKey: Record<NodeColorKey, string>;
  /** Classic palette constant → colour on screen. */
  fills: Map<string, string>;
  /** Set in the brutal themes, where nodes are drawn as stamps. */
  stamp: StampStyle | null;
  /** Labels and pin outlines: the theme's --text. */
  text: string;
}

/** The theme's body text colour, read from the computed root style. */
export function readGraphText(css: Pick<CSSStyleDeclaration, "getPropertyValue"> | null): string {
  return css?.getPropertyValue("--text").trim() || "#2c2a26";
}

function resolve(settings: Pick<GraphViewSettings, "nodePalette" | "nodeColors">): GraphColours {
  const css = typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
  const byKey = {} as Record<NodeColorKey, string>;
  const fills = new Map<string, string>();
  const classic = classicNodeColors();
  for (const key of NODE_COLOR_KEYS) {
    const themed = settings.nodePalette === "theme" ? css?.getPropertyValue(THEME_VARS[key]).trim() : "";
    const colour = settings.nodeColors[key] ?? (themed || classic[key]);
    byKey[key] = colour;
    fills.set(classic[key], colour);
  }
  return { byKey, fills, stamp: readStampStyle(), text: readGraphText(css) };
}

/** The graph's node colours, recomputed when the theme or the settings change. */
export function useGraphColours(settings: Pick<GraphViewSettings, "nodePalette" | "nodeColors">): GraphColours {
  const [themeRev, setThemeRev] = useState(0);
  useEffect(() => {
    const bump = () => setThemeRev((n) => n + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
    // A theme can land without an attribute change (a stylesheet swap), so the app's event counts too.
    window.addEventListener(THEME_CHANGE_EVENT, bump);
    return () => {
      observer.disconnect();
      window.removeEventListener(THEME_CHANGE_EVENT, bump);
    };
  }, []);
  const colorsKey = JSON.stringify(settings.nodeColors);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- colorsKey stands in for the object
  return useMemo(() => resolve(settings), [settings.nodePalette, colorsKey, themeRev]);
}
