"use client";

import { useContributedShortcuts } from "@/components/contributed-ui";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import dynamic from "next/dynamic";

import { useAuth } from "@/features/auth/ui/auth-provider";
import { LoginScreen } from "@/features/auth/ui/login-screen";
import { takeSignInReturn } from "@/features/auth/ui/sign-in-return";
import { ThesisLoaderScreen } from "@/components/weaveforge-loader";
import { ProjectProvider, ProjectSwitcher, ProjectsScreen, useProject } from "@/features/projects";
import { ProfileProvider } from "@/features/org/ui/profile-provider";
import { PrivacyDisclaimerGate } from "@/features/auth/ui/privacy-disclaimer-gate";
import { ThemeSyncProvider } from "@/features/settings/ui/theme-sync-provider";
import { OrgSetupGate } from "@/features/org/ui/org-setup-gate";
import { useLayoutBreakpoint } from "@/lib/hooks/use-layout-breakpoint";
import { useIsDetailView, useModuleRegistry, useWorkspaceRoute } from "@/lib/hooks/parts";
import { WorkspaceHost } from "@/features/editor-workspace/ui/workspace-host";
import { useNavFolded } from "@/lib/hooks/use-nav-fold";
import { AfterIdle } from "@/lib/hooks/after-idle";
import { commandForChord, isTypingTarget } from "@/features/editor-workspace/application/workspace-chords";
import { HeaderActions } from "./header-actions";
import { TabBar } from "./tabbar";
import { SubNav } from "./sub-nav";
import { PageTransition } from "./page-transition";
import { ShortcutsHost } from "@/components/shortcuts-host";
import { NavPendingProvider } from "@/lib/nav-pending";
import { ShareDialogHost } from "@/features/sharing/ui/share-dialog-host";
import { PageHeaderAccount } from "@/components/screen-head";
import { RoutePending } from "./route-pending";
import { SwipeViews } from "./swipe-views";
import { startCitationAlerts } from "./start-citation-alerts";
import { StartupProvider } from "@/features/startup";
import { EmailRecoveryScreen } from "@/components/email-recovery-screen";
import { PasswordResetScreen } from "@/components/password-reset-screen";
import { ToastHost } from "@/components/toast-host";
import { ReleaseNoticeBanner } from "@/features/release-notices/ui/release-notice-banner";
import { AppUpdateNotice } from "@/features/app-update/ui/app-update-notice";
import { ContextMenuHost } from "@/components/context-menu";
import { Button, CloseButton } from "@/components/button";
import { loadCore, readyCore } from "@/lib/rust-core";
import { CoreGate } from "./core-gate";
import { KeepAliveProvider } from "./keep-alive";
import { DetailHeaderExtrasContext } from "@/components/detail-header-extras";

/* The folder code is loaded after the page rather than with every one. Not
   `dynamic()`: a lazy component's effect waits for React's Suspense reveal
   (about 300 ms), and every startup read waits for the folder. */
function WorkspaceFolderRestore() {
  useEffect(() => {
    void import("@/features/workspace/ui/workspace-folder-restore").then((m) => m.restoreRememberedFolder());
  }, []);
  return null;
}
/* Paints nothing and only matters once a folder is connected. */
const FolderChangeNote = dynamic(
  () => import("@/features/workspace/ui/folder-change-note").then((m) => m.FolderChangeNote),
  { ssr: false },
);
const WorkspaceSetupDialog = dynamic(
  () => import("@/features/workspace/ui/workspace-setup-dialog").then((m) => m.WorkspaceSetupDialog),
  { ssr: false },
);
const GitAutoSync = dynamic(
  () => import("@/features/workspace/ui/git-auto-sync").then((m) => m.GitAutoSync),
  { ssr: false },
);
// Its dot: here for the phone's top bar, a phone's detail headers and the projects screen; the sidebar mounts its own.
const GitSyncDot = dynamic(
  () => import("@/features/workspace/ui/git-sync-dot").then((m) => m.GitSyncDot),
  { ssr: false },
);
/* Desktop: a card until answered once (not on an older shell). Browser: a gate until GitHub is connected. */
const GithubOnboarding = dynamic(
  () => import("@/features/settings/ui/github-onboarding").then((m) => m.GithubOnboarding),
  { ssr: false },
);
const PdfTextFolderSync = dynamic(
  () => import("@/features/workspace/ui/pdf-text-folder-sync").then((m) => m.PdfTextFolderSync),
  { ssr: false },
);
const WorkspaceSettingsSync = dynamic(
  () => import("@/features/workspace/ui/workspace-settings-sync").then((m) => m.WorkspaceSettingsSync),
  { ssr: false },
);
const ModsRuntime = dynamic(() => import("@/lib/mods/mods-runtime").then((m) => m.ModsRuntime), { ssr: false });
const FolderDraftInbox = dynamic(
  () => import("@/features/ai-assistant/ui/folder-draft-inbox").then((m) => m.FolderDraftInbox),
  { ssr: false },
);
const MattermostSignedOutHost = dynamic(
  () => import("@/features/sync/ui/mattermost-signed-out-host").then((m) => m.MattermostSignedOutHost),
  { ssr: false },
);
// Ctrl/Cmd+K palette: mounted after idle (AfterIdle), so its code is off the boot path.
const JumpToPalette = dynamic(() => import("@/components/jump-to-palette").then((m) => m.JumpToPalette), {
  ssr: false,
});

