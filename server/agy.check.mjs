// Self-check for server/agy.ts: `node server/agy.check.mjs` (part of `npm test`). It runs turns
// against a stand-in for agy (a script named agy in a fake home's .local/bin, which agyEnv puts first
// on PATH) that speaks just enough of the Agent Client Protocol, and checks the parsers and the handoff.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-home-"));
fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
const fake = path.join(home, ".local", "bin", "agy");
// Its closing message says what it was asked, so the checks below can read it back.
fs.writeFileSync(fake, `#!/usr/bin/env node
if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== "true") process.exit(99);
const out = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const update = (body) => out({ method: "session/update", params: { update: body } });
const said = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const asked = {};
let promptId = null;
let refused = false;
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") out({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/resume" && m.params.sessionId === "gone") out({ id: m.id, error: { code: -32603, message: "Failed to read session gone" } });
  else if (m.method === "session/resume") { asked.resumed = m.params.sessionId; out({ id: m.id, result: {} }); }
  else if (m.method === "session/new" && process.env.FAKE_SIGNED_OUT) out({ id: m.id, error: { code: -32000, message: "Authentication required" } });
  else if (m.method === "session/new") { asked.append = !!m.params._meta.antigravity.systemPrompt.append; out({ id: m.id, result: { sessionId: "s1" } }); }
  else if (m.method === "session/fork") out({ id: m.id, result: { sessionId: m.params.sessionId + "-fork" } });
  else if (m.method === "session/set_model" && process.env.FAKE_SLOW_MODELS && !refused) { refused = true; out({ id: m.id, error: { code: -32603, message: "Unknown model ID: " + m.params.modelId } }); }
  else if (m.method === "session/set_model") { asked.model = m.params.modelId; said("setup noise"); out({ id: m.id, result: {} }); }
  else if (m.method === "session/set_mode") { asked.mode = m.params.modeId; out({ id: m.id, result: {} }); }
  else if (m.method === "session/prompt") {
    promptId = m.id;
    asked.plan = m.params.prompt[0].text.includes("plan mode");
    if (m.params.prompt[0].text.includes("question mode")) asked.question = true;
    if (m.params.prompt[0].text.startsWith("WAIT")) return said("partial");
    update({ sessionUpdate: "usage_update", used: 0, size: 1048576 });
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } });
    said("Looking.");
    update({ sessionUpdate: "tool_call", toolCallId: "c1", name: "run_command", args: { CommandLine: "echo hi", toolSummary: "Echo hi" }, status: "in_progress", title: "echo hi" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    out({ id: 99, method: "session/request_permission", params: { options: [{ optionId: "deny", kind: "reject_once" }, { optionId: "allow", kind: "allow_once" }] } });
  } else if (m.id === 99) {
    said("Done: " + m.result.outcome.optionId + " " + JSON.stringify(asked));
    update({ sessionUpdate: "usage_update", used: 1234, size: 1048576 });
    out({ id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: 10, cachedReadTokens: 90, outputTokens: 5 } } });
  } else if (m.method === "session/cancel") out({ id: promptId, result: { stopReason: "cancelled" } });
});
`);
fs.chmodSync(fake, 0o755);
process.env.HOME = home;
const { agyEnv, AgyRunner, AgyUnavailable, handoff, parseAgyCredits, parseAgyModels, parseAgyUsage } = await import("./agy.ts");
assert.equal(agyEnv().AGY_CLI_DISABLE_AUTO_UPDATE, "true", "agyEnv disables agy's detached background updater");
const { HANDOFF_END } = await import("./claudeCli.ts");
const { ANSWER_MARK, TOOL_LINE_MARK } = await import("../shared/types.ts");

const runner = new AgyRunner(() => {});
const turn = (extra) => {
  const got = { text: "", ids: [] };
  const options = { sessionId: "one", turnId: "t", prompt: "hello", agyId: "", onSession: (id) => got.ids.push(id), modelId: "gemini-4-neon-xhigh", planning: false, workspacePath: home, maxTurns: 100, priorContextTokens: 7, onText: (text) => (got.text += text), onStatus: () => {}, ...extra };
  return { got, run: runner.runPrompt(options) };
};

