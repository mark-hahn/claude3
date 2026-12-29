// Self-check for the plan button's notes (server/claudeCli.ts): `node server/modeNote.check.mjs` (part of `npm test`).
// Runs turns against a stand-in for claude (in a fake home's .local/bin, which childEnv puts first on PATH) that
// answers with the system prompt and message it was given.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "mode-home-"));
fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
fs.writeFileSync(path.join(home, ".local", "bin", "claude"), `#!/usr/bin/env node
const system = process.argv[process.argv.indexOf("--append-system-prompt") + 1];
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const texts = JSON.parse(line).message.content.map((block) => block.text);
  console.log(JSON.stringify({ type: "result", subtype: "success", result: JSON.stringify({ system, texts }) }));
});
`, { mode: 0o755 });
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
const { ClaudeCliRunner, modeNote, QUESTION_RULE, transcriptPath, truncateSessionTranscript } = await import("./claudeCli.ts");

const ask = async (permissionMode, turns, prompt = "hello") => {
  const result = await new ClaudeCliRunner(() => {}).runPrompt({
    sessionId: "s", turnId: "t", prompt, note: modeNote(permissionMode, turns), model: "opus", effort: "xhigh", advisor: "", compactWindow: null, workspacePath: home,
    hasPriorTurns: false, priorContextTokens: 0, priorCostTotal: 0, limits: { maxTurns: 5, maxBudgetUsd: 0, permissionMode }, longTools: false, fastMode: false,
    promptSuggestions: false, onSuggestion: () => {}, debugDir: path.join(home, "debug"), onText: () => {}, onStatus: () => {},
  });
  return JSON.parse(result.answer);
};
const plain = await ask("bypassPermissions", [{}]);
const question = await ask("question", [{}, { question: true }], "/compact");
const plan = await ask("plan", [{ question: true }, { plan: true }]);
const over = await ask("bypassPermissions", [{ question: true }, {}, {}]);
assert.deepEqual(plain.texts, ["hello"], "an ordinary session's prompt goes alone");
assert.deepEqual(question.texts, [`[${QUESTION_RULE}]`, "/compact"], "the rule goes ahead, and the prompt stays the last block, as slash commands need");
assert.ok(plan.texts[0].startsWith("[This turn is in plan mode") && plan.texts[0].includes("Question mode is now off"), "a plan turn after a question turn is told both");
assert.ok(over.texts[0].startsWith("[Question mode is now off") && !over.texts[0].includes(QUESTION_RULE), "every later turn is told question mode is over");
assert.equal(new Set([plain, question, plan, over].map((turn) => turn.system)).size, 1, "the system prompt is the same on every turn");

// A fork's cut finds a prompt that went with a note.
const file = transcriptPath(home, "s");
fs.mkdirSync(path.dirname(file), { recursive: true });
const entry = (...texts) => JSON.stringify({ type: "user", promptSource: "sdk", message: { content: texts.map((text) => ({ type: "text", text })) } });
fs.writeFileSync(file, [entry("one"), entry("[note]", "two"), entry("three")].join("\n"));
assert.equal(truncateSessionTranscript(home, "s", 1, "two"), true);
assert.equal(fs.readFileSync(file, "utf8"), `${entry("one")}\n`);

fs.rmSync(home, { recursive: true, force: true });
console.log("mode note checks passed");