// Start fetching the Rust core as soon as this module runs, before React's first
// paint; auth and CoreGate both await it. A failed load is retried by the next caller.
if (typeof window !== "undefined") loadCore().catch(() => {});
// Opened straight onto the workspace, its code loads while the core does, not after it.
if (typeof window !== "undefined" && window.location.pathname.startsWith("/workspace")) {
  import("@/features/editor-workspace/ui/workspace-screen").catch(() => {});
}
// The folder restore's code too: its effect then finds it loaded, and every startup read waits for the folder.
if (typeof window !== "undefined") import("@/features/workspace/ui/workspace-folder-restore").catch(() => {});

/**
 * Top-level shell: gates on auth, then on a selected project. Brand header
 * carries the project switcher + account actions. Screen content is keyed by
 * the current project id so switching projects remounts (and reloads) screens.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, loading, expired, sessionEpoch } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  // Google and the emailed link land on home: go back to the page sign-in started on.
  useEffect(() => {
    if (!user) return;
    let back: string | null = null;
    try {
      back = takeSignInReturn(window.localStorage);
    } catch {
      return;
    }
    if (back && window.location.pathname === "/") router.replace(back);
  }, [user, router]);
  if (pathname === "/recover") return <CoreGate><EmailRecoveryScreen /></CoreGate>;
  if (pathname === "/reset-password") return <CoreGate><PasswordResetScreen /></CoreGate>;
  // The product pitch is public and renders its own chrome: no auth gate, no
  // project gate, no nav. It sits inside the app rather than beside it so the
  // cards it shows are the app's real components, not a copy that drifts.
  if (pathname === "/pitch") return <>{children}</>;
  if (loading) return <ThesisLoaderScreen />;
  if (!user) return <CoreGate><main className="app-shell"><LoginScreen /></main></CoreGate>;
  return (
    <CoreGate>
    {/* Registers the settings-file reader before the folder connects: the
        privacy accept below is read from that file. */}
    <WorkspaceSettingsSync />
    {/* Before the startup reads: in files mode the privacy accept and the
        project list live in the workspace folder, so it must be connected
        first. Once per session, above the project-scoped shell. See the
        component for why this is not in the Settings panel. */}
    <WorkspaceFolderRestore />
    <StartupProvider userId={user.id}>
        <PrivacyDisclaimerGate>
          <ProfileProvider key={user.id}>
            {/* E2EE unlock gate removed: data is stored plaintext, so the shell
                renders straight through after auth. */}
            <ThemeSyncProvider>
              <OrgSetupGate>
                <WorkspaceSetupDialog />
                <GitAutoSync />
                <FolderChangeNote />
                <GithubOnboarding />
                <ToastHost />
                <ContextMenuHost />
                {expired && <SessionExpiredPrompt />}
                <ReleaseNoticeBanner />
                <AppUpdateNotice />
                {/* Keyed on the session epoch: after signing back in, every
                    screen that loaded while signed out loads again. */}
                <ProjectProvider key={sessionEpoch}>
                  <PdfTextFolderSync />
                  <FolderDraftInbox />
                  <ModsRuntime />
                  <MattermostSignedOutHost />
                  <ProjectScopedShell>{children}</ProjectScopedShell>
                </ProjectProvider>
              </OrgSetupGate>
            </ThemeSyncProvider>
          </ProfileProvider>
        </PrivacyDisclaimerGate>
    </StartupProvider>
    </CoreGate>
  );
}

