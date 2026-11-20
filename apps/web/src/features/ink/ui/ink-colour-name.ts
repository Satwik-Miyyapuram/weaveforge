/**
 * What a screen reader says for an ink swatch (I20): a colour a person names,
 * not the theme token behind it. Theme colours keep "Theme" so they stay apart
 * from the marker colour of the same hue.
 */
import type { InkColour } from "@weaveforge/core";

const NAMES: Record<InkColour, string> = {
  text: "Text colour",
  accent: "Theme accent",
  warn: "Theme amber",
  good: "Theme green",
  info: "Theme blue",
  danger: "Theme red",
  yellow: "Yellow",
  red: "Red",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  orange: "Orange",
  grey: "Grey",
};

export function inkColourName(colour: InkColour): string {
  return NAMES[colour] ?? colour;
}
