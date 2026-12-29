"use client";

import { useSyncExternalStore } from "react";
import type { ModDetailScreen } from "@weaveforge/mod-api";
import { detailSectionRegistry, detailSections } from "@/lib/contributions";
import { RecordSection } from "@/components/record";

/** Renders any detail sections registered by mods for the given entity screen. */
export function ModDetailSections({
  screen,
  id,
  entity,
}: {
  screen: ModDetailScreen;
  id: string;
  entity?: unknown;
}) {
  const all = useSyncExternalStore(
    detailSectionRegistry.subscribe,
    detailSectionRegistry.list,
    detailSectionRegistry.list,
  );
  const matching = detailSections(screen, all);
  if (matching.length === 0) return null;
  return (
    <>
      {matching.map((section) => (
        <RecordSection key={section.id} label={section.label}>
          {section.render({ id, entity })}
        </RecordSection>
      ))}
    </>
  );
}
