"use client";

import { describePermission, MODS_DIR } from "@weaveforge/mod-api";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { appModRuntime } from "@/lib/mods/app-mods";
import { ALLOW_MODS_KEY, ENABLED_MODS_KEY, readModSwitches } from "@/lib/mods/app-settings";
import { fetchGithubMod, installMod, modFromFolder, parseGithubRepo, type ModFilesToInstall } from "@/lib/mods/install";
import type { ModStatus } from "@/lib/mods/runtime";
import { workspaceSettings } from "../application/workspace-settings";

const STATE_LABEL: Record<ModStatus["state"], string> = { off: "Off", running: "Running", error: "Failed" };

/** The installed mods, each with its switch, details and errors. */
export function ModRows({
  rows,
  allowed,
  enabled,
  onToggle,
}: {
  rows: readonly ModStatus[];
  allowed: boolean;
  enabled: readonly string[];
  onToggle: (id: string, on: boolean) => void;
}) {
  if (rows.length === 0) {
    return <p className="muted api-token-intro">No mods installed. Install one below, or put its folder in <code>{MODS_DIR}/</code>.</p>;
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
            {row.version && <> v{row.version}</>}
            {row.author && <> · {row.author}</>} · {STATE_LABEL[row.state]} · <Link href={`/mods?id=${encodeURIComponent(row.id)}`}>Open</Link>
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
  const folderInputRef = useRef<HTMLInputElement>(null);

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
      <ModRows rows={rows} allowed={allowCommunityMods} enabled={enabled} onToggle={toggle} />
      <div className="module-presets">
        <Button size="sm" onClick={() => void appModRuntime().reload()}>
          Reload mods
        </Button>
      </div>
      <h3 className="settings-group">Install a mod</h3>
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
      {message && (
        <p className={message.ok ? "muted" : "github-connect-reauth"} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}
    </section>
  );
}
