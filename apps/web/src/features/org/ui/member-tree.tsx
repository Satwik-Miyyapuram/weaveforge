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

/** The state chip colour for a role: professors red, PhD supervisors green, the rest grey. */
export function roleChipState(role: Role): "problem" | "done" | "idle" {
  if (role === "professor") return "problem";
  if (role === "phd") return "done";
  return "idle";
}

/** The lab's Members card: one row per person, their role as a chip. */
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
  if (ordered.length === 0) return null;
  return (
    <section className="org-members" data-tag-tone="1">
      <h2 className="org-members-title">Members</h2>
      <ul className="org-member-list">
        {ordered.map((m) => {
          const role = typedCore().memberRoleLabel(m, { inLab });
          return (
            <li key={m.id} className="org-member-row">
              <span className="org-member-name">
                {memberLabel(m)}
                {m.id === meId && " (you)"}
              </span>
              {role && <span className="state-chip" data-state={roleChipState(m.role)}>{role}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
