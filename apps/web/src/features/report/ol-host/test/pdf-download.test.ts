import assert from "node:assert/strict";
import test from "node:test";
import { installPdfDownload, pdfOutputPath } from "../pdf-download";

const ORIGIN = "https://app.localhost";
const HREF = `${ORIGIN}/download/project/abc/build/19a-1/output/output.pdf?compileGroup=standard&popupDownload=true`;

test("the download link names the project's output route, which the bridge may fetch", () => {
  assert.equal(
    pdfOutputPath(HREF, ORIGIN),
    "/project/abc/build/19a-1/output/output.pdf?compileGroup=standard&popupDownload=true",
  );
});

test("other links are not PDF downloads", () => {
  for (const href of [
    `${ORIGIN}/project/abc/build/1/output/output.pdf`,
    `${ORIGIN}/download/project/abc/build/1/output/output.log`,
    `https://www.overleaf.com/download/project/abc/build/1/output/output.pdf`,
    `${ORIGIN}/download/project/abc/output/output.pdf`,
    "#",
  ]) {
    assert.equal(pdfOutputPath(href, ORIGIN), null, href);
  }
});

function click(href: string | null) {
  const anchor = href === null ? null : { href };
  let prevented = false;
  const event = {
    target: { closest: (selector: string) => (selector === "a[href]" ? anchor : null) },
    preventDefault: () => {
      prevented = true;
    },
  };
  return { event, prevented: () => prevented };
}

test("a click on the download button fetches the PDF and saves it", async () => {
  const listeners: ((event: unknown) => void)[] = [];
  const target = {
    addEventListener: (_: string, listener: (event: unknown) => void) => listeners.push(listener),
    removeEventListener: (_: string, listener: (event: unknown) => void) => listeners.splice(listeners.indexOf(listener), 1),
  };
  const fetched: string[] = [];
  const saved: [string, string][] = [];
  let stop = () => {};
  const done = new Promise<void>((resolve) => {
    stop = installPdfDownload(target, {
      origin: ORIGIN,
      fetch: async (url: string) => {
        fetched.push(url);
        return new Response("%PDF", { status: 200 });
      },
      save: async (blob: Blob, name: string) => {
        saved.push([await blob.text(), name]);
        resolve();
      },
    });
  });
  const other = click(`${ORIGIN}/project/abc`);
  listeners[0]!(other.event);
  assert.equal(other.prevented(), false);
  const download = click(HREF);
  listeners[0]!(download.event);
  assert.equal(download.prevented(), true);
  await done;
  assert.deepEqual(fetched, ["/project/abc/build/19a-1/output/output.pdf?compileGroup=standard&popupDownload=true"]);
  assert.deepEqual(saved, [["%PDF", "output.pdf"]]);
  stop();
  assert.equal(listeners.length, 0);
});

test("a failed fetch saves nothing and reports", async () => {
  const listeners: ((event: unknown) => void)[] = [];
  const target = {
    addEventListener: (_: string, listener: (event: unknown) => void) => listeners.push(listener),
    removeEventListener: () => {},
  };
  const saved: string[] = [];
  const failed = new Promise<unknown>((resolve) => {
    installPdfDownload(target, {
      origin: ORIGIN,
      fetch: async () => new Response("no", { status: 404 }),
      save: async (_: Blob, name: string) => {
        saved.push(name);
      },
      onError: resolve,
    });
  });
  listeners[0]!(click(HREF).event);
  assert.match(String(await failed), /404/);
  assert.deepEqual(saved, []);
});
