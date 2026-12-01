"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

import { perfNavEnd, perfNavStart } from "@/lib/parts-2";

/**
 * Wraps the route's element, keyed by the pathname, and times each navigation.
 *
 * Tab switches show the next screen at once (0.9.8): no fade-in from opacity 0
 * and no crossfade that keeps the old page on screen while the next one settles.
 * Detail forward/back still crossfade, through `navTransition`.
 *
 * Keying remounts the wrapper, and with it `children`. That is safe here rather
 * than a state loss: this wraps the route's own element inside `AppShell`, which
 * Next already swaps wholesale when the path changes — so the subtree is
 * replaced on exactly the renders the key changes on, and no screen is remounted
 * that was not being remounted already. It stays off the project-scoped
 * providers above it (project, profile, auth), which is what would actually hurt
 * to lose.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.("a[href]")) perfNavStart(location.pathname);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    if (pathname) perfNavEnd(pathname);
  }, [pathname]);

  const isDashboard =
    pathname === "/dashboard" || (pathname?.startsWith("/dashboard/") ?? false);
  return (
    <div
      key={pathname}
      className={`page-transition${isDashboard ? " page-transition--dashboard" : ""}`}
    >
      {children}
    </div>
  );
}
