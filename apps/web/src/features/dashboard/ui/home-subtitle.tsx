"use client";

import Link from "next/link";

import { homeChips, homeDate, overdueCount } from "../application/home-header";
import { usePendingSuggestions } from "./use-pending-suggestions";

/** Under Home's title: today's date, then a chip per thing that needs doing. */
export function HomeSubtitle({ attention }: { attention: readonly { label: string }[] }) {
  const suggestions = usePendingSuggestions();
  const chips = homeChips({ overdue: overdueCount(attention), suggestions });
  return (
    <p className="home-subtitle">
      <span className="muted">{homeDate(new Date())}</span>
      {chips.map((c) => (
        <Link key={c.href} href={c.href}>
          <span className="state-chip" data-state={c.state}>{c.label}</span>
        </Link>
      ))}
    </p>
  );
}
