// Example mod: a page with a text box that counts as you type.

const WORDS_PER_MINUTE = 200;
const SAVE_DELAY_MS = 400;

function isSpace(code) {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** Words, characters and minutes to read `text` in a single pass. */
export function count(text) {
  let words = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i += 1) {
    if (isSpace(text.charCodeAt(i))) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      words += 1;
    }
  }
  return { words, characters: text.length, minutes: Math.ceil(words / WORDS_PER_MINUTE) };
}

/** @param {import("@weaveforge/mod-api").ModApi} api */
export function onload(api) {
  api.ui.registerPage({
    id: "main",
    label: "Word count",
    mount(el) {
      el.innerHTML = `<div class="word-count">
  <textarea aria-label="Text to count" placeholder="Paste text here"></textarea>
  <p class="word-count-result" role="status"></p>
</div>`;
      const box = el.querySelector("textarea");
      const result = el.querySelector(".word-count-result");
      const saved = api.settings.get("text");
      box.value = typeof saved === "string" ? saved : "";
      const renderCount = () => {
        const { words, characters, minutes } = count(box.value);
        result.textContent = `${words} words · ${characters} characters · ${minutes} min read`;
      };
      let saveTimer = null;
      const flushSave = () => {
        if (saveTimer === null) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        api.settings.set("text", box.value);
      };
      const onInput = () => {
        renderCount();
        if (saveTimer !== null) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          saveTimer = null;
          api.settings.set("text", box.value);
        }, SAVE_DELAY_MS);
      };
      box.addEventListener("input", onInput);
      renderCount();
      return () => {
        box.removeEventListener("input", onInput);
        flushSave();
      };
    },
  });
}
