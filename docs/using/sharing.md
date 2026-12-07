---
covers:
  - apps/web/src/features/sharing
  - crates/wf-core/src/sharing.rs
  - apps/web/src/features/collab/infrastructure/relay-note-transport.ts
  - apps/web/src/features/collab/infrastructure/relay-note-view.ts
  - apps/web/src/features/sharing/infrastructure/relay-note-title.ts
checked: 2026-11-29
---
# Sharing

Share a paper, experiment, reading list, milestone, report section or vault
page with one member of your organisation, and choose what they can do with it:
look, comment, or edit together.

## How to

1. Open the item and choose **Share**.
2. Pick the member to share with.
3. Pick the access level: **Can view** is read only, **Can comment** adds the
   right to leave comments, and **Can edit** lets you both edit together.

Can edit is only offered for a single vault page or report section. Every other
type can be shared for viewing or commenting.

A share can also cover every item of a type at once. A blanket share, with no
specific item chosen, gives the member the access level you pick (view or
comment) to every item of that type that you own. A blanket share cannot be set
to Can edit.

Comments are left on a paper, a passage, or a page. A reply belongs to its
thread, and a comment needs text before it can be posted.
On an item kept as a file in your workspace, the comment box says comments are
not available yet; they come back with live collaboration.

### See what others shared with you

Go to `/shared` to see items other people shared with you. The heading is
**Shared with you**. Items are grouped by the person who shared them.

Each item shows an access tag, **Can comment** or **Can view**. Select **Open**
to read it. A paper shows **Open note** instead.

If more than one type is shared, **Filter by type** appears. Pick **All** or one
type.

To share your own items in bulk, choose **Share my work**. It offers **All notes**,
**All papers**, **All experiments**, **Whole report**, **Whole plan** and **All
reading lists**.

## Reference

Shareable types: milestone, experiment, report section, reading list, paper and
vault page.

Access levels, from least to most: `view`, `comment`, `edit`. A grant with no
access level becomes `comment`.

Rules the app enforces:

- A grant for a single item needs that item's type and owner to match.
- A blanket grant covers every item of its type from the same owner.
- Commenting needs `comment` or `edit`. Editing needs `edit`.
- Edit access is refused on any type other than a single vault page or report
  section, and on a blanket grant.
- A recipient is required on every grant.
- A comment body is trimmed and must not be blank. A comment needs a target.
- A reply, or a comment with a blank quote, drops the passage it would have
  anchored to.

The `/shared` screen shows **Loading shared items…** while it loads. With nothing
shared, it shows **Nothing shared with you yet** and this text: "When someone
shares a paper, a note or a reading list with you, it lands here grouped by who
sent it. You can comment on what they share; the edits stay theirs." A
**Go to your papers** button is shown too. A load failure shows the error text.

The `/shared` screen has no **Remove** button. The owner removes a share in that
item's share dialog, with **Remove** beside the person. When nobody is left, the
dialog shows "Not shared with anyone yet."

## Sharing a note from your workspace folder (0.9.8)

On the desktop app your notes are files in your workspace folder. When you
share one, the app gives the note a share key, saved in the note's properties
as `weaveforge-share`, so renaming or moving the note keeps the share. The
note's text goes to the relay, and the member you picked gets access there.

While a note is shared, everyone with access edits it live. Your copy of the
file stays the real one: your app writes the shared text back into the file.
A note that is not shared never leaves your folder.

If the relay can't be reached when you open a shared note, the note opens
from your file as usual and a line under the editor says live sync is
unavailable. Your edits are still saved to the file.

If the relay starts the shared note over (for example after a restore), the
editor reconnects on its own and keeps the text you had.

When you remove the last person from a shared note, nobody else can open it.
The relay keeps its copy and the note keeps its `weaveforge-share` key, so
edits they made that you have not opened yet are not lost: they come into
your file the next time you open the note.

Notes others shared with you over the relay also list on `/shared`. Until you
open one, its row reads **Shared note**; after that the row shows the note's
first heading (remembered in this browser). Select **Open** to read the note.
It opens read-only: its text comes from the relay, and nothing you do there is
saved or sent back. Stopping a share from the dialog only removes the person.

The read-only view sends the relay only the first step of the sync handshake,
so it never writes. It shows the note as offline until the relay confirms it is
live, and it goes offline again when the connection drops or the relay asks it
to close. Remembered row titles are forgotten once the note is no longer
received.

## How it works

The rules are pure functions in Rust. The web app calls the same functions
through the WebAssembly build, so the share dialog, the shared-with-me list and
the library's duplicate-shared-vault flow all agree on who can do what.

Source: `crates/wf-core/src/sharing.rs`

## Related

- [Collaborative editing](collaborative-editing.md) — what happens when two people edit at once
- [Organisations](organisations.md) — who the members are
- [Projects](projects.md) — where shared items live