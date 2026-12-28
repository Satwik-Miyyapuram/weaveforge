"use client";

import { useMemo } from "react";
import { ROLE_RANK, type Member, type Role } from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";

/** Display name for a member, with sensible fallbacks. */
function memberLabel(m: Member): string {
  return m.fullName || m.email || m.id;
}

/**
 * Members in reporting order: each person, then the people they supervise,
 * senior first and then by name at every level. Anyone whose supervisor isn't
 * in the list starts a group of their own.
 */
function membersInTreeOrder(members: Member[]): Member[] {
  const ids = new Set(members.map((m) => m.id));
  const bySupervisor = new Map<string, Member[]>();
  const roots: Member[] = [];
  for (const m of members) {
    const sup = m.supervisorId;
    if (sup && sup !== m.id && ids.has(sup)) bySupervisor.set(sup, [...(bySupervisor.get(sup) ?? []), m]);
    else roots.push(m);
  }
  const byRank = (a: Member, b: Member) =>
    ROLE_RANK[b.role] - ROLE_RANK[a.role] || memberLabel(a).localeCompare(memberLabel(b));
  const out: Member[] = [];
  const seen = new Set<string>();
  const walk = (nodes: Member[]) => {
    for (const m of [...nodes].sort(byRank)) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
      walk(bySupervisor.get(m.id) ?? []);
    }
  };
  walk(roots);
  return out;
}

/** How far below the nearest root supervisor a member sits (0 for roots). */
function depthOf(member: Member, byId: ReadonlyMap<string, Member>): number {
  let depth = 0;
  let cur = member;
  while (cur.supervisorId && cur.supervisorId !== cur.id && byId.has(cur.supervisorId) && depth < 8) {
    cur = byId.get(cur.supervisorId)!;
    depth++;
  }
  return depth;
}

/** The state chip colour for a role: professors info/progress (not danger-red), PhDs green, the rest grey. */
export function roleChipState(role: Role): "progress" | "done" | "idle" {
  if (role === "professor") return "progress";
  if (role === "phd") return "done";
  return "idle";
}

/** The lab's Members card: indented supervisor tree, one row per person with their role chip. */
export function MemberList({
  members,
  meId,
  inLab = true,
}: {
  members: Member[];
  meId?: string;
  inLab?: boolean;
}) {
  const ordered = useMemo(() => membersInTreeOrder(members), [members]);
  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  if (ordered.length === 0) return null;
  return (
    <section className="org-members">
      <h2 className="org-members-title">Members</h2>
      <ul className="org-member-list">
        {ordered.map((m) => {
          const role = typedCore().memberRoleLabel(m, { inLab });
          const depth = depthOf(m, byId);
          const supervisor = m.supervisorId ? byId.get(m.supervisorId) : undefined;
          return (
            <li
              key={m.id}
              className="org-member-row"
              style={depth > 0 ? { paddingLeft: depth * 18 } : undefined}
            >
              <span className="org-member-name">
                {memberLabel(m)}
                {m.id === meId && " (you)"}
                {supervisor && (
                  <span className="muted" style={{ display: "block", fontSize: "var(--fs-xs)", fontWeight: 400 }}>
                    Supervised by {memberLabel(supervisor)}
                  </span>
                )}
              </span>
              {role && <span className="state-chip" data-state={roleChipState(m.role)}>{role}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
