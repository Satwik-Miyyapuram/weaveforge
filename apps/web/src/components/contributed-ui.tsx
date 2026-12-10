"use client";

/**
 * Where registered contributions show up: ink bar buttons, Home cards and
 * side panel tabs, plus the keyboard shortcuts of registered commands. Each
 * contributed card or panel renders behind its own boundary, so one broken
 * mod shows an error in its slot instead of taking the screen down.
 */
import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import type { Registry } from "@/lib/contribution-registry";
import type { ThemeConfig } from "@/lib/theme/theme";
import {
  commandForKey,
  commandRegistry,
  homeCardRegistry,
  sidePanelRegistry,
  sidePanels,
  themeRegistry,
  toolbarButtonRegistry,
  toolbarButtons,
  type SidePanelContribution,
} from "@/lib/contributions";

import { ToolButton } from "./controls";

export function useRegistry<T extends { id: string }>(registry: Registry<T>): readonly T[] {
  return useSyncExternalStore(registry.subscribe, registry.list, registry.list);
}

/** Runs a contributed action; a throw is logged, never passed up. */
function runSafely(id: string, run: () => void) {
  try {
    run();
  } catch (error) {
    console.error(`Contribution "${id}" failed`, error);
  }
}

class ContributionBoundary extends Component<{ label: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (this.state.error) {
      return (
        <p className="muted" role="alert">
          {this.props.label} could not be shown: {this.state.error.message}
        </p>
      );
    }
    return this.props.children;
  }
}

export function ContributedToolbarButtons({ toolbar }: { toolbar: string }) {
  const buttons = toolbarButtons(toolbar, useRegistry(toolbarButtonRegistry));
  return (
    <>
      {buttons.map((b) => (
        <ToolButton key={b.id} label={b.label} onClick={() => runSafely(b.id, b.run)}>
          {b.icon ?? b.label.slice(0, 1)}
        </ToolButton>
      ))}
    </>
  );
}

export function ContributedHomeCards() {
  const cards = useRegistry(homeCardRegistry);
  if (!cards.length) return null;
  return (
    <section className="contributed-home-cards" aria-label="Cards from modules and mods">
      {cards.map((c) => (
        <article key={c.id} className="card">
          <h2 className="card-title">{c.label}</h2>
          <ContributionBoundary label={c.label}>{c.render()}</ContributionBoundary>
        </article>
      ))}
    </section>
  );
}

export function ContributedSidePanels({ where }: { where: SidePanelContribution["where"] }) {
  const panels = sidePanels(where, useRegistry(sidePanelRegistry));
  const [picked, setPicked] = useState<string | null>(null);
  if (!panels.length) return null;
  const active = panels.find((p) => p.id === picked) ?? panels[0]!;
  return (
    <section className="contributed-side-panels">
      <div role="tablist" className="view-switch">
        {panels.map((p) => (
          <button key={p.id} type="button" role="tab" aria-selected={p === active} onClick={() => setPicked(p.id)}>
            {p.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        <ContributionBoundary key={active.id} label={active.label}>
          {active.render()}
        </ContributionBoundary>
      </div>
    </section>
  );
}

/** Themes features and mods add; picking one applies it as the custom theme. */
export function ContributedThemes({ current, onChange }: { current: ThemeConfig | null; onChange: (config: ThemeConfig) => void }) {
  const themes = useRegistry(themeRegistry);
  if (!themes.length) return null;
  return (
    <div className="appearance-row contributed-themes" role="group" aria-label="Themes from modules and mods">
      {themes.map((t) => (
        <button
          key={t.id}
          type="button"
          className="wf-btn"
          aria-pressed={current?.name === t.config.name}
          onClick={() => onChange(t.config)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Runs a registered command when its shortcut is pressed. */
export function useContributedShortcuts() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const command = commandForKey(event, commandRegistry.list());
      if (!command) return;
      event.preventDefault();
      runSafely(command.id, command.run);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
