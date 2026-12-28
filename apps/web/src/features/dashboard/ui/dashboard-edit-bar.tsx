"use client";

import { Button } from "@/components/button";
import { AddMenu } from "@/components/header-actions";
import { NavIcon } from "@/app/nav-icon";

/**
 * Home's header actions: Quick add (+▾) executes instant creation or modals
 * right from Home, beside a safe Customize button. Reset layout lives inside
 * customize mode rather than 2px below Customize.
 */
export function DashboardEditBar({
  editing,
  onCustomize,
  onDone,
  onReset,
  onAdd,
  onQuickNote,
  onQuickCanvas,
  onQuickPaper,
  onQuickLog,
  disabled = false,
}: {
  editing: boolean;
  /** True while the dashboard shows the device copy: no edits until it is live. */
  disabled?: boolean;
  onCustomize: () => void;
  onDone: () => void;
  onReset: () => void;
  onAdd: () => void;
  onQuickNote: () => void;
  onQuickCanvas: () => void;
  onQuickPaper: () => void;
  onQuickLog: () => void;
}) {
  if (!editing) {
    return (
      <div className="dashboard-edit-bar">
        <AddMenu
          label="Quick add"
          items={[
            { id: "note", label: "New note", icon: <NavIcon name="notes" />, onSelect: onQuickNote },
            { id: "canvas", label: "New canvas", icon: <NavIcon name="graph" />, onSelect: onQuickCanvas },
            { id: "paper", label: "Add paper…", icon: <NavIcon name="papers" />, onSelect: onQuickPaper },
            { id: "log", label: "Log entry…", icon: <NavIcon name="log" />, onSelect: onQuickLog },
          ]}
        />
        <Button variant="ghost" disabled={disabled} onClick={onCustomize}>
          Customize
        </Button>
      </div>
    );
  }

  return (
    <div className="dashboard-edit-bar">
      <Button variant="cancel" disabled={disabled} onClick={onReset}>
        Reset layout
      </Button>
      <Button onClick={onAdd}>
        Add card
      </Button>
      <Button variant="primary" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}
