import fs from "node:fs";

/**
 * Puts back route files a killed desktop build left renamed with `suffix`. A file
 * whose original name is free is renamed back; one whose name is taken is a clash
 * the caller reports, since only a person can tell which copy to keep.
 */
export function putBackLeftHeld(leftHeld, suffix) {
  const restored = [];
  const clashes = [];
  for (const heldFile of leftHeld) {
    const file = heldFile.slice(0, -suffix.length);
    if (fs.existsSync(file)) {
      clashes.push(heldFile);
    } else {
      fs.renameSync(heldFile, file);
      restored.push(file);
    }
  }
  return { restored, clashes };
}
