import { before, test } from "node:test";
import assert from "node:assert/strict";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore } from "@/lib/rust-core";
import { files, page, setup } from "./file-note-repo-fixture";

before(loadTestCore);

const NOTE = "thesis/notes/Methods.note.md";
const META = "thesis/notes/Methods.note.ink/ink.json";

function inkBody(text: string, pages = 2): string {
  const core = readyCore();
  return core.writeInkNoteBody({ ...core.readInkNoteMeta({}), pages }, text);
}

test("an ink note's header is stored in its ink folder, not in the .md, and reads back the same", async () => {
  const { fs, repo } = setup();
  const body = inkBody("hello\n");
  await repo.save(page({ body }));
  const md = await fs.readText(NOTE);
  assert.doesNotMatch(md, /weaveforge-ink/);
  assert.match(md, /hello/);
  const meta = JSON.parse(await fs.readText(META)) as Record<string, unknown>;
  assert.equal(meta["ink-pages"], 2);
  assert.equal((await repo.getById(NOTE))?.body, body);
});

test("saving an unchanged ink note writes nothing; a new page count writes only ink.json", async () => {
  const { fs, repo } = setup();
  await repo.save(page({ body: inkBody("hello\n") }));
  const saved = (await repo.getById(NOTE))!;
  let writes = 0;
  const writeTextIf = fs.writeTextIf.bind(fs);
  const writeFile = fs.writeFile.bind(fs);
  fs.writeTextIf = async (p, text, expected) => {
    writes += 1;
    return writeTextIf(p, text, expected);
  };
  fs.writeFile = async (p, data) => {
    writes += 1;
    return writeFile(p, data);
  };
  await repo.save(saved);
  assert.equal(writes, 0);
  const md = await fs.readText(NOTE);
  await repo.save({ ...saved, body: inkBody("hello\n", 3) });
  assert.equal(await fs.readText(NOTE), md);
  assert.equal((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-pages"], 3);
  assert.equal((await repo.getById(NOTE))?.body, inkBody("hello\n", 3));
});

test("migration: a note with the header in its .md moves it to ink.json, keeping the body", async () => {
  const { fs, repo } = setup();
  const body = inkBody("old text\n");
  await fs.writeFile(NOTE, `---\ntitle: Methods\n---\n${body}`);
  assert.equal((await repo.getById(NOTE))?.body, body);
  assert.doesNotMatch(await fs.readText(NOTE), /weaveforge-ink/);
  assert.equal((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-pages"], 2);
  assert.equal((await repo.getById(NOTE))?.body, body);
  assert.deepEqual(await files(fs), [META, NOTE]);
});

test("migration: a twin .ink.md with the note's id does not take the header move", async () => {
  const { fs, repo } = setup();
  const id = "52424b76-4050-4832-bb27-8d0866fd11ed";
  const twin = "thesis/notes/Methods.ink.md";
  const twinText = `---\nweaveforge-id: "${id}"\nweaveforge-type: ink_page\ntitle: Methods\nink-pages: 2\n---\nold text\n`;
  await fs.writeFile(twin, twinText);
  const body = inkBody("old text\n");
  await fs.writeFile(NOTE, `---\nweaveforge-id: "${id}"\nweaveforge-type: vault_page\ntitle: Methods\n---\n${body}`);
  await repo.list();
  assert.doesNotMatch(await fs.readText(NOTE), /weaveforge-ink/);
  assert.equal((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-pages"], 2);
  assert.equal(await fs.readText(twin), twinText, "the twin is not written");
});

test("a header still in the .md wins over ink.json (a half-done migration)", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(META, JSON.stringify({ "ink-pages": 5 }));
  const body = inkBody("text\n", 2);
  await fs.writeFile(NOTE, `---\ntitle: Methods\n---\n${body}`);
  assert.equal((await repo.getById(NOTE))?.body, body);
  assert.equal((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-pages"], 2);
});

test("an ink.json that does not read as JSON leaves the note a plain note and is not touched", async () => {
  const { fs, repo } = setup();
  await fs.writeFile(META, "{oops");
  await fs.writeFile(NOTE, "---\ntitle: Methods\n---\nplain\n");
  assert.equal((await repo.getById(NOTE))?.body, "plain\n");
  await repo.update(NOTE, { body: "edited\n" });
  assert.equal(await fs.readText(META), "{oops");
});

test("an edit of an ink note after a read is not taken for an outside edit", async () => {
  const { repo } = setup();
  await repo.save(page({ body: inkBody("a\n") }));
  const read = (await repo.getById(NOTE))!;
  await repo.save({ ...read, body: inkBody("b\n") });
  await repo.save({ ...(await repo.getById(NOTE))!, body: inkBody("c\n") });
  assert.equal((await repo.getById(NOTE))?.body, inkBody("c\n"));
  assert.equal((await repo.list()).length, 1, "no conflict copy");
});
