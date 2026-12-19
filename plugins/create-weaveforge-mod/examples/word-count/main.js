// Example mod: a page with a text box that counts as you type.

const WORDS_PER_MINUTE = 200;

/** Words, characters and minutes to read `text`. */
export function count(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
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
      const update = () => {
        const { words, characters, minutes } = count(box.value);
        result.textContent = `${words} words · ${characters} characters · ${minutes} min read`;
        api.settings.set("text", box.value);
      };
      box.addEventListener("input", update);
      update();
      return () => box.removeEventListener("input", update);
    },
  });
}
