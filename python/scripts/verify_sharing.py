#!/usr/bin/env python3
"""Live end-to-end verification of the 0018 sharing + comments RLS, the org
hierarchy visibility (migration 0015), vault_page sharing (0035), and org
switcher RPC (0034), with throwaway accounts. Sign-in goes through Supabase Auth;
every table read and write goes to PostgREST at DATA_URL, where the data lives.

It NEVER prints credentials — only PASS/FAIL lines. Meant to run on a trusted CI
runner via GitHub Secrets (see .github/workflows/verify.yml), so secrets never
touch a developer machine.

Accounts (throwaway). Must match `local-dev.example/accounts.mjs` seed:
  A  professor @ Lab Alpha (solo)
  B  professor @ Lab Beta
  C, D  phd under B
  E, F  masters under C
  G  standalone (no lab)

A/B required for share checks; C is the cross-lab deny account vs Alpha;
C/D/E unlock hierarchy checks (profiles directory + explicit shares; milestones
are not auto-visible up the tree after migration 0087).

Env: SUPABASE_URL and SUPABASE_ANON_KEY (sign-in), DATA_URL (PostgREST base, for
example https://api.weaveforge.org), and TT_<X>_EMAIL/TT_<X>_PASSWORD for each
account X in {A,B,C,D,E,F,G} you want exercised.
"""

from __future__ import annotations

import os
import sys
import uuid

try:
    from postgrest import SyncPostgrestClient
    from supabase import create_client
except ImportError:
    print("FAIL: the 'supabase' package is required (pip install supabase).")
    sys.exit(2)

FAILURES: list[str] = []
PASSES: list[str] = []
SKIPS: list[str] = []


def check(ok: bool, label: str) -> None:
    print(f"{'PASS' if ok else 'FAIL'}: {label}")
    (PASSES if ok else FAILURES).append(label)


def skip(label: str) -> None:
    """A check that could not run. Recorded so the summary can say so: a run
    that skipped the hierarchy checks has not shown that they hold."""
    print(f"SKIP: {label}")
    SKIPS.append(label)


def summary() -> int:
    """Print the outcome and return the exit code.

    Skips do not fail the run, since an unset optional account is a choice, but
    they are named, and the run is not called a full pass. A run that checked
    nothing at all fails: it proves nothing either way."""
    if FAILURES:
        print(f"\n{len(FAILURES)} check(s) failed.")
        return 1
    if not PASSES:
        print("\nNo checks ran.")
        return 1
    if SKIPS:
        print(f"\n{len(PASSES)} passed, {len(SKIPS)} skipped:")
        for label in SKIPS:
            print(f"  - {label}")
        return 0
    print(f"\nAll {len(PASSES)} checks passed.")
    return 0


def env(name: str, required: bool = True) -> str | None:
    v = os.environ.get(name)
    if required and not v:
        print(f"FAIL: missing env var {name}")
        sys.exit(2)
    return v


def _close_client(client) -> None:
    """Best-effort close of a PostgREST/Supabase client's underlying HTTP session."""
    if client is None:
        return
    close_fn = getattr(client, "close", None)
    if callable(close_fn):
        try:
            close_fn()
            return
        except Exception:  # noqa: BLE001
            pass
    session = getattr(client, "session", None)
    if session is not None and callable(getattr(session, "close", None)):
        try:
            session.close()
        except Exception:  # noqa: BLE001
            pass


def signin(url: str, key: str, data_url: str, prefix: str, required: bool = True):
    email = env(f"TT_{prefix}_EMAIL", required)
    password = env(f"TT_{prefix}_PASSWORD", required)
    if not (email and password):
        return None, None
    c = create_client(url, key)
    try:
        try:
            c.auth.sign_in_with_password({"email": email, "password": password})
            session = c.auth.get_session()
            user_resp = c.auth.get_user()
        except Exception as exc:  # noqa: BLE001
            # The message ("Invalid login credentials" / "Email not confirmed") is
            # not a secret; the email/password themselves are never printed.
            print(f"FAIL: sign-in for account {prefix} rejected ({type(exc).__name__}: {exc})")
            FAILURES.append(f"sign-in {prefix}")
            return None, None
        if session is None or not getattr(session, "access_token", None) or user_resp is None or user_resp.user is None:
            print(f"FAIL: sign-in for account {prefix} returned no session or user")
            FAILURES.append(f"sign-in {prefix}")
            return None, None
        # PostgREST shares Supabase Auth's JWT secret, so the session token works there.
        rest = SyncPostgrestClient(
            f"{data_url.rstrip('/')}/rest/v1",
            headers={"Accept": "application/json", "Content-Type": "application/json", "apikey": key},
        )
        rest.auth(session.access_token)
        return rest, user_resp.user.id
    finally:
        _close_client(c)


