"use client";

import Link from "next/link";
import { createElement, useEffect, useSyncExternalStore } from "react";

import { EmptyState } from "@/components/empty-state";
import { ScreenHead } from "@/components/screen-head";
import { type ModPageContribution, modPageRegistry } from "@/lib/contributions";
import { appModRuntime } from "@/lib/mods/app-mods";
import { ModMount } from "@/lib/mods/host";
import type { ModStatus } from "@/lib/mods/runtime";
import { shownModPage } from "@/lib/mods/shown-page";

const SETTINGS_MODS = "/settings#settings-mods";

function PageMount({ page }: { page: ModPageContribution }) {
  return createElement(ModMount<void>, { key: page.id, mount: (el: HTMLElement) => page.mount(el), ctx: undefined });
}

/** The mod `id` names (directly or through one of its pages) and the pages to show. */
function resolveModPage(id: string | null, mods: readonly ModStatus[], pages: readonly ModPageContribution[]) {
  const exact = pages.find((p) => p.id === id);
  const modId = exact ? exact.id.slice(0, exact.id.indexOf(":")) : id;
  const mod = mods.find((m) => m.id === modId);
  const own = exact ? [exact] : mod ? pages.filter((p) => p.id.startsWith(`${mod.id}:`)) : [];
  return { mod, own };
}

/**
 * `/mods?id=`: a mod id shows that mod with its page (or links to its pages),
 * a page id (`<mod id>:<page>`) mounts that page.
 */
export function ModPageBody({
  id,
  mods,
  pages,
}: {
  id: string | null;
  mods: readonly ModStatus[];
  pages: readonly ModPageContribution[];
}) {
  const { mod, own } = resolveModPage(id, mods, pages);
  if (!mod) {
    return (
      <EmptyState
        variant="no-results"
        body={id ? `No mod called “${id}” is installed.` : "Pick a mod in Settings → Editor and writing → Mods."}
        action={<Link href={SETTINGS_MODS}>Settings → Editor and writing → Mods</Link>}
      />
    );
  }
  return (
    <div className="mod-page">
      {own.length === 1 && own[0]!.label !== mod.name && <h2 className="mod-page-title">{own[0]!.label}</h2>}
      {mod.errors.length > 0 && (
        <div className="theme-config-errors" role="alert">
          {mod.errors.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
          <p>
            Turn it off or reinstall it in <Link href={SETTINGS_MODS}>Settings → Editor and writing → Mods</Link>.
          </p>
        </div>
      )}
      {own.length === 1 && <PageMount page={own[0]!} />}
      {own.length > 1 && (
        <ul className="mod-page-list">
          {own.map((p) => (
            <li key={p.id}>
              <Link href={`/mods?id=${encodeURIComponent(p.id)}`}>{p.label}</Link>
            </li>
          ))}
        </ul>
      )}
      {own.length === 0 && mod.errors.length === 0 && (
        <EmptyState
          variant="no-results"
          body={mod.state === "off" ? "This mod is off. Turn it on in Settings → Editor and writing → Mods." : "This mod has no page of its own."}
          action={<Link href={SETTINGS_MODS}>Settings → Editor and writing → Mods</Link>}
        />
      )}
    </div>
  );
}

/** The page with the live runtime and page registry. */
export function ModPageScreen({ id }: { id: string | null }) {
  const runtime = appModRuntime();
  const mods = useSyncExternalStore(runtime.subscribe, runtime.list, () => []);
  const pages = useSyncExternalStore(modPageRegistry.subscribe, modPageRegistry.list, () => []);
  const { mod } = resolveModPage(id, mods, pages);
  useEffect(() => {
    shownModPage.set(id);
    return () => shownModPage.set(null);
  }, [id]);
  return (
    <>
      <ScreenHead title={mod?.name ?? "Mods"} eyebrow={mod?.version ? `v${mod.version}` : undefined} />
      <ModPageBody id={id} mods={mods} pages={pages} />
    </>
  );
}
