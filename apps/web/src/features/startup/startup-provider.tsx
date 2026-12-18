"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Member, OrgMembershipView, UserSettings } from "@weaveforge/core";
import type { AppContainer } from "@/bootstrap";
import { continueStandalone, fetchMemberships } from "@/features/org/infrastructure/parts";
import { folderRestored } from "@/features/workspace/application/workspace-folder";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { readyCore, typedCore } from "@/lib/rust-core";
import { readStoredJson, writeStoredJson } from "@/lib/safe-storage";
import { logToApp } from "@/lib/error-report/app-log";
import { singleFlight } from "@/lib/cache/parts";
import { formatError } from "@/lib/format-error";
import { loggedFallback } from "./logged-fallback";

export interface StartupSnapshot {
  settings: UserSettings | null;
  profile: Member | null;
  team: Member[];
  labMembers: Member[];
  memberships: OrgMembershipView[];
  needsPrivacyAccept: boolean;
  /**
   * Why the settings read failed, when it did.
   *
   * A failed read is not the same fact as "no disclaimer row yet", and
   * collapsing the two put a user whose data API was unreachable in front of
   * the disclaimer modal — whose accept button then wrote through that same
   * unreachable API and reported the raw fetch failure, with no way forward.
   */
  settingsError: string | null;
}

interface StartupState {
  /** True until the full org/profile bundle resolves. Drives ProfileProvider. */
  loading: boolean;
  /**
   * True once the disclaimer decision is known (from cache, or after the
   * settings read). The shell drops its full-screen loader on this — it does
   * not wait for `loading`, because screens do not need org/profile data to
   * render. Fail-closed: false until a concrete decision exists.
   */
  gateReady: boolean;
  /** The current disclaimer verdict; only meaningful once `gateReady`. */
  needsPrivacyAccept: boolean;
  /**
   * Set when the settings read failed, so the disclaimer state is unknown.
   * The shell shows this instead of a modal whose accept would fail the same
   * way.
   */
  settingsError: string | null;
  snapshot: StartupSnapshot | null;
  refreshProfile: () => Promise<void>;
}

const StartupContext = createContext<StartupState | null>(null);

interface OrgBatch {
  profile: Member | null;
  team: Member[];
  labMembers: Member[];
  memberships: OrgMembershipView[];
}

const startupWarn = (message: string) => (err: unknown) =>
  logToApp({ level: "warn", source: "startup", message, detail: formatError(err) });

/**
 * The four org reads plus the project-list warm — one parallel round trip.
 * Each read keeps its fallback, and a fallback used is logged.
 * @internal `memberships` and `standalone` are parameters for tests.
 */
export async function loadOrgBatch(
  c: AppContainer,
  memberships = fetchMemberships,
  standalone = continueStandalone,
): Promise<OrgBatch> {
  const [mine, members, lab, labs] = await Promise.all([
    c.org.loadProfile().catch(loggedFallback("Profile", null)),
    c.org.loadTeam().catch(loggedFallback("Team", [] as Member[])),
    c.org.loadLab().catch(loggedFallback("Lab members", [] as Member[])),
    // null, not []: a failed read is not "no labs" (see shouldSyncStandalone).
    memberships().catch(loggedFallback("Memberships", null)),
    // Warm the project list in the same batch. ProjectProvider mounts below
    // every gate in the shell, so its own listProjects() would otherwise be a
    // further serial round trip after all of these — and nothing renders until
    // it resolves. The repository is cache-wrapped, so the provider's own call
    // hits a settled entry.
    c.projects.listProjects().catch((err: unknown) => (startupWarn("Project list did not load.")(err), [])),
  ]);

  let profile = mine;
  let team = members;
  let labMembers = lab;
  if (readyCore().shouldSyncStandalone(profile, labs)) {
    try {
      await standalone();
      // Independent reads: one round trip, not three.
      [profile, team, labMembers] = await Promise.all([c.org.loadProfile(), c.org.loadTeam(), c.org.loadLab()]);
    } catch (err) {
      // The display layer still resolves the standalone role.
      startupWarn("Standalone profile sync failed.")(err);
    }
  }
  return { profile, team, labMembers, memberships: labs ?? [] };
}

