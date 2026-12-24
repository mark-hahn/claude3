// claude2's Monaco setup (its webviews.ts monacoScript / monacoStyle), shared by the prompt box and
// the Snips: the worker, the theme, the user's editing keys, the editor options, the gutter's line
// dots, the list keys (Tab, Shift-Tab, Enter, Backspace, #), and the untabbing of text that arrives.
// Every editor feature, and every language's colouring (each loaded on first use) but none of the
// language services, which need workers of their own.
import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/features/register.all";
import "monaco-editor/editor/browser/coreCommands";
import "monaco-editor/languages/definitions/register.all";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import { openWeb } from "./api.ts";
import { headingEnter, joinLines } from "./blankLines.ts";
import "./monaco.css";

export { monaco };
type Editor = monaco.editor.IStandaloneCodeEditor;

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
// An editor's alt-clicked web link opens where every link on the page does: the Windows default browser.
monaco.editor.registerLinkOpener({
  open: (resource) => {
    if (!/^https?$/.test(resource.scheme)) return false;
    openWeb(resource.toString(true));
    return true;
  },
});
const themeColors = { "editor.background": "#fcfcfb", foreground: "#000000", descriptionForeground: "#000000", "input.placeholderForeground": "#000000", "keybindingLabel.foreground": "#000000" };
// Black wherever the stock light theme greys text: html delimiters, widget text, placeholders.
monaco.editor.defineTheme("claude2", { base: "vs", inherit: true, rules: [{ token: "delimiter.html", foreground: "000000" }], colors: themeColors });
// JSON's only colouring is in its language service; JavaScript's does it well enough. Vue as
// HTML: the template's tags, <script> as JavaScript (even lang="ts"), <style> as CSS. Shell
// scripts without an extension (./run, ./deploy) are known by their #! line.
monaco.languages.register({ id: "javascript", extensions: [".json", ".jsonc"] });
monaco.languages.register({ id: "html", extensions: [".vue"] });
monaco.languages.register({ id: "shell", firstLine: "^#!.*\\b(ba|z)?sh\\b" });
// Logs, such as vite-console.log's "[22:30:57] log ...": the leading [time] and the level after
// it (blue, warn purple, errors red), [tags] red and (tags) blue as the prompt box shows them,
// dates and times, error and warning words, strings, numbers.
// Each rule is tried at the start of what is left of the line, so words are eaten whole by the
// last rule rather than matched from their middle.
monaco.languages.register({ id: "log", extensions: [".log"] });
const logLevel = { cases: { "error|uncaught|unhandled|fatal": "constant", "warn|warning": "keyword.flow", "@default": "keyword" } };
monaco.languages.setMonarchTokensProvider("log", {
  ignoreCase: true,
  tokenizer: {
    root: [
      [/^(\[[^\]]*\])(\s*)(\w+)/, ["type", "", logLevel]],
      [/\[[^\]]*\]/, "string"],
      [/\([^)]*\)/, "keyword"],
      [/\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d)?(\.\d+)?Z?)?|\d\d?:\d\d(:\d\d(\.\d+)?)?/, "type"],
      [/(errors?|fail(s|ed|ure)?|fatal|uncaught|unhandled|exception)\b/, "constant"],
      [/warn(ing|ings)?\b/, "keyword.flow"],
      [/(true|false|null|undefined)\b/, "keyword"],
      [/"[^"]*"/, "string"],
      [/\d+(\.\d+)?\b/, "number"],
      [/\w+/, ""],
    ],
  },
});
// The user's own VS Code editing keys. Ctrl-D is otherwise Monaco's add-next-match, and
// shift-alt-left/right its smart select.
const { KeyMod, KeyCode } = monaco;
// These rules are page-wide; the Files pane's editor, marked by this context key, takes only Ctrl-D's
// and Ctrl-J's.
const typing = "textInputFocus && !stockEditor";
const writable = `${typing} && !editorReadonly`;
monaco.editor.addKeybindingRules([
  { keybinding: KeyMod.CtrlCmd | KeyCode.KeyD, command: "editor.action.deleteLines", when: "textInputFocus && !editorReadonly" },
  { keybinding: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyD, command: "editor.action.duplicateSelection", when: writable },
  { keybinding: KeyMod.CtrlCmd | KeyMod.Shift | KeyMod.Alt | KeyCode.KeyU, command: "editor.action.transformToUppercase", when: writable },
  { keybinding: KeyMod.CtrlCmd | KeyMod.Shift | KeyMod.Alt | KeyCode.KeyL, command: "editor.action.transformToLowercase", when: writable },
  { keybinding: KeyMod.Shift | KeyMod.Alt | KeyCode.LeftArrow, command: "cursorUndo", when: typing },
  { keybinding: KeyMod.Shift | KeyMod.Alt | KeyCode.RightArrow, command: "cursorRedo", when: typing },
]);
// Ctrl-J in every editor: joinLines on each caret's line and the next, or on a selection's lines,
// as one undo step. Carets on neighbouring lines join all their lines.
monaco.editor.addEditorAction({
  id: "claude3.joinLines",
  label: "Join Lines",
  keybindings: [KeyMod.CtrlCmd | KeyCode.KeyJ],
  precondition: "!editorReadonly",
  keybindingContext: "textInputFocus",
  run: (editor) => {
    const model = editor.getModel();
    if (!model) return;
    const spans: [number, number][] = [];
    for (const s of [...editor.getSelections()!].sort((a, b) => a.startLineNumber - b.startLineNumber)) {
      const last = Math.min(model.getLineCount(), Math.max(s.endLineNumber, s.startLineNumber + 1));
      const prev = spans.at(-1);
      if (prev && s.startLineNumber <= prev[1]) prev[1] = Math.max(prev[1], last);
      else spans.push([s.startLineNumber, last]);
    }
    const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
    const carets: monaco.Selection[] = [];
    let removed = 0;
    for (const [first, last] of spans) {
      if (first === last) continue;
      const lines = Array.from({ length: last - first + 1 }, (_, i) => model.getLineContent(first + i));
      const { text, column } = joinLines(lines);
      edits.push({ range: new monaco.Range(first, 1, last, model.getLineMaxColumn(last)), text });
      carets.push(new monaco.Selection(first - removed, column, first - removed, column));
      removed += last - first;
    }
    if (!edits.length) return;
    editor.pushUndoStop();
    editor.executeEdits("claude3", edits, carets);
    editor.pushUndoStop();
  },
});

