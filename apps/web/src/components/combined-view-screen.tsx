"use client";

import { type ComponentType, type ReactNode, useEffect, useState } from "react";
import type { FeatureModule } from "@weaveforge/core";

import { EmptyState } from "@/components/empty-state";
import { PageHeaderTitleSlot } from "@/components/screen-head";
import { ViewSwitch } from "@/components/view-switch";
import { type CombinedView, viewModules } from "@/lib/combined-views";

/** The tabs of a combined view and the picked module's screen below them. */
export function CombinedViewBody({
  view,
  modules,
  active,
  onPick,
  children,
}: {
  view: CombinedView | undefined;
  modules: readonly FeatureModule[];
  active: string | undefined;
  onPick: (id: string) => void;
  children?: ReactNode;
}) {
  if (!view) return <EmptyState variant="no-results" body="This view is gone. Pick another one in the sidebar." />;
  const members = viewModules(view, modules);
  if (members.length === 0) {
    return <EmptyState variant="no-results" body="None of this view's modules are on. Turn one on in Settings → Modules." />;
  }
  const switcher = (
    <ViewSwitch
      label={view.label}
      value={active ?? null}
      onChange={onPick}
      options={members.map((m) => ({ value: m.id, label: m.title }))}
    />
  );
  return (
    <div className="combined-view">
      {children ? <PageHeaderTitleSlot.Provider value={switcher}>{children}</PageHeaderTitleSlot.Provider> : switcher}
    </div>
  );
}

type ScreenLoader = () => Promise<ComponentType>;

/**
 * A combined view with its modules' screens loaded on demand: only the picked
 * tab's screen is fetched and mounted.
 */
export function CombinedViewScreen({
  view,
  modules,
  screens,
}: {
  view: CombinedView | undefined;
  modules: readonly FeatureModule[];
  screens: Readonly<Record<string, ScreenLoader>>;
}) {
  const members = view ? viewModules(view, modules) : [];
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const active = members.some((m) => m.id === picked) ? picked : members[0]?.id;
  const loader = active ? screens[active] : undefined;
  const [loaded, setLoaded] = useState<{ loader: ScreenLoader; Screen: ComponentType } | null>(null);
  useEffect(() => {
    if (!loader) return;
    let live = true;
    void loader().then((Screen) => {
      if (live) setLoaded({ loader, Screen });
    });
    return () => {
      live = false;
    };
  }, [loader]);
  const Screen = loaded && loaded.loader === loader ? loaded.Screen : null;
  return (
    <CombinedViewBody view={view} modules={modules} active={active} onPick={setPicked}>
      {Screen ? <Screen /> : null}
    </CombinedViewBody>
  );
}
