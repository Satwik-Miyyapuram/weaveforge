# weaveforge (Python SDK)

**Push ML experiments into the same dashboard as your papers and thesis plan.**

The [WeaveForge](../README.md) web app tracks literature, milestones, and report progress. This package connects your **training scripts** to that same database (Postgres on the project's OCI server, reached through the web app's `/api/sdk/*`) — runs, step-indexed curves, and figure artifacts show up under **Experiments** without a separate wandb/MLflow silo.

## Why use it

| Problem | This SDK |
|---------|----------|
| Experiment logs live in TensorBoard; thesis context lives elsewhere | One DB: link runs to `related_paper`, compare sweeps in the PWA |
| Wiring a custom API for every project | Same RLS + migrations as the web app — self-host once |
| Heavy MLOps platforms | Lightweight decorator + optional Lightning/Keras callbacks |

## Install

```bash
pip install weaveforge                 # core (httpx only)
pip install 'weaveforge[supabase]'     # optional direct PostgREST/Supabase adapter
pip install 'weaveforge[figures]'      # matplotlib/Pillow artifacts
pip install 'weaveforge[tensorboard]'  # tbparse import
pip install 'weaveforge[wandb]'        # wandb import
pip install 'weaveforge[all,dev]'      # everything + pytest
```

Sync sources register at import time but stay unavailable until their extra is installed (clear error if you call one without deps).

## Configure

Generate a personal access token in the web app (**Settings → Python SDK access tokens**).
Tokens are created on demand, stored hashed server-side, and shown once — like GitHub or PyPI.
Use them with the [`weaveforge`](https://pypi.org/project/weaveforge/) package:

```bash
pip install weaveforge
export WEAVEFORGE_TOKEN=tt_...
export WEAVEFORGE_API_URL=https://api.weaveforge.org/relay
export WEAVEFORGE_PROJECT_ID=<project-id>
```

The SDK sends the token to your WeaveForge relay, which validates it and applies row-level security as your user.
Against the cloud relay, pass `WEAVEFORGE_PROJECT_ID` (the legacy `/api/sdk/projects` name-lookup route is retired and returns `410 Gone`; `WEAVEFORGE_PROJECT` name lookup remains available against the desktop app's loopback server).

### Against the desktop app, with no account

The desktop app serves the same routes from the database in your folder, so a
training script can write into a copy that has never signed in. Open a project's
**Experiments → Experiment actions → Python SDK token** (or **Settings → Access
tokens** to pick permissions and expiry), create a token, copy it once — only its
hash is kept — and point the SDK at the loopback port:

```bash
export WEAVEFORGE_TOKEN=<the token the app shows once>
export WEAVEFORGE_API_URL=http://127.0.0.1:27123
export WEAVEFORGE_PROJECT="My Thesis"
```

Nothing else changes: the same `track(...)`, the same runs and curves, and the
app shows them under **Experiments** as they arrive. The app has to be running,
and the port only listens on `127.0.0.1` — no other machine can reach it.

If you pressed **Connect** in **Settings → AI & MCP**, you can skip both
exports: when `WEAVEFORGE_TOKEN` is unset the SDK reads the token and address
from `~/.weaveforge/mcp.json` (or the file `WEAVEFORGE_MCP_FILE` names). That
token is only ever sent to the address in the same file. Only
`WEAVEFORGE_PROJECT` is left to set, and AI agents connected over MCP can ask
the `experiment_tracking_setup` tool for the project names.

Apply migrations through at least `0017` (metrics + artifacts bucket) — see root [README § Database](../README.md#database).

## Quick example

```python
from weaveforge import track_experiment

@track_experiment(name="beta-vae sweep", config={"latent_dim": 32},
                  sync={"tensorboard": "runs/beta4"})
def train(run, beta=4.0):
    for step in range(100):
        run.log_metric("val_loss", loss(step), step=step)
    run.log_figure(fig, name="reconstruction")
    return {"val_loss": 0.11}

train(beta=4.0)
```

- **`@track_experiment`** — creates row (`running`), pins git state, logs metrics, uploads figures, sets `done`/`failed` on exit.
- **`with track(...) as run:`** — same without a decorator.
- **Callbacks** — `weaveforge.integrations.lightning.WeaveForgeCallback`, `.keras.WeaveForgeCallback`.

## Keep W&B too

A run can be carried into Weights & Biases while it happens, so a lab that
already watches W&B dashboards keeps watching them:

```python
with weaveforge.track("beta-vae", config={"beta": 4.0}, mirror="wandb") as run:
    run.log_metrics({"loss": 0.4}, step=step)
```

Every number logged here is logged there, and the mirrored run is closed with
this one (`done` → exit code 0, `failed` → 1). Two deliberate choices:

- **W&B never breaks training.** The first failure to reach it logs a warning,
  switches mirroring off, and the run carries on writing where it always was.
- **No login prompt.** With no `WANDB_API_KEY`, the mirror starts in W&B's
  `offline` mode — the run lands in a local directory to `wandb sync` later.
  Set `WANDB_MODE` yourself to override, and `WANDB_PROJECT` to name the
  project.

The other direction still exists: `run.sync_wandb("entity/project/run_id")`
imports a run somebody else already finished.

## CLI

```bash
weaveforge import-tb runs/beta4 --name "beta-vae sweep"
weaveforge import-wandb entity/project/run_id
```

(`weaveforge list` is not currently supported over the SDK HTTP API — browse runs in the WeaveForge app or query PostgREST directly.)

## Extend (Open/Closed)

Implement `MetricSource` (`id`, `available()`, `read(ref)`), register on `default_registry`, use `track(sync={"my_source": ref})`. Example: `examples/custom_source.py`.

## Architecture

Mirrors the web app: `features/experiments/{domain,application,infrastructure}`, `container.py` composition root, repository interfaces tested with in-memory fakes. **No duplicate schema** — migrations in `../db/migrations/` are the contract.

## Test

```bash
pip install -e '.[dev]'
pytest   # offline; the database integration test skips without env creds
```

## More

- Root pitch + web app: [../README.md](../README.md)
- Design principles: [../docs/building/design.md](../docs/building/design.md)
