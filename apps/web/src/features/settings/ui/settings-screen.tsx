"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SettingsFind, findSettings } from "./settings-find";
import dynamic from "next/dynamic";
import type { UserSettings, UserIntegrationDescriptor } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { userSettingsFromCore, userSettingsToCore } from "@/features/settings/infrastructure/parts";
import { Modal, ModalActions } from "@/components/modal";
import { KeychainUnavailableError } from "@/backend/device-secrets-store";
import { KeychainMissingDialog } from "./keychain-missing-dialog";
import { DEVICE_KEYS_LINE, SkippedKeysNotice } from "./skipped-keys-notice";
import { ScreenHead } from "@/components/screen-head";
import { ConnectionState } from "@/components/connection-state";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { useProject } from "@/features/projects";
import { AccountHero, AccountInfoPanel } from "./account-info-panel";
import { PrivacyNotice } from "./privacy-notice";
import { CoreVersion } from "./core-version";
import { GitHubLinkCard } from "./github-link-card";
import { Select } from "@/components/select";
import { userIntegrationsForConfig } from "@/integrations/descriptors-resolve";
import { isOfflineBuild } from "@/deployment/build-target";
import { DesktopUpdatePanel, useDesktopUpdate } from "./desktop-update-panel";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { formatError } from "@/lib/format-error";
import { useSubmit } from "@/lib/hooks/parts";
import { useCapability, hasServerRoutes } from "@/deployment/capabilities";
import { GENERATED_MCP_ENABLED } from "@/deployment/generated-registry";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import { RowButton, TabButton } from "@/components/controls";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/view-icons";
import { readyCore, typedCore } from "@/lib/rust-core";

// Only the Tokens tab paints it, so it stays out of the route's first load.
const ApiTokensPanel = dynamic(() => import("./api-tokens-panel").then((m) => m.ApiTokensPanel), { ssr: false });
const McpTokensPanel = dynamic(() => import("./mcp-tokens-panel").then((m) => m.McpTokensPanel), { ssr: false });
// The MCP relay and its tokens are server routes; a static export has neither.
// Both are fixed at build time, so this is worked out once.
const mcpTokensServed = GENERATED_MCP_ENABLED && hasServerRoutes();
// The same for the panels only one tab each paints: the organisation panel is
// the largest single import this route had, and the log and account-deletion
// panels sit at the bottom of theirs.
const OrgPanel = dynamic(() => import("@/features/org").then((m) => m.OrgPanel), { ssr: false });
const AppLogPanel = dynamic(() => import("./app-log-panel").then((m) => m.AppLogPanel), { ssr: false });
const StoragePanel = dynamic(() => import("./storage-panel").then((m) => m.StoragePanel), { ssr: false });
const CalendarFeedPanel = dynamic(() => import("./calendar-feed-panel").then((m) => m.CalendarFeedPanel), { ssr: false });
const DeleteAccountPanel = dynamic(() => import("./delete-account-panel").then((m) => m.DeleteAccountPanel), { ssr: false });
// Non-default tab panels stay out of /settings' first-load JS.
const SyncSettings = dynamic(() => import("@/features/sync").then((m) => m.SyncSettings), { ssr: false });
const SearchSettingsPanel = dynamic(() => import("./search-settings-panel").then((m) => m.SearchSettingsPanel), { ssr: false });
const PasteSettingsPanel = dynamic(() => import("./paste-settings-panel").then((m) => m.PasteSettingsPanel), { ssr: false });
const EditorSettingsPanel = dynamic(() => import("./editor-settings-panel").then((m) => m.EditorSettingsPanel), { ssr: false });
const WorkspaceFolderPanel = dynamic(() => import("./workspace-folder-panel").then((m) => m.WorkspaceFolderPanel), { ssr: false });
const ModulesPanel = dynamic(() => import("./modules-panel").then((m) => m.ModulesPanel), { ssr: false });
const ModsPanel = dynamic(() => import("./mods-panel").then((m) => m.ModsPanel), { ssr: false });
const AiProviderPanel = dynamic(() => import("./ai-provider-panel").then((m) => m.AiProviderPanel), { ssr: false });
const LocalApiPanel = dynamic(() => import("./local-api-panel").then((m) => m.LocalApiPanel), { ssr: false });
const ExportDataPanel = dynamic(() => import("./export-data-panel").then((m) => m.ExportDataPanel), { ssr: false });
const AiAccessPanel = dynamic(() => import("./ai-access-panel").then((m) => m.AiAccessPanel), { ssr: false });
const AppearancePanel = dynamic(() => import("./appearance-panel").then((m) => m.AppearancePanel), { ssr: false });

