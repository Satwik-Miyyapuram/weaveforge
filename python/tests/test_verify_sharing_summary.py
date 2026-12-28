"""verify_sharing.py reports skipped checks instead of calling the run a pass (43-11)."""

import importlib.util
import sys
import types
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "verify_sharing.py"


@pytest.fixture
def vs(monkeypatch):
    # The script needs the supabase client at import; the summary does not.
    for name, attr in (("postgrest", "SyncPostgrestClient"), ("supabase", "create_client")):
        module = types.ModuleType(name)
        setattr(module, attr, object)
        monkeypatch.setitem(sys.modules, name, module)
    spec = importlib.util.spec_from_file_location("verify_sharing_under_test", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_every_check_passing_with_nothing_skipped_is_a_pass(vs, capsys):
    vs.check(True, "one")
    vs.check(True, "two")
    assert vs.summary() == 0
    assert "All 2 checks passed." in capsys.readouterr().out


def test_a_failure_fails_the_run(vs):
    vs.check(True, "one")
    vs.check(False, "two")
    vs.skip("three")
    assert vs.summary() == 1


def test_a_skip_is_counted_and_named_instead_of_reading_as_a_full_pass(vs, capsys):
    vs.check(True, "one")
    vs.skip("hierarchy checks: TT_C/D/E_* not all set")
    capsys.readouterr()
    assert vs.summary() == 0
    out = capsys.readouterr().out
    assert "All checks passed" not in out
    assert "1 passed, 1 skipped" in out
    assert "hierarchy checks: TT_C/D/E_* not all set" in out


def test_skip_prints_a_skip_line(vs, capsys):
    vs.skip("switcher checks")
    assert capsys.readouterr().out.strip() == "SKIP: switcher checks"


def test_a_run_that_checked_nothing_fails(vs):
    vs.skip("everything")
    assert vs.summary() == 1


def test_switch_org_returns_false_only_on_explicit_auth_error(vs):
    class AuthErr(Exception):
        code = "42501"

    class RaiseExceptionErr(Exception):
        code = "P0001"
        status_code = 400

    class ForbiddenErr(Exception):
        status_code = 403

    class UnauthorizedErr(Exception):
        status_code = 401

    class MissingRpcErr(Exception):
        code = "PGRST202"
        status_code = 400

    class InvalidUuidErr(Exception):
        code = "22P02"
        status_code = 400

    class ServerErr(Exception):
        status_code = 503

    class FakeClient:
        def __init__(self, exc):
            self._exc = exc

        def rpc(self, _name, _params):
            exc = self._exc

            class Exec:
                def execute(self):
                    raise exc

            return Exec()

    assert vs.switch_org(FakeClient(AuthErr("permission denied")), "org-1") is False
    assert vs.switch_org(FakeClient(RaiseExceptionErr("not a member")), "org-1") is False
    assert vs.switch_org(FakeClient(ForbiddenErr("denied")), "org-1") is False
    assert vs.switch_org(FakeClient(UnauthorizedErr("jwt expired")), "org-1") is False
    with pytest.raises(MissingRpcErr):
        vs.switch_org(FakeClient(MissingRpcErr("function not found")), "org-1")
    with pytest.raises(InvalidUuidErr):
        vs.switch_org(FakeClient(InvalidUuidErr("invalid input syntax for type uuid")), "org-1")
    with pytest.raises(ServerErr):
        vs.switch_org(FakeClient(ServerErr("503 unavailable")), "org-1")
    with pytest.raises(ConnectionError):
        vs.switch_org(FakeClient(ConnectionError("network reset")), "org-1")


def test_signin_always_closes_temporary_supabase_client(vs, monkeypatch):
    created = []

    class FakeAuth:
        def __init__(self, fail: bool) -> None:
            self._fail = fail

        def sign_in_with_password(self, _creds):
            if self._fail:
                raise RuntimeError("Invalid login credentials")

        def get_session(self):
            return types.SimpleNamespace(access_token="tok-1")

        def get_user(self):
            return types.SimpleNamespace(user=types.SimpleNamespace(id="uid-1"))

    class FakeSupabaseClient:
        def __init__(self, fail: bool) -> None:
            self.auth = FakeAuth(fail)
            self.closed = False

        def close(self) -> None:
            self.closed = True

    class FakeRest:
        def __init__(self, _url, headers=None) -> None:
            self.token = None
            self.closed = False

        def auth(self, token: str) -> None:
            self.token = token

        def close(self) -> None:
            self.closed = True

    monkeypatch.setenv("TT_A_EMAIL", "a@example.test")
    monkeypatch.setenv("TT_A_PASSWORD", "secret")
    monkeypatch.setattr(vs, "SyncPostgrestClient", FakeRest)

    for fail in (False, True):
        created.clear()
        monkeypatch.setattr(
            vs,
            "create_client",
            lambda _u, _k, fail=fail: created.append(FakeSupabaseClient(fail)) or created[-1],
        )
        rest, uid = vs.signin("https://auth.test", "anon", "https://data.test", "A")
        assert len(created) == 1
        assert created[0].closed is True
        if fail:
            assert rest is None and uid is None
        else:
            assert isinstance(rest, FakeRest) and uid == "uid-1"


def test_main_closes_signed_in_clients_on_early_exit(vs, monkeypatch):
    clients = []

    class FakeRest:
        def __init__(self, label: str) -> None:
            self.label = label
            self.closed = False

        def close(self) -> None:
            self.closed = True

    monkeypatch.setenv("SUPABASE_URL", "https://auth.test")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "anon")
    monkeypatch.setenv("DATA_URL", "https://data.test")

    def fake_signin(_u, _k, _d, prefix, required=True):
        if prefix == "A":
            cl = FakeRest("A")
            clients.append(cl)
            return cl, "uid-a"
        return None, None

    monkeypatch.setattr(vs, "signin", fake_signin)
    assert vs.main() == 2
    assert len(clients) == 1 and clients[0].closed is True
