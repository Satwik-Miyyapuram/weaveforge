"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

import { CombinedViewScreen } from "@/components/combined-view-screen";
import { GENERATED_MODULE_SCREENS } from "@/deployment/generated-screens";
import { useCombinedViews, useModuleRegistry } from "@/lib/hooks/parts";

function ViewPage() {
  const id = useSearchParams().get("id");
  const views = useCombinedViews();
  const { modules } = useModuleRegistry();
  return <CombinedViewScreen view={views.find((v) => v.id === id)} modules={modules} screens={GENERATED_MODULE_SCREENS} />;
}

/** A combined view from Settings → Modules: `/view?id=<view id>`. */
export default function CombinedViewPage() {
  return (
    <Suspense fallback={null}>
      <ViewPage />
    </Suspense>
  );
}
