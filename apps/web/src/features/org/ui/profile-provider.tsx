"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Member, OrgMembershipView } from "@weaveforge/core";
import { useAuth } from "@/features/auth";
import { useStartupOptional } from "@/features/startup";
import { continueStandalone, fetchMemberships, switchOrg as switchActiveOrg } from "../infrastructure/parts";
import { invalidateAllRepoCaches } from "@/lib/cache/parts-1";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import { latestGate } from "@/lib/parts";
import { loadProfileBundle } from "../application/profile-refresh";
import { readyCore } from "@/lib/rust-core";

const EMPTY_PROFILE_STATE = {
  profile: null as Member | null,
  team: [] as Member[],
  labMembers: [] as Member[],
  memberships: [] as OrgMembershipView[],
};

interface ProfileState {
  /** The signed-in user's member record (role + place in the tree). */
  profile: Member | null;
  /** Everyone the user may see: themselves + supervisees (transitively). */
  team: Member[];
  /** Full active-lab roster for the org chart (includes supervisors). */
  labMembers: Member[];
  /** Labs the user belongs to (empty when standalone). */
  memberships: OrgMembershipView[];
  /** Active lab from profiles.active_org_id. */
  activeOrgId: string | null;
  loading: boolean;
  /** Set when the last load failed; the state above is then the previous one. */
  error: string | null;
  refresh: () => Promise<void>;
  switchOrg: (orgId: string) => Promise<void>;
}

const Ctx = createContext<ProfileState | null>(null);

/**
 * Loads the current member profile + visible team once signed in, so the UI can
 * gate account-creation affordances by role and label projects by owner. Access
 * to the org service goes through the container (composition root).
 */
export function ProfileProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const startup = useStartupOptional();
  const [profile, setProfile] = useState<Member | null>(null);
  const [team, setTeam] = useState<Member[]>([]);
  const [labMembers, setLabMembers] = useState<Member[]>([]);
  const [memberships, setMemberships] = useState<OrgMembershipView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Overlapping refreshes (sign-in, switching labs) apply only the latest answer.
  const gate = useRef(latestGate());

  const refresh = useCallback(async () => {
    const isLatest = gate.current();
    const userId = user?.id;
    if (!userId) {
      setProfile(null);
      setTeam([]);
      setLabMembers([]);
      setMemberships([]);
      setError(null);
      return;
    }
    try {
      invalidateAllRepoCaches();
      if (startup?.refreshProfile) {
        await startup.refreshProfile().catch(() => undefined);
      }
      const { ensureContainer } = await import("@/bootstrap");
      const org = (await ensureContainer()).org;
      const next = await loadProfileBundle({
        org,
        fetchMemberships,
        continueStandalone,
        invalidateCaches: invalidateAllRepoCaches,
      });
      if (!isLatest()) return;
      setProfile(next.profile);
      setTeam(next.team);
      setLabMembers(next.labMembers);
      if (next.memberships) setMemberships(next.memberships);
      setError(null);
    } catch (err) {
      // Keep what was shown: a transient failure is not "no profile", which
      // would put an existing lab member on the setup screen.
      const message = formatError(err);
      logToApp({ level: "error", source: "profile", message: "Profile did not load.", detail: message });
      if (isLatest()) setError(message);
    }
  }, [user?.id, startup]);

  const switchOrg = useCallback(
    async (orgId: string) => {
      await switchActiveOrg(orgId);
      await refresh();
    },
    [refresh],
  );

  const startupPresent = startup != null;
  const startupLoading = startup?.loading ?? false;

  useEffect(() => {
    let active = true;
    const snap = startup?.snapshot;
    // StartupProvider owns the initial org load; duplicating it here doubles
    // every profiles/org_memberships round trip on boot.
    if (startupPresent && startupLoading) {
      setLoading(true);
      return () => {
        active = false;
      };
    }
    if (snap && !startupLoading) {
      setProfile(snap.profile);
      setTeam(snap.team);
      setLabMembers(snap.labMembers);
      setMemberships(snap.memberships);
      setLoading(false);
      return () => {
        active = false;
      };
    }

    setLoading(true);
    setProfile(EMPTY_PROFILE_STATE.profile);
    setTeam(EMPTY_PROFILE_STATE.team);
    setLabMembers(EMPTY_PROFILE_STATE.labMembers);
    setMemberships(EMPTY_PROFILE_STATE.memberships);
    void refresh().finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [refresh, startupPresent, startupLoading, startup?.snapshot]);

  const value = useMemo(
    () => ({
      profile,
      team,
      labMembers,
      memberships,
      activeOrgId: profile?.activeOrgId ?? null,
      loading,
      error,
      refresh,
      switchOrg,
    }),
    [profile, team, labMembers, memberships, loading, error, refresh, switchOrg],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
    </Ctx.Provider>
  );
}

export function useProfile(): ProfileState {
  const c = useContext(Ctx);
  if (!c) throw new Error("useProfile must be used within a ProfileProvider.");
  return c;
}

/** The people beneath the signed-in member in the lab tree, at any depth. Whoever has any supervises. */
export function useSupervisees(): Member[] {
  const { profile, team } = useProfile();
  return useMemo(() => readyCore().studentsOf(profile?.id, team), [team, profile]);
}
