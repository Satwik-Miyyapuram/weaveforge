/** Home card widths: Small, Medium, Large and Wide on the 12-column grid. */
export const CARD_SIZES = [
  { name: "S", label: "Small", w: 3 },
  { name: "M", label: "Medium", w: 6 },
  { name: "L", label: "Large", w: 9 },
  { name: "W", label: "Wide", w: 12 },
] as const;

export type CardSizeName = (typeof CARD_SIZES)[number]["name"];

/**
 * The size nearest a dragged width, among those inside the card's own limits.
 * When none fits, the width is clamped to the limits instead.
 */
export function snapWidth(w: number, minW: number, maxW: number): number {
  const fits = CARD_SIZES.filter((s) => s.w >= minW && s.w <= maxW);
  if (fits.length === 0) return Math.min(maxW, Math.max(minW, w));
  let best = fits[0]!.w;
  for (const s of fits) if (Math.abs(s.w - w) < Math.abs(best - w)) best = s.w;
  return best;
}

export function sizeName(w: number): CardSizeName | undefined {
  return CARD_SIZES.find((s) => s.w === w)?.name;
}
