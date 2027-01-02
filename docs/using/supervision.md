---
covers:
  - apps/web/src/app/supervision
  - apps/web/src/features/org/ui/supervision-screen.tsx
  - apps/web/src/features/sharing/infrastructure/relay-supervision-feed.ts
checked: 2027-01-02
---
# Supervision

The Supervision screen shows a supervisor the work of the students below them in the lab. You see their milestones and logbook, live or as a check-in they sent. Setting up the lab is covered in [Organisations](organisations.md).

## How to

### See your students

1. Open **Supervision** in the sidebar. It is shown to professors and PhD supervisors.
2. The heading reads **Supervision**. Beside it, a count reads "N students" (or "1 student"), plus "N new check-ins" when any were sent in the last seven days.
3. **Invite**, in **More actions** (⋯) at the top right, opens Settings → Organization, where you add students. It is shown only when your WeaveForge has organizations.
4. **Check-ins this week** lists each check-in sent in the last seven days, newest first, with its title and the student's name. Choose **Open** to open that student's panel. The card is hidden when there are none.
5. **This week** is a grid of Monday to Friday, one row per student. A day shows **Log** or **Weekly log** for each log entry and **Check-in** for each check-in sent that day; several of one kind read "Log ×2". Today's column is shaded. On a weekend the grid shows the week just past.
6. The **Your team** list shows everyone below you, at any depth. Each row shows the person's initials and name (or email); their role is shown in the **This week** grid.
7. Choose a name to open their panel. The first student in the list opens by default.

### Read a student's check-ins

1. Open a student's panel. The **Check-ins (N)** card lists the check-ins they sent.
2. Pick one in the **Reviewing** dropdown. Each entry shows the check-in title and the date it was sent.
3. A note from the student, if any, appears under the dropdown. It is headed "Note from" and their first name.
4. The **Milestones**, **Logbook** and any experiment or report cards then show what the student sent. Their badge reads **Snapshot**.
5. With no check-ins, the cards show the student's current data. Their badge reads **Live**.

### Send a check-in as a student

1. Open **Logbook** and choose **Send check-in**. The dialog is titled "Send check-in".
2. Enter a **Title**. The placeholder is "Week 12 check-in". The button stays off until the title is not empty.
3. Optionally write a **Note to supervisor (optional)**.
4. Choose **Send check-in**. The button reads "Sending…" while it sends.
5. The check-in freezes your current milestones and log entries. It does not change after you send it.

### What "Live" shows when your work is in files

When your plan and logbook are files in your workspace, the server holds no
copy of them. Each check-in you send also puts your milestones and log entries
from the open project on the sharing relay, where only the supervisors above
you can read them. Your supervisors' **Live** cards show that copy, so they are
as current as your last check-in. If the copy can't be put on the relay, the
check-in is still sent. A supervisor whose student has not yet sent a check-in,
or who can't reach the relay, sees what the server has instead.

## Reference

### Who sees Supervision

| Your role | What you see |
| --- | --- |
| Professor | **Your team** with all students below you. |
| PhD supervisor | **Your team** with the master's students below you. |
| Master's student | "You don’t supervise anyone." No team list. |

### What a supervisor sees

| Card | Heading | Empty state |
| --- | --- | --- |
| Check-ins | `Check-ins (N)` | "No check-ins yet. Live plan and logbook are shown below until they send one." |
| Milestones | `Milestones (N)` | "No milestones yet." |
| Logbook | `Logbook (N)` | "No log entries yet." |
| Experiments | `Experiments (N)` | "No experiments yet." Shown only for a check-in that has experiments. |
| Report progress | `Report progress (N)` | "No report sections yet." Shown only for a check-in that has a report. |

Each milestone shows **Target date** when it has one.

### Edge cases

| Situation | What happens |
| --- | --- |
| Professor or PhD supervisor with no students | The team list is empty. The screen shows **No students yet**, "Students show here when they join your lab with an invite code and pick you as supervisor, or when you create their account in Settings → Organization." (without organizations it ends after "pick you as supervisor."), and an **Open sharing** button. The header reads "0 students". |
| Master's student, or no profile loaded yet | The screen shows only "You don’t supervise anyone." |
| Profile cannot load | The screen shows "Could not load your profile:" and the error. |
| Student's data cannot load | The panel shows the error in place of its cards. |
| Offline | In **Logbook**, **Past check-ins** shows "Past check-ins show when you are online." when it cannot load. |
| Student leaves the lab | They drop out of your **Your team** list, because the team is read from the lab's current members. A check-in they already sent does not change. |
| You own the lab | **Leave** is not offered. Only members who do not own the lab see it. |

### Messages

| Text | Where |
| --- | --- |
| "Loading supervision…" | While the screen loads. |
| "Leave lab?" | Confirmation before you leave a lab. Button: **Leave lab**. |
| "Sending…" | While a check-in is sent. |

## How it works

- **Team view.** Your team is the people below you in the supervisor tree, at any depth. The rule is `students_of` in `crates/wf-core/src/member.rs`.
- **Check-ins.** A check-in is a frozen copy of the project's milestones, logbook, experiments and report sections. It is stored in the `lab_snapshots` table, read and written by the org feature.
- **Leaving.** When you leave your active lab, the relay moves your profile to your newest remaining lab, or to standalone if you have none. See `apps/relay/server/src/org_members.rs`.

Source: `apps/web/src/features/org/ui/supervision-screen.tsx`, `apps/web/src/features/org/infrastructure/parts.ts`, `apps/web/src/features/logbook/ui/logbook-screen.tsx`

## Related

- [Organisations](organisations.md): creating and joining a lab, invite codes, roles.
