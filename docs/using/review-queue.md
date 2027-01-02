---
covers:
  - apps/web/src/app/ai-review
  - apps/web/src/features/ai-assistant/ui
checked: 2027-01-02
---
# AI review queue

The review queue is where AI suggestions wait for you. Nothing in the suggestion
changes your workspace until you accept it. How the assistant makes suggestions
is in [The AI assistant](ai-assistant.md).

## How to

### Open the queue

1. Open **AI suggestions** under Inbox in the sidebar, or go to `/ai-review`. The
   page is titled **AI suggestions**.
2. The wiki screen has an **Open review queue** button. The extraction table has
   an **Open AI review →** link. Both open the same page.

### Read a suggestion

1. The suggestions are rows of one card, newest first. The line under the title
   says how they are ordered and how many are waiting. Use the inline **Filter suggestions…**
   box to narrow the list by title, kind, or content, and switch grouping between
   **Newest**, **By document**, and **By kind**.
2. The left of a row shows the kind icon and label, such as **Paper update**,
   over the title, plus a green **New** chip for suggestions that create a new
   note or record. The title is the suggestion's own title; without one, it falls
   back to the kind's name, or a sentence for a paper note append or a paper field.
3. The middle shows the change. **After** is the text the suggestion writes. A
   suggestion that creates a note or a log entry also shows **Before** with
   "Nothing yet".
4. A suggestion with evidence shows it under **Evidence**. Each evidence item
   shows its source, the excerpt, and a link.
5. A suggestion with no evidence shows its sources under **Sources**. A source with a
   known title shows that title. Only ids of 32 or more hex characters are shortened, to 8 characters.

### Accept a suggestion

1. Click **Accept** on the row. For a paper note it reads **Accept and append**.
   For a paper field it reads **Accept and write cell**.
2. The button reads **Applying…** while the write runs.
3. The row leaves the list when the write is done. If the write cannot be
   applied, see [Edge cases](#edge-cases).

### Keyboard triage & quick actions

- Press `j` / `k` to move selection down or up through suggestions.
- Press `a` to accept the focused suggestion, or `d` to dismiss it.

### Dismiss a suggestion

1. Click **Dismiss** on the row (or press `d`). The suggestion leaves the list and
   shows a 5-second **Undo** toast before the dismissal commits.

### Accept or dismiss many at once

1. Switch grouping between **Newest**, **By document**, and **By kind**.
2. Each group with more than one suggestion has **Dismiss N** and **Accept N** buttons, where N is the group size.
3. Click **Accept safe (N)** in the header to apply all additive/non-destructive suggestions at once.
4. Open the **⋯** menu for **Accept all**, **Dismiss all**, and **AI settings**.
5. A bulk action waits 5 seconds before it runs. Click **Undo** in the bar
   that appears to cancel it. The rows stay out of the list while the bar is shown.

### Edit a suggestion before accepting

The review screen has no editor. You cannot change the text of a suggestion
here. Dismiss it, and ask the assistant again.

## Reference

### Suggestion kinds

These are the names on the rows and in the **Group by kind** headings.

| Kind | Row name |
|---|---|
| `append_paper_note` | Append to paper note |
| `create_vault_note` | Create note |
| `create_log_entry` | Create log entry |
| `paper_update` | Paper update |
| `paper_field_value` | Extraction field value |
| `reading_list_change` | Reading-list change |
| `relation` | Graph relation |
| `zotero_import` | Zotero import |
| `milestone_follow_up` | Milestone follow-up |
| `experiment_follow_up` | Experiment follow-up |
| `edit_vault_note` | Edit note |
| `append_vault_note` | Append to note |
| `report_edit` | Report section notes |
| `milestone_status` | Milestone status |
| `experiment_update` | Experiment update |
| `paper_annotation` | Paper highlight |

### Accept button labels

| Kind | Button |
|---|---|
| `append_paper_note` | Accept and append |
| `paper_field_value` | Accept and write cell |
| all others | Accept |

### Messages

| Message | When |
|---|---|
| Nothing to review | The queue is empty. The text under it: "New AI suggestions will appear here. Nothing changes in your research workspace until you accept it." |
| Newest first · N waiting | Shown under the page title. It reads "By document" or "By kind" when grouped. |
| Not applied: the target changed since this was suggested. | One accept found the target changed, or was missing. |
| N not applied: the target changed since it was suggested. | A bulk accept skipped N suggestions because their targets changed. |
| Stopped: ... N still pending. | A bulk run stopped on an error. The rest stay in the queue. |
| Accepted, but the page list could not refresh. | The write worked, but the page list did not reload. |
| Created “title”. Open page → | A new vault note was created by an accept. |
| Unverified match | Evidence hint: the source may have changed since it was cited. |
| Locus not found | Evidence hint: the cited sentence is not in the excerpt. |
| Accepting N… / Dismissing N… | Shown in the bar while a bulk action waits to run. |

### Limits

- A bulk action waits 5 seconds before it runs, so **Undo** can cancel it.
- Bulk actions apply only to the rows shown, not to rows hidden by a waiting **Undo**.

## Edge cases

### Empty queue

With no pending suggestions the page shows **Nothing to review**. The waiting
count and the groups are not shown.

### Target deleted since the suggestion

The write checks that its target still exists. If the target is gone, the
accept is not applied and the page shows "Not applied: the target changed since
this was suggested." The suggestion stays in the queue until you dismiss it.

### Target edited since the suggestion (stale)

A suggestion records the state it was made from. If the target has changed since,
the accept is not applied. The page shows the same "Not applied" message. Bulk
accepts report a count instead: "N not applied: the target changed since it was suggested."

Evidence can also show **Unverified match** on a row. This means the source may
have changed since it was cited. Check the excerpt before you accept.

### Bulk accept

**Accept all** and **Accept N** run one suggestion at a time. A suggestion that
is not applied is skipped and counted. If a run stops on an error, the message
begins "Stopped:" and says how many are still pending.

## How it works

Suggestions come from three places. The assistant makes them through its tools.
The wiki scan queues pages for review. MCP agents send them through the `suggest_*`
tools, such as `suggest_note_create`, `suggest_log_entry` and `suggest_paper_update`.
All three end in the same pending list. This page only reads that list, and
accept and dismiss call the app's write code.

Source: `apps/web/src/features/ai-assistant/ui/ai-proposal-review-screen.tsx`,
`apps/web/src/features/ai-assistant/application/parts.ts`,
`apps/shell/src/local_http/mcp_suggest.rs`

## Related

- [The AI assistant](ai-assistant.md) — how suggestions are made and what the assistant may read
- [Wiki](wiki.md) — queueing pages for review from the wiki scan
- [Papers](papers.md) — the papers that paper notes and field values are written to
