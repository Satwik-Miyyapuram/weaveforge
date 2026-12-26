"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ConnectionState } from "@/components/connection-state";
import { Popover } from "@/components/popover";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { useProject } from "@/features/projects";
import { type Integration } from "../domain/parts";
import { readyCore } from "@/lib/rust-core";
import { projectSyncDescriptorsForConfig, sharedProviderHint } from "@/integrations/descriptors-resolve";
import type { ProjectSyncDescriptor } from "@/integrations/parts";
import type { MattermostOptions } from "@weaveforge/wasm";
import { formatError } from "@/lib/format-error";
import { FormError } from "@/components/form-error";
import { MattermostSignInControls, useMattermostSignIn } from "./mattermost-sign-in-controls";
import { loadIntegrations } from "./load-integrations";
import { Button } from "@/components/button";
import { MenuItemButton, RowButton, Switch } from "@/components/controls";

export function SyncSettings() {
  const { current } = useProject();
  const descriptors = useMemo(
    () => projectSyncDescriptorsForConfig(getContainer().integrationConfig),
    [],
  );
  const [items, setItems] = useState<Record<string, Integration>>({});
  const empties = useMemo(
    () =>
      Object.fromEntries(
        descriptors.map((d) => [d.provider, readyCore().emptyIntegration(d.provider)]),
      ) as Record<string, Integration>,
    [descriptors],
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!current || descriptors.length === 0) return;
    const mine = ++loadSeqRef.current;
    setLoading(true);
    const store = getContainer().sync.integrations;
    const providers = [...new Set(descriptors.map((d) => d.provider))];
    const { items: loaded, error } = await loadIntegrations((p) => store.get(current.id, p), providers);
    if (!mountedRef.current || mine !== loadSeqRef.current) return;
    setItems(loaded);
    setLoadError(error);
    setLoading(false);
  }, [current, descriptors]);

  useEffect(() => { void load(); }, [load]);

  if (!current || descriptors.length === 0) return null;

  return (
    <div className="settings-block">
      <h3 className="settings-group">Connections — {current.name}</h3>
      <p className="muted">Version this project&rsquo;s work to git and post plan updates. Choose a service to set it up; its token is kept with this project only.</p>
      {loading ? (
        <ScreenLoader status="Loading connections…" compact showTips={false} />
      ) : loadError ? (
        <FormError>{loadError}</FormError>
      ) : (
        <div className="integration-list">
          {descriptors.map((d) => (
            <IntegrationRow
              key={d.id}
              descriptor={d}
              allDescriptors={descriptors}
              value={items[d.provider] ?? empties[d.provider]!}
              projectId={current.id}
              onChange={(v) => setItems((s) => ({ ...s, [d.provider]: v }))}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The connection fields to ask for. Mattermost sign-in brings its own token,
 * so in that mode only the server URL and channel are asked for.
 */
export function fieldsShown<F extends { key: string }>(fields: readonly F[], mattermostSignIn: boolean): F[] {
  return fields.filter((field) => readyCore().syncFieldShown(field.key, mattermostSignIn));
}

function IntegrationRow({
  descriptor,
  allDescriptors,
  value,
  projectId,
  onChange,
}: {
  descriptor: ProjectSyncDescriptor;
  allDescriptors: readonly ProjectSyncDescriptor[];
  value: Integration;
  projectId: string;
  onChange: (v: Integration) => void;
}) {
  const fieldIdPrefix = useId();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isMattermost = descriptor.provider === "mattermost";
  const [signIn, chooseSignIn] = useMattermostSignIn(projectId, Boolean(value.token));

  const connected =
    descriptor.provider === "mattermost"
      ? readyCore().mattermostConnectionReady(value)
      : readyCore().gitConnectionReady(value);
  const parts = descriptor.title.split("—").map((s) => s.trim());
  const name = parts[0] ?? descriptor.title;
  const tagline = parts[1];
  const sharedHint = sharedProviderHint(descriptor, allDescriptors);

  function patch(p: Partial<Integration>) {
    onChange({ ...value, ...p });
    setSaved(false);
  }

  async function save(next: Integration = value, close = true) {
    setSaving(true);
    setError(null);
    try {
      await getContainer().sync.integrations.save(projectId, next);
      if (next !== value) onChange(next);
      setSaved(true);
      if (close) setOpen(false);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="integration-item">
        <RowButton onClick={() => setOpen(true)}>
          <span className="integration-logo" style={{ background: descriptor.color }} />
          <span className="integration-main">
            <strong>{name}</strong>
            <span className="muted">{tagline || descriptor.description}</span>
          </span>
          <ConnectionState connected={connected} />
        </RowButton>
      </div>

      {open && (
        <Modal title={name} onClose={() => setOpen(false)}>
          <div className="add-form">
            <p className="muted" style={{ marginTop: 0 }}>{descriptor.description}</p>
            {sharedHint && <p className="muted">{sharedHint}</p>}
            <div className="integration-enable">
              <span>Enabled</span>
              <Switch checked={value.enabled} label="Enabled"
                onChange={(on) => patch({ enabled: on })} />
            </div>
            {isMattermost && (
              <MattermostSignInControls
                value={value}
                signIn={signIn}
                onChooseSignIn={chooseSignIn}
                onToken={(token) => save({ ...value, token, repo: value.repo?.trim() }, false)}
              />
            )}
            {fieldsShown(descriptor.fields, isMattermost && signIn)
              .map((field) => {
                const inputId = `${fieldIdPrefix}-${field.key}`;
                return (
                  <div className="field" key={field.key}>
                    <label htmlFor={inputId}>{field.label}</label>
                    <input
                      id={inputId}
                      type={field.type}
                      value={value[field.key] ?? ""}
                      onChange={(e) => patch({ [field.key]: e.target.value })}
                      placeholder={field.placeholder}
                      autoComplete="off"
                    />
                  </div>
                );
              })}
            {descriptor.provider === "mattermost" && (
              <MattermostEventControls value={value} onChange={patch} onError={setError} />
            )}
            {error && <FormError>{error}</FormError>}
            {saved && <p className="muted">Saved.</p>}
            <Button variant="primary" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save connection"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** Which events post, and to which channel. Nothing posts until an event is switched on. */
function MattermostEventControls({
  value,
  onChange,
  onError,
}: {
  value: Integration;
  onChange: (p: Partial<Integration>) => void;
  onError: (e: string | null) => void;
}) {
  const opts = readyCore().mattermostOptions(value);
  const onCount = readyCore().mattermostEvents().filter((e) => opts.events[e.id] === true).length;
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<string | null>(null);

  function set(next: Partial<MattermostOptions>) {
    onChange({ options: { ...opts, ...next } });
    setTested(null);
  }

  async function test() {
    setTesting(true);
    onError(null);
    setTested(null);
    try {
      const channels = await getContainer().sync.testMattermost(value);
      setTested(
        channels.length === 0
          ? "Nothing is switched on, so nothing was sent."
          : `Test sent to ${channels.length} channel${channels.length === 1 ? "" : "s"}.`,
      );
    } catch (err) {
      onError(formatError(err));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="mm-events">
      <strong>What gets posted</strong>
      <p className="muted" style={{ margin: 0 }}>Nothing is posted until you switch an event on.</p>
      <div className="integration-enable">
        <span>Use the same channel for everything</span>
        <Switch checked={opts.sameChannel} label="Use the same channel for everything"
          onChange={(on) => set({ sameChannel: on })} />
      </div>
      <div className="integration-enable">
        <span>Events</span>
        <Popover label={onCount === 0 ? "None" : `${onCount} on`} ariaLabel="Events to post" align="right" portal>
          <div className="mm-event-menu">
            {readyCore().mattermostEvents().map((e) => {
              const on = opts.events[e.id] === true;
              return (
                <MenuItemButton
                  kind="checkbox"
                  checked={on}
                  key={e.id}
                  onClick={() => set({ events: { ...opts.events, [e.id]: !on } })}
                >
                  <span className={`ms-check${on ? " on" : ""}`} aria-hidden />
                  <span>
                    {e.label}
                    <span className="muted mm-event-hint">{e.hint}</span>
                  </span>
                </MenuItemButton>
              );
            })}
          </div>
        </Popover>
      </div>
      {!opts.sameChannel &&
        readyCore().mattermostEvents().filter((e) => opts.events[e.id] === true).map((e) => (
          <div className="field" key={e.id}>
            <label htmlFor={`mm-ch-${e.id}`}>{e.label} channel ID</label>
            <input
              id={`mm-ch-${e.id}`}
              type="text"
              value={opts.channels[e.id] ?? ""}
              onChange={(ev) => set({ channels: { ...opts.channels, [e.id]: ev.target.value } })}
              placeholder="Blank = default channel"
              autoComplete="off"
            />
          </div>
        ))}
      <Button variant="ghost" onClick={() => void test()} disabled={testing}>
        {testing ? "Sending…" : "Send test message"}
      </Button>
      {tested && <p className="muted" style={{ margin: 0 }}>{tested}</p>}
    </div>
  );
}