// Every editable editor types only what was typed: no closing bracket, quote or comment added
// (markdown would turn < into <>), and no completion popup while typing. Ctrl-Space still asks
// for one, and a bracket typed over a selection still wraps it.
export const noAutoComplete: monaco.editor.IEditorOptions = {
  autoClosingBrackets: "never",
  autoClosingQuotes: "never",
  autoClosingComments: "never",
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
};

export const editorOptions: monaco.editor.IStandaloneEditorConstructionOptions = {
  ...noAutoComplete,
  language: "markdown",
  theme: "claude2",
  automaticLayout: true,
  wordWrap: "on",
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  fontSize: 14,
  lineHeight: 1.5,
  tabSize: 2,
  // Ctrl-click adds and removes cursors (Monaco's default is alt), so alt-click follows links.
  multiCursorModifier: "ctrlCmd",
  // With the frame's 3px inset and 1px border: a small gap on top and below.
  padding: { top: 7, bottom: 3 },
  // Room for the line dot and a clear gap after it before the text.
  lineDecorationsWidth: 14,
  lineNumbers: "off",
  glyphMargin: false,
  folding: false,
  minimap: { enabled: false },
  // On by default: it pins the line that opens the indent block being scrolled through.
  stickyScroll: { enabled: false },
  overviewRulerLanes: 0,
  scrollBeyondLastLine: false,
  // Popups may overhang the box's frame instead of being clipped by it.
  fixedOverflowWidgets: true,
  // VS Code's own markdown default: no boxes on curly quotes.
  unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
  // The textarea input path, as claude2 has it.
  editContext: false,
};

