"use client";

import { type ReactNode, useMemo, useState } from "react";
import type { FeatureModule } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Button } from "@/components/button";
import { Modal, ModalActions } from "@/components/modal";
import { MODULES_DISABLED_KEY, useModulePrefs } from "@/lib/hooks/parts";
import { MODULE_PRESETS, type ModulePrefs, goesOffWith, moduleSwitchRows, presetOf, presetPrefs, switchModule } from "@/lib/module-switches";
import { buildModuleRegistry } from "@/registry";
import { workspaceSettings } from "../application/workspace-settings";
import { CombinedViewsSection } from "./combined-views-editor";

/**
 * Settings → Modules: the parts of the app the person uses, each with a switch.
 * Switches live in the workspace settings file, so every device on the
 * workspace shows the same app. Switching off a module others need asks first
 * and names them.
 */
export function ModulesPanel() {
  // Every shipped module, whatever is switched off now.
  const mods = useMemo(() => buildModuleRegistry(getContainer().integrationConfig, { disabled: [] }).allModules, []);
  const prefs = useModulePrefs();
  return (
    <ModuleSwitchList mods={mods} prefs={prefs} onChange={(next) => workspaceSettings.set(MODULES_DISABLED_KEY, [...next.disabled])}>
      <CombinedViewsSection mods={mods} />
    </ModuleSwitchList>
  );
}

/** The list itself, apart from where the switches are stored. */
export function ModuleSwitchList({
  mods,
  prefs,
  onChange,
  children,
}: {
  mods: readonly FeatureModule[];
  prefs: ModulePrefs;
  onChange: (next: ModulePrefs) => void;
  /** Shown below the switches, inside the tab. */
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState<{ id: string; title: string; others: string[] } | null>(null);
  const titleOf = new Map(mods.map((m) => [m.id, m.title]));
  const current = presetOf(mods, prefs);

  function flip(id: string, on: boolean) {
    const others = on ? [] : goesOffWith(mods, prefs, id).map((m) => m.title);
    if (others.length > 0) setAsking({ id, title: titleOf.get(id) ?? id, others });
    else onChange(switchModule(prefs, id, on));
  }

  return (
    <section id="settings-modules" className="add-form settings-anchor" role="tabpanel" aria-labelledby="settings-tab-modules">
      <h3 className="settings-group">Modules</h3>
      <p className="muted api-token-intro">
        Turn off the parts of WeaveForge you do not use. They leave the menus, Home and the command list; your
        files stay where they are. Home, Workspace and Settings are always on.
      </p>
      <div className="module-presets" role="group" aria-label="Presets">
        {MODULE_PRESETS.map((p) => (
          <Button key={p.id} size="sm" aria-pressed={current === p.id} onClick={() => onChange(presetPrefs(mods, p.id))}>
            {p.label}
          </Button>
        ))}
      </div>
      <ul className="module-switches">
        {moduleSwitchRows(mods, prefs).map((row) => (
          <li key={row.id}>
            <label className="calendar-feed-check">
              <input
                className="wf-check"
                type="checkbox"
                aria-label={row.title}
                checked={row.locked || !prefs.disabled.includes(row.id)}
                disabled={row.locked}
                onChange={(e) => flip(row.id, e.target.checked)}
              />
              {row.title}
            </label>
            {row.blockedBy.length > 0 && (
              <p className="muted api-token-intro">Needs {row.blockedBy.map((id) => titleOf.get(id) ?? id).join(", ")}</p>
            )}
          </li>
        ))}
      </ul>
      {children}
      {asking && (
        <Modal title={`Turn off ${asking.title}?`} onClose={() => setAsking(null)}>
          <p className="muted">These need it and turn off too: {asking.others.join(", ")}.</p>
          <ModalActions>
            <Button onClick={() => setAsking(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                onChange(switchModule(prefs, asking.id, false));
                setAsking(null);
              }}
            >
              Turn off
            </Button>
          </ModalActions>
        </Modal>
      )}
    </section>
  );
}
