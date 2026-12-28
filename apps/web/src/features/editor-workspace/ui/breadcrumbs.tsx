"use client";

/**
 * The breadcrumb strip: the path to the document on screen.
 *
 * A pure presentation of `breadcrumbs()` from the application layer, which is
 * where the "follow the list, not the folder" rule is tested. The last crumb
 * carries the kind suffix, because the crumb *is* the path.
 */

import type { Crumb } from "@weaveforge/wasm";
import { Button } from "@/components/button";

export function Breadcrumbs({
  crumbs,
  onOpen,
}: {
  crumbs: readonly Crumb[];
  /** Kept optional for callers; the active tab already displays the filename & extension. */
  suffix?: string | null;
  /** A crumb that names a document can be clicked to open it. */
  onOpen?: (crumb: Crumb) => void;
}) {
  // Show parent folder path only so the breadcrumb strip never repeats the
  // open tab's filename directly underneath it (WS-2).
  const trail = crumbs.length > 1 && crumbs[crumbs.length - 1]?.current ? crumbs.slice(0, -1) : crumbs;
  if (trail.length === 0) return null;

  return (
    <nav className="breadcrumbs" aria-label="Document path">
      {trail.map((crumb, index) => {
        const last = index === trail.length - 1;
        return (
          <span className="breadcrumb" key={`${crumb.label}-${index}`}>
            {index > 0 ? (
              <span className="breadcrumb-sep" aria-hidden="true">
                ›
              </span>
            ) : null}
            {crumb.key && onOpen ? (
              <Button variant="link" onClick={() => onOpen(crumb)}>
                {crumb.label}
              </Button>
            ) : (
              <span className={last ? "breadcrumb-current" : "breadcrumb-plain"}>{crumb.label}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
