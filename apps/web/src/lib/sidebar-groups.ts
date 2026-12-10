/**
 * The sidebar's sections (mock B): the registry's groups, then Inbox. Who you
 * supervise is your work, so Supervision moves from Inbox to the end of Work.
 */
type Link = { key: string; label: string; path: string; icon?: string };
type Group<T extends Link> = { key: string; label: string; icon: string; items: T[] };

export function sidebarGroups<N extends Link, I extends Link>(groups: readonly Group<N>[], inbox: readonly I[]): Group<N | I>[] {
  const supervision = inbox.find((link) => link.key === "supervision");
  const hasWork = groups.some((g) => g.key === "work");
  const moved = supervision && hasWork ? supervision : null;
  const out: Group<N | I>[] = groups.map((g) => (moved && g.key === "work" ? { ...g, items: [...g.items, moved] } : g));
  const rest = inbox.filter((link) => link !== moved);
  return rest.length ? [...out, { key: "inbox", label: "Inbox", icon: "sparkle", items: rest }] : out;
}
