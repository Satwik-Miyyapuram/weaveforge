---
covers:
  - apps/web/src/features/canvas
  - apps/web/src/features/editor-workspace/ui/canvas-document.tsx
  - apps/web/src/features/vault
  - crates/wf-core/src/canvas
checked: 2027-01-02
---
# Canvas

A canvas is a free-form page, like a page in OneNote. Put text boxes, pictures,
handwriting, note and file cards, web links and labelled groups anywhere on a
very large board, and pan and zoom around it. You write on it with the same
pens as on an [ink page](ink.md). A canvas is saved as a `.canvas` file in the
JSON Canvas format, the same format Obsidian uses, so a canvas you make here
opens in Obsidian and the reverse. Handwriting is kept beside the file, in a
`<name>.canvas.ink` folder, which Obsidian does not draw.

## How to

### Create a canvas

You can create a canvas from **Notes** (via the split `+▾` create menu → **New canvas**),
from **Home** (**Quick add → New canvas**), or in the **Workspace** Explorer (**New page**
or **New page here** on the Notes row). Give it a name and press Enter; the canvas is saved as
`<name>.canvas` in your notes folder. You can delete it the same way as a note.
To rename it, rename its file in your workspace folder; the app picks the change
up. A canvas sits at the top of the notes tree, not inside a folder or a note, so
the Explorer does not offer Rename or drag for it. A `.canvas` file already
in your notes, for example one imported from an Obsidian vault, opens and saves
as described below.

A canvas opens in the canvas editor on the Notes page. Its card in the Notes list
says "Canvas" where a note shows its first lines. In the editor, a canvas tab and
its breadcrumb end in `.canvas`.

A page imported from OneNote is also a canvas. See
[Import a OneNote section](onenote-import.md).

### Write and draw

A canvas has the same ink bar as an ink page, in the top row of the Editor
while the page's tab has focus. **Pen (P)**, **Highlighter (H)**, **Eraser (E)**,
**Lasso (L)**, **Undo** and **Redo** work as they do there; see
[Ink](ink.md). The board has no pages, so the bar has no page number and no
add-page button. On the Notes page the bar sits above the board, and what does
not fit in one row moves into the **More ink options** menu (⋯), as it does for a note.

- Write anywhere: the pen draws over cards too.
- Pen pressure, the pen's back end to erase, and wet ink while you write work
  as on an ink page.

### Add things

All card creation lives in the **Insert** menu on the toolbar:

- **Insert → Text box** arms the text tool. Drag out a box where you
  want it, or click for a box of the usual size. The box opens for typing.
- **Insert → Note or file…** opens a live-filtering file picker modal to insert
  a card for a note, paper, or attachment in your workspace. Double-click the card
  to open that file. If it is not in this workspace, the card says so.
- **Insert → Link…** adds a card for a web address. Only `http://` and `https://`
  addresses are allowed, and the address opens in your browser.
- **Insert → Group** adds a labelled frame. Type its label in place.
- **Pictures** are added by pasting an image or dragging one onto the page. A
  picture is shown at its natural size, up to 640 px wide.

### Move, resize and type

Cards answer only to **Select (V)** and the text tool; with a pen in hand,
you write over them.

- With **Select (V)**, drag a card to move it. Shift-click adds to the
  selection. Drag a group to move the cards inside it with it.
- Click a text box to type in it, in Markdown. Its text wraps at the box's
  width. Press Escape to finish.
- Select a card to show its **8-way resize handles** (corners and edges), then drag
  any handle to resize. A picture keeps its aspect ratio while you resize it.
- Drag the empty board to pan.

### Pan and zoom

Pan and zoom work as on an ink page: drag with one finger, pinch with two,
scroll to pan, and Ctrl and scroll to zoom around the pointer. The **Zoom in**
and **Zoom out** buttons on the bar zoom around the middle of the view, so what
you were looking at stays in sight.

### Undo, delete and keys