/**
 * Settings sections, as tabs: only the selected one renders, in the app's one
 * tab idiom (`.seg` / `role="tablist"`, as the papers layout switch uses).
 */
const SETTINGS_TABS = [
  { id: "account", label: "Account" },
  { id: "org", label: "Organization" },
  { id: "appearance", label: "Appearance" },
  { id: "search", label: "Search" },
  { id: "paste", label: "Paste" },
  { id: "editor", label: "Editor" },
  { id: "workspace", label: "Workspace" },
  { id: "modules", label: "Modules" },
  { id: "mods", label: "Mods" },
  { id: "ai", label: "AI" },
  { id: "tokens", label: "Access tokens" },
  { id: "integrations", label: "Integrations" },
  { id: "sync", label: "Connections" },
  { id: "calendar", label: "Calendar" },
  { id: "data", label: "Data" },
  { id: "updates", label: "Updates" },
] as const;

type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

/** What a settings rail group says about itself; readyCore().railGroupText picks the words shown. */
type RailGroupWords = {
  label: string;
  /** The label to use when the tab it names is hidden: "Account" with no lab tab. */
  labelWithout?: { tab: string; label: string };
  /** One word or phrase per tab, in rail order. The integrations tab's is filled in from config. */
  hints: readonly (readonly [tab: string, text: string])[];
};

/**
 * The tabs, gathered into the seven groups the side rail lists. Choosing a group
 * opens its first tab; the group's other tabs sit under it while it is open.
 */
const SETTINGS_GROUPS: readonly (RailGroupWords & {
  id: string;
  icon: keyof typeof GROUP_ICONS;
  tabs: readonly SettingsTabId[];
})[] = [
  {
    id: "account", label: "Account & security", icon: "person",
    tabs: ["account", "tokens"], hints: [["account", "profile, password, GitHub, danger zone"], ["tokens", "access tokens"]],
  },
  { id: "org", label: "Organization", icon: "people", tabs: ["org"], hints: [["org", "lab, members, roles"]] },
  {
    id: "appearance", label: "Appearance & modules", icon: "palette",
    tabs: ["appearance", "modules"],
    hints: [["appearance", "theme, tint, text"], ["modules", "tabs"]],
  },
  {
    id: "mods", label: "Mods & plugins", icon: "puzzle",
    tabs: ["mods"],
    hints: [["mods", "community mods, Obsidian plugins"]],
  },
  {
    id: "editor", label: "Editor & paste", icon: "pen",
    tabs: ["editor", "paste"],
    hints: [["editor", "writing, stylus"], ["paste", "paste format"]],
  },
  {
    id: "sync", label: "Workspace & sync", icon: "sync",
    tabs: ["workspace", "sync", "integrations", "calendar"],
    hints: [["workspace", "folder, git backup"], ["sync", "cloud"], ["integrations", ""], ["calendar", "calendar"]],
  },
  {
    id: "data", label: "Search, AI & data", icon: "data",
    tabs: ["search", "ai", "data", "updates"],
    hints: [["search", "search"], ["ai", "models, MCP"], ["data", "export, storage"], ["updates", "version"]],
  },
];

