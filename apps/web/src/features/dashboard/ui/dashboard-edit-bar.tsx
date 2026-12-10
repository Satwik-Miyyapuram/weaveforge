"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/button";
import { ChevronIcon } from "@/components/chevron-icon";
import { AddButton, MoreMenu } from "@/components/header-actions";
import { Menu } from "@/components/menu";
import { Popover } from "@/components/popover";

/**
 * Home's header actions (mock B): Quick add as + (a new note) and ▾ (the other
 * ways to add) side by side, and ⋯ holding Customize and Reset layout; while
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
        <div className="home-quick-add" role="group" aria-label="Quick add">
          <AddButton label="Quick add" onClick={() => router.push("/notes")} />
          <Popover trigger="icon" label={<ChevronIcon className="popover-caret" />} ariaLabel="More ways to add" tone="primary" align="right">
            {(close) => (
              <Menu
                onClose={close}
                items={[
                  { id: "paper", label: "Paper", onSelect: () => router.push("/papers") },
                  { id: "note", label: "Note", onSelect: () => router.push("/notes") },
                  { id: "log", label: "Log entry", onSelect: () => router.push("/log") },
                ]}
              />
            )}
          </Popover>
        </div>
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
      <Button variant="ghost" onClick={onAdd}>
        Add card
      </Button>
      <Button variant="primary" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}
