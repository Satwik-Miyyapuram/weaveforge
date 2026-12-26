"use client";

import { useProject } from "./project-provider";
import { showNewProject } from "./projects-screen";
import { Popover } from "@/components/popover";
import { MenuItemButton } from "@/components/controls";
import { projectColour } from "../application/project-colour";

const DOT_TITLE = "Project colour";

/**
 * Header chip showing the current project; the panel switches or opens the picker.
 *
 * Through `Popover`, like the account button. This chip lives in the sidebar's
 * bottom block, which is a scroll container: a panel positioned inside it was
 * clipped by that container and pinned to it. Portalled out and placed by
 * measurement, it drops down when there is room below the chip and flips up when
 * there is not — which is the whole point of the shared control.
 */
export function ProjectSwitcher({ compact = false }: { compact?: boolean } = {}) {
  const { current, projects, setProject } = useProject();
  if (!current) return null;
  const monogram = (current.name.trim()[0] ?? "P").toUpperCase();

  return (
    <div className="proj-switcher">
      <Popover
        portal
        align="left"
        trigger={compact ? "icon" : "button"}
        caret={!compact}
        ariaLabel={`Project: ${current.name}`}
        label={
          compact ? (
            <span className="proj-monogram" title={current.name}>
              <span className="project-dot" aria-hidden title={DOT_TITLE} style={{ background: projectColour(current.color) ?? "var(--muted)" }} />
              <span>{monogram}</span>
            </span>
          ) : (
            <>
              <span className="project-dot" aria-hidden title={DOT_TITLE} style={{ background: projectColour(current.color) ?? "var(--muted)" }} />
              <span title={current.name}>{current.name}</span>
            </>
          )
        }
      >
        {(close) => (
          <>
            {projects.map((p) => (
              <MenuItemButton
                kind="radio"
                checked={p.id === current.id}
                key={p.id}
                data-autofocus={p.id === current.id || undefined}
                onClick={() => {
                  setProject(p.id);
                  close();
                }}
              >
                <span className="project-dot" aria-hidden title={DOT_TITLE} style={{ background: projectColour(p.color) ?? "var(--muted)" }} />
                {p.name}
              </MenuItemButton>
            ))}
            <div className="proj-menu-sep" />
            {[
              { label: "＋ New project", run: () => showNewProject(setProject) },
              { label: "All projects", run: () => setProject(null) },
            ].map((row) => (
              <MenuItemButton
                key={row.label}
                onClick={() => {
                  row.run();
                  close();
                }}
              >
                {row.label}
              </MenuItemButton>
            ))}
          </>
        )}
      </Popover>
    </div>
  );
}