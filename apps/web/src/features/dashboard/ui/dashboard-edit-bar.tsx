"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/button";
import { AddMenu, MoreMenu } from "@/components/header-actions";

/**
 * Home's header actions: Quick add as one +▾ button like every other page's,
 * and ⋯ holding Customize and Reset layout; while
 * customizing, Add card and Done.
 */
export function DashboardEditBar({
  editing,
  onCustomize,
  onDone,
  onReset,
  onAdd,
  disabled = false,
}: {
  editing: boolean;
  /** True while the dashboard shows the device copy: no edits until it is live. */
  disabled?: boolean;
  onCustomize: () => void;
  onDone: () => void;
  onReset: () => void;
  onAdd: () => void;
}) {
  const router = useRouter();

  if (!editing) {
    return (
      <div className="dashboard-edit-bar">
        <AddMenu
          label="Quick add"
          items={[
            { id: "note", label: "Note", onSelect: () => router.push("/notes") },
            { id: "paper", label: "Paper", onSelect: () => router.push("/papers") },
            { id: "log", label: "Log entry", onSelect: () => router.push("/log") },
          ]}
        />
        <MoreMenu
          items={[
            { id: "customize", label: "Customize", disabled, onSelect: onCustomize },
            { id: "reset", label: "Reset layout", disabled, onSelect: onReset },
          ]}
        />
      </div>
    );
  }

  return (
    <div className="dashboard-edit-bar">
      <Button onClick={onAdd}>
        Add card
      </Button>
      <Button variant="primary" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}
