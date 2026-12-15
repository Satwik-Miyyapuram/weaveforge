"use client";

import { useRef } from "react";

import { useCardContextMenu } from "./context-menu";
import { Popover } from "./popover";
import { Menu, type MenuItem } from "./menu";
import { MoreIcon } from "./view-icons";

export type CardMenuItem = MenuItem;

/**
 * The card's overflow menu.
 *
 * Inherits from the common Menu and Submenu architecture (`@/components/menu`).
 * All cards across the app (papers, notes, experiments, logbook, plan, projects,
 * lists, report) share this menu, ensuring single-origin styling, accessibility,
 * and automatic collision-detected submenus.
 *
 * Built on `Popover`, which owns placement, Esc, outside-click, focus entry and
 * focus return.
 */
export function CardMenu({
  items,
  label = "More actions",
}: {
  items: CardMenuItem[];
  label?: string;
}) {
  // Right-click anywhere on the card opens the same items as the kebab.
  const anchor = useRef<HTMLSpanElement>(null);
  useCardContextMenu(anchor, items);
  if (items.length === 0) return null;
  return (
    <>
    <span ref={anchor} hidden />
    <Popover
      align="right"
      trigger="icon"
      // Portalled: a card animates on hover, which makes it a containing block
      // for `position: fixed`, and the panel would otherwise open pinned to the
      // card rather than under the kebab that was pressed. See `Popover.portal`.
      portal
      ariaLabel={label}
      label={<MoreIcon size={16} />}
    >
      {(close) => <Menu items={items} onClose={close} />}
    </Popover>
    </>
  );
}
