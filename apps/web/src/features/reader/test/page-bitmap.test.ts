import assert from "node:assert/strict";
import test from "node:test";

import { showPageBitmap } from "../ui/pdf-reader/page-bitmap";

test("showPageBitmap does not overwrite img dimensions when superseded or decode is aborted", async () => {
  const revoked: string[] = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:page-1";
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  try {
    // Case 1: decode rejects because a newer render replaced img.src (e.g. Fit page -> Rotate)
    const imgAborted = {
      src: "",
      style: { width: "760px", height: "580px" },
      decode: () => Promise.reject(new Error("aborted")),
    } as unknown as HTMLImageElement;
    const canvas = {
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(["png"])),
    } as unknown as HTMLCanvasElement;

    const ok1 = await showPageBitmap(imgAborted, canvas, 450, 580, () => false);
    assert.equal(ok1, false);
    assert.equal(imgAborted.style.width, "760px", "aborted decode must not clobber newer landscape width");
    assert.equal(imgAborted.style.height, "580px");
    assert.deepEqual(revoked, ["blob:page-1"]);

    // Case 2: render became stale while decode was in flight
    let stale = false;
    const imgStale = {
      src: "",
      style: { width: "760px", height: "580px" },
      decode: async () => {
        stale = true;
      },
    } as unknown as HTMLImageElement;

    const ok2 = await showPageBitmap(imgStale, canvas, 450, 580, () => stale);
    assert.equal(ok2, false);
    assert.equal(imgStale.style.width, "760px", "stale decode must not clobber newer width");
    assert.equal(imgStale.style.height, "580px");
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});
