export type ButtonCell = {
  kind: "btn" | "tool";
  look: "primary" | "default" | "ghost" | null;
  tone: "normal" | "danger";
  size: "sm" | "default" | "lg";
  shape: "text" | "icon";
};

export const COARSE_EXEMPT: string;

export function classifyButton(classList: string[]): ButtonCell | null;
