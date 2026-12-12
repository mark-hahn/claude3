import type { AttachedFile } from "../shared/types.ts";
import { say } from "./say.ts";

// Every alt-click's copy: the text to the clipboard and a light-red flash on what was clicked.
export function copy(text: string, el: HTMLElement): void {
  void navigator.clipboard.writeText(text);
  flash(el);
}
const flash = (el: HTMLElement): void => void el.animate([{ backgroundColor: "#ffc9c9" }, { backgroundColor: "#ffc9c9" }], 200);

// A prompt's pictures (each the PNG data URI as sent or last cropped) and files, as a prompt box
// keeps them waiting.
export type CopiedItems = { pictures: string[]; files: (AttachedFile & { dataUri: string })[] };
const ITEMS_TYPE = "application/x-claude3-items";
let copied: { id: string; items: Promise<CopiedItems> } | null = null;
// Alt-click on a picture or file icon copies all its prompt's pictures and files. They stay in the
// page, every tab's; the clipboard gets only a mark naming this copy, which Ctrl-V in a prompt box
// reads back (copiedItems), so any later copy, here or in another program, ends it. The mark goes
// on through a synchronous copy event: a paste event can't see the async clipboard's own types.
// Window capture, ahead of Monaco's copy handler. The items may still be loading from a backend.
export function copyItems(items: Promise<CopiedItems>, el: HTMLElement): void {
  const id = crypto.randomUUID();
  // Its failure shows when it is pasted.
  items.catch(() => {});
  copied = { id, items };
  let marked = false;
  const put = (event: ClipboardEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData!.setData(ITEMS_TYPE, id);
    marked = true;
  };
  window.addEventListener("copy", put, true);
  document.execCommand("copy");
  window.removeEventListener("copy", put, true);
  if (marked) flash(el);
  else say("The pictures and files were not copied: the browser refused the clipboard.");
}
// The items behind a paste, or null when its clipboard holds no mark of this page load's last copy.
export const copiedItems = (data: DataTransfer | null): Promise<CopiedItems> | null => (copied && data?.getData(ITEMS_TYPE) === copied.id ? copied.items : null);

// Alt-click in a fenced code block or an inline code span copies just that text (no backticks). For a
// capture-phase click listener on whatever holds rendered markdown, so it wins over every other alt-click
// (a box's whole-text copy included).
export function copyCodeBlock(event: MouseEvent): void {
  const target = event.target as HTMLElement;
  const block = event.altKey ? (target.closest("pre") ?? target.closest("code")) : null;
  if (!block) return;
  event.stopPropagation();
  event.preventDefault();
  copy(block.textContent ?? "", block);
}