// A dot in the gutter on the first row of each real line, so a wrapped line reads as one.
// Clicking a dot selects that line with its line break, like a line number in VS Code, and
// dragging from it selects every line passed over. Shift-click extends from the line the dots
// last started on, or from the selection's fixed end if something else has moved it since.
// Monaco leaves gutter clicks alone and keeps focus where it was, so the editor takes it here.
export function addLineDots(editor: Editor): void {
  const model = editor.getModel()!;
  const dots = editor.createDecorationsCollection();
  const show = (): void => {
    dots.set(Array.from({ length: model.getLineCount() }, (_, i) => ({
      range: new monaco.Range(i + 1, 1, i + 1, 1),
      options: { isWholeLine: true, firstLineDecorationClassName: "line-dot" },
    })));
  };
  model.onDidChangeContent(show);
  show();
  let anchor = 0;
  let anchored: monaco.Selection | null = null;
  const selectLines = (from: number, to: number): void => {
    const top = Math.min(from, to), bottom = Math.max(from, to);
    editor.setSelection(bottom < model.getLineCount() ? new monaco.Range(top, 1, bottom + 1, 1) : new monaco.Range(top, 1, bottom, model.getLineMaxColumn(bottom)));
    anchor = from;
    anchored = editor.getSelection();
  };
  // The line the drag started on and the pointer's height, while the button is down. Past the
  // box's top or bottom edge it scrolls, faster the further out the pointer is, and the line
  // taken is the one at that edge. Half a line in from the edge clears the padding.
  let dragFrom = 0, dragY = 0;
  const drag = (): void => {
    if (!dragFrom) return;
    const rect = editor.getDomNode()!.getBoundingClientRect();
    const past = dragY < rect.top ? dragY - rect.top : dragY > rect.bottom ? dragY - rect.bottom : 0;
    if (past) editor.setScrollTop(editor.getScrollTop() + past / 4);
    const inset = editor.getOption(monaco.editor.EditorOption.lineHeight) / 2;
    const target = editor.getTargetAtClientPoint(rect.left + rect.width / 2, Math.min(Math.max(dragY, rect.top + inset), rect.bottom - inset));
    if (target?.position) selectLines(dragFrom, target.position.lineNumber);
    requestAnimationFrame(drag);
  };
  editor.onMouseDown((event) => {
    if (!event.target.element?.closest(".line-dot") || !event.target.position) return;
    const line = event.target.position.lineNumber, selection = editor.getSelection()!;
    dragFrom = !event.event.shiftKey ? line : anchored && selection.equalsSelection(anchored) ? anchor : selection.selectionStartLineNumber;
    dragY = event.event.browserEvent.clientY;
    selectLines(dragFrom, line);
    editor.focus();
    requestAnimationFrame(drag);
  });
  window.addEventListener("pointermove", (event) => (dragY = event.clientY));
  window.addEventListener("pointerup", () => (dragFrom = 0));
}

// Ctrl-wheel sizes the text, remembered under key, with no limits of ours (the one exception to
// CLAUDE.md's 14-18px, at the user's asking); read back from Monaco so a size it refuses can't run
// the count away. Monaco's own mouseWheelZoom would zoom every editor on the page. On the frame
// around the editor, so the gap between them doesn't zoom the page; capture phase, so Monaco
// doesn't scroll as well.
export function applyWheelZoom(editor: Editor, key: string): void {
  const saved = Number(localStorage.getItem(key));
  if (saved) editor.updateOptions({ fontSize: saved });
}

// key as a function: for an editor that keeps a size per state (the prompt box, small and big); the
// caller applies the saved size when the state changes. changed runs after each step. Whatever else
// sits in the frame beside the editor (a markdown view laid over it) zooms it too, and
// followFontSize carries the size over to that.
export function addWheelZoom(editor: Editor, key: string | (() => string), changed?: () => void): void {
  const { fontSize } = monaco.editor.EditorOption;
  const keyNow = (): string => (typeof key === "string" ? key : key());
  applyWheelZoom(editor, keyNow());
  editor.getContainerDomNode().parentElement!.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    editor.updateOptions({ fontSize: editor.getOption(fontSize) + (event.deltaY < 0 ? 1 : -1) });
    localStorage.setItem(keyNow(), String(editor.getOption(fontSize)));
    changed?.();
  }, true);
}

// Calls show with the editor's text size now and whenever it changes, for a markdown view drawn
// over the editor to be at the same size.
export function followFontSize(editor: Editor, show: (size: number) => void): void {
  const { fontSize } = monaco.editor.EditorOption;
  show(editor.getOption(fontSize));
  editor.onDidChangeConfiguration((event) => event.hasChanged(fontSize) && show(editor.getOption(fontSize)));
}

// No tab char ever goes in the box: Tab itself makes list items, and text arriving with tabs
// (a paste, a draft, the Snips) has each one turned into two spaces.
export const untab = (text: string): string => text.replace(/\t/g, "  ");