async function loadStartupBundleUncached(
  userId: string,
  opts?: {
    assumeAccepted?: boolean;
    /**
     * Fires the moment the disclaimer decision is known — before the org batch
     * resolves. Lets the shell drop its full-screen loader and mount the
     * screens (which have their own caches and loaders) while profile and org
     * data stream in behind them, instead of holding everything for the whole
     * bundle.
     */
    onDecision?: (
      needsPrivacyAccept: boolean,
      settings: UserSettings | null,
      settingsError: string | null,
    ) => void;
  },
): Promise<StartupSnapshot> {
  void userId;
  const { getLightContainer } = await import("@/light-bootstrap");
  const light = getLightContainer();

  // Container graph (~17 JS chunks) depends on nothing here; load it now rather
  // than after the settings round trip so the browser is not idle through it.
  const containerPromise = import("@/bootstrap").then(({ ensureContainer }) => ensureContainer());

  // Sign-in and storage are two databases here: Supabase Auth issues the token,
  // the self-hosted Postgres holds every row that references the user. A new
  // account exists only in the first until something bridges them, and the very
  // first write — accepting the privacy disclaimer — then dies on a foreign key.
  // So bridge it before anything writes, and pay nothing for it: this rides
  // alongside the settings read rather than in front of it, and after the first
  // success the adapter answers from memory.
  // The handler is attached here, not at the await below: the rejection lands
  // long after this tick, and a promise with no handler at that moment is an
  // unhandled rejection — which in dev raises the Next error overlay over the
  // whole app for a failure that is deliberately not fatal.
  const provisionedPromise = light.selfProvisioner.ensureProvisioned().catch(() => undefined);

  // Files mode keeps the settings and the project list in the workspace folder,
  // so take up the remembered one first, then read its settings file. At once in
  // a browser; capped on desktop.
  await folderRestored();
  // A folder that cannot be read leaves the defaults; the read below reports it.
  await workspaceSettings.load().catch(() => undefined);

  let settingsError: string | null = null;
  const settingsPromise = light.settings.getMetadata().catch((err: unknown) => {
    settingsError = formatError(err);
    return null;
  });

  // Only three things were ever serial on the critical path: auth, then
  // settings, then the org batch — settings gating the batch by the
  // fail-closed rule (no org probes until the disclaimer is accepted).
  //
  // When a cached snapshot already proves the disclaimer accepted *under the
  // current version* (`assumeAccepted`), that gate does not apply: acceptance
  // cannot silently reverse, and RLS scopes every org read to the signed-in
  // user regardless. So fire the batch in parallel with the settings recheck
  // and collapse the last serial hop. First-time users, and anyone whose cache
  // predates a disclaimer-version bump, have no proof and still wait.
  const speculativeBatch = opts?.assumeAccepted
    ? containerPromise.then(loadOrgBatch)
    : null;

  const settings = await settingsPromise;
  // Awaited after the settings read it ran beside, so it adds no latency of its
  // own. Not fatal: a deployment where Auth and the data live in one database
  // needs no bridging, and one where the RPC is missing should still reach the
  // disclaimer rather than a blank screen — the accept below reports the real
  // failure if there is one.
  await provisionedPromise;
  // A read that failed proves nothing, so it must not answer this question:
  // only a read that came back empty means "never accepted". The caller
  // renders the failure instead of a modal it cannot get past.
  const needsPrivacyAccept =
    settingsError !== null ? false : settings ? typedCore().needsDisclaimerAcceptance(settings) : true;
  // The gate can decide now; the org batch below no longer blocks the shell.
  opts?.onDecision?.(needsPrivacyAccept, settings, settingsError);

  if (needsPrivacyAccept) {
    void containerPromise.catch(() => undefined);
    // Discard any speculative batch — the fresh settings say re-accept first.
    void speculativeBatch?.catch(() => undefined);
    return {
      settings,
      profile: null,
      team: [],
      labMembers: [],
      memberships: [],
      needsPrivacyAccept: true,
      settingsError,
    };
  }

  let profile: Member | null = null;
  let team: Member[] = [];
  let labMembers: Member[] = [];
  let memberships: OrgMembershipView[] = [];
  try {
    const batch = speculativeBatch ?? containerPromise.then(loadOrgBatch);
    const orgData = await batch;
    profile = orgData.profile;
    team = orgData.team;
    labMembers = orgData.labMembers;
    memberships = orgData.memberships;
  } catch (err) {
    /* Org batch failure must not crash startup or keep the user stuck at the privacy gate.
       Downstream ProfileProvider handles retrying and profile loading independently. */
    startupWarn("Org data did not load.")(err);
  }

  return {
    settings,
    profile,
    team,
    labMembers,
    memberships,
    needsPrivacyAccept: false,
    settingsError,
  };
}

