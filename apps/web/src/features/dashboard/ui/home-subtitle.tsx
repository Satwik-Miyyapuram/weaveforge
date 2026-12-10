"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { getContainer } from "@/bootstrap";
import { AI_PROPOSALS_CHANGED_EVENT } from "@/lib/parts";
import { homeChips, homeDate, overdueCount } from "../application/home-header";

/** AI suggestions waiting for review, kept fresh as they arrive. */
function usePendingSuggestions(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const read = () => void getContainer().aiProposals.pendingCount().then(setCount).catch(() => setCount(0));
    read();
    window.addEventListener(AI_PROPOSALS_CHANGED_EVENT, read);
    return () => window.removeEventListener(AI_PROPOSALS_CHANGED_EVENT, read);
  }, []);
  return count;
}

/** Under Home's title: today's date, then a chip per thing that needs doing. */
export function HomeSubtitle({ attention }: { attention: readonly { label: string }[] }) {
  const suggestions = usePendingSuggestions();
  const chips = homeChips({ overdue: overdueCount(attention), suggestions });
  return (
    <p className="home-subtitle">
      <span className="muted">{homeDate(new Date())}</span>
      {chips.map((c) => (
        <Link key={c.href} href={c.href} className="state-chip" data-state={c.state}>
          {c.label}
        </Link>
      ))}
    </p>
  );
}
