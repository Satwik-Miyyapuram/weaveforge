"use client";

import type { ReactNode } from "react";

import { TabButton } from "./controls";

/**
 * The view choice at the end of a screen's filter row, e.g. Cards / List, and
 * any other pick-a-view tab strip. `value` null selects no tab (a collapsed
 * sidebar). `iconOnly` shows icons alone and names each tab by its label,
 * as a screen's filter row does (design rules §2).
 */
export function ViewSwitch<V extends string>({
  label,
  value,
  onChange,
  options,
  className,
  iconOnly,
}: {
  label: string;
  value: V | null;
  onChange: (next: V) => void;
  options: readonly { value: V; label: ReactNode; icon?: ReactNode; title?: string }[];
  className?: string;
  iconOnly?: boolean;
}) {
  const classes = ["wf-seg view-switch", iconOnly && "view-switch--icons", className].filter(Boolean).join(" ");
  return (
    <div className={classes} role="tablist" aria-label={label}>
      {options.map((o) => (
        <TabButton
          key={o.value}
          selected={value === o.value}
          aria-label={iconOnly && typeof o.label === "string" ? o.label : undefined}
          title={o.title ?? (iconOnly && typeof o.label === "string" ? o.label : undefined)}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {iconOnly ? null : o.label}
        </TabButton>
      ))}
    </div>
  );
}
