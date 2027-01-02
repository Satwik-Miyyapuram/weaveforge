---
covers:
  - apps/web/src/features/collab
  - crates/wf-core/src/collab.rs
checked: 2027-01-02
---
# Collaborative editing

Two people editing the same note or log entry at the same time, each seeing the
other's cursor and keystrokes, with no "someone else has saved this document"
dialog and no last-writer-wins overwrite.

It is on wherever you can already write: **vault notes** and **logbook
entries**. Nothing needs enabling — open a note you can edit and it is
collaborative.

## What you see

| | |
|---|---|
| **Live text** | Edits appear in the other window in about a second. |
| **Peer cursors** | Each editor gets a colour and a name tag at their caret. |
| **Who is here** | Coloured initials of everyone else in the document, beside the editor. Hover one for the name. More than a few collapse into **+N**. |
| **Sync trouble** | "Live sync is offline right now" if the channel drops. A note you have not shared has no live channel, so it never shows this. Your edits are still saved and held for the others. The app reconnects by itself (waiting 1, 2, 4… up to 30 seconds between tries), sends what you typed while away, and the message goes. Other people's cursors disappear while you are offline and come back when you reconnect. |

Notes keep everything the plain editor has — `[[wikilink]]` and `@cite`
completion, find-in-note, undo, the theme. Co-editing a note is the same editor
with a shared document behind it, not a plainer replacement.

### Saving

There is no save button for the body. It writes itself as you type, on a
1.5-second pause.

- **Notes** have no Done or Cancel for the body: it is already shared and
  saved. The title is a plain input, not part of the shared document. Enter
  saves it and Escape restores the old title.
- **Logbook entries** keep **Done** for the Kind selector, for the same reason.

### Who can co-edit

Whoever can already write to the item — its owner, and anyone it has been
shared with at **edit** level. Read-only and shared-in items get the ordinary
save-based editor, because they have no write authorization on the sync channel
and joining it would only produce refusals.

## How it works

Text is a [Yjs](https://yjs.dev) CRDT — a document structure where concurrent
edits merge without a central arbiter, so two people typing in the same
paragraph both keep their words.

```
CodeMirror ── y-codemirror ── Y.Doc ── RealtimeYjsProvider ──┬─ Realtime broadcast   (live)
                                                             └─ crdt_updates table  (durable)
```

- **Live** goes over a Realtime private channel (the Realtime server runs on the OCI box beside Postgres), `crdt:<type>:<id>`.
  Authorization is RLS on `realtime.messages` (migration `0044`), so who may
  join is decided by the database, not by the client.
- **Durable** is the `crdt_updates` table. The provider appends the document
  state on an idle timer and once more when the editor closes, and replays the
  log when it opens.
- The row's own `body` column is still written, so everything that reads a note
  without opening the editor — search, the graph, exports, the API — is
  unaffected.

## Things that are load-bearing

Each of these was a bug once. They are recorded because none of them is
obvious from reading the code that depends on them.

### Seeds must be byte-identical

A note that has never been co-edited has no CRDT history, so the first client
to open it puts the row's `body` into the document. Doing that with a plain
`insert` gives **every client its own operation**, and the CRDT correctly keeps
all of them — the note doubles for each person who opens it.

The seed is therefore built from a throwaway document pinned to client id `0`
([`seed-document.ts`](../../apps/web/src/features/collab/domain/seed-document.ts)),
which makes the bytes identical everywhere and the operation self-deduplicating.
It is applied only to a document with no history, because a replayed log already
carries the body.

### The socket only speaks JSON

`@supabase/realtime-js` binary-encodes every `broadcast` push. The self-hosted
Realtime does not accept that frame kind and answers by closing the **whole
websocket** with a 1011 — taking co-editing and the project-wide cache
invalidation channel down together.

Nothing about this is visible from the client: `phx_join` still reports
`SUBSCRIBED`, and the socket reconnects, and the next send kills it again. The
realtime client therefore pins its encoder to Phoenix's plain-JSON tuple
([`parts-1.ts`](../../apps/web/src/backend/providers/postgrest/parts-1.ts)). Do not
remove that override without checking the deployed Realtime version.

### Teardown order

`RealtimeYjsProvider.destroy()` leaves the channel **before** it awaits
anything. React mounts the replacement editor as soon as cleanup returns, and
supabase-js keys channels by topic — so a `phx_leave` sent after an `await`
closes the *new* editor's channel, and live sync is dead for the rest of the
session while everything still looks connected.

It unsubscribes rather than removing the channel, because removing the last
channel makes supabase-js disconnect the shared socket.

### The closing flush is forced

`destroy()` sets `destroyed` before it persists, and the idle-persist path skips
when that flag is set — so the final write has to opt out of the guard
explicitly. Without that, everything typed since the last idle persist reached
the row body and never reached the CRDT log, and the next open replayed a log
that was behind.

## Storage

`crdt_updates` grows with editing, and is compacted: once a document's tail
passes a threshold the log is replaced by a snapshot
(`compact_crdt_log`), so the table tracks document *size*, not edit count.

## Editing alone

A desktop copy with no account has no peers and no socket to reach them on. It
opened the channel anyway, which meant a failing broadcast on every keystroke
and a "live sync unavailable" notice under a document nobody else can open.

The provider now takes `live`, and the editor passes `live: !isLocalMode()`.
With it false nothing is subscribed, nothing is sent, and no awareness is
bound — but the CRDT log is written exactly as before. **Solo means no
transport, not no history**: the document is still rebuilt from its log, and
signing in later leaves it where it is.

## Limits

- **Not end-to-end encrypted.** Updates are stored and broadcast as plaintext
  bytes; row-level security is the boundary. See [SECURITY.md](../SECURITY.md).
- **Text only.** The title, tags and a note's Kind are ordinary fields with
  ordinary last-write-wins behaviour.
- **Offline edits wait for the connection, not forever.** Edits made while only
  live sync is down are held in the open editor and merged into everyone's
  document when it comes back, with no reopen. The note still saves as usual, so
  closing it early keeps your text and the others get it when they next open it.
  When you are fully offline, the saves fail too: the editor keeps trying with
  your next edit, but once you close it, edits whose save never succeeded are
  not retried and can be lost. Keep the note open until you are back online.

## Related

| | |
|---|---|
| Realtime channel authorization | [`0044_realtime_authorization.sql`](../../db/migrations/0044_realtime_authorization.sql) |
| Provider | [`realtime-yjs-provider.ts`](../../apps/web/src/features/collab/infrastructure/realtime-yjs-provider.ts) |
| Editor | [`collaborative-markdown-editor.tsx`](../../apps/web/src/features/collab/ui/collaborative-markdown-editor.tsx) |
| Regression tests | [`collab-regressions.test.ts`](../../apps/web/src/features/collab/test/collab-regressions.test.ts), [`yjs-provider-teardown.test.ts`](../../apps/web/src/features/collab/test/yjs-provider-teardown.test.ts), [`live-sync.test.ts`](../../apps/web/src/features/collab/test/live-sync.test.ts) |
| How a live session runs | [`live-collab.md`](../building/live-collab.md) |
| Self-hosted Realtime setup | [`oracle-shift-guide.md`](../running/oracle-shift.md) |
