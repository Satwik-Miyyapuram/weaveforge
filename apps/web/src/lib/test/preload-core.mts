/**
 * Loaded with `--import` before every web test file (scripts/run-tests.mjs),
 * so code that calls `readyCore()` synchronously finds the core loaded.
 * `.mts` because the web package is CommonJS, where top-level await fails.
 *
 * Also installs Chromium/WebView2's strict WebIDL receiver check on
 * `globalThis.fetch`: calling a detached `globalThis.fetch` as a method on
 * another object (`opts.fetchFn(...)` / `this.fetchFn(...)`) throws
 * `Illegal invocation` in browsers and WebView2, whereas Node's Undici fetch
 * would otherwise accept it and hide the bug until release.
 */
import { loadTestCore } from "./load-test-core";

const nativeFetch = globalThis.fetch;
if (typeof nativeFetch === "function") {
  globalThis.fetch = function fetch(
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit,
  ) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    return nativeFetch.call(globalThis, input, init);
  };
}

await loadTestCore();
