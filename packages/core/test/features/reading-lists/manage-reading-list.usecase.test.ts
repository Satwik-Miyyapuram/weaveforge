import { test } from "node:test";
import assert from "node:assert/strict";
import {
  InMemoryReadingListItemRepository,
  InMemoryReadingListRepository,
} from "../../support/in-memory.js";
import { ManageReadingListUseCase } from "../../../src/features/reading-lists/application/parts.js";
import { fixedClock, seqIds } from "../../support/clock.js";

const clock = fixedClock("2026-06-24T12:00:00.000Z");

function makeUseCase() {
  const lists = new InMemoryReadingListRepository();
  const items = new InMemoryReadingListItemRepository();
  const uc = new ManageReadingListUseCase({ lists, items, clock, ids: seqIds() });
  return { lists, items, uc };
}

test("createList persists a named list", async () => {
  const { lists, uc } = makeUseCase();
  const l = await uc.createList({ name: "Disentanglement" });
  assert.equal((await lists.getById(l.id))?.name, "Disentanglement");
});

test("createList rejects empty name", async () => {
  const { uc } = makeUseCase();
  await assert.rejects(() => uc.createList({ name: "  " }));
});

test("addPaperToList is idempotent on (list, paper)", async () => {
  const { items, uc } = makeUseCase();
  const first = await uc.addPaperToList("l1", "p1", "seminal");
  const second = await uc.addPaperToList("l1", "p1");
  assert.equal(second.id, first.id);
  assert.equal((await items.listItems("l1")).length, 1);
});

test("removePaperFromList deletes the membership", async () => {
  const { items, uc } = makeUseCase();
  await uc.addPaperToList("l1", "p1");
  await uc.removePaperFromList("l1", "p1");
  assert.equal((await items.listItems("l1")).length, 0);
});

test("addPaperToList propagates to ancestor lists", async () => {
  const { lists, items, uc } = makeUseCase();
  const parent = await uc.createList({ name: "Parent" });
  const child = await uc.createList({ name: "Child", parentId: parent.id });
  await uc.addPaperToList(child.id, "p1");

  assert.equal((await items.listItems(child.id)).length, 1);
  assert.equal((await items.listItems(parent.id)).length, 1);
  assert.equal((await lists.getById(parent.id))?.name, "Parent");
});

test("addPaperToList marks ancestor memberships as inherited", async () => {
  const { items, uc } = makeUseCase();
  const parent = await uc.createList({ name: "Parent" });
  const child = await uc.createList({ name: "Child", parentId: parent.id });
  await uc.addPaperToList(child.id, "p1");

  const parentItem = (await items.listItems(parent.id))[0]!;
  const childItem = (await items.listItems(child.id))[0]!;
  assert.equal(parentItem.inheritedFromListId, child.id);
  assert.equal(childItem.inheritedFromListId, undefined);
});

test("removePaperFromList deletes inherited copies on ancestors", async () => {
  const { items, uc } = makeUseCase();
  const parent = await uc.createList({ name: "Parent" });
  const child = await uc.createList({ name: "Child", parentId: parent.id });
  await uc.addPaperToList(child.id, "p1");

  assert.equal((await items.listItems(parent.id)).length, 1);
  await uc.removePaperFromList(child.id, "p1");
  assert.equal((await items.listItems(child.id)).length, 0);
  assert.equal((await items.listItems(parent.id)).length, 0);
});

test("reorderPapers updates sort order", async () => {
  const { items, uc } = makeUseCase();
  const list = await uc.createList({ name: "L" });
  await uc.addPaperToList(list.id, "p1");
  await uc.addPaperToList(list.id, "p2");
  await uc.addPaperToList(list.id, "p3");
  await uc.reorderPapers(list.id, ["p3", "p1", "p2"]);
  const ordered = (await items.listItems(list.id)).map((i) => i.paperId);
  assert.deepEqual(ordered, ["p3", "p1", "p2"]);
});

test("addNoteToList is idempotent on (list, note)", async () => {
  const { items, uc } = makeUseCase();
  const first = await uc.addNoteToList("l1", "v1");
  const second = await uc.addNoteToList("l1", "v1");
  assert.equal(second.id, first.id);
  assert.equal((await items.listItems("l1")).length, 1);
});

test("removeNoteFromList deletes the membership", async () => {
  const { items, uc } = makeUseCase();
  await uc.addNoteToList("l1", "v1");
  await uc.removeNoteFromList("l1", "v1");
  assert.equal((await items.listItems("l1")).length, 0);
});

test("reorderItems supports mixed papers and notes", async () => {
  const { items, uc } = makeUseCase();
  const list = await uc.createList({ name: "L" });
  const paper = await uc.addPaperToList(list.id, "p1");
  const note = await uc.addNoteToList(list.id, "v1");
  await uc.reorderItems(list.id, [note.id, paper.id]);
  const ordered = (await items.listItems(list.id)).map((i) => i.id);
  assert.deepEqual(ordered, [note.id, paper.id]);
});

