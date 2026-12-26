"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { getContainer } from "@/bootstrap";
import { ScreenLoading } from "@/components/screen-loading";
import type {
  LoadSharedWithMeScreenData,
  SharedItemDetail,
} from "@/features/sharing/application/parts";
import { readyCore } from "@/lib/rust-core";
import { SharedItemRenderer } from "@/features/sharing/ui/shared-item-renderer";
import { isShareKey } from "@/features/sharing/infrastructure/relay-share-client";
import { cachedNoteTitle, pruneNoteTitles } from "@/features/sharing/infrastructure/relay-note-title";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { emptyArray, emptyMap } from "@/lib/parts";
import { FormError } from "@/components/form-error";
import { EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { ScreenHead } from "@/components/screen-head";
import { sharedItemTypeLabel } from "@/features/sharing/ui/shared-item-routes";
import { Modal } from "@/components/modal";
import { ShareButton } from "@/features/sharing/ui/share-button";
import { useSupervisees } from "@/features/org/profile";
import type { ShareableType } from "@weaveforge/core";
import { Button } from "@/components/button";
import { RowButton } from "@/components/controls";
import { MoreMenu } from "@/components/header-actions";
import { ViewSwitch } from "@/components/view-switch";
import { CardsViewIcon, ListViewIcon } from "@/components/view-icons";

/** Blanket shares: every item of a type you own, including later ones. */
const SHARE_ALL: { type: ShareableType; title: string; desc: string }[] = [
  { type: "vault_page", title: "All notes", desc: "Every note, now and later." },
  { type: "paper", title: "All papers", desc: "Every paper in your library." },
  { type: "experiment", title: "All experiments", desc: "Every experiment run." },
  { type: "report_section", title: "Whole report", desc: "Every report section." },
  { type: "milestone", title: "Whole plan", desc: "Every milestone." },
  { type: "reading_list", title: "All reading lists", desc: "Every reading list." },
];

// The relay note view opens a Yjs document, and the list never paints one:
// loading it on demand keeps Yjs out of the route's first load.
const RelaySharedNote = dynamic(
  () => import("@/features/sharing/ui/relay-shared-note").then((m) => m.RelaySharedNote),
  { ssr: false },
);

type SharedWithMeView = {
  items: SharedItemDetail[];
  nameOf: Map<string, string>;
  unavailable: ShareableType[];
  relayReached: boolean;
  relayDown: boolean;
};

/** `/shared`: the list, or with `?relay=<key>` one note received over the relay. */
export function SharedWithMeScreen() {
  const relayKey = useSearchParams().get("relay");
  if (relayKey !== null && isShareKey(relayKey)) return <RelaySharedNote shareKey={relayKey} />;
  return <SharedWithMeList />;
}

/**
 * Everything other people have shared with me, as one grid of cards that each name who shared it.
 * Read-only (writes stay owner-only); each item opens a feedback thread so I can
 * comment where the share grants it.
 */
function SharedWithMeList() {
  const router = useRouter();
  const loadScreen = useCallback(async (): Promise<SharedWithMeView> => {
    const data = await getContainer().sharing.loadSharedWithMeScreen();
    return {
      items: data.items,
      nameOf: readyCore().memberNameMap(data.members),
      unavailable: data.unavailable,
      relayReached: data.relayReached,
      relayDown: data.relayDown,
    };
  }, []);

  const { data, loading, error } = useScreenData("shared-with-me", loadScreen);
  const canSupervise = useSupervisees().length > 0;
  const [hubOpen, setHubOpen] = useState(false);
  const [shareType, setShareType] = useState<ShareableType | null>(null);
  const loaded = data?.items ?? emptyArray<LoadSharedWithMeScreenData["items"][number]>();
  // Relay notes and papers are named from the cache; an experiment snapshot carries its own name.
  const relayKeys = useMemo(
    () => loaded.flatMap((it) => (it.relayKey && it.kind !== "experiment" ? [it.relayKey] : [])),
    [loaded],
  );
  // Received notes carry no title on the relay; this browser's cache names them.
  // Titles are forgotten only once the relay has answered with the list: a relay that
  // did not answer says nothing about which notes are still received.
  useEffect(() => {
    if (data?.relayReached) pruneNoteTitles(new Set(relayKeys));
  }, [data, relayKeys]);
  const items = useMemo(
    () =>
      loaded.map((it) =>
        it.relayKey && it.kind !== "experiment"
          ? { ...it, title: cachedNoteTitle(it.relayKey, it.kind === "paper" ? "Shared paper" : undefined) }
          : it,
      ),
    [loaded],
  );
  const nameOf = data?.nameOf ?? emptyMap<string, string>();

  const [kindFilter, setKindFilter] = useState<SharedItemDetail["kind"] | "all">("all");
  const kinds = useMemo(() => [...new Set(items.map((it) => it.kind))], [items]);
  // A filter whose kind is gone would hide every item with no control to reset it.
  const activeKind = kindFilter !== "all" && !kinds.includes(kindFilter) ? "all" : kindFilter;
  const visibleItems = useMemo(
    () => (activeKind === "all" ? items : items.filter((it) => it.kind === activeKind)),
    [items, activeKind],
  );
  const [layout, setLayout] = useState<"cards" | "list">("cards");
  const notice = sharedWithMeNotice(data?.unavailable ?? [], visibleItems.length, data?.relayDown ?? false);

  if (loading) {
    return <ScreenLoading status="Loading shared items…" />;
  }

  return (
    <section className="screen shared-screen">
      <ScreenHead
        title="Shared with you"
        phoneTitle="Shared"
        eyebrow={items.length > 0 ? `${items.length} ${items.length === 1 ? "item" : "items"}` : undefined}
      >
        <Button onClick={() => setHubOpen(true)}>Share my work</Button>
        <MoreMenu
          items={[
            ...(canSupervise ? [{ id: "supervision", label: "Supervision", onSelect: () => router.push("/supervision") }] : []),
          ]}
        />
      </ScreenHead>

      {items.length > 0 && (
        <div className="filter-row" role="group" aria-label="Filter shared items">
          {kinds.length > 1 && (
            <div className="wf-seg" role="group" aria-label="Filter by type">
              {(["all", ...kinds] as const).map((k) => (
                <Button
                  key={k}
                  variant={activeKind === k ? "primary" : "ghost"}
                  size="sm"
                  onClick={() => setKindFilter(k)}
                >
                  {k === "all" ? "All" : pluralLabel(k)}
                </Button>
              ))}
            </div>
          )}
          <ViewSwitch
            label="Shared layout"
            iconOnly
            value={layout}
            onChange={setLayout}
            options={[
              { value: "cards", label: "Cards", icon: <CardsViewIcon /> },
              { value: "list", label: "List", icon: <ListViewIcon /> },
            ]}
          />
        </div>
      )}

      {hubOpen && (
        <Modal title="Share my work" onClose={() => setHubOpen(false)}>
          <div className="org-modal-choices">
            {SHARE_ALL.map((c) => (
              <RowButton
                key={c.type}
                onClick={() => {
                  setHubOpen(false);
                  setShareType(c.type);
                }}
              >
                <span className="org-choice-title">{c.title}</span>
                <p className="org-choice-desc">{c.desc}</p>
              </RowButton>
            ))}
          </div>
        </Modal>
      )}

      {shareType && (
        <ShareButton
          resourceType={shareType}
          resourceId={null}
          title={`Share ${SHARE_ALL.find((c) => c.type === shareType)?.title.toLowerCase() ?? "all"}`}
          hideTrigger
          open
          onOpenChange={(open) => {
            if (!open) setShareType(null);
          }}
        />
      )}
      {error && <FormError>{error}</FormError>}
      {!error && notice.banner && <FormError>{notice.banner}</FormError>}
      {!error && notice.firstRunEmpty && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="book" />}
          title="Nothing shared with you yet"
          body="When someone shares a paper, a note or a reading list with you, it lands here with the name of who sent it. You can comment on what they share; the edits stay theirs."
          action={
            <Button href="/papers">
              Go to your papers
            </Button>
          }
        />
      )}

      {visibleItems.length > 0 && (
        <ul className={`exp-list shared-grid${layout === "list" ? " is-list" : ""}`}>
          {visibleItems.map((it) => (
            <SharedItemRenderer
              key={`${it.kind}:${it.id}`}
              item={it}
              // The directory names my lab; a relay sharer outside it comes with their name.
              ownerName={nameOf.get(it.ownerId) ?? it.ownerName ?? "Member"}
              canComment={it.canComment}
              filesMode={getContainer().workspace.filesMode}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * What to say when some types, or the share server, could not load. The banner
 * promises items below only when some are shown, and the first-run card ("nothing
 * shared yet") shows only when everything answered, since a failed source may hold
 * shared items.
 */
export function sharedWithMeNotice(
  unavailable: ShareableType[],
  shownCount: number,
  relayDown = false,
): { banner: string | null; firstRunEmpty: boolean } {
  const parts: string[] = [];
  if (relayDown) parts.push("Could not reach the share server, so items shared with you from files are not shown.");
  if (unavailable.length > 0) {
    const types = unavailable.map((k) => pluralLabel(k).toLowerCase()).join(", ");
    const rest = shownCount > 0 ? "The rest is below." : "Nothing else could be shown.";
    parts.push(`Could not load shared ${types}. ${rest}`);
  }
  if (parts.length === 0) return { banner: null, firstRunEmpty: shownCount === 0 };
  return { banner: parts.join(" "), firstRunEmpty: false };
}

function pluralLabel(kind: SharedItemDetail["kind"]): string {
  const label = sharedItemTypeLabel(kind);
  return label.charAt(0).toUpperCase() + label.slice(1) + "s";
}