// Tab makes list items (tabLines) instead of inserting anything, Shift-Tab steps them back the
// same way, Enter starts the next one, dashed or numbered (enterLines), Backspace takes a dash back off
// (backspaceDashes) and # turns an empty one into a heading (typeHash). Tab, Shift-Tab and Enter
// are left to Monaco while a completion list or a snippet is up, where they mean something else,
// and Enter on a read-only box, which answers with its message. Pasted text loses its tab chars,
// through Monaco's own paste so it stays one undo step; the find box's own pastes and a read-only
// editor's are left alone. Capture phase, so Monaco never sees the paste.
export function addListKeys(editor: Editor): void {
  const free = "editorTextFocus && !suggestWidgetVisible && !inSnippetMode";
  editor.addAction({ id: "claude2.tabLines", label: "Make List Items", keybindings: [KeyCode.Tab], keybindingContext: free, run: () => tabLines(editor, tabLine) });
  editor.addAction({ id: "claude2.untabLines", label: "Step List Items Back", keybindings: [KeyMod.Shift | KeyCode.Tab], keybindingContext: free, run: () => tabLines(editor, untabLine) });
  editor.addAction({ id: "claude2.enterLines", label: "Next List Item", keybindings: [KeyCode.Enter], keybindingContext: free + " && !editorReadonly", run: () => enterLines(editor) });
  editor.onKeyDown((event) => {
    if (!(event.equals(KeyCode.Backspace) ? backspaceDashes(editor) : event.browserEvent.key === "#" && typeHash(editor))) return;
    event.preventDefault();
    event.stopPropagation();
  });
  editor.getContainerDomNode().addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!editor.hasTextFocus() || editor.getOption(monaco.editor.EditorOption.readOnly) || !text.includes("\t")) return;
    event.preventDefault();
    event.stopPropagation();
    editor.trigger("keyboard", "paste", { text: untab(text) });
  }, true);
}

interface LineStart { old: number; prefix: string }

// Tab on each line a caret or selection touches: a line with no dash becomes a "- " item at the
// left edge, and an item's margin steps right to the next even count (an odd one by 1, an even
// one by 2), exactly one space after the dash either way. A run of lines leaves its blank ones
// alone; a lone blank line becomes an empty item at its own margin. Shift-Tab comes through here
// too, with untabLine for what each line gets.
function tabLines(editor: Editor, startOf: (line: string) => LineStart): void {
  const model = editor.getModel()!;
  const lines = new Set<number>();
  for (const s of editor.getSelections()!) {
    // A selection ending at the very start of a line does not take that line in.
    const last = s.endLineNumber > s.startLineNumber && s.endColumn === 1 ? s.endLineNumber - 1 : s.endLineNumber;
    for (let n = s.startLineNumber; n <= last; n++) lines.add(n);
  }
  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
  const tabbed = new Map<number, LineStart>();
  for (const n of lines) {
    const line = model.getLineContent(n);
    if (lines.size > 1 && !line.trim()) continue;
    const start = startOf(line);
    edits.push({ range: new monaco.Range(n, 1, n, start.old + 1), text: start.prefix });
    tabbed.set(n, start);
  }
  // A caret keeps its place in its line's text; one that was in the margin or on the dash
  // lands at the start of the text.
  const move = (n: number, col: number): number => {
    const start = tabbed.get(n);
    return !start ? col : col > start.old ? col + start.prefix.length - start.old : start.prefix.length + 1;
  };
  const selections = editor.getSelections()!.map((s) => new monaco.Selection(
    s.selectionStartLineNumber, move(s.selectionStartLineNumber, s.selectionStartColumn), s.positionLineNumber, move(s.positionLineNumber, s.positionColumn)));
  editor.pushUndoStop();
  editor.executeEdits("claude2", edits, selections);
  editor.pushUndoStop();
}

// What Tab puts at the start of a line: prefix replaces the line's first old chars, its margin and
// any dash with the spaces after it. Text with no dash takes one at the left edge, while a blank
// line stays at its margin.
function tabLine(line: string): LineStart {
  const margin = line.match(/^ */)![0].length;
  const dash = line.slice(margin).match(/^- */);
  if (!dash) return { old: margin, prefix: " ".repeat(margin === line.length ? margin : 0) + "- " };
  return { old: margin + dash[0].length, prefix: " ".repeat(margin + 2 - (margin % 2)) + "- " };
}

// Shift-Tab's prefix and old, the inverse of tabLine: an item at the left edge loses its dash, and
// any other margin steps left to the next even count, keeping the dash.
function untabLine(line: string): LineStart {
  const dash = line.match(/^- +/);
  if (dash) return { old: dash[0].length, prefix: "" };
  const margin = line.match(/^ */)![0].length;
  return { old: margin, prefix: " ".repeat(Math.max(margin - 2 + (margin % 2), 0)) };
}

