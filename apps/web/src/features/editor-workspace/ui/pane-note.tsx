/**
 * A message in a pane with its next step (N18, N19), and the screen's error
 * banner with a dismiss (N17).
 */
import { Button, CloseButton } from "@/components/button";

export interface PaneNoteAction {
  label: string;
  run: () => void;
}

export function PaneNote({ message, actions = [] }: { message: string; actions?: readonly PaneNoteAction[] }) {
  return (
    <div className="pane-note">
      <p className="muted">{message}</p>
      {actions.length > 0 ? (
        <div className="pane-note-actions">
          {actions.map((action) => (
            <Button key={action.label} size="sm" onClick={action.run}>
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function WorkspaceError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <p className="error workspace-error">
      {message} <CloseButton label="Dismiss" size="sm" onClick={onDismiss} />
    </p>
  );
}
