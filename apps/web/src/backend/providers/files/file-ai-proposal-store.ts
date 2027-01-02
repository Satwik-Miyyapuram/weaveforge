/**
 * AI write proposals as `.weaveforge/proposals/<id>.json` files (0.9.7). One
 * file per proposal; a file that does not parse is skipped, never fatal.
 */
import type { AiWriteProposal, IAiProposalStore, IWorkspaceFs } from "@weaveforge/core";

const DIR = ".weaveforge/proposals";

/** Key names that name a secret; mirrors `is_secret_key` in crates/wf-core/src/settings/secret_guard.rs. */
const SECRET_KEY_ENDINGS = [
  "token",
  "secret",
  "password",
  "passwd",
  "apikey",
  "accesskey",
  "privatekey",
  "cookie",
  "credential",
  "credentials",
  "bearer",
  "scholarkey",
  "secretkey",
  "signingkey",
  "authkey",
];

function isSecretKey(key: string): boolean {
  const normal = key.toLowerCase().replace(/[-_]/g, "");
  return SECRET_KEY_ENDINGS.some((ending) => normal.endsWith(ending));
}

/** The dotted path of the first secret-looking key, or null when there is none. */
function findSecretKey(value: unknown, at: string): string | null {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = findSecretKey(item, `${at}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const here = at ? `${at}.${key}` : key;
      if (isSecretKey(key)) return here;
      const found = findSecretKey(item, here);
      if (found) return found;
    }
  }
  return null;
}

export class FileAiProposalStore implements IAiProposalStore {
  /** Per-id FIFO queue so concurrent claims/saves cannot double-execute a proposal. */
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(private readonly fs: IWorkspaceFs) {}

  private enqueue<R>(id: string, fn: () => Promise<R>): Promise<R> {
    const prior = this.queue.get(id) ?? Promise.resolve();
    const run = prior.then(fn);
    const tail = run.catch(() => undefined);
    this.queue.set(id, tail);
    void tail.then(() => {
      if (this.queue.get(id) === tail) this.queue.delete(id);
    });
    return run;
  }

  save(proposal: AiWriteProposal): Promise<void> {
    return this.enqueue(proposal.id, () => this.saveNow(proposal));
  }

  private async saveNow(proposal: AiWriteProposal): Promise<void> {
    const secret = findSecretKey(proposal, "");
    if (secret) {
      throw new Error(`Not saved: this would put a secret (${secret}) in a workspace file that syncs.`);
    }
    await this.fs.writeFile(this.pathOf(proposal.id), `${JSON.stringify(proposal, null, 2)}\n`);
  }

  getById(id: string): Promise<AiWriteProposal | null> {
    return this.read(this.pathOf(id));
  }

  /** Every proposal, whatever its status, newest first. */
  async listAll(): Promise<AiWriteProposal[]> {
    const paths = (await this.fs.list(DIR))
      .filter((entry) => entry.kind === "file" && entry.path.endsWith(".json"))
      .map((entry) => entry.path);
    // Read together: each read is an IPC round trip on desktop, and one after another
    // they held the review screen's loader ~190 ms.
    const all = (await Promise.all(paths.map((path) => this.read(path)))).filter((p): p is AiWriteProposal => p !== null);
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listPending(): Promise<AiWriteProposal[]> {
    return (await this.listAll()).filter((p) => p.status === "pending");
  }

  claimPending(id: string): Promise<boolean> {
    return this.enqueue(id, async () => {
      const path = this.pathOf(id);
      if (!(await this.fs.stat(path))) return false;
      let raw: string;
      let parsed: unknown;
      try {
        raw = await this.fs.readText(path);
        parsed = JSON.parse(raw);
      } catch {
        return false;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      const current = parsed as AiWriteProposal;
      if (current.status !== "pending") return false;
      const next: AiWriteProposal = { ...current, status: "executing" };
      const secret = findSecretKey(next, "");
      if (secret) {
        throw new Error(`Not saved: this would put a secret (${secret}) in a workspace file that syncs.`);
      }
      const nextText = `${JSON.stringify(next, null, 2)}\n`;
      if (this.fs.writeTextIf) {
        return this.fs.writeTextIf(path, nextText, raw);
      }
      await this.fs.writeFile(path, nextText);
      return true;
    });
  }

  private pathOf(id: string): string {
    return `${DIR}/${id}.json`;
  }

  private async read(path: string): Promise<AiWriteProposal | null> {
    if (!(await this.fs.stat(path))) return null;
    try {
      const parsed: unknown = JSON.parse(await this.fs.readText(path));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as AiWriteProposal) : null;
    } catch {
      return null;
    }
  }
}
