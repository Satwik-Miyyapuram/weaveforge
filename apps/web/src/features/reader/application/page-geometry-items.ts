/**
 * Selection's page geometry holds a page's text items only while the page is
 * painted (P3). A page let go keeps its size, which layout reads; a highlight
 * from a selection on it reads the items again.
 */
import type { PageTextGeometry, PageTextItem } from "@weaveforge/wasm";

/** Drops a let-go page's text items and keeps its size. */
export function releaseGeometryItems(geometries: Map<number, PageTextGeometry>, pageNumber: number): void {
  const geometry = geometries.get(pageNumber);
  if (geometry && geometry.items.length > 0) geometries.set(pageNumber, { ...geometry, items: [] });
}

/** The geometry with its text items, read again if the page was let go. */
export async function geometryWithItems(
  geometry: PageTextGeometry,
  read: () => Promise<readonly PageTextItem[]>,
): Promise<PageTextGeometry> {
  if (geometry.items.length > 0) return geometry;
  try {
    return { ...geometry, items: await read() };
  } catch {
    return geometry;
  }
}
