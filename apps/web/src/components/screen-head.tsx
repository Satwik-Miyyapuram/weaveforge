"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useModuleRegistry } from "@/lib/hooks/parts";
import { readyCore } from "@/lib/rust-core";
import { NavIcon } from "@/app/nav-icon";
import { IconButton } from "./button";
import { HeadCountInTitle, HeadCountRow } from "./head-count-view";

/**
 * The account button, supplied by the shell only where no project is open
 * (Home, and the account screens). Those screens have no sidebar to hold it,
 * so the header's action row takes it, after the screen's own actions. On a
 * project page this stays `null` and the sidebar (desktop) or the phone bar
 * holds the button instead.
 */
export const PageHeaderAccount = createContext<ReactNode>(null);

/**
 * Optional replacement for the screen's title text (e.g. a combined view's
 * `Papers | Notes` `<ViewSwitch>`), so the tabs sit inline on the header row
 * right where the title belongs instead of adding a second row above it.
 */
export const PageHeaderTitleSlot = createContext<ReactNode>(null);

/**
 * The header every list screen opens with: an optional title, a row of
 * actions, and whatever status line the screen wants under them.
 *
 * Nine screens hand-wrote the same three nested divs, so the markup drifted
 * (some kept the title inside the row, some outside) even though the CSS
 * expects one shape.
 *
 * It is the one page header (D11): every list screen opens on one visible
 * `<h1>`. A screen that names no title gets the route's name, so Library reads
 * the same as Wiki or Settings. A count `eyebrow` ("41 papers · 17 read")
 * sits beside the title as state chips (design rules §3); any other text is
 * not shown.
 */
export function ScreenHead({
  title,
  phoneTitle,
  eyebrow,
  note,
  search,
  className,
  children,
}: {
  title?: string;
  /** A shorter title for phones, e.g. Home's "Home" in place of the project name. */
  phoneTitle?: string;
  /** The screen's count, e.g. "5 lists · 38 items"; shown beside the title. */
  eyebrow?: string;
  /** Status line under the actions, e.g. the result of a sync. */
  note?: ReactNode;
  /**
   * The screen's search box, first in the actions. A phone hides it (mock B);
   * `phoneIcon` gives the phone head a search icon that opens it instead.
   */
  search?: { value: string; onChange: (value: string) => void; label: string; helpId?: string; phoneIcon?: boolean };
  /** Extra class on the header, e.g. the graph's focus-mode head. */
  className?: string;
  children?: ReactNode;
}) {
  const pathname = usePathname() ?? "/";
  const registry = useModuleRegistry();
  const account = useContext(PageHeaderAccount);
  const titleSlot = useContext(PageHeaderTitleSlot);
  const [searchOpen, setSearchOpen] = useState(false);
  const hidden = title
    ? null
    : (readyCore().labelForPath(pathname, [registry.homeNavItem, ...registry.allModules.flatMap((m) => m.navItems)]) ?? null);
  return (
    <header className={["screen-head page-header", className, searchOpen && "is-searching"].filter(Boolean).join(" ")}>
      <div className="head-row">
        {titleSlot ? (
          <div className="screen-title-block">
            <div className="screen-title">
              {titleSlot}
              <HeadCountInTitle line={eyebrow} />
            </div>
            <HeadCountRow line={eyebrow} />
          </div>
        ) : title || hidden ? (
          <div className="screen-title-block">
            <h1 className={title ? "screen-title" : "screen-title screen-title--auto"}>
              {title && phoneTitle ? (
                <>
                  <span className="screen-title-desk">{title}</span>
                  <span className="screen-title-phone">{phoneTitle}</span>
                </>
              ) : (
                title ?? hidden
              )}
              <HeadCountInTitle line={eyebrow} />
            </h1>
            <HeadCountRow line={eyebrow} />
          </div>
        ) : null}
        <div className="screen-actions">
          {search && (
            <input
              className="search-input"
              type="search"
              value={search.value}
              onChange={(e) => search.onChange(e.target.value)}
              placeholder={search.label}
              aria-label={search.label}
              data-help-id={search.helpId}
              autoFocus={searchOpen}
            />
          )}
          {search?.phoneIcon && (
            <span className="screen-search-toggle">
              <IconButton label={search.label} aria-expanded={searchOpen} onClick={() => setSearchOpen((open) => !open)}>
                <NavIcon name="search" />
              </IconButton>
            </span>
          )}
          {children}
          {account && <div className="project-picker-bar desktop-only">{account}</div>}
        </div>
      </div>
      {note}
    </header>
  );
}