/** The uncached loader, as a type a test can substitute. */
export type StartupBundleLoader = typeof loadStartupBundleUncached;

function loadStartupBundle(
  userId: string,
  opts?: Parameters<typeof loadStartupBundleUncached>[1],
  load: StartupBundleLoader = loadStartupBundleUncached,
): Promise<StartupSnapshot> {
  // Single-flighted around the *injected* loader rather than inside it, so a
  // test that substitutes the loader still goes through the same sharing —
  // which is where the first-login hang lived.
  return singleFlight(`startup:${userId}`, () => load(userId, opts));
}

/**
 * Whether a cached snapshot proves the disclaimer accepted under the *current*
 * version. Re-evaluated against the running code, so a version bump in a new
 * deploy correctly withdraws the proof and makes the next boot gate again.
 */
function cacheProvesAccepted(cached: StartupSnapshot | null): boolean {
  return Boolean(cached && cached.settings && !typedCore().needsDisclaimerAcceptance(cached.settings));
}

/**
 * The settings error to report. A failed read (offline, the API down) is no
 * error when the cache already proves the disclaimer accepted: the folder holds
 * everything the screens need, so the app starts on the cache.
 */
function offlineVerdict(userId: string, error: string | null): string | null {
  return error && cacheProvesAccepted(readCachedSnapshot(userId)) ? null : error;
}

/** localStorage-backed snapshot cache so cold reopens paint without a loader. */
const STARTUP_CACHE_PREFIX = "thesis.startup.";

function readCachedSnapshot(userId: string): StartupSnapshot | null {
  return readStoredJson<StartupSnapshot | null>(STARTUP_CACHE_PREFIX + userId, null);
}

function writeCachedSnapshot(userId: string, snapshot: StartupSnapshot): void {
  writeStoredJson(STARTUP_CACHE_PREFIX + userId, snapshot);
}