// Enter at each caret, with the spaces after the caret dropped so the text it takes along keeps
// exactly one after the dash. At the end of a heading, headingEnter says what happens instead. Its
// edit starts at the line's first column, so a second caret on that line would overlap it.
function enterLines(editor: Editor): void {
  const model = editor.getModel()!;
  const carets = editor.getSelections()!;
  const edits = carets.map((s) => {
    const n = s.startLineNumber;
    const line = model.getLineContent(n);
    const rest = model.getLineContent(s.endLineNumber).slice(s.endColumn - 1);
    const spaces = rest.match(/^ */)![0].length;
    const alone = carets.every((c) => c === s || c.endLineNumber < n || c.startLineNumber > n);
    const heading = alone ? headingEnter(line.slice(0, s.startColumn - 1), rest.slice(spaces), n > 1 ? model.getLineContent(n - 1) : "") : null;
    if (heading !== null) return { range: new monaco.Range(n, 1, s.endLineNumber, s.endColumn + spaces), text: heading };
    return { range: new monaco.Range(n, s.startColumn, s.endLineNumber, s.endColumn + spaces), text: "\n" + enterStart(line, rest.slice(spaces)) };
  });
  typeEdits(editor, edits);
}

// One undo step, each caret landing after its new text. Unlike Monaco's own typing, an edit
// doesn't scroll to the caret.
export function typeEdits(editor: monaco.editor.ICodeEditor, edits: monaco.editor.IIdentifiedSingleEditOperation[]): void {
  editor.pushUndoStop();
  editor.executeEdits("claude2", edits, (undo) => undo.map(({ range }) => monaco.Selection.fromPositions(monaco.Range.lift(range).getEndPosition())));
  editor.pushUndoStop();
  editor.revealPosition(editor.getPosition()!);
}

// What Enter starts the new line with, given the line it leaves and the text it takes along: that
// line's margin, and then the next number if that line is a numbered item ("7. " gives "8. "), or a
// dash if it is an item or a heading, unless the text is already one of those itself.
function enterStart(line: string, rest: string): string {
  const margin = line.match(/^ */)![0];
  if (/^(-( |$)|#+ |\d+\.( |$))/.test(rest)) return margin;
  const num = line.match(/^ *(\d+)\.( |$)/);
  if (num) return margin + (Number(num[1]) + 1) + ". ";
  return margin + (/^ *(- |#+ )/.test(line) ? "- " : "");
}

// Backspace right after a line's "- " takes both chars, for the odd line that isn't a list item:
// the inverse of Tab on a blank line. False, leaving the key to Monaco, unless every caret is there.
function backspaceDashes(editor: Editor): boolean {
  const model = editor.getModel()!;
  const carets = editor.getSelections()!;
  const afterDash = (s: monaco.Selection): boolean => s.isEmpty() && /^ *- $/.test(model.getLineContent(s.startLineNumber).slice(0, s.startColumn - 1));
  if (editor.getOption(monaco.editor.EditorOption.readOnly) || !carets.every(afterDash)) return false;
  editor.pushUndoStop();
  editor.executeEdits("claude2", carets.map((s) => ({ range: new monaco.Range(s.startLineNumber, s.startColumn - 2, s.startLineNumber, s.startColumn), text: null })));
  editor.pushUndoStop();
  return true;
}

// Typing # where hashStart has something else for it to do. False, leaving the key to Monaco,
// unless every caret is at such a place.
function typeHash(editor: Editor): boolean {
  const model = editor.getModel()!;
  const carets = editor.getSelections()!;
  const above = (n: number): string => (n > 1 ? model.getLineContent(n - 1) : "");
  const starts = carets.map((s) => (s.isEmpty() ? hashStart(model.getLineContent(s.startLineNumber), s.startColumn, above(s.startLineNumber)) : null));
  if (editor.getOption(monaco.editor.EditorOption.readOnly) || starts.includes(null)) return false;
  typeEdits(editor, carets.map((s, i) => ({ range: new monaco.Range(s.startLineNumber, s.startColumn - starts[i]!.old, s.startLineNumber, s.startColumn), text: starts[i]!.text })));
  return true;
}

// What # typed at column does: text replaces the old chars before the caret. Right after a "# " it
// joins that hash, the space staying behind it. At the end of an empty item it makes "# " at the
// left edge, with a blank line before it unless the line above is one already or there is none.
// Null anywhere else.
function hashStart(line: string, column: number, above: string): { old: number; text: string } | null {
  const before = line.slice(0, column - 1);
  if (before.endsWith("# ")) return { old: 1, text: "# " };
  if (!/^ *- $/.test(line) || column <= line.length) return null;
  return { old: before.length, text: (above.trim() ? "\n" : "") + "# " };
}