test("removeList deletes items and nested sublists", async () => {
  const { lists, items, uc } = makeUseCase();
  const root = await uc.createList({ name: "Root" });
  const child = await uc.createList({ name: "Child", parentId: root.id });
  await uc.addPaperToList(root.id, "p1");
  await uc.addPaperToList(child.id, "p2");
  await uc.removeList(root.id);
  assert.equal(await lists.getById(root.id), null);
  assert.equal(await lists.getById(child.id), null);
  assert.equal((await items.listItems(root.id)).length, 0);
  assert.equal((await items.listItems(child.id)).length, 0);
});

test("removeList reads the lists once and deletes deepest first (04-15)", async () => {
  const { lists, items, uc } = makeUseCase();
  const root = await uc.createList({ name: "Root" });
  const a = await uc.createList({ name: "A", parentId: root.id });
  const a1 = await uc.createList({ name: "A1", parentId: a.id });
  const a2 = await uc.createList({ name: "A2", parentId: a.id });
  const b = await uc.createList({ name: "B", parentId: root.id });
  const other = await uc.createList({ name: "Other" });
  await uc.addPaperToList(a1.id, "p1");
  await uc.addPaperToList(other.id, "p2");

  let reads = 0;
  const list = lists.list.bind(lists);
  lists.list = () => { reads += 1; return list(); };
  const deleted: string[] = [];
  const del = lists.delete.bind(lists);
  lists.delete = (id: string) => { deleted.push(id); return del(id); };

  await uc.removeList(root.id);
  assert.equal(reads, 1);
  assert.deepEqual(deleted, [a1.id, a2.id, a.id, b.id, root.id]);
  for (const gone of [root, a, a1, a2, b]) assert.equal(await lists.getById(gone.id), null, gone.name);
  assert.equal((await items.listItems(a1.id)).length, 0);
  assert.equal((await items.listItems(a.id)).length, 0);
  assert.equal((await lists.getById(other.id))?.name, "Other");
  assert.equal((await items.listItems(other.id)).length, 1);
});

test("removeList on a leaf deletes only that list", async () => {
  const { lists, uc } = makeUseCase();
  const root = await uc.createList({ name: "Root" });
  const leaf = await uc.createList({ name: "Leaf", parentId: root.id });
  await uc.removeList(leaf.id);
  assert.equal(await lists.getById(leaf.id), null);
  assert.equal((await lists.getById(root.id))?.name, "Root");
});

async function siblings() {
  const made = makeUseCase();
  const { uc } = made;
  const root = await uc.createList({ name: "Root" });
  const parent = await uc.createList({ name: "Parent", parentId: root.id });
  const a = await uc.createList({ name: "A", parentId: parent.id });
  const b = await uc.createList({ name: "B", parentId: parent.id });
  return { ...made, root, parent, a, b };
}

test("removing from one child keeps ancestor rows a sibling still holds (04-13)", async () => {
  const { items, uc, root, parent, a, b } = await siblings();
  await uc.addPaperToList(a.id, "p1");
  await uc.addPaperToList(b.id, "p1");
  await uc.removePaperFromList(a.id, "p1");

  assert.equal((await items.listItems(a.id)).length, 0);
  for (const ancestor of [parent, root]) {
    const rows = await items.listItems(ancestor.id);
    assert.equal(rows.length, 1, ancestor.name);
    assert.equal(rows[0]!.inheritedFromListId, b.id, ancestor.name);
  }
  // Removing the last holder now clears the ancestors.
  await uc.removePaperFromList(b.id, "p1");
  assert.equal((await items.listItems(parent.id)).length, 0);
  assert.equal((await items.listItems(root.id)).length, 0);
});

test("note removal keeps ancestor rows a sibling still holds (04-13)", async () => {
  const { items, uc, parent, a, b } = await siblings();
  await uc.addNoteToList(a.id, "n1");
  await uc.addNoteToList(b.id, "n1");
  await uc.removeNoteFromList(a.id, "n1");
  const rows = await items.listItems(parent.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.inheritedFromListId, b.id);
});

test("a holder outside the ancestor's subtree does not keep it (04-13)", async () => {
  const { items, uc, parent, a } = await siblings();
  const other = await uc.createList({ name: "Other" });
  await uc.addPaperToList(a.id, "p1");
  await uc.addPaperToList(other.id, "p1");
  await uc.removePaperFromList(a.id, "p1");
  assert.equal((await items.listItems(parent.id)).length, 0);
  assert.equal((await items.listItems(other.id)).length, 1);
});

test("a direct ancestor row survives a child remove", async () => {
  const { items, uc, parent, a } = await siblings();
  await uc.addPaperToList(parent.id, "p1");
  await uc.addPaperToList(a.id, "p1");
  await uc.removePaperFromList(a.id, "p1");
  const rows = await items.listItems(parent.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.inheritedFromListId, undefined);
});

function failingInheritedAdd(err: unknown) {
  const made = makeUseCase();
  const add = made.items.add.bind(made.items);
  made.items.add = async (item) => {
    if (item.inheritedFromListId) throw err;
    return add(item);
  };
  return made;
}

