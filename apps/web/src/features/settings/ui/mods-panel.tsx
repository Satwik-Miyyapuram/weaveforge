"use client";

import { describePermission, MODS_DIR, type ModPermission, type ObsidianSettingTabHandle } from "@weaveforge/mod-api";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal } from "@/components/modal";
import { Select } from "@/components/select";

const MODS_REGISTRY_URL = "https://mods.weaveforge.org/index.json";

interface RegistryModEntry {
  id: string;
  name: string;
  author?: string;
  repo: string;
  version: string;
  minAppVersion?: string;
  format?: "weaveforge" | "obsidian";
  downloads?: number;
  description?: string;
  categories?: string[];
  permissions: ModPermission[];
  verified?: boolean;
}

import { Button } from "@/components/button";
import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { appModRuntime } from "@/lib/mods/app-mods";
import { ALLOW_MODS_KEY, ENABLED_MODS_KEY, readModSwitches } from "@/lib/mods/app-settings";
import { fetchGithubMod, installMod, modFromFolder, parseGithubRepo, type ModFilesToInstall } from "@/lib/mods/install";
import type { ModStatus } from "@/lib/mods/runtime";
import { workspaceSettings } from "../application/workspace-settings";

const STATE_LABEL: Record<ModStatus["state"], string> = { off: "Off", running: "Running", error: "Failed" };

/** Mounts an Obsidian plugin's `PluginSettingTab` inside a WeaveForge Modal. */
function PluginSettingsModal({ tab, onClose }: { tab: ObsidianSettingTabHandle; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    tab.display(el);
    return () => {
      tab.hide();
      el.replaceChildren();
    };
  }, [tab]);
  return (
    <Modal title={`${tab.pluginName} — Settings`} onClose={onClose}>
      <div ref={hostRef} className="obsidian-settings-host" />
    </Modal>
  );
}

