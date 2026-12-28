"""CLI argument wiring (offline — no connect)."""

import pytest

from weaveforge.cli import build_parser


def test_list_parses():
    args = build_parser().parse_args(["list", "--project", "My Thesis"])
    assert args.command == "list" and args.project == "My Thesis"
    assert callable(args.func)


def test_import_tb_parses():
    args = build_parser().parse_args(["import-tb", "runs/x", "--name", "n"])
    assert args.logdir == "runs/x" and args.name == "n"


def test_import_wandb_parses():
    args = build_parser().parse_args(["import-wandb", "e/p/r"])
    assert args.run_path == "e/p/r"


def test_requires_subcommand():
    with pytest.raises(SystemExit):
        build_parser().parse_args([])


def test_list_handles_not_implemented_cleanly(monkeypatch, capsys):
    closed = []

    class StubExperiments:
        def list(self):
            raise NotImplementedError("no GET /api/sdk/experiments")

    class StubApi:
        def close(self):
            closed.append(True)

    class StubContainer:
        experiments = StubExperiments()
        api = StubApi()

    import weaveforge.container as container_mod

    monkeypatch.setattr(container_mod, "connect", lambda project=None: StubContainer())
    from weaveforge.cli import main

    rc = main(["list"])
    assert rc == 1
    assert closed == [True]
    err = capsys.readouterr().err
    assert "not available" in err.lower()
    assert "Traceback" not in err
