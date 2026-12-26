"use client";

import { Modal } from "@/components/modal";
import { cardShown, cardsFor, type CardDef } from "../application/parts";
import type { DashboardCardType } from "@weaveforge/core";
import { RowButton } from "@/components/controls";

const CARD_DESCRIPTIONS: Partial<Record<DashboardCardType, string>> = {
  "reading-progress": "Papers read, in progress, and remaining in your library",
  "report-progress": "Word count and status across your report sections",
  "plan-progress": "Upcoming and completed project milestones",
  "experiments-summary": "Running, completed, and failed experiment runs",
  "recent-log": "Latest entries from your research logbook",
  "library-snapshot": "Quick totals for papers, relations, and reading lists",
  "needs-attention": "Overdue milestones, unread inbox items, and pending reviews",
  "top-tags": "Most-used tags across your project",
  "team-roster": "Weekly activity summary for people you supervise",
  "team-attention": "Blockers and pending check-ins across your team",
  "supervisee-snapshot": "Pinned milestone and log summary for one supervisee",
};

export function CardPickerSheet({
  supervises,
  onIds,
  activeTypes,
  onPick,
  onClose,
}: {
  supervises: boolean;
  /** Ids of the switched-on modules: a switched-off module offers no cards. */
  onIds: ReadonlySet<string>;
  /** Card types already placed on the dashboard. */
  activeTypes?: ReadonlySet<DashboardCardType>;
  onPick: (type: DashboardCardType) => void;
  onClose: () => void;
}) {
  const available = cardsFor(supervises).filter((c) => cardShown(c.type, onIds));
  const groups = ["Progress", "Activity", "Library", "Team"] as const;

  return (
    <Modal title="Add card" onClose={onClose}>
      <div className="dashboard-picker">
        {groups.map((group) => {
          const items = available.filter((c) => c.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="dashboard-picker-group">
              <h4 className="settings-group">{group}</h4>
              <ul className="dashboard-picker-list">
                {items.map((c) => (
                  <PickerRow
                    key={c.type}
                    def={c}
                    added={activeTypes?.has(c.type) ?? false}
                    onPick={() => onPick(c.type)}
                  />
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function PickerRow({ def, added, onPick }: { def: CardDef; added: boolean; onPick: () => void }) {
  const summary = CARD_DESCRIPTIONS[def.type];
  return (
    <li>
      <RowButton onClick={onPick}>
        <span style={{ display: "flex", flexDirection: "column", gap: 2, textAlign: "left", flex: 1, minWidth: 0 }}>
          <span>{def.label}</span>
          {summary ? <span className="muted" style={{ fontSize: "var(--fs-xs)", fontWeight: 400 }}>{summary}</span> : null}
        </span>
        {added ? <span className="state-chip" data-state="done">Added</span> : null}
      </RowButton>
    </li>
  );
}