test("a non-schema failure on an inherited add propagates (04-14)", async () => {
  const { uc } = failingInheritedAdd(new Error("network down"));
  const parent = await uc.createList({ name: "Parent" });
  const child = await uc.createList({ name: "Child", parentId: parent.id });
  await assert.rejects(() => uc.addPaperToList(child.id, "p1"), /network down/);
  await assert.rejects(() => uc.addNoteToList(child.id, "n1"), /network down/);
});

test("a stale inherited link falls back to a plain row (04-14)", async () => {
  for (const code of ["23503", "42703", "PGRST204"]) {
    const { items, uc } = failingInheritedAdd(Object.assign(new Error("fk"), { code }));
    const parent = await uc.createList({ name: "Parent" });
    const child = await uc.createList({ name: "Child", parentId: parent.id });
    await uc.addPaperToList(child.id, "p1");
    const rows = await items.listItems(parent.id);
    assert.equal(rows.length, 1, code);
    assert.equal(rows[0]!.inheritedFromListId, undefined, code);
  }
});

test("ancestorListIds stops on parent cycles instead of looping forever", async () => {
  const { lists, items, uc } = makeUseCase();
  const a = await uc.createList({ name: "A" });
  const b = await uc.createList({ name: "B", parentId: a.id });
  // Introduce a 2-node cycle A -> B -> A and a self-cycle C -> C.
  await lists.save({ ...a, parentId: b.id });
  const c = await uc.createList({ name: "C" });
  await lists.save({ ...c, parentId: c.id });

  await uc.addPaperToList(a.id, "p1");
  assert.equal((await items.listItems(a.id)).length, 1);
  assert.equal((await items.listItems(b.id)).length, 1);

  await uc.addPaperToList(c.id, "p2");
  assert.equal((await items.listItems(c.id)).length, 1);
});

test("reorderItems runs writes concurrently and restores previous sortOrders on failure", async () => {
  const { items, uc } = makeUseCase();
  const list = await uc.createList({ name: "L" });
  const i1 = await uc.addPaperToList(list.id, "p1");
  const i2 = await uc.addPaperToList(list.id, "p2");
  const i3 = await uc.addPaperToList(list.id, "p3");

  // Concurrency check
  let inFlight = 0;
  let maxInFlight = 0;
  const origAdd = items.add.bind(items);
  items.add = async (item) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight -= 1;
    return origAdd(item);
  };
  await uc.reorderItems(list.id, [i3.id, i1.id, i2.id]);
  assert.ok(maxInFlight > 1, `expected parallel reorder writes, saw max concurrency ${maxInFlight}`);

  // Mid-loop failure rollback check (every item changes position: i1 1->0, i2 2->1, i3 0->2)
  const before = new Map((await items.listItems(list.id)).map((i) => [i.id, i.sortOrder]));
  let failOnce = true;
  items.add = async (item) => {
    if (failOnce && item.id === i2.id) {
      failOnce = false;
      throw new Error("write failed mid-reorder");
    }
    return origAdd(item);
  };
  await assert.rejects(() => uc.reorderItems(list.id, [i1.id, i2.id, i3.id]), /write failed mid-reorder/);
  const after = new Map((await items.listItems(list.id)).map((i) => [i.id, i.sortOrder]));
  assert.deepEqual(after, before);
});

test("removeList removes items concurrently and rolls back on mid-loop failure", async () => {
  const { lists, items, uc } = makeUseCase();
  const root = await uc.createList({ name: "Root" });
  const child = await uc.createList({ name: "Child", parentId: root.id });
  await uc.addPaperToList(child.id, "p1");
  await uc.addPaperToList(child.id, "p2");
  await uc.addPaperToList(child.id, "p3");

  let inFlight = 0;
  let maxInFlight = 0;
  const origRemove = items.remove.bind(items);
  items.remove = async (id) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight -= 1;
    return origRemove(id);
  };
  const origDelete = lists.delete.bind(lists);
  lists.delete = async (id) => {
    if (id === root.id) throw new Error("root delete failed");
    return origDelete(id);
  };

  await assert.rejects(() => uc.removeList(root.id), /root delete failed/);
  assert.ok(maxInFlight > 1, `expected parallel item removals, saw max concurrency ${maxInFlight}`);
  // Child list and all items should be restored after root delete failed.
  assert.ok(await lists.getById(root.id));
  assert.ok(await lists.getById(child.id));
  assert.equal((await items.listItems(child.id)).length, 3);
  assert.equal((await items.listItems(root.id)).length, 3);
});

test("addPaperToList rolls back newly created items when an ancestor write fails", async () => {
  const { items, uc } = failingInheritedAdd(new Error("ancestor write failed"));
  const parent = await uc.createList({ name: "Parent" });
  const child = await uc.createList({ name: "Child", parentId: parent.id });

  await assert.rejects(() => uc.addPaperToList(child.id, "p1"), /ancestor write failed/);
  assert.equal((await items.listItems(child.id)).length, 0);
  assert.equal((await items.listItems(parent.id)).length, 0);
});
