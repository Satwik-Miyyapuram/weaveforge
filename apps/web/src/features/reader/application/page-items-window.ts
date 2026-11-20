/**
 * The PDF reader's text items, kept only for the pages near the view (P3).
 * Citation and find overlays read the window; a page outside it is read on
 * demand and not kept, so a long paper does not hold every page's items for
 * as long as it is open.
 */

/** Pages kept either side of the ones on show. */
export const PAGE_ITEMS_RADIUS = 3;

/** The pages to keep: those on show from `page`, plus the radius either side, inside the document. */
export function pageItemsRange(
  page: number,
  visibleCount: number,
  numPages: number,
  radius = PAGE_ITEMS_RADIUS,
): { first: number; last: number } {
  if (numPages <= 0) return { first: 1, last: 0 };
  return {
    first: Math.max(1, page - radius),
    last: Math.min(numPages, page + Math.max(1, visibleCount) - 1 + radius),
  };
}

export class PageItemsWindow<T> {
  private readonly items = new Map<number, readonly T[]>();
  private readonly loading = new Set<number>();
  private first = 1;
  private last = 0;
  private disposed = false;

  constructor(
    private readonly load: (pageNumber: number) => Promise<readonly T[]>,
    private readonly onChange: () => void,
    /** Called for each page whose items the window does not keep (dropped, read on demand, a late answer, dispose), so the caller can free that page. */
    private readonly release: (pageNumber: number) => void = () => {},
  ) {}

  /** Keeps pages `first`..`last`: drops the rest and loads what is missing. */
  show(first: number, last: number): void {
    if (this.disposed) return;
    this.first = first;
    this.last = last;
    let dropped = false;
    for (const n of [...this.items.keys()]) {
      if (!this.holds(n)) {
        this.items.delete(n);
        this.release(n);
        dropped = true;
      }
    }
    if (dropped) this.onChange();
    for (let n = first; n <= last; n++) {
      if (!this.items.has(n) && !this.loading.has(n)) void this.fetch(n);
    }
  }

  /** The page's items while the window holds them. */
  get(pageNumber: number): readonly T[] | undefined {
    return this.items.get(pageNumber);
  }

  /** Any page's items: the window's copy, else read now and not kept. */
  read(pageNumber: number): Promise<readonly T[]> {
    const held = this.items.get(pageNumber);
    if (held) return Promise.resolve(held);
    return this.load(pageNumber).then((items) => {
      if (!this.holds(pageNumber)) this.release(pageNumber);
      return items;
    });
  }

  /** How many pages' items are held. */
  get retained(): number {
    return this.items.size;
  }

  dispose(): void {
    this.disposed = true;
    for (const n of this.items.keys()) this.release(n);
    this.items.clear();
  }

  private holds(n: number): boolean {
    return n >= this.first && n <= this.last;
  }

  private async fetch(n: number): Promise<void> {
    this.loading.add(n);
    try {
      const items = await this.load(n);
      if (!this.disposed && this.holds(n)) {
        this.items.set(n, items);
        this.onChange();
      } else {
        this.release(n);
      }
    } catch {
      // A page whose text will not load has no overlay.
    } finally {
      this.loading.delete(n);
    }
  }
}
