"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

import { ModPageScreen } from "@/components/mod-page-screen";

function ModsPage() {
  return <ModPageScreen id={useSearchParams().get("id")} />;
}

/** A community mod's page: `/mods?id=<mod id>` or `/mods?id=<mod id>:<page>`. */
export default function ModsRoutePage() {
  return (
    <Suspense fallback={null}>
      <ModsPage />
    </Suspense>
  );
}
