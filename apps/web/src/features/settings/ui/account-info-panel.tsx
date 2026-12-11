"use client";

import { ROLE_LABELS, type Role } from "@weaveforge/core";
import { useAuth } from "@/features/auth";
import { useProfile } from "@/features/org/profile";
import { Modal } from "@/components/modal";
import { useState, type ReactNode } from "react";
import { formatError } from "@/lib/format-error";
import { useCapability } from "@/deployment/capabilities";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/button";
import { typedCore } from "@/lib/rust-core";

/** The web app, where labs and sharing are managed. A self-hosted build names its own. */
const WEB_APP_URL = /^https?:\/\//.test(process.env.NEXT_PUBLIC_APP_URL ?? "")
  ? process.env.NEXT_PUBLIC_APP_URL!
  : "https://app.weaveforge.org";

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/** Two letters for the avatar: first and last word of the name, else the email's start. */
function initialsOf(name: string | null | undefined, email: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  const last = words[words.length - 1];
  if (first && last && words.length > 1) return (first.charAt(0) + last.charAt(0)).toUpperCase();
  if (first) return first.slice(0, 2).toUpperCase();
  return (email ?? "?").slice(0, 2).toUpperCase();
}

function labStatus(
  loading: boolean,
  orgSetupComplete: boolean | undefined,
  inLab: boolean,
  labName: string | null,
): string {
  if (loading) return "Loading…";
  if (orgSetupComplete === false) return "Setup pending — create or join a lab";
  if (inLab && labName) return labName;
  return "Standalone — no lab";
}

/** Signed-in account summary for Settings (helps distinguish test accounts). */
/** Avatar, name and email: the Account section's head, and the phone's link into it. */
export function AccountHero({ children }: { children?: ReactNode }) {
  const { user } = useAuth();
  const { profile } = useProfile();
  if (!user) return null;
  const name = profile?.fullName ?? null;
  const email = user.email ?? profile?.email ?? null;
  return (
    <div className="account-hero" data-tag-tone="1">
      <span className="account-avatar" aria-hidden="true">{initialsOf(name, email)}</span>
      <div className="account-hero-text">
        <strong>{name ?? email ?? "—"}</strong>
        {name && email && <span>{email}</span>}
      </div>
      {children}
    </div>
  );
}

export function AccountInfoPanel() {
  const { user, updatePassword, signOut } = useAuth();
  const { profile, memberships, activeOrgId, loading } = useProfile();
  const hasOrgs = useCapability("org");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [idCopied, setIdCopied] = useState(false);

  if (!user) return null;

  const activeMembership =
    memberships.find((m) => m.orgId === activeOrgId)
    ?? memberships.find((m) => m.joinSource === "invite" || m.joinSource === "create")
    ?? null;
  const inLab = typedCore().hasActiveLab(activeOrgId, memberships);
  const ownsOrg = memberships.some((m) => m.joinSource === "create");
  const displayRole = typedCore().resolveDisplayRole(profile?.role ?? "standalone", { inLab, ownsOrg });
  const labName = activeMembership?.orgName ?? null;
  const hasEmailPassword = user.providers.includes("email");

  async function copyId() {
    if (!user) return;
    try {
      await navigator.clipboard.writeText(user.id);
      setIdCopied(true);
    } catch {
      setIdCopied(false);
    }
  }

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React clears currentTarget once the handler awaits.
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("new-password") ?? "");
    const confirmation = String(data.get("confirm-password") ?? "");
    setPasswordError(null);
    setPasswordSuccess(false);
    if (password !== confirmation) {
      setPasswordError("The passwords do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      await updatePassword(password);
      form.reset();
      setPasswordSuccess(true);
    } catch (err) {
      setPasswordError(formatError(err));
    } finally {
      setPasswordBusy(false);
    }
  }

  // Role and Organization are positions inside a lab. A copy with no account
  // is not standalone *within* anything — the concept is absent, and printing
  // "Standalone — no lab" invites the reader to go looking for the lab screen
  // that this copy does not have either.
  const rows: { label: string; value: string; copy?: () => void }[] = [
    // Shown short, copied whole: support asks for the full ID (DA-136).
    { label: "Account ID", value: shortId(user.id), copy: () => void copyId() },
    ...(hasOrgs
      ? [
          {
            label: "Role",
            value: loading ? "Loading…" : ROLE_LABELS[displayRole as Role] ?? displayRole,
          },
          {
            label: "Organization",
            value: labStatus(loading, profile?.orgSetupComplete, inLab, labName),
          },
        ]
      : []),
  ];

  return (
    <div id="settings-account" className="add-form account-info-panel settings-anchor" role="tabpanel" aria-labelledby="settings-tab-account" style={{ marginBottom: "24px" }}>
      <h3 className="settings-group sr-only">Account</h3>
      <AccountHero>
        {!user.providers.includes("local") && (
          <Button onClick={() => void signOut()}>
            Sign out
          </Button>
        )}
      </AccountHero>
      <p className="muted" style={{ margin: "12px 0 0" }}>
        {user.providers.includes("local")
          ? "This copy is working on your computer, with no account. Sign in to add a lab, sharing and another device."
          : hasOrgs
            ? "Signed-in identity — useful when switching between test accounts."
            : <>You are signed in. Labs and sharing are managed from the <a href={WEB_APP_URL} target="_blank" rel="noreferrer">web app</a>.</>}
      </p>
      <section className="account-card" data-tag-tone="3" aria-label="This account">
      <h4 className="account-card-title">This account</h4>
      <dl className="account-info-grid">
        {rows.map(({ label, value, copy }) => (
          <div key={label} className="account-info-row">
            <dt>{label}</dt>
            <dd>
              {value}
              {copy && (
                <span className="account-id-copy">
                  <Button size="sm" aria-label="Copy Account ID" onClick={copy}>
                    {idCopied ? "Copied" : "Copy"}
                  </Button>
                </span>
              )}
            </dd>
          </div>
        ))}
        {/* The password is a row like the others. It used to sit below the
            grid as a lone "Login password" label beside a button, reading as
            a heading for a section that was not there. */}
        {hasEmailPassword && (
          <div className="account-info-row">
            <dt>Password</dt>
            <dd>
              <Button size="sm" onClick={() => { setPasswordError(null); setPasswordSuccess(false); setPasswordOpen(true); }}>
                Change password
              </Button>
            </dd>
          </div>
        )}
      </dl>
      </section>
      {passwordOpen && hasEmailPassword && (
        <Modal title="Change login password" onClose={() => !passwordBusy && setPasswordOpen(false)}>
          <form className="crypto-recovery-modal-content" onSubmit={(event) => void changePassword(event)}>
            <p className="muted">This changes the password used to sign in.</p>
            <label className="field"><span>New password</span><input name="new-password" type="password" autoComplete="new-password" minLength={8} required /></label>
            <label className="field"><span>Retype new password</span><input name="confirm-password" type="password" autoComplete="new-password" minLength={8} required /></label>
            {passwordError && <FormError>{passwordError}</FormError>}
            {passwordSuccess && <p className="success">Your login password was changed.</p>}
            <div className="button-row">
              <Button type="submit" variant="primary" disabled={passwordBusy}>{passwordBusy ? "Saving…" : "Change password"}</Button>
              <Button variant="cancel" onClick={() => setPasswordOpen(false)} disabled={passwordBusy}>Cancel</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
