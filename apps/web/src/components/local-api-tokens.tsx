"use client";

import { formatError } from "@/lib/format-error";
import { useCopyFeedback } from "@/lib/hooks/use-copy-feedback";
import { localOffset } from "@/lib/parts-1";
import { readyCore } from "@/lib/rust-core";
import { localIsoDate } from "@weaveforge/core";
import { useEffect, useId, useState } from "react";
import {
  desktop,
  type DesktopLocalApi,
  type DesktopLocalApiPermission,
} from "@/lib/desktop/desktop-bridge";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/select";
import { DatePicker } from "@/components/date-picker";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/button";
import { Field } from "@/components/field";
import { Table } from "@/components/table";

const MAX_TOKENS = 5;
const EXPIRY_CHOICES = [
  { id: "1d", label: "1 day", days: 1 },
  { id: "7d", label: "7 days", days: 7 },
  { id: "30d", label: "30 days", days: 30 },
  { id: "180d", label: "6 months", days: 180 },
  { id: "never", label: "No expiry", days: null },
  { id: "custom", label: "Custom date…", days: null },
] as const;
type ExpiryId = (typeof EXPIRY_CHOICES)[number]["id"];

const PERMISSION_GROUPS: {
  title: string;
  items: { id: DesktopLocalApiPermission; label: string }[];
}[] = [
  {
    title: "Experiments",
    items: [
      { id: "experiments", label: "Log runs, curves and figures (Python SDK)" },
    ],
  },
  {
    title: "Notes, for other notes apps",
    items: [
      { id: "rest:read", label: "Read and search Notes" },
      { id: "rest:write", label: "Write and delete Notes" },
    ],
  },
  {
    title: "AI clients",
    items: [
      { id: "mcp:read", label: "Read and search the workspace" },
      { id: "mcp:suggest", label: "Leave drafts for you to approve" },
    ],
  },
];

export const PERMISSION_LABEL: Record<DesktopLocalApiPermission, string> = {
  experiments: "Experiments",
  "rest:read": "Notes read",
  "rest:write": "Notes write",
  "mcp:read": "MCP read",
  "mcp:suggest": "MCP drafts",
};

function expiryFor(id: ExpiryId, custom: string): string | null | "invalid" {
  if (id === "never") return null;
  if (id === "custom") {
    // End of the chosen day, local time.
    const at = custom ? new Date(`${custom}T23:59:59`).getTime() : NaN;
    return at > Date.now() ? new Date(at).toISOString() : "invalid";
  }
  const days = EXPIRY_CHOICES.find((c) => c.id === id)?.days ?? 30;
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/**
 * The earliest custom expiry day, tomorrow, as the local `YYYY-MM-DD` the date
 * picker and `expiryFor` both read. A UTC date would be a day ahead in the
 * evening west of UTC and disable tomorrow.
 */
export function customExpiryMin(now: Date = new Date()): string {
  return localIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

export function sdkEnvLines(token: string, url: string): string {
  return `export WEAVEFORGE_TOKEN=${token}
export WEAVEFORGE_API_URL=${url}
export WEAVEFORGE_PROJECT="<project name>"`;
}

/** The desktop's local API state, or null off desktop / on an older shell. */
export function useLocalApiState() {
  const [state, setState] = useState<DesktopLocalApi | null>(null);
  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return;
    let live = true;
    void bridge
      .localApiState()
      .then((value) => {
        if (live) setState(value);
      })
      .catch(() => {
        // An older shell without the channel: nothing to show.
      });
    return () => {
      live = false;
    };
  }, []);
  return [state, setState] as const;
}

function when(iso: string | null): string {
  if (!iso) return "Never";
  const at = Date.parse(iso);
  return at <= 0
    ? "—"
    : readyCore().formatDate(iso, localOffset(iso));
}

/**
 * Create a token. Its value shows here once; only a hash is kept, so it can
 * never be copied again.
 */