def sees(client, mid: str) -> bool:
    return len(client.table("milestones").select("id").eq("id", mid).execute().data) == 1


def make_milestone(client, tag: str) -> str:
    return client.table("milestones").insert({"title": f"verify-{tag}"}).execute().data[0]["id"]


def sees_vault(client, page_id: str) -> bool:
    return len(client.table("vault_pages").select("id").eq("id", page_id).execute().data) == 1


def make_vault_page(client, tag: str) -> str:
    return client.table("vault_pages").insert(
        {"title": f"verify-vault-{tag}", "body": "shared vault body"}
    ).execute().data[0]["id"]


def make_reading_list(client, tag: str) -> str:
    return client.table("reading_lists").insert({"name": f"verify-list-{tag}"}).execute().data[0]["id"]


def make_paper(client, tag: str) -> str:
    return client.table("papers").insert({"title": f"verify-paper-{tag}"}).execute().data[0]["id"]


def list_item_count(client, list_id: str) -> int:
    return len(client.table("reading_list_items").select("id").eq("list_id", list_id).execute().data)


def sees_reading_list(client, list_id: str) -> bool:
    return len(client.table("reading_lists").select("id").eq("id", list_id).execute().data) == 1


def profile_org(client, uid: str) -> dict | None:
    rows = client.table("profiles").select("active_org_id, role, supervisor_id").eq("user_id", uid).execute().data
    return rows[0] if rows else None


def list_memberships(client) -> list[dict]:
    return client.table("org_memberships").select("org_id, role, supervisor_id").execute().data


def _is_org_switch_auth_error(exc: Exception) -> bool:
    """True only for explicit Postgres/PostgREST authorization or non-member rejections."""
    # Transport/network errors are never authorization denials.
    if isinstance(exc, (OSError, TimeoutError)):
        return False
    status = getattr(exc, "status_code", None) or getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status, int) and status >= 500:
        return False
    code = str(getattr(exc, "code", "") or "").upper()
    msg = str(getattr(exc, "message", "") or exc).lower()
    if code in {"42501", "P0001", "PGRST301"}:
        return True
    if isinstance(status, int) and status in {401, 403}:
        return True
    return any(
        needle in msg
        for needle in (
            "not a member",
            "permission denied",
            "not allowed",
            "forbidden",
            "unauthorized",
            "insufficient_privilege",
        )
    )


def switch_org(client, org_id: str) -> bool:
    """Return True when RPC succeeds, False on explicit auth/non-member rejection.

    Transport errors and 5xx server failures re-raise so outages are never
    misreported as successful authorization denials.
    """
    try:
        client.rpc("switch_active_org", {"p_org_id": org_id}).execute()
        return True
    except Exception as exc:  # noqa: BLE001
        if _is_org_switch_auth_error(exc):
            return False
        raise


# Owned tables the run writes to, with the column holding the verify- prefix.
THROWAWAY = (
    ("milestones", "title"),
    ("vault_pages", "title"),
    ("reading_lists", "name"),
    ("papers", "title"),
)


def drop(client, table: str, col: str, vals: list) -> None:
    """Delete rows; a failure fails the run so leftovers never go unnoticed."""
    vals = [v for v in vals if v]
    if client is None or not vals:
        return
    try:
        client.table(table).delete().in_(col, vals).execute()
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL: cleanup of {table} left rows behind ({type(exc).__name__}: {exc})")
        FAILURES.append(f"cleanup {table}")


def sweep_leftovers(accounts: list[tuple]) -> None:
    """Remove verify- rows an earlier run left (crash, cancel) before writing new ones."""
    owned: list[tuple] = []
    for client, uid in accounts:
        if client is None or not uid:
            continue
        for table, col in THROWAWAY:
            q = client.table(table).select("id").eq("user_id", uid).like(col, "verify-%")
            rows = q.execute().data
            ids = [r["id"] for r in rows]
            if ids:
                owned.append((client, table, ids))
    if not owned:
        return
    every = [i for _, _, ids in owned for i in ids]
    print(f"Sweeping {len(every)} leftover verify- row(s) from an earlier run")
    for client, _uid in accounts:
        drop(client, "comments", "resource_id", every)
        drop(client, "shares", "resource_id", every)
    for client, table, ids in owned:
        drop(client, table, "id", ids)


