"use client";

import Link from "next/link";
import { useState } from "react";

import { NavIcon } from "@/app/nav-icon";

import { continueChip } from "../application/continue-tiles";
import { listOpened, type OpenedItem } from "../application/recent-opened";

const TILE_ICONS: Record<OpenedItem["kind"], string> = { paper: "book", note: "notes", experiment: "flask" };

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
              <NavIcon name={TILE_ICONS[item.kind]} />
              <span className="hg-tile-body">
                <span className="hg-tile-title">{item.title}</span>
                <span className="state-chip" data-state={chip.state}>
                  {chip.label}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
