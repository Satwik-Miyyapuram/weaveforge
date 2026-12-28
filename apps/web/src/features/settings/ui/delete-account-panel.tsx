"use client";

import { useState } from "react";
import { relayUrl } from "@/lib/parts";
import { useAuth } from "@/features/auth";
import { Modal, ModalActions } from "@/components/modal";
import { FormError } from "@/components/form-error";
import { formatError } from "@/lib/format-error";
import { authHeaders } from "@/lib/auth-headers";
import { clearStoredAppearance } from "@/lib/theme/theme";
import { Button } from "@/components/button";

const CONFIRMATION = "DELETE_USER";

/**
 * Signs out and goes home once the server has deleted the account. The session
 * is already gone by then, so a sign-out error is expected and ignored (P2-238).
 */
/** What deleting the account removes, shown on the panel and in its dialog. */
export const DELETE_ACCOUNT_SCOPE =
  "Permanently deletes your account and everything the server holds for it: synced and shared " +
  "items, files, share links, access tokens and your profile. Your workspace folder on this " +
  "computer is not touched.";

export async function leaveDeletedAccount(
  signOut: () => Promise<void>,
  goTo: (href: string) => void = (href) => { window.location.href = href; },
): Promise<void> {
  try {
    await signOut();
  } catch {
    // The account no longer exists; nothing left to sign out of.
  }
  goTo("/");
}

/** Danger zone: permanent account + data deletion (email OTP required). */
export function DeleteAccountPanel() {
  const { user, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [emailHint, setEmailHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function resetModal() {
    setConfirmation("");
    setOtp("");
    setOtpSent(false);
    setEmailHint(null);
    setError(null);
  }

  async function sendOtp() {
    setSendingOtp(true);
    setError(null);
    try {
      const res = await fetch(relayUrl("/api/account/delete-user/otp"), {
        method: "POST",
        headers: await authHeaders({ "Content-Type": "application/json" }),
      });
      const payload = (await res.json()) as { error?: string; emailHint?: string };
      if (!res.ok) throw new Error(payload.error ?? "Could not send confirmation code.");
      setOtpSent(true);
      setEmailHint(payload.emailHint ?? user?.email ?? null);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSendingOtp(false);
    }
  }

  async function handleDelete() {
    if (confirmation !== CONFIRMATION || !otp.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(relayUrl("/api/account/delete-user"), {
        method: "POST",
        headers: await authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ confirmation: CONFIRMATION, otp: otp.trim() }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(payload.error ?? "Deletion failed.");

      clearStoredAppearance();

      await leaveDeletedAccount(signOut);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  const deleteDisabled = busy || sendingOtp || confirmation !== CONFIRMATION || !otp.trim();

  return (
    <div className="add-form delete-account-panel delete-account-panel--danger">
      <h3 className="settings-group">Danger zone</h3>
      <p className="muted">
        {DELETE_ACCOUNT_SCOPE} We email a one-time code to confirm it is you. This cannot be
        undone.
      </p>
      <Button variant="danger"
       
        size="sm"
        onClick={() => {
          resetModal();
          setOpen(true);
        }}
      >
        Delete my account…
      </Button>

      {open && (
        <Modal
          title="Delete account"
          onClose={() => {
            if (busy || sendingOtp) return;
            setOpen(false);
            resetModal();
          }}
        >
          <p className="muted" style={{ marginTop: 0 }}>
            {DELETE_ACCOUNT_SCOPE} First send a code to your account email, then confirm below.
          </p>

          <div className="field">
            <Button
              disabled={busy || sendingOtp}
              onClick={() => void sendOtp()}
            >
              {sendingOtp ? "Sending…" : otpSent ? "Resend code" : "Email me a confirmation code"}
            </Button>
            {otpSent && emailHint && (
              <p className="muted" style={{ marginBottom: 0 }}>
                Code sent to {emailHint}. Enter the 6-digit code (or paste the confirmation link).
              </p>
            )}
          </div>

          <div className="field">
            <label htmlFor="delete-otp">Confirmation code</label>
            <input
              id="delete-otp"
              type="text"
              autoComplete="one-time-code"
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              placeholder="6-digit code or confirmation link"
              disabled={busy}
            />
          </div>

          <div className="field">
            <label htmlFor="delete-confirm">
              Type <strong>{CONFIRMATION}</strong> to confirm
            </label>
            <input
              id="delete-confirm"
              type="text"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
          </div>

          {error && <FormError>{error}</FormError>}
          <ModalActions>
            <Button
              variant="ghost"
              disabled={busy || sendingOtp}
              onClick={() => {
                setOpen(false);
                resetModal();
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deleteDisabled}
              title={deleteDisabled ? "Type the confirmation text and enter the emailed code first" : undefined}
              onClick={() => void handleDelete()}
            >
              {busy ? "Deleting…" : "Delete my account permanently"}
            </Button>
          </ModalActions>
        </Modal>
      )}
    </div>
  );
}
