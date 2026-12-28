"use client";

import { formatError } from "@/lib/format-error";
import { localOffset } from "@/lib/parts-1";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { getContainer } from "@/bootstrap";
import { useProject } from "@/features/projects";
import type { Integration, SyncProvider } from "../domain/parts";
import { readyCore } from "@/lib/rust-core";
import type { GitBranch, GitCommit } from "../infrastructure/parts";
import { ScreenHead } from "@/components/screen-head";
import { ClearFiltersButton, EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-error";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { NavIcon } from "@/app/nav-icon";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { Button } from "@/components/button";
import { RowButton } from "@/components/controls";
import { Select } from "@/components/select";
import { MoreMenu } from "@/components/header-actions";
import { ViewSwitch } from "@/components/view-switch";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { remoteSyncAvailable } from "@/features/workspace/application/parts-2";
import { FolderRemoteSyncPanel } from "@/features/settings/ui/folder-remote-sync-panel";

function repoWebUrl(i: Integration): string {
  const { repo } = readyCore().gitConnection(i);
  const host = i.provider === "github" ? "https://github.com" : "https://gitlab.com";
  return `${host}/${repo}`;
}

/** Git tab: pulls the connected repo's branches + commits (git → here). */
export function GitScreen() {
  const router = useRouter();
  const { current } = useProject();
  const [integration, setIntegration] = useState<Integration | null>(null);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [hasVaultSync, setHasVaultSync] = useState(false);
  const [gitTab, setGitTab] = useState<"vault" | "code">("code");
  useEffect(() => {
    const available = desktop() !== null && remoteSyncAvailable();
    setHasVaultSync(available);
    if (available) setGitTab("vault");
  }, []);
  const [search, setSearch] = useState("");
  const match = useScreenSearch(search);
  const [branch, setBranch] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tracking, setTracking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Drops a slower earlier load so it cannot overwrite a newer branch's commits.
  const seq = useRef(0);

  const pickIntegration = useCallback(async (): Promise<Integration | null> => {
    if (!current) return null;
    const store = getContainer().sync.integrations;
    const providers = getContainer().integrationConfig.gitRead as SyncProvider[];
    for (const p of providers) {
      const i = await store.get(current.id, p);
      if (readyCore().gitConnection(i).token && readyCore().gitConnection(i).repo && i.enabled) return i;
    }
    return null;
  }, [current]);

  const load = useCallback(async (br?: string) => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const i = await pickIntegration();
      if (mine !== seq.current) return;
      setIntegration(i);
      if (!i) return;
      const client = getContainer().sync.git;
      const useBranch = br ?? i.branch;
      setBranch(useBranch);
      const [bs, cs] = await Promise.all([
        client.listBranches(i).catch(() => []),
        client.listCommits(i, useBranch),
      ]);
      if (mine !== seq.current) return;
      setBranches(bs);
      setCommits(cs);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(formatError(err));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [pickIntegration]);

  useEffect(() => { void load(); }, [load]);

  async function track(c: GitCommit) {
    if (!integration || busy) return;
    setBusy(true);
    try {
      await getContainer().sync.manageExperiment.add({
        name: c.message || c.shortSha,
        branch,
        commitSha: c.sha,
        repoUrl: repoWebUrl(integration),
      });
      setNotice(`Tracked “${c.message}” as an experiment.`);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  // An experiment often spans a whole branch, not one commit. Track the branch
  // itself — no commitSha pins it to a single revision.
  async function trackBranch() {
    if (!integration || !branch) return;
    setTracking(true);
    try {
      await getContainer().sync.manageExperiment.add({
        name: branch,
        branch,
        repoUrl: repoWebUrl(integration),
      });
      setNotice(`Tracked branch “${branch}” as an experiment.`);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setTracking(false);
    }
  }

  const repo = integration ? readyCore().gitConnection(integration).repo : "";
  const visibleCommits = match(commits, (c) => c.sha, (c) => `${c.message} ${c.author ?? ""} ${c.shortSha}`);

  return (
    <section className="screen git-screen">
      <ScreenHead
        eyebrow={
          integration
            ? `${commits.length} ${commits.length === 1 ? "commit" : "commits"}${branches.length > 0 ? ` · ${branches.length} ${branches.length === 1 ? "branch" : "branches"}` : ""}`
            : undefined
        }
        search={integration ? { value: search, onChange: setSearch, label: "Search commits" } : undefined}
      >
        {integration && (
          <Button onClick={() => void load(branch)} disabled={loading}>
            {loading ? "Syncing…" : "Sync now"}
          </Button>
        )}
        {integration && (
          <MoreMenu
            items={[
              { id: "vault-sync", label: "Workspace Git backup…", onSelect: () => router.push("/settings#settings-workspace") },
              { id: "settings", label: "Project connections…", onSelect: () => router.push("/settings#settings-connections") },
            ]}
          />
        )}
      </ScreenHead>
      {hasVaultSync && (
        <div className="filter-row" role="group" aria-label="Git view">
          <ViewSwitch
            label="Git view"
            value={gitTab}
            onChange={(next) => setGitTab(next)}
            options={[
              { value: "vault", label: "Workspace Vault Sync" },
              { value: "code", label: "Code Repository" },
            ]}
          />
        </div>
      )}
      {hasVaultSync && gitTab === "vault" ? (
        <FolderRemoteSyncPanel />
      ) : (
        <>
      {loading && !integration && <ScreenLoader status="Loading git history…" />}
      {!loading && !integration && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="git" />}
          title="No repository connected"
          body="Connect the repository your project lives in and this screen lists its branches and commits — so the code behind a result stays a click away from the result."
          action={
            <Button variant="primary" href="/settings">
              Open settings
            </Button>
          }
        />
      )}
      {error && <FormError>{error}</FormError>}
      {notice && <p className="muted" role="status">{notice}</p>}

      {integration && (
        <>
          <div className="card git-hero">
            <span className="git-hero-mark" aria-hidden="true">
              <NavIcon name="git" />
            </span>
            <div className="git-hero-main">
              <p className="git-hero-repo">
                <a href={repoWebUrl(integration)} target="_blank" rel="noreferrer">{repo}</a>
                <span className="status status-done">Connected</span>
              </p>
              <p className="git-hero-sub">
                {repoWebUrl(integration).replace(/^https:\/\//, "")} · tracking {integration.branch}
              </p>
            </div>
            <dl className="git-hero-stats">
              <div><dt>Branches</dt><dd>{branches.length}</dd></div>
              <div><dt>Commits</dt><dd>{commits.length}</dd></div>
              <div><dt>Latest</dt><dd>{commits[0]?.date ? shortDate(commits[0].date) : "—"}</dd></div>
            </dl>
          </div>

          {branches.length > 1 && (
            <div className="filter-row" role="group" aria-label="Branch">
              <Select
                className="filter-select"
                aria-label="Select branch"
                value={branch}
                disabled={loading}
                onChange={(e) => void load(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}{b.name === integration.branch ? " (default)" : ""}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="ghost" onClick={() => void trackBranch()} disabled={loading || tracking || !branch}>
                {tracking ? "Tracking…" : `Track ${branch}`}
              </Button>
            </div>
          )}

          <div className="git-layout">
            <div className="card git-commits">
              <div className="git-card-head">
                <h2>Commits</h2>
                {loading && <ScreenLoader status="Refreshing git history…" showTips={false} compact />}
              </div>
              {commits.length === 0 && !loading ? (
                <EmptyState variant="no-results" body="No commits found on this branch." />
              ) : visibleCommits.length === 0 && !loading ? (
                <EmptyState
                  variant="no-results"
                  body="No commits match your search."
                  action={<ClearFiltersButton onClear={() => setSearch("")} />}
                />
              ) : (
                <ul className="commit-list">
                  {visibleCommits.map((c) => (
                    <li key={c.sha} className="commit-item">
                      <div className="commit-main">
                        <span className="commit-msg">{c.message}</span>
                        <span className="commit-meta">
                          <a className="commit-sha" href={c.url ?? undefined} target="_blank" rel="noreferrer">{c.shortSha}</a>
                          {c.author ? ` ${c.author}` : ""}
                          {c.date ? ` · ${shortDate(c.date)}` : ""}
                        </span>
                      </div>
                      <Button size="sm" onClick={() => void track(c)} disabled={busy}>
                        Track
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <aside className="card git-branches" aria-label="Branches">
              <h2>Branches</h2>
              <ul className="git-branch-list">
                {branches.map((b) => (
                  <li key={b.name}>
                    <RowButton current={b.name === branch} onClick={() => void load(b.name)} disabled={loading}>
                      <span className="git-branch-swatch" aria-hidden="true" />
                      <span className="git-branch-name">{b.name}</span>
                      {b.name === integration.branch && <span className="git-branch-note">default</span>}
                    </RowButton>
                  </li>
                ))}
              </ul>
              <span className="track-branch-btn">
                <Button variant="primary" onClick={() => void trackBranch()} disabled={loading || tracking || !branch}>
                  {tracking ? "Tracking…" : `Track ${branch} as experiment`}
                </Button>
              </span>
              <p className="muted git-branches-note">A tracked branch shows up as an experiment, with its runs.</p>
            </aside>
          </div>
        </>
      )}
        </>
      )}
    </section>
  );
}

/** A commit's time as the list shows it: "2h ago", or "20 Sep 2026" past a week. */
function shortDate(iso: string): string {
  return readyCore().formatRelative(iso, new Date().toISOString(), localOffset(iso)) || iso.slice(0, 10);
}
