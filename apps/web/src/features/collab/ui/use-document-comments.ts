"use client";

import { useSyncExternalStore } from "react";
import { commentsFor, subscribeComments, type DocumentComments } from "../application/parts";

/** The open shared copy's comments for a `<kind>:<id>` key, or null when none is showing. */
export function useDocumentComments(docKey: string): DocumentComments | null {
  return useSyncExternalStore(subscribeComments, () => commentsFor(docKey), () => null);
}