export function LocalApiTokenCreate({
  state,
  onChange,
  permissions: fixed,
}: {
  state: DesktopLocalApi;
  onChange: (next: DesktopLocalApi) => void;
  /** Fixes the permissions and hides the picker (the Experiments modal). */
  permissions?: DesktopLocalApiPermission[];
}) {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const permsId = useId();
  const [picked, setPicked] = useState<DesktopLocalApiPermission[]>(
    fixed ?? ["experiments"],
  );
  const [expiry, setExpiry] = useState<ExpiryId>("30d");
  const [customDate, setCustomDate] = useState("");
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(
    null,
  );
  const { copiedKey: copied, copy: copyWithFeedback } = useCopyFeedback(1200);
  const [error, setError] = useState<string | null>(null);
  const count = state.tokens?.length ?? 0;

  const create = async () => {
    const bridge = desktop();
    if (!bridge) return;
    const permissions = fixed ?? picked;
    if (!permissions.length) return setError("Pick at least one permission.");
    const expiresAt = expiryFor(expiry, customDate);
    if (expiresAt === "invalid")
      return setError("Pick a custom expiry date in the future.");
    setBusy(true);
    setError(null);
    try {
      let next = state;
      if (!next.enabled) next = await bridge.setLocalApi(true);
      next = await bridge.createLocalApiToken({
        name: name.trim() || undefined,
        permissions,
        expiresAt,
      });
      const made = next.tokens?.find((t) => t.id === next.issued?.id);
      if (next.issued)
        setIssued({ name: made?.name ?? "Token", token: next.issued.token });
      const { issued: _drop, ...rest } = next;
      onChange(rest);
      setName("");
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = (key: string, value: string) =>
    copyWithFeedback(key, value, (err) => setError(`Copying was blocked. (${formatError(err)})`));

  return (
    <div className="local-api-tokens">
      {error && <FormError>{error}</FormError>}
      {issued && (
        <div className="card add-form" role="status">
          <strong>
            {issued.name} created. Copy it now — it will not be shown again.
          </strong>
          <div className="ai-connection-value" style={{ flexWrap: "wrap" }}>
            <code
              style={{ wordBreak: "break-all", minWidth: 0, flex: "1 1 12rem" }}
            >
              {issued.token}
            </code>
            <Button
              onClick={() => void copy("t", issued.token)}
            >
              {copied === "t" ? "Copied" : "Copy"}
            </Button>
            <Button
              onClick={() =>
                void copy("e", sdkEnvLines(issued.token, state.url))
              }
            >
              {copied === "e" ? "Copied" : "Copy env lines"}
            </Button>
            <Button
              onClick={() => setIssued(null)}
            >
              Done
            </Button>
          </div>
        </div>
      )}
      {count >= MAX_TOKENS ? (
        <small className="muted">
          All five tokens are in use.
        </small>
      ) : (
        <form
          className="add-form token-form"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <Field label="Name">
            <input
              type="text"
              placeholder="e.g. lab GPU box"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Expires">
            <Select value={expiry} onChange={(e) => setExpiry(e.target.value as ExpiryId)}>
              {EXPIRY_CHOICES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          {expiry === "custom" && (
            <Field label="Expiry date">
              <DatePicker value={customDate} min={customExpiryMin()} onChange={setCustomDate} />
            </Field>
          )}
          {!fixed && (
            <div className="token-permissions" role="group" aria-labelledby={permsId}>
              <span id={permsId} className="token-permissions-label">
                Permissions
              </span>
              {PERMISSION_GROUPS.map((g) => (
                <div key={g.title}>
                  <small className="muted">{g.title}</small>
                  {g.items.map((item) => (
                    <label key={item.id} className="field-inline">
                      <input className="wf-check"
                        type="checkbox"
                        checked={picked.includes(item.id)}
                        onChange={(e) =>
                          setPicked((prev) =>
                            e.target.checked
                              ? [...prev, item.id]
                              : prev.filter((p) => p !== item.id),
                          )
                        }
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
          <div>
            <Button type="submit" variant="primary" disabled={busy}>
              Create token
            </Button>
          </div>
        </form>
      )}
      <small className="muted">
        {count} of {MAX_TOKENS} tokens in use. This computer keeps five at most; revoke one to make another.{" "}
        {fixed &&
          `This token can only do: ${fixed.map((p) => PERMISSION_LABEL[p]).join(", ")}.`}
      </small>
    </div>
  );
}

/** Every token: name, permissions, created, expiry, revoke. Values are never shown. */
export function LocalApiTokenTable({
  state,
  onChange,
}: {
  state: DesktopLocalApi;
  onChange: (next: DesktopLocalApi) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tokens = state.tokens ?? [];
  const hasExpiries = tokens.some((t) => Boolean(t.expiresAt));
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    if (!hasExpiries) return;
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [hasExpiries]);

  const [pending, setPending] = useState<{ id: string; name: string } | null>(null);

  const revoke = async (id: string) => {
    const bridge = desktop();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      onChange(await bridge.revokeLocalApiToken(id));
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  return (
    <>
      {error && <FormError>{error}</FormError>}
      <Table
        empty="No tokens yet."
        head={
          <>
            <th>Name</th>
            <th>Permissions</th>
            <th>Created</th>
            <th>Expires</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </>
        }
      >
            {tokens.map((t) => {
              const expired = now > 0 && !!t.expiresAt && Date.parse(t.expiresAt) <= now;
              return (
                <tr key={t.id}>
                  <td>
                    {t.name} <code className="muted">{t.prefix}…</code>
                  </td>
                  <td>
                    {t.permissions.map((p) => PERMISSION_LABEL[p]).join(", ")}
                  </td>
                  <td>{when(t.createdAt)}</td>
                  <td>
                    {expired
                      ? `Expired ${when(t.expiresAt)}`
                      : when(t.expiresAt)}
                  </td>
                  <td>
                    <Button
                      disabled={busy}
                      onClick={() => setPending({ id: t.id, name: t.name })}
                    >
                      Revoke
                    </Button>
                  </td>
                </tr>
              );
            })}
      </Table>
      {pending && (
        <ConfirmDialog
          title={`Revoke "${pending.name}"?`}
          body="Scripts using it stop working."
          confirmLabel="Revoke"
          danger
          busy={busy}
          onConfirm={() => void revoke(pending.id)}
          onClose={() => setPending(null)}
        />
      )}
    </>
  );
}