/** Parallel startup after auth; profile/org load waits until privacy disclaimer accepted. */
export function StartupProvider({
  userId,
  children,
  loadBundle,
}: {
  userId: string;
  children: ReactNode;
  /**
   * Substitutes the network half of startup. Only tests pass it; the default is
   * the real loader. Injected rather than module-mocked because the loader
   * pulls in the whole container graph, and a test of *this* component's gate
   * logic has no business constructing one.
   */
  loadBundle?: StartupBundleLoader;
}) {
  const [snapshot, setSnapshot] = useState<StartupSnapshot | null>(() => readCachedSnapshot(userId));
  // Instant paint is only safe for the disclaimer modal (light container). A
  // cached "already accepted" snapshot must not clear loading — shell children
  // call getContainer() sync, and ensureContainer runs inside loadStartupBundle.
  const [loading, setLoading] = useState(() => {
    const cached = readCachedSnapshot(userId);
    if (!cached) return true;
    return !cached.needsPrivacyAccept;
  });

  // The disclaimer decision, known independently of the org/profile tail. A
  // cached snapshot proves it synchronously; otherwise it lands after the
  // settings read. Fail-closed: unknown reads as "needs accept".
  const [gateReady, setGateReady] = useState(() => readCachedSnapshot(userId) != null);
  const [needsPrivacyAccept, setNeedsPrivacyAccept] = useState(() => {
    const cached = readCachedSnapshot(userId);
    // Re-evaluate against the running code, so a disclaimer-version bump in a
    // new deploy withdraws a stale "accepted" and re-gates.
    return cached?.settings ? typedCore().needsDisclaimerAcceptance(cached.settings) : true;
  });

  const [settingsError, setSettingsError] = useState<string | null>(null);

  const applyDecision = useCallback((needs: boolean, error: string | null = null) => {
    setNeedsPrivacyAccept(needs);
    setSettingsError(error);
    setGateReady(true);
  }, []);

  const refreshProfile = useCallback(async () => {
    // Called after an explicit accept, and by ProfileProvider after a lab
    // change. The second caller is why acceptance is never assumed here: it is
    // read back, so a refresh can never wave someone past the disclaimer.
    const next = await loadStartupBundle(
      userId,
      {
        assumeAccepted: cacheProvesAccepted(readCachedSnapshot(userId)),
        onDecision: (needs, _settings, error) => applyDecision(needs, offlineVerdict(userId, error)),
      },
      loadBundle,
    );
    if (next.settingsError && !offlineVerdict(userId, next.settingsError)) return;
    setSnapshot(next);
    if (!next.settingsError) writeCachedSnapshot(userId, next);
  }, [userId, applyDecision, loadBundle]);

  useEffect(() => {
    let active = true;
    const cached = readCachedSnapshot(userId);
    if (cached) {
      setSnapshot(cached);
      setLoading(!cached.needsPrivacyAccept);
    } else {
      setLoading(true);
    }
    void loadStartupBundle(
      userId,
      {
        assumeAccepted: cacheProvesAccepted(cached),
        onDecision: (needs, _settings, error) => {
          if (active) applyDecision(needs, offlineVerdict(userId, error));
        },
      },
      loadBundle,
    )
      .then((data) => {
        if (!active) return;
        // Backstop for `onDecision`. The bundle is single-flighted, so a second
        // caller (StrictMode's remount, or two providers for the same user)
        // joins the in-flight promise and its `onDecision` is never invoked —
        // only the first caller's is, and that one is already inactive. Without
        // this the gate never becomes ready and the shell sits on its loader
        // forever. Resolving the decision from the settled bundle costs the
        // second caller only the early-decision head start.
        const error = offlineVerdict(userId, data.settingsError);
        applyDecision(data.needsPrivacyAccept, error);
        // Offline on a cache that proves acceptance: the cached snapshot stays, not one built on a failed read.
        if (data.settingsError && !error) return;
        setSnapshot(data);
        // A snapshot built on a failed read is not an answer worth remembering.
        if (!data.settingsError) writeCachedSnapshot(userId, data);
      })
      .catch((err: unknown) => {
        // Same answer as a failed settings read: the gate opens on the error,
        // which the shell renders, instead of a loader that never ends (P2-255).
        const message = formatError(err);
        logToApp({ level: "error", source: "startup", message: "Could not load the startup bundle", detail: message });
        if (active) applyDecision(false, message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [userId, applyDecision, loadBundle]);

  const value = useMemo(
    () => ({ loading, gateReady, needsPrivacyAccept, settingsError, snapshot, refreshProfile }),
    [loading, gateReady, needsPrivacyAccept, settingsError, snapshot, refreshProfile],
  );

  return <StartupContext.Provider value={value}>{children}</StartupContext.Provider>;
}

export function useStartup(): StartupState {
  const ctx = useContext(StartupContext);
  if (!ctx) throw new Error("useStartup must be used within StartupProvider");
  return ctx;
}

/** Optional hook for gates that mount before StartupProvider. */
export function useStartupOptional(): StartupState | null {
  return useContext(StartupContext);
}
