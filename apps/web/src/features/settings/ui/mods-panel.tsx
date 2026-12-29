"use client";

import { describePermission, MODS_DIR, type ObsidianSettingTabHandle } from "@weaveforge/mod-api";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { Modal } from "@/components/modal";
import { Select } from "@/components/select";
import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { appModRuntime } from "@/lib/mods/app-mods";
import { ALLOW_MODS_KEY, ENABLED_MODS_KEY, readModSwitches } from "@/lib/mods/app-settings";
import { fetchGithubMod, installMod, modFromFolder, parseGithubRepo, type ModFilesToInstall } from "@/lib/mods/install";
import type { ModStatus } from "@/lib/mods/runtime";
import { workspaceSettings } from "../application/workspace-settings";
import { FALLBACK_MOD_CATALOG, type RegistryModEntry } from "./mods-catalog-fallback";

const MODS_REGISTRY_URL = "https://mods.weaveforge.org/index.json";

const STATE_LABEL: Record<ModStatus["state"], string> = { off: "Off", running: "Running", error: "Failed" };

function ObsidianSettingHost({ tab }: { tab: ObsidianSettingTabHandle }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    setError(null);
    try {
      tab.display(el);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    return () => {
      try {
        tab.hide();
      } catch {
        // Ignore teardown errors from third-party plugins.
      }
      el.replaceChildren();
    };
  }, [tab]);
  return (
    <>
      {error && (
        <p className="github-connect-reauth" role="alert">
          Plugin settings failed to render: {error}
        </p>
      )}
      <div ref={hostRef} className="obsidian-settings-host" />
    </>
  );
}

/** Mounts an Obsidian plugin's `PluginSettingTab` inside a WeaveForge Modal. */
function PluginSettingsModal({ tab, onClose }: { tab: ObsidianSettingTabHandle; onClose: () => void }) {
  return (
    <Modal title={`${tab.pluginName} — Settings`} onClose={onClose}>
      <ObsidianSettingHost tab={tab} />
    </Modal>
  );
}

