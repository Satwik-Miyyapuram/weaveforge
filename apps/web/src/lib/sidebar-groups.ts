/**
 * The sidebar's sections (mock B): the registry's groups, then Inbox, then the
 * pages that running mods added. Who you supervise is your work, so
 * Supervision moves from Inbox to the end of Work.
 */
type Link = { key: string; label: string; path: string; icon?: string };
type Group<T extends Link> = { key: string; label: string; icon: string; items: T[] };

export function sidebarGroups<N extends Link, I extends Link>(
  groups: readonly Group<N>[],
  inbox: readonly I[],
  modPages: readonly { id: string; label: string }[] = [],
): Group<N | I | Link>[] {
  const supervision = inbox.find((link) => link.key === "supervision");
  const hasWork = groups.some((g) => g.key === "work");
  const moved = supervision && hasWork ? supervision : null;
  const out: Group<N | I>[] = groups.map((g) => (moved && g.key === "work" ? { ...g, items: [...g.items, moved] } : g));
  const rest = inbox.filter((link) => link !== moved);
  const withInbox: Group<N | I | Link>[] = rest.length ? [...out, { key: "inbox", label: "Inbox", icon: "sparkle", items: rest }] : out;
  if (modPages.length === 0) return withInbox;
  const mods = modPages.map((p) => ({ key: `mod:${p.id}`, label: p.label, path: `/mods?id=${encodeURIComponent(p.id)}`, icon: "box" }));
  return [...withInbox, { key: "mods", label: "Mods", icon: "box", items: mods }];
}

/** A phone's strips: the same groups with Supervision under Work, but no Inbox or Mods strip. */
export function phoneGroups<N extends Link, I extends Link>(groups: readonly Group<N>[], inbox: readonly I[]): Group<N | I>[] {
  const keys = new Set(groups.map((g) => g.key));
  return sidebarGroups(groups, inbox).filter((g): g is Group<N | I> => keys.has(g.key));
}

/**
 * Every mod page lives at `/mods`, told apart only by `?id=`, so the sidebar
 * matches against the shown page's own path. `id` is a page id, or a mod id
 * (Settings → Mods opens those), which shows that mod's first page.
 */
export function modNavPath(pathname: string, id: string | null, modPages: readonly { id: string }[]): string {
  if (pathname !== "/mods" && pathname !== "/mods/") return pathname;
  const page = modPages.find((p) => p.id === id) ?? modPages.find((p) => id !== null && p.id.startsWith(`${id}:`));
  return page ? `/mods?id=${encodeURIComponent(page.id)}` : pathname;
}
