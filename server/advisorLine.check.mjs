// Self-check for claudeCli.ts's Advisor lines: `node server/advisorLine.check.mjs` (part of `npm test`).
// A stand-in `claude` plays back a stream, so nothing real runs.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-check-"));
process.env.HOME = home; // The runner looks for the CLI in ~/.local/bin first.
fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
fs.writeFileSync(path.join(home, ".local", "bin", "claude"), `#!/bin/sh\ncat "${home}/stream"\n`, { mode: 0o755 });
const { ClaudeCliRunner } = await import("./claudeCli.ts");

const realNow = Date.now;
let id = 0;
const said = (...content) => ({ type: "assistant", message: { id: `m${++id}`, content } });
const advisor = (callId) => ({ type: "server_tool_use", id: callId, name: "advisor", input: {} });
const answer = (callId) => ({ type: "advisor_tool_result", tool_use_id: callId, content: { type: "advisor_redacted_result" } });
const bash = () => ({ type: "tool_use", id: `b${++id}`, name: "Bash", input: { command: "ls", description: "List files" } });

// The Advisor lines a stream shows, and how many answers joined them; gapMs passes after each line.
async function lines(gapMs, ...messages) {
  const result = { type: "result", subtype: "success", is_error: false, result: "done", num_turns: 1 };
  fs.writeFileSync(path.join(home, "stream"), [...messages, result].map((message) => `${JSON.stringify(message)}\n`).join(""));
  let text = "", skipped = 0;
  Date.now = () => realNow() + skipped;
  try {
    await new ClaudeCliRunner(() => undefined).runPrompt({
      sessionId: `s${++id}`, turnId: "t", prompt: "p", workspacePath: home, debugDir: path.join(home, "debug"),
      model: "opus", effort: "xhigh", advisor: "fable", contextWindow: 200000, compactWindow: null,
      priorContextTokens: 0, priorCostTotal: 0, hasPriorTurns: false, longTools: false, fastMode: false, promptSuggestions: false,
      limits: { maxTurns: 1, maxBudgetUsd: 0, permissionMode: "bypassPermissions" },
      onSuggestion: () => undefined, onStatus: () => undefined,
      onText: (chunk) => { text += chunk; if (chunk.includes("asking Fable")) skipped += gapMs; },
    });
  } finally {
    Date.now = realNow;
  }
  const answers = text.split("answered in").length - 1;
  // An answer's detail repeats the line it belongs to.
  return [text.split("asking Fable").length - 1 - answers, answers];
}

try {
  // A dropped call and the one asked right after it: one line, with the real call's answer.
  assert.deepEqual(await lines(9000, said(bash(), advisor("a1")), said(advisor("a2")), said(answer("a2"))), [1, 1]);
  // Ten seconds or more apart: two lines.
  assert.deepEqual(await lines(10000, said(bash(), advisor("a1")), said(advisor("a2")), said(answer("a2"))), [2, 1]);
  // Another tool's line between them: two lines.
  assert.deepEqual(await lines(0, said(advisor("a1"), bash()), said(advisor("a2")), said(answer("a2"))), [2, 1]);
  // A second call after an answered one is a review of its own.
  assert.deepEqual(await lines(0, said(advisor("a1")), said(answer("a1")), said(advisor("a2")), said(answer("a2"))), [2, 2]);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
console.log("advisorLine ok");