/** Confirmation modal shown when installing from the catalog or `?install=owner/repo`. */
function InstallModModal({
  entry,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  entry: RegistryModEntry;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={`Install ${entry.name}`} onClose={onClose}>
      <div className="mod-install-modal">
        <div className="mod-card-badges">
          {entry.format === "obsidian" ? (
            <span className="mod-badge mod-badge--obsidian">Obsidian plugin</span>
          ) : (
            <span className="mod-badge">WeaveForge mod</span>
          )}
          {entry.version && <span className="mod-badge">v{entry.version}</span>}
        </div>
        <p className="mod-card-meta">
          {entry.author ? `By ${entry.author} · ` : ""}
          GitHub:{" "}
          <a href={`https://github.com/${entry.repo}`} target="_blank" rel="noopener noreferrer">
            {entry.repo}
          </a>
        </p>
        {entry.description && <p className="mod-card-desc">{entry.description}</p>}
        <div>
          <p className="mod-card-meta" style={{ marginBottom: 6 }}>
            <strong>Required permissions</strong>
          </p>
          <div className="mod-perms">
            {entry.permissions.length === 0 ? (
              <span className="mod-perm-pill">No special permissions</span>
            ) : (
              entry.permissions.map((p) => {
                const desc = describePermission(p);
                return (
                  <span key={p} className="mod-perm-pill" title={desc.summary}>
                    {desc.label}
                  </span>
                );
              })
            )}
          </div>
        </div>
        <p className="mod-card-meta">
          Mods run in-process with workspace access. Only install mods from authors you trust.
        </p>
        {error && (
          <p className="github-connect-reauth" role="alert">
            {error}
          </p>
        )}
        <div className="mod-install-modal-actions">
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={onConfirm}>
            {busy ? "Installing…" : "Install & enable"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** The installed mods, rendered as clean WeaveForge cards. */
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
    return (
      <p className="muted api-token-intro">
        No mods installed yet. Pick one from the community catalog below, or drop a mod folder into{" "}
        <code>{MODS_DIR}/</code>.
      </p>
    );
  }
  return (
    <ul className="mod-list">
      {rows.map((row) => (
        <li key={row.id} className="mod-card" data-state={row.state}>
          <div className="mod-card-head">
            <label className="mod-card-title">
              <input
                className="wf-check"
                type="checkbox"
                aria-label={row.name}
                checked={enabled.includes(row.id)}
                disabled={!allowed}
                onChange={(e) => onToggle(row.id, e.target.checked)}
              />
              <span>{row.name}</span>
            </label>
            <div className="mod-card-badges">
              {row.format === "obsidian" && <span className="mod-badge mod-badge--obsidian">Obsidian</span>}
              <span
                className={
                  row.state === "running"
                    ? "mod-badge mod-badge--running"
                    : row.state === "error"
                      ? "mod-badge mod-badge--error"
                      : "mod-badge"
                }
              >
                {STATE_LABEL[row.state]}
              </span>
            </div>
          </div>
          <p className="mod-card-meta">
            {row.version ? `v${row.version}` : "Local mod"}
            {row.author ? ` · ${row.author}` : ""}
          </p>
          {row.description && <p className="mod-card-desc">{row.description}</p>}
          {row.permissions.length > 0 && (
            <div className="mod-perms">
              {row.permissions.map((p) => {
                const desc = describePermission(p);
                return (
                  <span key={p} className="mod-perm-pill" title={desc.summary}>
                    {desc.label}
                  </span>
                );
              })}
            </div>
          )}
          {row.errors.length > 0 && (
            <div className="theme-config-errors" role="alert">
              {row.errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}
          <div className="mod-card-actions">
            <Link className="wf-btn wf-ghost wf-sm" href={`/mods?id=${encodeURIComponent(row.id)}`}>
              Open
            </Link>
            {row.state === "running" && row.settingTabs && row.settingTabs.length > 0 && onConfigure && (
              <Button size="sm" variant="ghost" onClick={() => onConfigure(row.settingTabs![0]!)}>
                Configure
              </Button>
            )}
          </div>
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
  const allow = useSyncExternalStore(
    workspaceSettings.subscribe.bind(workspaceSettings),
    () => workspaceSettings.get(ALLOW_MODS_KEY),
    () => undefined,
  );
  const enabled = useSyncExternalStore(
    workspaceSettings.subscribe.bind(workspaceSettings),
    () => workspaceSettings.get(ENABLED_MODS_KEY),
    () => undefined,
  );
  return readModSwitches((key) => (key === ALLOW_MODS_KEY ? allow : key === ENABLED_MODS_KEY ? enabled : undefined));
}

/**
 * Settings → Mods: installed mods, community catalog (WeaveForge + Obsidian
 * plugins), 1-click install confirmation popup, and manual GitHub/folder install.
 */
export function ModsPanel() {
  const rows = useModRows();
  const { allowCommunityMods, enabled } = useSwitches();
  const [repo, setRepo] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [browseBusy, setBrowseBusy] = useState(false);
  const [browseQuery, setBrowseQuery] = useState("");
  const [browseSource, setBrowseSource] = useState<"all" | "weaveforge" | "obsidian">("all");
  const [catalog, setCatalog] = useState<readonly RegistryModEntry[]>(FALLBACK_MOD_CATALOG);
  const [activeSettingsTab, setActiveSettingsTab] = useState<ObsidianSettingTabHandle | null>(null);
  const [pendingInstall, setPendingInstall] = useState<RegistryModEntry | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const githubFetch = (url: string, init?: { headers?: Record<string, string> }) => {
    if (desktop()) {
      return fetch(`/api/github-mod?url=${encodeURIComponent(url)}`);
    }
    return fetch(url, init);
  };

  async function refreshCatalog() {
    setBrowseBusy(true);
    try {
      const res = await fetch(MODS_REGISTRY_URL);
      if (res.ok) {
        const data = (await res.json()) as { mods?: RegistryModEntry[] };
        if (Array.isArray(data.mods) && data.mods.length > 0) {
          setCatalog(data.mods);
        }
      }
    } catch {
      // Keep bundled fallback catalog when mods.weaveforge.org is unreachable.
    } finally {
      setBrowseBusy(false);
    }
  }

  useEffect(() => {
    void refreshCatalog();
  }, []);

  // Direct install handoff from mods.weaveforge.org (?install=owner/repo):
  // pop up the install confirmation modal immediately instead of just filling an input.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const pending = params.get("install");
    const parsed = pending ? parseGithubRepo(pending) : null;
    if (!parsed) return;
    const repoSlug = `${parsed.owner}/${parsed.repo}`;
    setRepo(repoSlug);
    const match = catalog.find((m) => m.repo.toLowerCase() === repoSlug.toLowerCase());
    setPendingInstall(
      match ?? {
        id: parsed.repo.toLowerCase(),
        name: parsed.repo,
        author: parsed.owner,
        repo: repoSlug,
        version: "latest",
        permissions: ["workspace:read", "workspace:write"],
      },
    );
  }, [catalog]);

  function toggle(id: string, on: boolean) {
    const next = on ? [...new Set([...enabled, id])] : enabled.filter((x) => x !== id);
    workspaceSettings.set(ENABLED_MODS_KEY, next);
  }

  async function install(load: () => Promise<ModFilesToInstall | null>, autoEnable = false) {
    const fs = activeWorkspaceFs();
    if (!fs) {
      const text = "Open a workspace folder first.";
      setMessage({ ok: false, text });
      setInstallError(text);
      return false;
    }
    setBusy(true);
    try {
      const files = await load();
      if (!files) throw new Error("That folder has no manifest.json.");
      const result = await installMod(fs, files);
      if (!result.ok) throw new Error(result.errors.join("; "));
      if (autoEnable) {
        if (!allowCommunityMods) workspaceSettings.set(ALLOW_MODS_KEY, true);
        const next = [...new Set([...enabled, result.id])];
        workspaceSettings.set(ENABLED_MODS_KEY, next);
      }
      await appModRuntime().reload();
      setMessage({
        ok: true,
        text: autoEnable ? `Installed and enabled ${result.id}.` : `Installed ${result.id}. Turn it on above.`,
      });
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setMessage({ ok: false, text });
      setInstallError(text);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function confirmPendingInstall() {
    if (!pendingInstall) return;
    const parsed = parseGithubRepo(pendingInstall.repo);
    if (!parsed) return;
    setInstallError(null);
    const ok = await install(() => fetchGithubMod(parsed, githubFetch), true);
    if (ok) {
      setPendingInstall(null);
      setInstallError(null);
    } else {
      setInstallError((prev) => prev ?? "Could not install this mod. Check your workspace folder and network.");
    }
  }

  function installFromGithub() {
    const parsed = parseGithubRepo(repo);
    if (!parsed) {
      setMessage({ ok: false, text: "Enter a GitHub repo, like owner/repo or its URL." });
      return;
    }
    setPendingInstall({
      id: parsed.repo.toLowerCase(),
      name: parsed.repo,
      author: parsed.owner,
      repo: `${parsed.owner}/${parsed.repo}`,
      version: "latest",
      permissions: ["workspace:read", "workspace:write"],
    });
  }

  function installFromFolder(list: FileList | null) {
    const files = [...(list ?? [])].map((f) => ({ path: f.webkitRelativePath || f.name, text: () => f.text() }));
    void install(() => modFromFolder(files), false);
  }

  const filteredCatalog = catalog.filter((m) => {
    if (browseSource === "obsidian" && m.format !== "obsidian") return false;
    if (browseSource === "weaveforge" && m.format === "obsidian") return false;
    const q = browseQuery.trim().toLowerCase();
    if (!q) return true;
    return [m.name, m.id, m.author ?? "", m.repo, m.description ?? "", ...(m.categories ?? []), ...m.permissions]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return (
    <section id="settings-mods" className="add-form settings-anchor" role="tabpanel" aria-labelledby="settings-tab-mods">
      <h3 className="settings-group">Installed mods</h3>
      <div className="mods-gate-card">
        <div className="mods-gate-copy">
          <label className="calendar-feed-check">
            <input
              className="wf-check"
              type="checkbox"
              aria-label="Allow community mods"
              checked={allowCommunityMods}
              onChange={(e) => workspaceSettings.set(ALLOW_MODS_KEY, e.target.checked)}
            />
            <strong>Allow community mods</strong>
          </label>
          <p className="muted">
            Supports native WeaveForge mods and compatible Obsidian plugins. Only enable mods from authors you trust.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void appModRuntime().reload()}>
          Reload mods
        </Button>
      </div>

      {message && (
        <p className={message.ok ? "muted" : "github-connect-reauth"} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}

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
      {pendingInstall && (
        <InstallModModal
          entry={pendingInstall}
          busy={busy}
          error={installError}
          onConfirm={() => void confirmPendingInstall()}
          onClose={() => {
            setPendingInstall(null);
            setInstallError(null);
          }}
        />
      )}

      <h3 className="settings-group">Community mods &amp; Obsidian plugins</h3>
      <div className="mod-toolbar">
        <label className="field" style={{ flex: "1 1 220px" }}>
          <span>Search catalog</span>
          <input
            value={browseQuery}
            placeholder="Search by name, author, or feature…"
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
        <Button size="sm" variant="ghost" disabled={browseBusy} onClick={() => void refreshCatalog()}>
          {browseBusy ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {filteredCatalog.length === 0 ? (
        <p className="muted api-token-intro">No mods match your filter.</p>
      ) : (
        <ul className="mod-catalog-grid">
          {filteredCatalog.map((m) => {
            const installed = rows.some((r) => r.id === m.id);
            return (
              <li key={m.id} className="mod-card">
                <div className="mod-card-head">
                  <span className="mod-card-title">{m.name}</span>
                  <div className="mod-card-badges">
                    {m.format === "obsidian" && <span className="mod-badge mod-badge--obsidian">Obsidian</span>}
                    {installed && <span className="mod-badge mod-badge--running">Installed</span>}
                  </div>
                </div>
                <p className="mod-card-meta">
                  v{m.version}
                  {m.author ? ` · ${m.author}` : ""} ·{" "}
                  <a href={`https://github.com/${m.repo}`} target="_blank" rel="noopener noreferrer">
                    GitHub
                  </a>
                </p>
                {m.description && <p className="mod-card-desc">{m.description}</p>}
                <div className="mod-perms">
                  {m.permissions.length === 0 ? (
                    <span className="mod-perm-pill">No special permissions</span>
                  ) : (
                    m.permissions.map((p) => {
                      const d = describePermission(p);
                      return (
                        <span key={p} className="mod-perm-pill" title={d.summary}>
                          {d.label}
                        </span>
                      );
                    })
                  )}
                </div>
                <div className="mod-card-actions">
                  <Button
                    size="sm"
                    variant={installed ? "ghost" : "primary"}
                    disabled={busy}
                    onClick={() => setPendingInstall(m)}
                  >
                    {installed ? "Reinstall" : "Install"}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <details className="mod-manual-fold">
        <summary>Install manually from GitHub URL or local folder</summary>
        <div className="mod-manual-body">
          <p className="muted" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
            Paste any WeaveForge mod or Obsidian community plugin GitHub repo (<code>owner/repo</code>), or pick a local
            folder containing <code>manifest.json</code> and <code>main.js</code>.
          </p>
          <label className="field">
            <span>GitHub repo</span>
            <input value={repo} placeholder="owner/repo" onChange={(e) => setRepo(e.target.value)} />
          </label>
          <div className="module-presets">
            <Button size="sm" disabled={busy || repo.trim() === ""} onClick={installFromGithub}>
              Install from GitHub
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => folderInputRef.current?.click()}>
              Install from folder
            </Button>
            <input
              ref={folderInputRef}
              type="file"
              hidden
              disabled={busy}
              {...{ webkitdirectory: "" }}
              onChange={(e) => {
                installFromFolder(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
        </div>
      </details>
    </section>
  );
}