- Ctrl+Z or **Undo** undoes, and Ctrl+Shift+Z, Ctrl+Y or **Redo** redoes,
  your changes in the order you made them, cards and ink alike: draw, move a
  card, draw again, and Undo takes away the second stroke, then the move, then
  the first stroke. A text edit is one step.
- Select a card, then press Delete or Backspace to remove it.
- The arrow keys move the selected cards 1 px, or 10 px with Shift.
- These keys act on cards only while the canvas has focus, and never while you
  are writing in a card or a toolbar field, so editing a card's text cannot
  delete it.
- Strokes are selected, moved and removed with **Lasso (L)**, as on an ink page.

### Arrows

Arrows already in a `.canvas` file are drawn as straight lines, with their
colours and labels. You cannot draw or move arrows in the editor yet. Edit them in
Obsidian, or in the file itself.

### Colours

The pens use the ink bar's colours. A card colour already set in the file is
shown and kept: the presets 1 to 6 follow your theme, and a hex colour such as
`#e0a030` is drawn as it is. You cannot change a card's colour here; edit the
`.canvas` file in an editor or in Obsidian.

### Excalidraw drawings

Both are under Excalidraw in the **More** menu (⋯).

- **Import…** adds a drawing to the page you have open. Pick an
  `.excalidraw` file or an Obsidian `.excalidraw.md` file. Hand drawing, lines
  and shapes become ink on the board, text becomes text boxes, and pictures are
  stored with the page. What was already on the page stays. Undo removes the
  whole drawing in one step.
- **Export** downloads the page as `page.excalidraw`, which opens
  on excalidraw.com or in Obsidian's Excalidraw plugin. Text boxes, pictures
  and arrows go across; other cards go as text. Handwriting does not go across
  yet.
- What a drawing or a page has that the other side cannot show is named in
  the status above the page, for example an element type the
  canvas does not draw or a picture that could not be read.

### Save

Changes save a moment after you stop editing. You do not need a save button.
If the status above the page shows a count of issues, the file has
something the JSON Canvas format does not allow, such as an edge that points at a
node that does not exist. Hover the count to see each issue. If a save fails, the
error shows in the same place.

### Saving and conflicts

Two places can edit the same canvas, for example two devices or a teammate. A
save is checked against what is stored. If nobody else changed the canvas, your
version is written. If somebody did, the two versions are merged. When the
merge is clean, the merged canvas is written. When it is not clean, or the
merge would not be a valid canvas, your version is saved and theirs is kept as a
copy named "<title> (conflict <date>)" beside it, or "<title> (conflict <date> 2)"
if that name is taken. The copy is a canvas too, so you can open it and move things across. Nothing is thrown away.

While you are editing, a change made somewhere else waits until your save
lands. Then the canvas shows what was stored: the merge, or their version if it
was saved after yours.

If a save fails, for example because you are offline, the editor keeps your
changes and tries again, waiting longer each time up to 30 seconds. If the
canvas keeps changing under you, the save stops with "This note kept changing
while it was being saved; your text is still in the editor." and you can save
again.

### In your workspace folder

Each canvas is a `.canvas` file in `notes/`, named after its title, with no
frontmatter. The file is the canvas: its name is the title and its text is the
page. You can edit it in Obsidian and the change comes in live. Renaming the
file renames the canvas. If both sides changed it, see
[When two places save at once](notes.md#when-two-places-save-at-once).

## Obsidian compatibility

- Canvases are plain `.canvas` files, so you can copy them to an Obsidian vault
  and open them there.
- Anything in a `.canvas` file that WeaveForge does not show, such as a field
  added by another app, is kept when you save. Colours set elsewhere are shown
  and kept too (see Colours above).
- Handwriting is stored in the `<name>.canvas.ink` folder beside the file,
  which Obsidian does not draw, so strokes made here show only in WeaveForge.
  A canvas from an older version kept its strokes inside the file; they move
  into the folder the first time the canvas opens.
- A file that is not valid JSON Canvas does not open. The editor shows the
  error instead, and the file is not changed.

## Limits

- Canvases are for arranging things. For long writing, use a [note](notes.md).
- The board is very large but not endless.
