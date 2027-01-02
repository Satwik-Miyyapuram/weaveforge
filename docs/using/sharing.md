---
covers:
  - apps/web/src/features/sharing
  - crates/wf-core/src/sharing.rs
  - apps/web/src/features/collab/infrastructure/relay-note-transport.ts
  - apps/web/src/features/collab/infrastructure/relay-note-view.ts
  - apps/web/src/features/sharing/infrastructure/relay-note-title.ts
  - apps/web/src/features/collab/application/bring-in.ts
  - apps/web/src/features/collab/ui/bring-in-bar.tsx
  - apps/web/src/features/collab/ui/merge-view.tsx
  - crates/wf-core/src/sync/text_merge.rs
  - apps/web/src/backend/providers/files/paper-share-keys.ts
  - apps/web/src/features/papers/infrastructure/paper-summary-bodies.ts
  - apps/web/src/backend/providers/files/experiment-share-keys.ts
  - apps/web/src/features/sharing/infrastructure/republish-experiments.ts
checked: 2027-01-02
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
On a note or paper kept as a file in your workspace, comments live in its
shared copy; see [Comments on a shared copy](#comments-on-a-shared-copy).

### See what others shared with you

Go to `/shared` to see items other people shared with you. The heading is
**Shared with you**, with the count of items beside it. Each card shows the
item's type icon, its title and a line such as "Ada shared a note". Pick the
cards or list view with the icons at the top right.

The chips at the bottom of each card show the item's status, such as **To
read**, and its access, **Can comment** or **Can view**. Select **Open**
to read it. A paper shows **Open note** instead.

If more than one type is shared, **Filter by type** appears. Pick **All** or one
type.

To share your own items in bulk, click **Share my work** at the top right of
**Shared with you**. The **Supervision** page is in its **More actions** menu (⋯)
when you supervise someone. **Share my work** offers **All notes**,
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
shares a paper, a note or a reading list with you, it lands here with the name
of who sent it. You can comment on what they share; the edits stay theirs." A
**Go to your papers** button is shown too. A load failure shows the error text.

The `/shared` screen has no **Remove** button. The owner removes a share in that
item's share dialog, with **Remove** beside the person. When nobody is left, the
dialog shows "Not shared with anyone yet."

## Sharing a note from your workspace folder

On the desktop app your notes are files in your workspace folder. When you
share one, the app gives the note a share key, kept on your device in
`<project>/.weaveforge/local/share-keys.json`, so the note file is not changed. Renaming
or moving the note in the app, or renaming its project, keeps the share. A note
moved to another project takes its share key and history along. The note's text goes to the relay as the shared copy, and the member you picked
gets access there. A note that is not shared never leaves your folder.

### Your file stays yours

While a note is shared, everyone with access edits the shared copy live, you
included. Your file is not changed by their edits. A bar above the editor
reads "Shared copy. Your file stays as it was until you bring the changes in."

- **Bring changes in** merges the shared copy into your file. The app compares
  three texts: your file now, the shared copy now, and the text when you
  started sharing (or at your last bring-in). Lines only one side changed are
  taken as they are, so most bring-ins finish on their own with "Brought the
  shared changes into your file."
- When your file and the shared copy changed the same lines, a merge view
  opens: "Your file and the shared copy changed the same lines. Pick what to
  keep for each part." For each part, choose **Keep mine**, **Keep theirs** or
  **Keep both**. **Bring in** stays off until every part has a choice;
  **Cancel** writes nothing.
- **Stop sharing** asks what your file should keep, because the shared copy is
  deleted: **Merge, then stop** (bring in first, then stop), **Keep my file**
  (your file as it is), or **Keep the shared copy** (your file becomes the
  shared text). **Keep sharing** goes back. After stopping, the note is a plain
  note again and its share key is forgotten.

If the relay can't delete the shared copy, stopping fails with "Could not
finish: …" and nothing is removed, so you can try again.

**History** lists versions of the shared copy, newest first, each with when
and why it was kept: "When sharing started", "When you opened it", "Before
bringing in" or "Before putting a version back". A version the same as the
newest one is not kept again, and the newest 50 are kept. **Put back**
replaces the shared copy with that version as one edit everyone in the note
sees, after keeping the copy as it was, so putting back can itself be undone
from History. **Close** goes back to the bar. The versions are kept on your
device, in `<project>/.weaveforge/local/share-history/`, and are deleted when you stop
sharing.

Shared notes with no starting snapshot show any difference as one part to pick for on their first bring-in.

If the relay can't be reached when you open a shared note, the note opens
from your file as usual and a line under the editor says live sync is
unavailable. Your edits are saved to the file.

If the relay starts the shared note over (for example after a restore), the
editor reconnects on its own and keeps the text you had.

Removing the last person from the share dialog only removes the person. The
shared copy and the key stay until you choose **Stop sharing**.

### Comments on a shared copy

Comments on a shared note or paper are kept in its shared copy on the relay,
not in your file and not on the server.

- People you gave **Can comment** or **Can edit** see the comments under the
  note on `/shared`. Select some text and comment on it, or leave a comment on
  the whole note. New comments from others show up as they are posted.
- You see them with the **Comments** button in the pane's top bar while the
  shared copy is open in the editor. The button is not there for notes that
  are not shared.
- People with **Can view** see no comments and cannot add any.
- **Stop sharing** deletes the shared copy, and its comments with it. Bringing
  changes in does not copy comments into your file.

### Sharing a paper from your workspace folder

A paper in your workspace shares its summary the same way a note does: the
summary becomes the shared copy on the relay, and **Bring changes in**,
**Stop sharing** and **History** work the same, writing back to the paper's
summary. The paper's share key is kept on your device in
`<project>/.weaveforge/local/paper-share-keys.json`, so the paper file is not changed.
A paper can be shared for viewing or commenting only. Tags and the other
fields of the paper are not shared. The person you share with sees it on
`/shared` like a shared note.

### Sharing an experiment from your workspace folder

An experiment in your workspace is shared as a read-only snapshot: its
hypothesis, status and metrics as they are when you save. The snapshot goes to
the relay, and the app puts it there again each time you save the experiment,
change its status, or record metrics, so the person you share with always sees
the latest saved version. An experiment can be shared for viewing only; it
takes no comments and has no view link.

The person you share with sees it on `/shared` as a card without an **Open**
button: the card itself shows the snapshot. If the relay can't be reached, the
card is left out until it can.

The experiment's share key is kept on your device in
`<project>/.weaveforge/local/experiment-share-keys.json`, so the experiment file is not
changed.

Supervision updates also travel over the relay, but they are not listed on
`/shared`.

### View links for a note or paper

A note or paper from your workspace folder can also be shared with a link,
from **Public link** in its share dialog.

- **Create view link** puts the shared copy on the relay (as sharing with a
  person does) and shows the link once. Copy it then: the relay keeps only a
  fingerprint of it, so it cannot be shown again.
- New links expire after the default number of days the dialog shows.
- Anyone signed in to WeaveForge who opens the link gets their own view access
  and lands on the note on `/shared`. Opening your own link just opens it.
- The link is listed under **Public link** with its expiry, apart from the
  people you shared with. **Revoke** stops the link from giving access to
  anyone new; people who already opened it keep their view access until the
  link's expiry date, until you remove them, or until you choose
  **Stop sharing**.
- A revoked or expired link says "This link is not valid any more."

### Notes shared with you

Notes others shared with you over the relay list on `/shared`. Until you open
one, its row reads **Shared note**; after that the row shows the note's first
heading (remembered in this browser). Select **Open** to read the note.

- If the owner let you edit, the note shows an **Edit** button. **Edit** opens
  the live editor on the shared copy; **Done editing** goes back to reading.
  Your edits go only to the shared copy, never to a file of yours. The relay
  itself refuses writes from anyone who may only look or comment.
- Otherwise the note says **Read-only.**
- **Save a copy to my workspace** adds the text as it is now as a new note in
  your workspace ("Saved a copy as a note in your workspace."). If the title is
  taken, the copy is named `Title (copy)`, then `Title (copy 2)`, and so on.
  The copy does not follow later edits.

For someone who may only look, the reading view sends the relay only the first
step of the sync handshake, so it never writes. For someone who may comment it
also sends their comments; it never changes the note text, and the relay
refuses any change from them that touches anything but the comments,
or that adds, changes or deletes someone else's comment. Deleting your own
thread takes its replies with it. It shows the note as offline until the relay confirms it is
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