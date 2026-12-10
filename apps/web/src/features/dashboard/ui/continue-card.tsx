"use client";

import Link from "next/link";
import { useState } from "react";

import { continueChip } from "../application/continue-tiles";
import { listOpened } from "../application/recent-opened";

/** Home's pinned Continue card: the last three things opened in this project. */
export function ContinueCard({ projectId }: { projectId: string }) {
  const [items] = useState(() => listOpened(projectId));
  if (items.length === 0) return null;
  const now = new Date();
  return (
    <section className="card hg-card hg-continue" data-state="active" aria-label="Continue">
      <div className="hg-head">
        <h2>Continue</h2>
      </div>
      <div className="hg-tiles">
        {items.map((item) => {
          const chip = continueChip(item, now);
          return (
            <Link key={item.href} href={item.href} className="hg-tile">
              <span className="hg-tile-title">{item.title}</span>
              <span className="state-chip" data-state={chip.state}>
                {chip.label}
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
