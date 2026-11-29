/**
 * The title a received relay note shows on /shared. The relay carries no title, so
 * a note reads "Shared note" until it is opened once; the viewer then remembers its
 * first heading here, per browser. Storage can be blocked, so every access is guarded.
 */
const PREFIX = "wf.sharedNoteTitle.";

export const UNOPENED_NOTE_TITLE = "Shared note";

export function cachedNoteTitle(shareKey: string): string {
  try {
    return window.localStorage.getItem(PREFIX + shareKey) ?? UNOPENED_NOTE_TITLE;
  } catch {
    return UNOPENED_NOTE_TITLE;
  }
}

export function rememberNoteTitle(shareKey: string, title: string): void {
  try {
    window.localStorage.setItem(PREFIX + shareKey, title);
  } catch {
    // Blocked storage only means the list keeps the generic title.
  }
}