const GROUP_ICONS = {
  person: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1.2-3.6 3.8-5.5 7-5.5s5.8 1.9 7 5.5" /></>,
  people: <><circle cx="9" cy="8" r="3" /><path d="M3 19c.9-3 3.1-4.6 6-4.6s5.1 1.6 6 4.6" /><circle cx="16.5" cy="9" r="2.5" /><path d="M16 14.4c2.4.1 4.2 1.6 5 4.1" /></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 1.5-2.1-.6-1.2.2-2.4 1.5-2.4H18a3 3 0 0 0 3-3A8.5 8.5 0 0 0 12 3Z" /><circle cx="7.5" cy="11" r="1" /><circle cx="10" cy="7" r="1" /><circle cx="14.5" cy="7" r="1" /></>,
  puzzle: <><path d="M19.4 13.5a2 2 0 1 0 0-3h-1.4V7a1 1 0 0 0-1-1h-3.5V4.6a2 2 0 1 0-3 0V6H7a1 1 0 0 0-1 1v3.5h1.4a2 2 0 1 1 0 3H6V17a1 1 0 0 0 1 1h3.5v-1.4a2 2 0 1 1 3 0V18H17a1 1 0 0 0 1-1v-3.5h1.4Z" /></>,
  pen: <><path d="M4 20l1-4L16 5l3 3L8 19l-4 1Z" /><path d="M14 7l3 3" /></>,
  search: <><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /><path d="M11 8v6M8 11h6" /></>,
  sync: <><path d="M4 12a8 8 0 0 1 13.7-5.6L20 9" /><path d="M20 4v5h-5" /><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15" /><path d="M4 20v-5h5" /></>,
  data: <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6" /><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" /></>,
} as const;

const SETTINGS_TAB_IDS = new Set<string>(SETTINGS_TABS.map((t) => t.id));

/**
 * The jump nav's `#settings-appearance` anchors are already linked to from
 * elsewhere, so the hash keeps selecting the section — it just picks a tab now
 * instead of scrolling to it.
 *
 * `#settings-folder` is aliased to the workspace tab. The tab was called
 * "Folder" until it was renamed, and a link written against the old name should land on the settings it
 * means rather than on nothing.
 */