/** The installed mods, each with its switch, details and errors. */
export function ModRows({
  rows,
  allowed,
  enabled,
  onToggle,
  onConfigure,
}: {
  rows: readonly ModStatus[];
  allowed: boolean;
  enabled: readonly string[];
  onToggle: (id: string, on: boolean) => void;
  onConfigure?: (tab: ObsidianSettingTabHandle) => void;
}) {
  if (rows.length === 0) {
    return <p className="muted api-token-intro">No mods installed. Install a WeaveForge mod or Obsidian plugin below, or put its folder in <code>{MODS_DIR}/</code>.</p>;
  }
  return (
    <ul className="module-switches mod-list">
      {rows.map((row) => (
        <li key={row.id} className="mod-row" data-state={row.state}>
          <label className="calendar-feed-check">
            <input
              className="wf-check"
              type="checkbox"
              aria-label={row.name}
              checked={enabled.includes(row.id)}
              disabled={!allowed}
              onChange={(e) => onToggle(row.id, e.target.checked)}
            />
            {row.name}
          </label>
          <span className="muted">
            {row.format === "obsidian" && <>Obsidian plugin · </>}
            {row.version && <> v{row.version}</>}
            {row.author && <> · {row.author}</>} · {STATE_LABEL[row.state]} · <Link href={`/mods?id=${encodeURIComponent(row.id)}`}>Open</Link>
            {row.state === "running" && row.settingTabs && row.settingTabs.length > 0 && onConfigure && (
              <>
                {" "}·{" "}
                <Button size="sm" variant="ghost" onClick={() => onConfigure(row.settingTabs![0]!)}>
                  Configure
                </Button>
              </>
            )}
          </span>
          {row.description && <p className="muted api-token-intro">{row.description}</p>}
          {row.permissions.length > 0 && (
            <p className="muted api-token-intro">
              Permissions:{" "}
              {row.permissions.map((p, idx) => {
                const desc = describePermission(p);
                return (
                  <span key={p} title={desc.summary}>
                    {idx > 0 ? ", " : ""}
                    <strong>{desc.label}</strong> (<code>{p}</code>)
                  </span>
                );
              })}
            </p>
          )}
          {row.errors.length > 0 && (
            <div className="theme-config-errors" role="alert">
              {row.errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function useModRows(): readonly ModStatus[] {
  const runtime = appModRuntime();
  return useSyncExternalStore(runtime.subscribe, runtime.list, () => []);
}

function useSwitches() {
  const allow = useSyncExternalStore(workspaceSettings.subscribe.bind(workspaceSettings), () => workspaceSettings.get(ALLOW_MODS_KEY), () => undefined);
  const enabled = useSyncExternalStore(workspaceSettings.subscribe.bind(workspaceSettings), () => workspaceSettings.get(ENABLED_MODS_KEY), () => undefined);
  return readModSwitches((key) => (key === ALLOW_MODS_KEY ? allow : key === ENABLED_MODS_KEY ? enabled : undefined));
}

/**
 * Settings → Mods: community mods from `.weaveforge/mods/`. Off until the
 * person allows them; a mod that fails shows its error here and nowhere else.
 */
export function ModsPanel() {
  const rows = useModRows();
  const { allowCommunityMods, enabled } = useSwitches();
  const [repo, setRepo] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseBusy, setBrowseBusy] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [browseQuery, setBrowseQuery] = useState("");
  const [browseSource, setBrowseSource] = useState<"all" | "weaveforge" | "obsidian">("all");
  const [catalog, setCatalog] = useState<RegistryModEntry[]>([]);
  const [activeSettingsTab, setActiveSettingsTab] = useState<ObsidianSettingTabHandle | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  async function loadCatalog() {
    setBrowseOpen(true);
    setBrowseBusy(true);
    setBrowseError(null);
    try {
      const res = await fetch(MODS_REGISTRY_URL);
      if (!res.ok) throw new Error(`Registry responded ${res.status}`);
      const data = (await res.json()) as { mods?: RegistryModEntry[] };
      setCatalog(Array.isArray(data.mods) ? data.mods : []);
    } catch (err) {
      setBrowseError(err instanceof Error ? err.message : "Could not reach mods.weaveforge.org");
    } finally {
      setBrowseBusy(false);
    }
  }

  // Support 1-click install handoff from mods.weaveforge.org (?install=owner/repo).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const pending = params.get("install");
    if (pending && parseGithubRepo(pending)) {
      setRepo(pending);
    }
  }, []);

  function toggle(id: string, on: boolean) {
    const next = on ? [...new Set([...enabled, id])] : enabled.filter((x) => x !== id);
    workspaceSettings.set(ENABLED_MODS_KEY, next);
  }

  async function install(load: () => Promise<ModFilesToInstall | null>) {
    const fs = activeWorkspaceFs();
    if (!fs) {
      setMessage({ ok: false, text: "Open a workspace folder first." });
      return;
    }
    setBusy(true);
    try {
      const files = await load();
      if (!files) throw new Error("That folder has no manifest.json.");
      const result = await installMod(fs, files);
      if (!result.ok) throw new Error(result.errors.join("; "));
      await appModRuntime().reload();
      setMessage({ ok: true, text: `Installed ${result.id}. Turn it on above.` });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }

  function installFromGithub() {
    const parsed = parseGithubRepo(repo);
    if (!parsed) {
      setMessage({ ok: false, text: "Enter a GitHub repo, like owner/repo or its URL." });
      return;
    }
    void install(() => fetchGithubMod(parsed, (url, init) => fetch(url, init)));
  }

  function installFromFolder(list: FileList | null) {
    const files = [...(list ?? [])].map((f) => ({ path: f.webkitRelativePath || f.name, text: () => f.text() }));
    void install(() => modFromFolder(files));
  }

  return (
    <section id="settings-mods" className="add-form settings-anchor" role="tabpanel" aria-labelledby="settings-tab-mods">
      <h3 className="settings-group">Mods</h3>
      <p className="muted api-token-intro">
        Mods add views, commands and file types to WeaveForge. They are code from other people and run with the
        same access as the app, so only turn on mods you trust.
      </p>
      <label className="calendar-feed-check">
        <input
          className="wf-check"
          type="checkbox"
          aria-label="Allow community mods"
          checked={allowCommunityMods}
          onChange={(e) => workspaceSettings.set(ALLOW_MODS_KEY, e.target.checked)}
        />
        Allow community mods
      </label>
      <ModRows
        rows={rows}
        allowed={allowCommunityMods}
        enabled={enabled}
        onToggle={toggle}
        onConfigure={setActiveSettingsTab}
      />
      {activeSettingsTab && (
        <PluginSettingsModal tab={activeSettingsTab} onClose={() => setActiveSettingsTab(null)} />
      )}
      <div className="module-presets">
        <Button size="sm" onClick={() => void appModRuntime().reload()}>
          Reload mods
        </Button>
      </div>
      <h3 className="settings-group">Install a mod or Obsidian plugin</h3>
      <p className="muted api-token-intro">
        Paste any WeaveForge mod or Obsidian community plugin GitHub repo (<code>owner/repo</code>), or pick a local
        plugin folder containing <code>manifest.json</code> and <code>main.js</code>.
      </p>
      <label className="field">
        <span>GitHub repo</span>
        <input value={repo} placeholder="owner/repo" onChange={(e) => setRepo(e.target.value)} />
      </label>
      <div className="module-presets">
        <Button size="sm" disabled={busy || repo.trim() === ""} onClick={installFromGithub}>
          Install from GitHub
        </Button>
        <Button size="sm" disabled={busy} onClick={() => folderInputRef.current?.click()}>
          Install from folder
        </Button>
        <Button size="sm" variant="ghost" disabled={browseBusy} onClick={() => void loadCatalog()}>
          {browseBusy ? "Loading registry…" : "Browse mods.weaveforge.org"}
        </Button>
        <input
          ref={folderInputRef}
          type="file"
          hidden
          disabled={busy}
          // webkitdirectory picks a whole folder; React has no typed prop for it.
          {...{ webkitdirectory: "" }}
          onChange={(e) => {
            installFromFolder(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {browseOpen && (
        <div className="add-form" aria-label="Community mod registry">
          <div className="module-presets">
            <label className="field" style={{ flex: 1 }}>
              <span>Search community mods</span>
              <input
                value={browseQuery}
                placeholder="Filter by name, author, category, or permission…"
                onChange={(e) => setBrowseQuery(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Source</span>
              <Select
                aria-label="Filter registry by source"
                value={browseSource}
                onChange={(e) => setBrowseSource(e.target.value as "all" | "weaveforge" | "obsidian")}
              >
                <option value="all">All</option>
                <option value="weaveforge">WeaveForge</option>
                <option value="obsidian">Obsidian</option>
              </Select>
            </label>
          </div>
          {browseError && <p className="github-connect-reauth" role="alert">{browseError}</p>}
          {!browseBusy && !browseError && catalog.length === 0 && (
            <p className="muted api-token-intro">No mods listed yet.</p>
          )}
          {catalog.length > 0 && (
            <ul className="module-switches mod-list">
              {catalog
                .filter((m) => {
                  if (browseSource === "obsidian" && m.format !== "obsidian") return false;
                  if (browseSource === "weaveforge" && m.format === "obsidian") return false;
                  const q = browseQuery.trim().toLowerCase();
                  if (!q) return true;
                  return [m.name, m.id, m.author ?? "", m.repo, m.description ?? "", ...(m.categories ?? []), ...m.permissions]
                    .join(" ")
                    .toLowerCase()
                    .includes(q);
                })
                .map((m) => {
                  const installed = rows.some((r) => r.id === m.id);
                  return (
                    <li key={m.id} className="mod-row">
                      <div>
                        <strong>{m.name}</strong>{" "}
                        <span className="muted">
                          {m.format === "obsidian" ? "Obsidian plugin · " : ""}v{m.version}
                          {m.author ? ` · ${m.author}` : ""} ·{" "}
                          <a href={`https://github.com/${m.repo}`} target="_blank" rel="noopener noreferrer">
                            {m.repo}
                          </a>
                        </span>
                      </div>
                      {m.description && <p className="muted api-token-intro">{m.description}</p>}
                      <p className="muted api-token-intro">
                        Required permissions:{" "}
                        {m.permissions.length === 0
                          ? "None"
                          : m.permissions.map((p, idx) => {
                              const d = describePermission(p);
                              return (
                                <span key={p} title={d.summary}>
                                  {idx > 0 ? ", " : ""}
                                  <strong>{d.label}</strong> (<code>{p}</code>)
                                </span>
                              );
                            })}
                      </p>
                      <div className="module-presets">
                        <Button
                          size="sm"
                          variant={installed ? "ghost" : "primary"}
                          disabled={busy}
                          onClick={() => {
                            const parsed = parseGithubRepo(m.repo);
                            if (parsed) void install(() => fetchGithubMod(parsed, (url, init) => fetch(url, init)));
                          }}
                        >
                          {installed ? "Reinstall" : "Install"}
                        </Button>
                      </div>
                    </li>
                  );
                })}
            </ul>
          )}
        </div>
      )}
      {message && (
        <p className={message.ok ? "muted" : "github-connect-reauth"} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}
    </section>
  );
}
