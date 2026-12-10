"use client";

import { useEffect, useState } from "react";

import { getContainer } from "@/bootstrap";
import { AI_PROPOSALS_CHANGED_EVENT } from "@/lib/parts";

/** AI suggestions waiting for review, kept fresh as they arrive. */
export function usePendingSuggestions(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const read = () => void getContainer().aiProposals.pendingCount().then(setCount).catch(() => setCount(0));
    read();
    window.addEventListener(AI_PROPOSALS_CHANGED_EVENT, read);
    return () => window.removeEventListener(AI_PROPOSALS_CHANGED_EVENT, read);
  }, []);
  return count;
}