function tabFromHash(hash: string): SettingsTabId | null {
  const id = hash.replace(/^#settings-/, "");
  if (id === "folder") return "workspace";
  return SETTINGS_TAB_IDS.has(id) ? (id as SettingsTabId) : null;
}

/**
 * Settings screen. Edits the per-user settings record (third-party keys).
 * User integrations are driven by the descriptor registry + deployment config.
 */
export function SettingsScreen() {
  const { current } = useProject();
  // Read after mount, not during render. The preload script runs before this
  // bundle, but the *server* render has no window at all — deciding there
  // would ship a tab that vanishes on hydration.
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => setIsDesktop(desktop() !== null), []);
  // Same rule as the Updates tab below, applied to the sections that need an
  // account rather than a window: absent, not present and refusing.
  const hasAccount = useCapability("account");
  const hasOrgs = useCapability("org");
  const hasSync = useCapability("sync");
  const hasApiTokens = useCapability("apiTokens");
  const { update } = useDesktopUpdate();
  const integrationConfig = getContainer().integrationConfig;
  const userIntegrations = useMemo(
    () => userIntegrationsForConfig(integrationConfig),
    [integrationConfig],
  );

  const [settings, setSettings] = useState<UserSettings>({});
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false); // Saving replaces every stored credential.
  const [collections, setCollections] = useState<{ key: string; name: string }[]>([]);
  /** State of the live credential probe shown inside the connection dialog. */
  const [collectionsProbe, setCollectionsProbe] = useState<"idle" | "loading" | "ready" | "empty" | "failed">("idle");
  const [projectCollection, setProjectCollection] = useState<string>("");
  const [activeProvider, setActiveProvider] = useState<UserIntegrationDescriptor | null>(null);
  const [aiAccessOpen, setAiAccessOpen] = useState(false);
  // Set when a save found no OS keychain; the dialog offers install help and a retry.
  const [keychainMissing, setKeychainMissing] = useState(false);
  // Settings as they were when the AI modal opened; Cancel puts them back.
  const aiAccessSnapshot = useRef<UserSettings | null>(null);
  const [tab, setTab] = useState<SettingsTabId>("account");
  const [findQuery, setFindQuery] = useState("");
  // Phone only: the groups are a list until one is opened (mock B). The CSS
  // ignores it on a wide screen, where rail and section sit side by side.
  const [drilled, setDrilled] = useState(false);

  // Read on mount and on real hash/popstate navigations (the sync badge, mod deep-links);
  // `selectTab`'s replaceState fires no `hashchange`, so it never fights the click.
  useEffect(() => {
    const read = () => {
      const fromHash = tabFromHash(window.location.hash);
      const params = new URLSearchParams(window.location.search);
      const fromQuery = params.get("install")
        ? "mods"
        : (() => {
            const q = params.get("tab");
            return q && SETTINGS_TAB_IDS.has(q) ? (q as SettingsTabId) : null;
          })();
      const next = fromHash ?? fromQuery;
      if (next) {
        setTab(next);
        setDrilled(true);
      }
    };
    read();
    window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    return () => {
      window.removeEventListener("hashchange", read);
      window.removeEventListener("popstate", read);
    };
  }, []);

  function selectTab(next: SettingsTabId) {
    setTab(next);
    history.replaceState(null, "", `#settings-${next}`);
  }

  function openAiAccess() {
    aiAccessSnapshot.current = settings;
    setAiAccessOpen(true);
  }

  function cancelAiAccess() {
    if (aiAccessSnapshot.current) setSettings(aiAccessSnapshot.current);
    setAiAccessOpen(false);
  }

  /** Saved first, so leaving the dialog keeps what the reader set in it (DA-132). */
  async function openTokensFromAiAccess() {
    if (!(await submit())) return;
    setAiAccessOpen(false);
    selectTab("tokens");
  }

  const { busy, error, setError, submit } = useSubmit(async () => {
    if (!loaded) throw new Error("Settings did not load; reload before saving.");
    try {
      await getContainer().settings.manageSettings.save(settings);
    } catch (err) {
      if (err instanceof KeychainUnavailableError) setKeychainMissing(true);
      throw err;
    }
    // The ink engine is probed once per session and kept. Saving settings can
    // change what the *desktop shell* answers — the local API's switch is the
    // one — so the probe is dropped here rather than being trusted forever.
    getContainer().ink.reset();
    // Ranking is read per query, so this lands without a reindex.
    getContainer().search.setSettings(settings.search);
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSettings(await getContainer().settings.manageSettings.get()); setLoaded(true);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setLoading(false);
    }
  }, [setError]);

  useEffect(() => {
    void load();
  }, [load]);

  // The Search tab has no Save button, so each change saves itself after a short pause (a weight slider fires per step).
  // `submit` is new each render, so the timer reads it through a ref and re-arms only on a new edit.
  const [searchEdits, setSearchEdits] = useState(0);
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    if (!searchEdits) return;
    const timer = setTimeout(() => void submitRef.current(), 300);
    return () => clearTimeout(timer);
  }, [searchEdits]);

  const loadCollections = useCallback(async () => {
    if (integrationConfig.bibliography === "none") return;
    try {
      const facade = getContainer().settings;
      setCollections(await facade.listBibliographyCollections());
      if (current) setProjectCollection((await facade.getProjectCollection(current.id)) ?? "");
    } catch {
      /* bibliography not configured yet */
    }
  }, [current, integrationConfig.bibliography]);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections]);

  // The credentials currently typed into the open connection dialog. Read as a
  // stable string so the effect below re-runs on an edit but not on unrelated
  // settings changes.
  const bibliographyProviderId =
    integrationConfig.bibliography !== "none" ? integrationConfig.bibliography : null;
  const typedBibliographyCredentials = useMemo(() => {
    if (!bibliographyProviderId || activeProvider?.providerId !== bibliographyProviderId) {
      return null;
    }
    const entries = activeProvider.fields.map(
      (field) =>
        [field.id, typedCore().getUserIntegrationField(settings, bibliographyProviderId, field.id) ?? ""] as const,
    );
    if (entries.some(([, value]) => value.trim() === "")) return null;
    return Object.fromEntries(entries);
  }, [activeProvider, bibliographyProviderId, settings]);
  const credentialsKey = typedBibliographyCredentials
    ? JSON.stringify(typedBibliographyCredentials)
    : "";

  /**
   * Fill the collection picker from the credentials being typed.
   *
   * Previously this list came only from *saved* settings, so connecting Zotero
   * meant typing a key, saving, reopening the dialog, and only then choosing a
   * collection — the form said as much ("Save credentials, then reopen"). The
   * request is debounced because it goes to Zotero on every keystroke otherwise,
   * and a stale reply is dropped so a slow response for a half-typed key cannot
   * overwrite the list for the finished one.
   */
  // Reopening the dialog must not show the previous provider's verdict.
  // When opening the bibliography dialog without cloud credentials, refresh
  // collections so desktop users pulling from local Zotero see their local
  // collections immediately without entering an API key.
  useEffect(() => {
    setCollectionsProbe("idle");
    if (
      bibliographyProviderId &&
      activeProvider?.providerId === bibliographyProviderId &&
      !credentialsKey
    ) {
      void loadCollections();
    }
  }, [activeProvider?.providerId, bibliographyProviderId, credentialsKey, loadCollections]);

  useEffect(() => {
    if (!credentialsKey) return;
    let cancelled = false;
    setCollectionsProbe("loading");
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const found = await getContainer().settings.listBibliographyCollections(
            JSON.parse(credentialsKey) as Record<string, string>,
          );
          if (cancelled) return;
          setCollections(found);
          setCollectionsProbe(found.length > 0 ? "ready" : "empty");
        } catch {
          if (!cancelled) setCollectionsProbe("failed");
        }
      })();
    }, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [credentialsKey]);

  async function saveCollection(key: string) {
    const previous = projectCollection;
    setProjectCollection(key);
    try {
      if (current) await getContainer().settings.setProjectCollection(current.id, key || null);
    } catch (err) {
      // Show the old choice again: the select must match what was stored.
      setProjectCollection(previous);
      setError(formatError(err));
    }
  }

  function patchProviderField(providerId: string, fieldId: string, value: string) {
    setSettings((s) => userSettingsFromCore(typedCore().applyUserIntegrationFields(userSettingsToCore(s), providerId, { [fieldId]: value })));
  }

  const showBibliographyCollection =
    activeProvider?.providerId === integrationConfig.bibliography &&
    integrationConfig.bibliography !== "none";

  const tabs = SETTINGS_TABS.filter((t) => {
    if (t.id === "integrations") return userIntegrations.length > 0;
    // A browser has no window to update. The tab is not disabled or empty for
    // one — it is not there, because a section that can never say anything is
    // a section a reader opens once and learns to distrust.
    if (t.id === "updates") return isDesktop;
    // The desktop wallpaper deadlines widget only exists in the desktop app;
    // hide the dead tombstone Calendar tab on web (SET-1).
    if (t.id === "calendar") return isDesktop;
    // Nothing behind these without an account: no lab to administer, no server
    // to issue a token, no second device to reconcile with.
    if (t.id === "org") return hasOrgs;
    // Desktop issues its token from the shell, account or not.
    if (t.id === "tokens") return hasApiTokens || isDesktop || mcpTokensServed;
    if (t.id === "sync") return hasSync;
    return true;
  });

  const visible = new Set<SettingsTabId>(tabs.map((t) => t.id));
  const labelOf = new Map<SettingsTabId, string>(tabs.map((t) => [t.id, t.label]));
  const findHits = findSettings(findQuery, tabs);
  const groups = SETTINGS_GROUPS
    .map((g) => ({
      ...g,
      ...readyCore().railGroupText(
        { ...g, hints: g.hints.map(([tab, text]): [string, string] => [tab, text]) },
        [...visible],
        userIntegrations.map((d) => d.title),
      ),
      tabs: g.tabs.filter((id) => visible.has(id)),
    }))
    .filter((g) => g.tabs.length > 0);

  return (
    <section className="screen settings-screen">
      <ScreenHead
        title={tab === "org" ? "Organization" : "Settings"}
        eyebrow={tab === "org" ? "Settings" : "App"}
      >
        {/* The Organization panel portals its ⋯ menu here (mock B). */}
        {tab === "org" && <span id="settings-head-slot" className="settings-head-slot" />}
      </ScreenHead>
      <div className={`settings-layout${drilled ? " is-drilled" : ""}`}>
      {/* Phone (mock B): the account card heads the list and opens Account. */}
      {hasAccount && (
        <a
          className="settings-account-link"
          href="#settings-account"
          onClick={(e) => {
            e.preventDefault();
            selectTab("account");
            setDrilled(true);
          }}
        >
          <AccountHero />
        </a>
      )}
      <nav className="settings-rail" aria-label="Settings sections">
        <SettingsFind
          query={findQuery}
          hits={findHits}
          labelOf={labelOf}
          onQuery={setFindQuery}
          onPick={(id) => {
            selectTab(id);
            setDrilled(true);
            setFindQuery("");
          }}
        />
        {!findHits && groups.map((g) => {
          const open = g.tabs.includes(tab);
          return (
            <div key={g.id} className={`settings-rail-group${open ? " is-open" : ""}`} data-group={g.id}>
              <RowButton
                current={open}
                onClick={() => { setDrilled(true); if (!open) selectTab(g.tabs[0]!); }}
              >
                <span className="settings-rail-icon" aria-hidden>
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    {GROUP_ICONS[g.icon]}
                  </svg>
                </span>
                <span className="settings-rail-text">
                  <span className="settings-rail-label">
                    {g.label}
                    {/* The dot is the whole notice between sign-ins: something to
                        notice, with nothing to answer. */}
                    {g.tabs.includes("updates") && update && <span className="tab-dot" aria-label="update available" />}
                  </span>
                  <span className="settings-rail-hint">{g.hint}</span>
                </span>
                <span className="settings-rail-chevron" aria-hidden><ChevronRightIcon /></span>
              </RowButton>
              {open && g.tabs.length > 1 && (
                <div className="settings-rail-tabs" role="tablist" aria-label={g.label}>
                  {g.tabs.map((id) => (
                    <TabButton selected={tab === id}
                      key={id}
                      id={`settings-tab-${id}`}
                      aria-controls={`settings-${id}`}
                      onClick={() => selectTab(id)}
                    >
                      {labelOf.get(id)}
                      {id === "updates" && update && <span className="tab-dot" aria-label="update available" />}
                    </TabButton>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      <div className="settings-body">
      <span className="settings-back">
        <Button variant="link" onClick={() => setDrilled(false)}>
          <ChevronLeftIcon /> All settings
        </Button>
      </span>

      {tab === "updates" && (
        <div id="settings-updates" className="settings-anchor" role="tabpanel" aria-labelledby="settings-tab-updates">
          <DesktopUpdatePanel />
        </div>
      )}

      {tab === "account" && (
        <div id="settings-account-panel" role="tabpanel" aria-labelledby="settings-tab-account">
          <AccountInfoPanel />
          {hasAccount && <GitHubLinkCard />}
          {hasAccount && <DeleteAccountPanel />}
        </div>
      )}

      {tab === "org" && (
        <div id="settings-org" className="settings-anchor" role="tabpanel" aria-labelledby="settings-tab-org">
          <OrgPanel />
        </div>
      )}

      {tab === "workspace" && <WorkspaceFolderPanel />}
      {tab === "modules" && <ModulesPanel />}
      {tab === "mods" && <ModsPanel />}

      {tab === "ai" && <AiProviderPanel />}

      {tab === "search" && (
        <SearchSettingsPanel
          value={settings.search}
          onChange={(search) => {
            setSettings((prev) => ({ ...prev, search }));
            setSearchEdits((n) => n + 1);
          }}
        />
      )}

      {/* Not part of `settings`: the paste rules are a per-device preference
          and save themselves, so this panel does not join the Save button's
          dirty state. */}
      {tab === "paste" && <PasteSettingsPanel />}
      {tab === "editor" && <EditorSettingsPanel />}

      {tab === "appearance" && <AppearancePanel />}

      {tab === "ai" && loading && <ScreenLoader status="Loading settings…" compact />}
      {/* The MCP half only. The provider panel below it is a client-side BYOK
          setting and works with no server; the MCP relay and its tokens are both
          served by routes a static export does not contain. See
          `deployment/capabilities.ts` and `ai-access-panel.tsx`. */}
      {((tab === "ai" && hasServerRoutes()) || tab === "integrations") && !loading && !loaded && (
        <div className="add-form" role="tabpanel"><FormError>{error ?? "Settings did not load."}</FormError><Button onClick={() => void load()}>Retry</Button></div>
      )}
      {tab === "ai" && !loading && loaded && hasServerRoutes() && (
        <div id="settings-ai" className="add-form settings-anchor" role="tabpanel" aria-labelledby="settings-tab-ai">
          <h3 className="settings-group">AI & MCP</h3>
          <p className="muted">Control what an AI client such as Codex may read or propose. Access is off by default.</p>
          <div className="integration-item">
            <RowButton onClick={() => openAiAccess()}>
              <span className="integration-logo ai-access-launcher-icon">✦</span>
              <span className="integration-main"><strong>AI assistant access</strong><span className="muted">Sources, proposals, active sessions, and revocation.</span></span>
              <span className={`status ${settings.aiAccess?.enabled ? "status-done" : "status-not_started"}`}>{settings.aiAccess?.enabled ? "Enabled" : "Disabled"}</span>
            </RowButton>
          </div>
        </div>
      )}
      {/* Desktop: MCP is served by the shell on loopback instead. */}
      {tab === "ai" && !hasServerRoutes() && <LocalApiPanel />}

      {(tab === "tokens" || tab === "integrations") && loading && (
        <ScreenLoader status="Loading settings…" compact />
      )}

      {tab === "tokens" && isDesktop && <LocalApiPanel purpose="sdk" />}
      {tab === "tokens" && !loading && hasApiTokens && <ApiTokensPanel />}
      {tab === "tokens" && !loading && mcpTokensServed && <McpTokensPanel />}

      {tab === "integrations" && !loading && loaded && (
        <>
          {userIntegrations.length > 0 ? (
            <div id="settings-integrations" className="add-form settings-anchor" role="tabpanel" aria-labelledby="settings-tab-integrations">
              <h3 className="settings-group">Integrations</h3>
              <p className="muted">Metadata sources for your library. Choose one to configure it.</p>
              {isOfflineBuild() ? (
                // The desktop keeps keys on this machine, signed in or not.
                // Saying so is the whole point: a reader who has just signed in
                // would otherwise reasonably assume the key went to their
                // account, and it did not. See `DeviceSecretsStore`.
                <>
                  <p className="muted">
                    {DEVICE_KEYS_LINE}
                  </p>
                  <SkippedKeysNotice />
                </>

              ) : (
                // The browser keeps no keys (`RefusingSecretsStore`): say so
                // before someone types one and the save is refused.
                <p className="muted">
                  API keys can&rsquo;t be saved in the browser in this version. Add them in the desktop app.
                </p>
              )}
              <div className="integration-list">
                {userIntegrations.map((d) => {
                  const connected = typedCore().isUserIntegrationConnected(
                    settings,
                    d.providerId,
                    d.fields.map((f) => f.id),
                  );
                  return (
                    <div key={d.providerId} className="integration-item">
                      <RowButton onClick={() => setActiveProvider(d)}>
                        <span className="integration-logo" style={{ background: d.color }} />
                        <span className="integration-main">
                          <strong>{d.title}</strong>
                          <span className="muted">{d.description}</span>
                        </span>
                        <ConnectionState connected={connected} />
                      </RowButton>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      )}

      {activeProvider && (
        <Modal title={activeProvider.title} onClose={() => setActiveProvider(null)}>
          <form
            className="add-form"
            onSubmit={(e) => { void submit(e).then((ok) => { if (ok) setActiveProvider(null); }); }}
          >
            <p className="muted" style={{ marginTop: 0 }}>{activeProvider.description}</p>
            {activeProvider.fields.map((field) => (
              <div className="field" key={field.id}>
                <label htmlFor={`${activeProvider.providerId}-${field.id}`}>{field.label}</label>
                <input
                  id={`${activeProvider.providerId}-${field.id}`}
                  type={field.type}
                  value={typedCore().getUserIntegrationField(settings, activeProvider.providerId, field.id) ?? ""}
                  onChange={(e) => patchProviderField(activeProvider.providerId, field.id, e.target.value)}
                  placeholder={field.placeholder}
                  autoComplete="off"
                />
              </div>
            ))}
            {showBibliographyCollection && current && (
              <div className="field">
                <label htmlFor="bib-col">Collection — {current.name}</label>
                <Select
                  id="bib-col"
                  value={projectCollection}
                  onChange={(e) => void saveCollection(e.target.value)}
                >
                  <option value="">— whole library —</option>
                  {collections.map((c) => (
                    <option key={c.key} value={c.key}>{c.name}</option>
                  ))}
                </Select>
                {/* The picker now reflects the credentials as they are typed, so
                    it can say what the library actually returned instead of
                    telling the user to save and come back. */}
                {collectionsProbe === "loading" && (
                  <span className="muted">Checking the library…</span>
                )}
                {collectionsProbe === "failed" && (
                  <span className="muted">
                    Could not read collections — check the API key and library.
                  </span>
                )}
                {collectionsProbe === "empty" && (
                  <span className="muted">This library has no collections.</span>
                )}
                {collectionsProbe === "idle" && collections.length === 0 && (
                  <span className="muted">
                    Enter {activeProvider.fields.map((f) => f.label.toLowerCase()).join(" and ")} to
                    list cloud collections, or open Zotero on this computer to list local collections
                    without an API key.
                  </span>
                )}
              </div>
            )}
            {error && <FormError>{error}</FormError>}
            <ModalActions>
              <Button variant="ghost" disabled={busy} onClick={() => setActiveProvider(null)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Saving…" : "Save connection"}
              </Button>
            </ModalActions>
          </form>
        </Modal>
      )}

      {keychainMissing && (
        <KeychainMissingDialog
          onClose={() => setKeychainMissing(false)}
          onRetry={() => {
            setKeychainMissing(false);
            void submit();
          }}
        />
      )}
      {aiAccessOpen && (
        <Modal title="AI & MCP access" onClose={() => !busy && cancelAiAccess()}>
          <form className="add-form ai-access-modal" onSubmit={(event) => { void submit(event).then((ok) => { if (ok) setAiAccessOpen(false); }); }}>
            <AiAccessPanel settings={settings} onChange={setSettings} onManageTokens={() => void openTokensFromAiAccess()} />
            {error && <FormError>{error}</FormError>}
            <ModalActions><Button variant="cancel" onClick={() => cancelAiAccess()}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? "Saving…" : "Save AI access"}</Button></ModalActions>
          </form>
        </Modal>
      )}

      {tab === "sync" &&
        (loading ? (
          <ScreenLoader status="Loading settings…" compact />
        ) : (
          <div id="settings-sync" className="settings-anchor" role="tabpanel" aria-labelledby="settings-tab-sync">
            <SyncSettings />
          </div>
        ))}

      {tab === "calendar" && <CalendarFeedPanel />}

      {tab === "data" && (
        <div id="settings-data-panel" role="tabpanel" aria-labelledby="settings-tab-data">
          {/* Exporting works either way — it reads the workspace this copy has. */}
          <ExportDataPanel />
          {/* The record of what went wrong, beside the data it is about. It is
              here rather than in its own tab on purpose: a reader opens this
              *after* something failed, and a panel they have to go looking for
              is one they will not find while stuck. */}
          <AppLogPanel />
          <StoragePanel />
          <PrivacyNotice />
          <CoreVersion />
        </div>
      )}
      </div>
      </div>
    </section>
  );
}