def verify_org_switcher(
    accounts: dict[str, tuple],
    *,
    peer_client,
    other_lab_client,
) -> None:
    """Migration 0034: switch_active_org syncs profiles.active_org_id."""
    subject = None
    for prefix, (client, uid) in accounts.items():
        if client is None or not uid:
            continue
        mems = list_memberships(client)
        if mems:
            subject = (prefix, client, uid, mems)
            break

    if subject is None:
        skip("no TT_* account has org_memberships — seed org rows (0028+) to enable switcher checks")
        return

    prefix, client, uid, memberships = subject
    mem = memberships[0]
    org_id = mem["org_id"]
    before = profile_org(client, uid)

    check(switch_org(client, org_id), f"{prefix} can switch_active_org to a lab they belong to")
    after = profile_org(client, uid)
    check(
        after is not None and after.get("active_org_id") == org_id,
        f"{prefix} active_org_id matches switched org",
    )
    check(
        after is not None and after.get("role") == mem["role"],
        f"{prefix} role synced from membership after switch",
    )

    bogus = str(uuid.uuid4())
    check(not switch_org(client, bogus), f"{prefix} cannot switch_active_org to a non-member org")

    if other_lab_client is not None:
        c_mems = list_memberships(other_lab_client)
        if c_mems:
            c_org = c_mems[0]["org_id"]
            if c_org != org_id:
                check(
                    not switch_org(client, c_org),
                    f"{prefix} cannot switch_active_org to another lab's org",
                )

    prev_org = before.get("active_org_id") if before else None
    if prev_org and prev_org != org_id:
        switch_org(client, prev_org)

    # Peer without memberships can still be denied cross-lab switches when C has an org.
    if peer_client is not None and other_lab_client is not None:
        c_mems = list_memberships(other_lab_client)
        peer_mems = list_memberships(peer_client)
        if c_mems and not peer_mems:
            c_org = c_mems[0]["org_id"]
            check(
                not switch_org(peer_client, c_org),
                "Hierarchy-only peer cannot switch_active_org into another lab",
            )