{
  // A new conversation: text, a tool line with its detail, the permission allowed, the result's figures.
  const { got, run } = turn({});
  const result = await run;
  assert.equal(result.text, got.text, "what streamed is the response");
  assert.deepEqual(got.ids, ["s1"], "the new conversation's id is handed over");
  assert.match(result.text, /^\u2063\d\d:\d\d:\d\d \*\*Started:\*\* .*\n\nLooking\.\n\n\u2063\d\d:\d\d:\d\d \*\*run_command:\*\* Echo hi\n/, "Started, the first message, then the tool line");
  assert.ok(result.text.includes("CommandLine: echo hi"), "the tool line's detail holds the command");
  assert.ok(!result.text.includes("setup noise"), "updates before the prompt is sent are not the turn's");
  assert.equal(result.answer, 'Done: allow {"append":true,"model":"gemini-4-neon-xhigh","mode":"default","plan":false}', "the closing message, with the permission allowed");
  assert.ok(result.text.trimEnd().endsWith("**Finished:** ======="), "Finished closes the response");
  assert.deepEqual([result.stopped, result.stopReason, result.tokensIn, result.tokensOut, result.contextTokens, result.modelWindow, result.turns, result.clearedInto], [false, "end_turn", 100, 5, 1234, 1048576, 2, null]);
  assert.equal(runner.isRunning("one"), false, "the turn is over");
}
{
  // A plan turn in a reopened conversation.
  const { got, run } = turn({ agyId: "s7", planning: true });
  assert.match((await run).answer, /"resumed":"s7".*"mode":"plan","plan":true/);
  assert.deepEqual(got.ids, [], "a reopened conversation keeps its id");
}
{
  // A question turn (Q): agy's plan mode, with the question note instead of the plan one.
  const { run } = turn({ agyId: "s7", questioning: true });
  assert.match((await run).answer, /"mode":"plan","plan":false,"question":true/);
}
{
  // A conversation agy no longer has: the turn runs in a new one, and says so.
  const { got, run } = turn({ agyId: "gone" });
  assert.ok((await run).text.includes("could not be reopened"));
  assert.deepEqual(got.ids, ["s1"]);
}
{
  // Stop cancels the turn; what had streamed stays.
  const { got, run } = turn({ prompt: "WAIT" });
  while (!got.text.includes("partial")) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(runner.status("one")?.active, true);
  assert.equal(runner.stop("one"), true);
  const result = await run;
  assert.deepEqual([result.stopped, result.stopReason], [true, "cancelled"]);
}
{
  // /clear runs nothing and reports the conversation cleared.
  const result = await turn({ prompt: "/clear", agyId: "s7" }).run;
  assert.deepEqual([result.clearedInto, result.contextTokens], ["", 0]);
}
{
  // Signed out: nothing ran, and the error is the kind main.ts hands the prompt back on.
  // A model refused as unknown is asked for again.
  process.env.FAKE_SLOW_MODELS = "1";
  assert.match((await turn({}).run).answer, /"model":"gemini-4-neon-xhigh"/);
  delete process.env.FAKE_SLOW_MODELS;
  process.env.FAKE_SIGNED_OUT = "1";
  await assert.rejects(turn({}).run, AgyUnavailable);
  delete process.env.FAKE_SIGNED_OUT;
  assert.equal(await runner.fork("s7", home), "s7-fork");
}

assert.deepEqual(parseAgyModels("Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator-neon\tOrchestrator (Neon)\n"), [
  { model: "gemini-4-neon", name: "Gemini 4 Neon", effort: "xhigh" },
  { model: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", effort: "" },
]);
assert.deepEqual(
  parseAgyUsage(JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", remaining_fraction: 0.75, reset_time: "2026-12-16T21:45:32Z" }, { id: "gemini-5h", remaining_fraction: 1, reset_time: "" }] }, { name: "Claude and GPT models", buckets: [{ id: "3p-5h", remaining_fraction: 0.5 }] }] } } })),
  { g5_pct: 0, g5_resets: null, g7_pct: 25, g7_resets: Date.parse("2026-12-16T21:45:32Z") / 1000 },
);
assert.equal(parseAgyCredits(JSON.stringify({ command: { data: { remaining_credits: 2450 } } })), 2450);
assert.equal(parseAgyCredits(JSON.stringify({ command: { data: { remaining_credits: 0 } } })), 0);
assert.equal(parseAgyCredits(JSON.stringify({ command: { data: { remaining_credits: -5 } } })), null);
assert.equal(parseAgyCredits(JSON.stringify({ command: { data: {} } })), null);

// The handoff: what a CLI is told of the turns it never saw.
const claude = (prompt, response, extra = {}) => ({ prompt, response, model: "opus", cleared: false, ...extra });
const gemini = (prompt, response) => ({ prompt, response, model: "gemini-4-neon", cleared: false });
const toolsThenAnswer = `${TOOL_LINE_MARK}12:00:00 **Bash:** secret work\n\nnotes\n\n${ANSWER_MARK}\n\nB`;
assert.equal(
  handoff([claude("a", "A"), claude("b", toolsThenAnswer)], true, false, "now"),
  `[Earlier turns of this conversation that you did not see: another AI assistant, which shares no memory with you, ran them in this same folder. Each is the user's prompt and that assistant's final answer, oldest first. What it changed is on disk now.]\n\nUser: a\n\nAssistant: A\n\nUser: b\n\nAssistant: B${HANDOFF_END}now`,
  "Gemini's first turn gets every Claude turn: prompts and final answers, no tool lines",
);
const mixed = [gemini("g1", "G1"), claude("c1", "C1"), claude("/compact", ""), claude("c2", "C2")];
assert.ok(!handoff(mixed, true, true, "now").includes("g1") && /User: c1[^]*User: c2/.test(handoff(mixed, true, true, "now")), "Gemini is told only Claude's turns since its own last one");
assert.ok(!handoff(mixed, true, true, "now").includes("/compact"), "slash commands carry nothing");
assert.ok(handoff(mixed, true, false, "now").includes("User: g1"), "a Gemini conversation that was dropped is told its own old turns too");
assert.equal(handoff(mixed, false, true, "now"), "now", "Claude ran last, so it missed nothing");
assert.ok(!handoff([claude("ancient", "ANCIENT"), claude("/clear", "", { cleared: true }), claude("new", "NEW")], true, false, "now").includes("ancient"), "a /clear is where both start over");
assert.equal(handoff(mixed, true, true, "/compact"), "/compact", "a slash command goes as it is");

fs.rmSync(home, { recursive: true, force: true });
console.log("agy checks passed");