/**
 * Routes that belong to the account, not to a project. Without this the shell
 * falls back to the project picker for every route when nothing is selected, so
 * Settings / Supervise / Shared are reachable only after picking a project —
 * even though the links point straight at them and the URL updates correctly.
 */
const ACCOUNT_ROUTES = ["/settings", "/supervision", "/shared"];

function isAccountRoute(pathname: string): boolean {
  return ACCOUNT_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

function ProjectScopedShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const linkRedeem = pathname === "/link" || pathname.startsWith("/link/");
  const { current } = useProject();
  const accountRoute = isAccountRoute(pathname);
  const registry = useModuleRegistry();
  useContributedShortcuts();
  // The window title names the screen, so the taskbar, history and a screen
  // reader's page announcement say where you are rather than "WeaveForge".
  useEffect(() => {
    const items = [registry.homeNavItem, ...registry.allModules.flatMap((m) => m.navItems)];
    document.title = readyCore().titleForPath(pathname, items);
  }, [pathname, registry]);
  const { breakpoint, navEnter, railByDefault } = useLayoutBreakpoint();
  const detailView = useIsDetailView();
  // On `/workspace` the shell changes shape: the primary nav is always the icon
  // rail, the content is full-bleed and the sub-nav strip is gone (document
  // tabs supersede it). It is the one screen that is a workspace rather than a
  // page, and the only one that must reach the window's bottom edge.
  const editorRoute = useWorkspaceRoute();
  // A screen without its own route, like the live Overleaf editor, can ask for
  // the rail too (use-nav-fold.ts).
  const navFolded = useNavFolded();
  // The route picks the default and the hamburger overrides it: the rail on
  // `/workspace`, the wide sidebar elsewhere, either way until the person
  // toggles. `null` is "no override", and a route change clears it, so the
  // workspace collapses again on the way back in. It used to be
  // `editorRoute || manual`, which made the hamburger a dead button on the
  // one screen where the sidebar is narrowest.
  //
  // `railByDefault` joins the default for the same reason `/workspace` is in it:
  // between the 900px layout breakpoint and 1100px a 224px sidebar is a quarter
  // of the window, and both those widths are real tablets in landscape. It is a
  // *default*, not a rule — the toggle above still wins, and widening the window
  // past the threshold puts the sidebar back on its own.
  const [override, setOverride] = useState<boolean | null>(null);
  const collapsed = override ?? (editorRoute || navFolded || railByDefault);
  useEffect(() => setOverride(null), [editorRoute, navFolded]);
  // `⌘⇧B` folds the app sidebar from any screen, the hamburger's keyboard twin.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target as HTMLElement | null)) return;
      if (commandForChord(e) !== "toggle-sidebar") return;
      e.preventDefault();
      setOverride((current) => !(current ?? (editorRoute || navFolded || railByDefault)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editorRoute, navFolded, railByDefault]);
  // Enable sidebar transitions only AFTER the layout has settled into place, so
  // the nav appearing on load (padding-left 0→232) doesn't slide the content
  // around. Collapse-toggle animations still play once this is on.
  const [anim, setAnim] = useState(false);

  // Deliberately does NOT warm every list for the project.
  //
  // It used to: ten tables — papers, notes, pins, logs, sections, lists, the
  // relation graph, experiments, milestones, tags — on every page load, whatever
  // screen the user was on. That is what made a single screen cost ~30 requests.
  // Screens load their own data, `prefetchScreenForPath` warms the next one on
  // tab hover, and the screen cache (memory + IndexedDB) keeps a revisit free,
  // so the blanket read bought a first-visit head start the other three
  // mechanisms already cover.
  useEffect(() => {
    if (!current) return;
    const projectId = current.id;
    let cancelled = false;
    // Browser-triggered citation alerts; every failure is logged (F97-P2-22).
    void startCitationAlerts(projectId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [current]);

  useEffect(() => {
    if (!current || anim) return;
    const id = requestAnimationFrame(() => setAnim(true));
    return () => cancelAnimationFrame(id);
  }, [current, anim]);

  if (linkRedeem) {
    return <>{children}</>;
  }

  const shell = (
    <div
      className={`layout layout--${breakpoint} ${current ? "has-nav" : ""} ${anim ? "anim" : ""} ${
        collapsed ? "nav-collapsed" : ""
      } ${editorRoute ? "editor-route" : ""}`.replace(/\s+/g, " ").trim()}
    >
      {current && (
        <TabBar
          collapsed={collapsed}
          navEnter={navEnter}
          breakpoint={breakpoint}
          onToggle={() => setOverride(!collapsed)}
        />
      )}
      <main id="main" className="app-shell">
        <AfterIdle wakeOnSearch>
          <JumpToPalette />
        </AfterIdle>
        <ShortcutsHost />
        {/* Mobile's home for the account controls; on desktop they live in the
            nav. Rendered for one breakpoint only — mounting both and hiding one
            with CSS gave every switcher a second copy holding its own state.
            No lab chip: beside the project name it left neither room, and the
            account menu switches labs. */}
        {breakpoint === "mobile" && !detailView && (
          <div className="brand mobile-only">
            <ProjectSwitcher />
            <div className="brand-right">
              <GitSyncDot />
              <HeaderActions />
            </div>
          </div>
        )}
        {current ? (
          <div className="view-scope">
            {/* Detail views (a single paper/note/experiment) carry their own
                header and Back control, so the sub-tab strip and the
                swipe-between-tabs gesture are hidden and disabled there. */}
            {/* The workspace hides it too — document tabs supersede the
                Library strip there, and the rail keeps the rest one click
                away. */}
            {/* Mobile only. On a desktop the sidebar lists every destination
                itself, so a second row of the same links across the top of the
                content is chrome that says nothing new — and it was the row
                that made the Library look like six tabs rather than one section
                of a sidebar. */}
            {!detailView && !editorRoute && breakpoint === "mobile" && <SubNav />}
            {/* Papers is kept mounted beside the routes too (keep-alive.tsx),
                so leaving it and coming back does not rebuild its grid. Inside
                the swipe area, so a kept screen swipes and lays out like a route. */}
            {/* A phone's detail view hides the top bar above, so its own header shows the dot. */}
            <DetailHeaderExtrasContext value={breakpoint === "mobile" ? <GitSyncDot /> : null}>
              <SwipeViews disabled={detailView || editorRoute}>
                <KeepAliveProvider pathname={pathname} projectId={current.id}>
                  <RoutePending>
                    <PageTransition>{children}</PageTransition>
                  </RoutePending>
                </KeepAliveProvider>
              </SwipeViews>
            </DetailHeaderExtrasContext>
            {/* Beside the routes, not in `/workspace`'s page: it stays mounted
                once opened, so coming back to it is instant. Keyed on the
                project, so a switch drops the last project's tabs. */}
            <WorkspaceHost key={current.id} shown={editorRoute} />
          </div>
        ) : accountRoute ? (
          // No project, but this route does not need one. Rendered bare: SubNav,
          // SwipeViews and RoutePending are all project-view chrome, and
          // RoutePending drives nav-pending state that only makes sense there.
          // The account button goes in the screen's header row (ScreenHead).
          <PageHeaderAccount.Provider value={<HeaderActions />}>{children}</PageHeaderAccount.Provider>
        ) : (
          <PageHeaderAccount.Provider value={<><GitSyncDot /><HeaderActions /></>}>
            <ProjectsScreen />
          </PageHeaderAccount.Provider>
        )}
      </main>
    </div>
  );

  if (current) {
    return (
      <NavPendingProvider>
        <ShareDialogHost>{shell}</ShareDialogHost>
      </NavPendingProvider>
    );
  }
  return <ShareDialogHost>{shell}</ShareDialogHost>;
}

/**
 * The session lapsed while the app was open. The workspace and its folder stay
 * where they are; a bar at the bottom asks for a fresh sign-in, and signing in
 * as the same person picks up exactly where they were.
 *
 * It can be closed: the person may be in the middle of something and choose to
 * sign in later. Closing hides it for this window; it returns on the next launch.
 */
function SessionExpiredPrompt() {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    if (open) dialogRef.current?.querySelector<HTMLElement>("button, a, input")?.focus();
  }, [open]);
  if (open) {
    return (
      <div ref={dialogRef} className="session-expired-overlay" role="dialog" aria-modal="true" aria-label="Sign in again">
        <CloseButton label="Not now" onClick={() => setOpen(false)} />
        <LoginScreen offerNoAccount={false} />
      </div>
    );
  }
  if (dismissed) return null;
  return (
    <div className="session-expired-banner" role="status">
      <span className="session-expired-text">
        <strong>You&apos;re signed out.</strong> Sign in to sync. Your workspace folder stays connected.
      </span>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>Sign in to sync</Button>
      <CloseButton onClick={() => setDismissed(true)} />
    </div>
  );
}
