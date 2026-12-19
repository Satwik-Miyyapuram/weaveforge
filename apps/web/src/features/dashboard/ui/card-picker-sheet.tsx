"use client";

import { Modal } from "@/components/modal";
import { cardShown, cardsFor, type CardDef } from "../application/parts";
import type { DashboardCardType } from "@weaveforge/core";
import { RowButton } from "@/components/controls";

export function CardPickerSheet({
  supervises,
  onIds,
  onPick,
  onClose,
}: {
  supervises: boolean;
  /** Ids of the switched-on modules: a switched-off module offers no cards. */
  onIds: ReadonlySet<string>;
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
                  <PickerRow key={c.type} def={c} onPick={() => onPick(c.type)} />
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function PickerRow({ def, onPick }: { def: CardDef; onPick: () => void }) {
  return (
    <li>
      <RowButton onClick={onPick}>
        {def.label}
      </RowButton>
    </li>
  );
}
