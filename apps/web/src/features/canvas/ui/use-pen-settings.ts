import { useCallback, useSyncExternalStore } from "react";
import {
  CANVAS_PEN_COLOUR_KEY,
  CANVAS_PEN_WIDTH_KEY,
  DEFAULT_PEN_COLOUR,
  DEFAULT_PEN_WIDTH,
  penColourFrom,
  penWidthFrom,
} from "../application/pen-colour";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";

const subscribeSettings = (listener: () => void) => workspaceSettings.subscribe(listener);
const readPenColour = () => penColourFrom(workspaceSettings.get(CANVAS_PEN_COLOUR_KEY));
const serverPenColour = () => DEFAULT_PEN_COLOUR;
const readPenWidth = () => penWidthFrom(workspaceSettings.get(CANVAS_PEN_WIDTH_KEY));
const serverPenWidth = () => DEFAULT_PEN_WIDTH;

/**
 * The canvas pen's colour and width, kept in the workspace settings file so the pen keeps them across sessions.
 * The colour is the canonical (Paper) hex; it is drawn and shown through the live theme.
 */
export function usePenSettings() {
  const colour = useSyncExternalStore(subscribeSettings, readPenColour, serverPenColour);
  const setColour = useCallback((next: string) => workspaceSettings.set(CANVAS_PEN_COLOUR_KEY, next), []);
  const width = useSyncExternalStore(subscribeSettings, readPenWidth, serverPenWidth);
  const setWidth = useCallback((next: number) => workspaceSettings.set(CANVAS_PEN_WIDTH_KEY, next), []);
  return { colour, setColour, width, setWidth };
}