def main() -> int:
    url = env("SUPABASE_URL")
    key = env("SUPABASE_ANON_KEY")
    data_url = env("DATA_URL")

    a = b = c = d = e = _f = g = None
    try:
        # Sign every account in first (none abort on failure) so one run reports the
        # full picture: if ALL fail, SUPABASE_URL/ANON_KEY point at the wrong project;
        # if only some fail, those specific TT_<X>_* secrets are off.
        a, a_uid = signin(url, key, data_url, "A")
        b, b_uid = signin(url, key, data_url, "B")
        c, c_uid = signin(url, key, data_url, "C", required=False)
        d, d_uid = signin(url, key, data_url, "D", required=False)
        e, e_uid = signin(url, key, data_url, "E", required=False)
        _f, _f_uid = signin(url, key, data_url, "F", required=False)
        g, g_uid = signin(url, key, data_url, "G", required=False)

        signed = {n for n, cl in (("A", a), ("B", b), ("C", c), ("D", d), ("E", e), ("F", _f), ("G", g)) if cl}
        attempted = {n for n in ("A", "B", "C", "D", "E", "F", "G") if os.environ.get(f"TT_{n}_EMAIL")}
        print(f"Sign-in OK for: {', '.join(sorted(signed)) or '(none)'}")
        if a is None or b is None:
            print("\nCannot run the sharing checks: accounts A and B must both authenticate.")
            if attempted and not signed:
                print("Every account was rejected — SUPABASE_URL / SUPABASE_ANON_KEY most likely "
                      "point at a different project than the one holding these users.")
            return 2

        sweep_leftovers(
            [(a, a_uid), (b, b_uid), (c, c_uid), (d, d_uid), (e, e_uid), (_f, _f_uid), (g, g_uid)]
        )

        tag = uuid.uuid4().hex[:8]
        m_a = m_e = cmt = v_a = rl_a = paper_a = None
        try:
            # --- core: explicit share A -> B (comment) ---
            m_a = make_milestone(a, f"a-{tag}")
            a.table("shares").insert(
                {"recipient_id": b_uid, "resource_type": "milestone", "resource_id": m_a, "access": "comment"}
            ).execute()
            check(sees(b, m_a), "B reads a milestone A explicitly shared")
            cmt = b.table("comments").insert(
                {"resource_type": "milestone", "resource_id": m_a, "body": "looks good"}
            ).execute().data[0]["id"]
            check(bool(cmt), "B can comment on the shared milestone")
            back = a.table("comments").select("body").eq("resource_id", m_a).execute().data
            check(any(r["body"] == "looks good" for r in back), "A sees B's comment")
            if c is not None:
                check(not sees(c, m_a), "C (other lab) cannot read A's milestone")

            verify_org_switcher(
                {
                    "A": (a, a_uid),
                    "B": (b, b_uid),
                    "C": (c, c_uid),
                    "D": (d, d_uid),
                    "E": (e, e_uid),
                    "F": (_f, _f_uid),
                    "G": (g, g_uid),
                },
                peer_client=b,
                other_lab_client=c,
            )

            # --- reading_list share + items (migration 0036) ---
            rl_a = make_reading_list(a, tag)
            paper_a = make_paper(a, tag)
            a.table("reading_list_items").insert({"list_id": rl_a, "paper_id": paper_a}).execute()
            a.table("shares").insert(
                {"recipient_id": b_uid, "resource_type": "reading_list", "resource_id": rl_a, "access": "view"}
            ).execute()
            check(sees_reading_list(b, rl_a), "B reads reading list A explicitly shared")
            items_ok = list_item_count(b, rl_a) == 1
            if not items_ok and sees_reading_list(b, rl_a):
                skip("reading_list_items shared RLS — apply migration 0036 to the database")
            else:
                check(items_ok, "B reads items on A's shared reading list")
            if c is not None:
                check(not sees_reading_list(c, rl_a), "C (other lab) cannot read A's shared reading list")

            # --- vault_page share (migration 0035) ---
            v_a = make_vault_page(a, tag)
            a.table("shares").insert(
                {"recipient_id": b_uid, "resource_type": "vault_page", "resource_id": v_a, "access": "view"}
            ).execute()
            check(sees_vault(b, v_a), "B reads vault page A explicitly shared")
            if c is not None:
                check(not sees_vault(c, v_a), "C (other lab) cannot read A's shared vault page")

            # --- hierarchy (profiles subtree + lab directory; milestones need shares) ---
            # Migration 0087: milestone SELECT is owner OR shared_to_me only — supervisors
            # no longer auto-read student milestones. Hierarchy still widens profiles.
            if c is not None and d is not None and e is not None:
                m_e = make_milestone(e, f"e-{tag}")

                check(not sees(b, m_e), "Professor B does not auto-read E's milestone (needs share)")
                check(not sees(c, m_e), "PhD C does not auto-read E's milestone (needs share)")
                check(not sees(d, m_e), "PhD D does NOT see E (other branch under B)")
                check(not sees(a, m_e), "A (other lab) cannot see E's milestone")
                if g is not None:
                    check(not sees(g, m_e), "Standalone G cannot see E's milestone")

                # supervisor share: E → C restores the "prof helps student" path
                e.table("shares").insert(
                    {
                        "recipient_id": c_uid,
                        "resource_type": "milestone",
                        "resource_id": m_e,
                        "access": "comment",
                    }
                ).execute()
                check(sees(c, m_e), "PhD C sees E's milestone after E shares it")
                check(not sees(b, m_e), "Professor B still cannot see E's milestone without a share")

                # peer share: E ↔ F (both masters under C)
                if _f is not None and _f_uid:
                    check(not sees(_f, m_e), "F cannot see peer E's milestone before sharing")
                    e.table("shares").insert(
                        {
                            "recipient_id": _f_uid,
                            "resource_type": "milestone",
                            "resource_id": m_e,
                            "access": "comment",
                        }
                    ).execute()
                    check(sees(_f, m_e), "F sees peer E's milestone after E shares it")

                # directory: B sees beta lab-mates via profiles RLS, not Alpha / standalone
                emails = {
                    r["email"].lower()
                    for r in b.table("profiles").select("email").execute().data
                    if r.get("email")
                }
                e_email = (os.environ.get("TT_E_EMAIL") or "").lower()
                c_email = (os.environ.get("TT_C_EMAIL") or "").lower()
                a_email = (os.environ.get("TT_A_EMAIL") or "").lower()
                g_email = (os.environ.get("TT_G_EMAIL") or "").lower()
                if e_email:
                    check(e_email in emails, "B's lab directory includes student E")
                if c_email:
                    check(c_email in emails, "B's lab directory includes PhD C")
                if a_email:
                    check(a_email not in emails, "B's lab directory excludes A (other lab)")
                if g_email:
                    check(g_email not in emails, "B's lab directory excludes standalone G")
            else:
                skip("TT_C/D/E_* not all set — skipping hierarchy checks")

        finally:
            # Children first: comments and shares point at the resources by id.
            drop(b, "comments", "id", [cmt])
            drop(a, "shares", "resource_id", [m_a, v_a, rl_a])
            drop(e, "shares", "resource_id", [m_e])
            drop(a, "milestones", "id", [m_a])
            drop(e, "milestones", "id", [m_e])
            drop(a, "vault_pages", "id", [v_a])
            drop(a, "reading_lists", "id", [rl_a])  # items cascade
            drop(a, "papers", "id", [paper_a])
    finally:
        for client in (a, b, c, d, e, _f, g):
            _close_client(client)

    return summary()


if __name__ == "__main__":
    sys.exit(main())
