/**
 * The error taxonomy (review-2 F5).
 *
 * Two properties are worth a test, because both were the defect:
 *
 * 1. every feature error is an instance of exactly one of the four branches, so
 *    a caller can ask "not found, forbidden, conflicting, or invalid?" without
 *    knowing 24 class names; and
 * 2. one function decides the HTTP status, so two routes cannot disagree.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CommentValidationError,
  ConflictError,
  ExperimentValidationError,
  LibraryPinError,
  LogEntryValidationError,
  ManageReadingListUseCase,
  MemberPermissionError,
  MemberValidationError,
  MetadataResolutionError,
  MilestoneValidationError,
  NotFoundError,
  PaperFieldValidationError,
  PaperRelationValidationError,
  PaperValidationError,
  PermissionError,
  ProjectValidationError,
  ReadingListValidationError,
  ReportSectionValidationError,
  ScreeningError,
  ShareValidationError,
  UpdatePaperUseCase,
  ValidationError,
  VaultPageValidationError,
  WeaveForgeError,
  WorkspacePathError,
  httpStatusForError,
} from "../../src/index.js";
import {
  InMemoryPaperRepository,
  InMemoryReadingListItemRepository,
  InMemoryReadingListRepository,
} from "../support/in-memory.js";
import type { ITagManager } from "../../src/features/tags/domain/parts.js";
import { fixedClock, seqIds } from "../support/clock.js";

const clock = fixedClock();

/** Every exported legacy class, with the branch it must belong to. */
const TAXONOMY: readonly (readonly [string, new (message: string) => Error, unknown])[] = [
  ["VaultPageValidationError", VaultPageValidationError, ValidationError],
  ["LogEntryValidationError", LogEntryValidationError, ValidationError],
  ["ReportSectionValidationError", ReportSectionValidationError, ValidationError],
  ["MilestoneValidationError", MilestoneValidationError, ValidationError],
  ["PaperRelationValidationError", PaperRelationValidationError, ValidationError],
  ["ExperimentValidationError", ExperimentValidationError, ValidationError],
  ["PaperValidationError", PaperValidationError, ValidationError],
  ["PaperFieldValidationError", PaperFieldValidationError, ValidationError],
  ["ReadingListValidationError", ReadingListValidationError, ValidationError],
  ["ScreeningError", ScreeningError, ValidationError],
  ["MemberValidationError", MemberValidationError, ValidationError],
  ["CommentValidationError", CommentValidationError, ValidationError],
  ["ShareValidationError", ShareValidationError, ValidationError],
  ["ProjectValidationError", ProjectValidationError, ValidationError],
  ["MemberPermissionError", MemberPermissionError, PermissionError],
  ["LibraryPinError", LibraryPinError, PermissionError],
  ["MetadataResolutionError", MetadataResolutionError, WeaveForgeError],
];

test("every legacy error class keeps its name and gains a typed branch", () => {
  for (const [name, Ctor, branch] of TAXONOMY) {
    const error = new Ctor("nope");
    assert.equal(error.name, name, `${name} lost its name`);
    // Some decorate the message; what matters is that the caller's text survives.
    assert.ok(error.message.includes("nope"), `${name} lost its message`);
    assert.ok(error instanceof branch, `${name} is not a ${(branch as { name: string }).name}`);
    assert.ok(error instanceof WeaveForgeError, `${name} is not a WeaveForgeError`);
  }
});

test("httpStatusForError maps each branch, and nothing else guesses", () => {
  const cases: readonly (readonly [unknown, number])[] = [
    [new NotFoundError("gone"), 404],
    [new PermissionError("no"), 403],
    [new MemberPermissionError("no"), 403],
    [new ConflictError("busy"), 409],
    [new ValidationError("bad"), 400],
    [new WorkspacePathError("../etc/passwd"), 400],
    // A bug is not a rule: anything untaxonomised is a server error.
    [new Error("boom"), 500],
    [new TypeError("boom"), 500],
    ["not even an error", 500],
    [undefined, 500],
  ];
  for (const [error, status] of cases) {
    assert.equal(httpStatusForError(error), status, String(error));
  }
});

// --- not-found is thrown as not-found --------------------------------------

/** One missing-id call per use case that used to signal 404 as a validation error. */
const NOT_FOUND_CALLS: readonly (readonly [string, () => Promise<unknown>])[] = [
  [
    "UpdatePaperUseCase.setStatus",
    () =>
      new UpdatePaperUseCase({
        repository: new InMemoryPaperRepository(),
        tags: {} as unknown as ITagManager,
        clock,
      }).setStatus("missing", "read"),
  ],
  [
    "ManageReadingListUseCase.removeList",
    () =>
      new ManageReadingListUseCase({
        lists: new InMemoryReadingListRepository(),
        items: new InMemoryReadingListItemRepository(),
        clock,
        ids: seqIds(),
      }).removeList("missing"),
  ],
];

test("a missing id throws NotFoundError, never a validation error", async () => {
  for (const [label, call] of NOT_FOUND_CALLS) {
    await assert.rejects(call(), NotFoundError, `${label} did not throw NotFoundError`);
    // And it is *only* a not-found: a route must not answer 400 for it.
    await assert.rejects(call(), (err: unknown) => {
      assert.equal(err instanceof ValidationError, false, `${label} still looks invalid`);
      assert.equal(httpStatusForError(err), 404, label);
      return true;
    });
  }
});
