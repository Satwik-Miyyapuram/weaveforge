"use client";

import { useEffect, useRef, useState } from "react";
import { useScreenActive } from "@/lib/hooks/use-screen-active";

/**
 * Drop files anywhere on a screen to hand them to `onFiles`. Nothing shows
 * until a file is dragged over the window, so the screen keeps its space.
 */
export function FileDropZone({ label, onFiles }: { label: string; onFiles: (files: File[]) => void }) {
  const active = useScreenActive();
  const [over, setOver] = useState(false);
  // dragenter and dragleave fire for every child crossed; count them.
  const depth = useRef(0);
  const dropped = useRef(onFiles);
  dropped.current = onFiles;

  useEffect(() => {
    if (!active) {
      depth.current = 0;
      setOver(false);
      return;
    }
    const isFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const enter = (e: DragEvent) => {
      if (!isFiles(e)) return;
      depth.current += 1;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!isFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    };
    const overHandler = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      // The "+" copy cursor, so the drop reads as an add.
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return;
      depth.current = 0;
      setOver(false);
      // An editor under the pointer already took it (an image into a note).
      if (e.defaultPrevented) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) dropped.current(files);
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", leave);
    document.addEventListener("dragover", overHandler);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("dragover", overHandler);
      document.removeEventListener("drop", drop);
    };
  }, [active]);

  return (
    <>
      {over && (
        <div className="file-drop-overlay" aria-hidden>
          <p className="file-drop-label">Drop here</p>
          <p className="file-drop-hint">{label}</p>
        </div>
      )}
    </>
  );
}
