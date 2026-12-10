"use client";

import { useState } from "react";
import type { FeatureModule } from "@weaveforge/core";
import { Button } from "@/components/button";
import { COMBINED_VIEWS_KEY, type CombinedView, LIBRARY_VIEW, newViewId, withView, withoutView } from "@/lib/combined-views";
import { useCombinedViews } from "@/lib/hooks/parts";
import { LOCKED_MODULE_IDS } from "@/lib/module-switches";
import { workspaceSettings } from "../application/workspace-settings";

/** Combined views, saved under `views` in the workspace settings file. */
export function CombinedViewsSection({ mods }: { mods: readonly FeatureModule[] }) {
  const views = useCombinedViews();
  return <CombinedViewsEditor mods={mods} views={views} onChange={(next) => workspaceSettings.set(COMBINED_VIEWS_KEY, [...next])} />;
}

/**
 * The editor itself: each view with its modules, one click for Library, and a
 * new view from a name and two or more modules.
 */
export function CombinedViewsEditor({
  mods,
  views,
  onChange,
}: {
  mods: readonly FeatureModule[];
  views: readonly CombinedView[];
  onChange: (next: readonly CombinedView[]) => void;
}) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const titleOf = new Map(mods.map((m) => [m.id, m.title]));
  const choices = mods.filter((m) => !m.shell && !LOCKED_MODULE_IDS.has(m.id));
  const hasLibraryParts = LIBRARY_VIEW.modules.every((id) => titleOf.has(id));
  const ready = name.trim() !== "" && picked.length >= 2;

  function add() {
    onChange(withView(views, { id: newViewId(name, views), label: name.trim(), modules: picked }));
    setName("");
    setPicked([]);
  }

  return (
    <div className="combined-views">
      <h4 className="settings-group">Combined views</h4>
      <p className="muted api-token-intro">One sidebar entry for several modules, shown as tabs.</p>
      {views.length > 0 && (
        <ul className="combined-view-list">
          {views.map((v) => (
            <li key={v.id}>
              <span>
                <strong>{v.label}</strong> <span className="muted">{v.modules.map((id) => titleOf.get(id) ?? id).join(" + ")}</span>
              </span>
              <Button size="sm" aria-label={`Remove ${v.label}`} onClick={() => onChange(withoutView(views, v.id))}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {hasLibraryParts && !views.some((v) => v.id === LIBRARY_VIEW.id) && (
        <Button size="sm" onClick={() => onChange(withView(views, LIBRARY_VIEW))}>
          Add Library (Papers + Notes)
        </Button>
      )}
      <div className="combined-view-new">
        <input aria-label="View name" placeholder="New view name" value={name} onChange={(e) => setName(e.target.value)} />
        <ul className="module-switches">
          {choices.map((m) => (
            <li key={m.id}>
              <label className="calendar-feed-check">
                <input
                  className="wf-check"
                  type="checkbox"
                  aria-label={`${m.title} in the view`}
                  checked={picked.includes(m.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, m.id] : picked.filter((id) => id !== m.id))}
                />
                {m.title}
              </label>
            </li>
          ))}
        </ul>
        <Button size="sm" variant="primary" disabled={!ready} onClick={add}>
          Add view
        </Button>
      </div>
    </div>
  );
}
