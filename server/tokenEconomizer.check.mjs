// Self-check for tokenEconomizer.ts: `node server/tokenEconomizer.check.mjs` (part of `npm test`).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readTokenEconomizer } from "./tokenEconomizer.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude3-te-check-"));
const write = (rel, data) => {
  const full = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, typeof data === "string" ? data : JSON.stringify(data));
};

try {
  // Missing root -> installed: false, zeroed totals.
  const missing = readTokenEconomizer("2026-12", path.join(tmp, "nope"));
  assert.equal(missing.installed, false);
  assert.equal(missing.month, "2026-12");
  assert.equal(missing.totals.sessions, 0);

  // Seed realistic ~/.tokeneconomizer tree spanning Nov 2026 and Dec 2026.
  write("config.json", { microskills: "envfacts+distiller", toolprune: "auto", loopguard: "nudge" });
  write("hosts/claude/catalog.json", { tools: ["Bash", "Edit", "NotebookEdit", "Read", "Task"], claude_code_version: "2.1.341", probed_at: 1796800000 });
  write("hosts/copilot/sidecall.json", { at: 1796810000, reason: "Please run /login" });
  write("errors.log", "--- 2026-12-01T00:00:00 first error\ntraceback\n--- 2026-12-09T12:00:00 sidecall claude: timed out\n");
  // Cached measurement from `te toolprune measure`: 500 tok/req for NotebookEdit, 900 tok/req for NotebookEdit+Task.
  write("claude3-prune-measure.json", {
    NotebookEdit: { savedPerRequest: 500, fullTokens: 20000, leanTokens: 19500, measuredAt: 1796800000000 },
    "NotebookEdit,Task": { savedPerRequest: 900, fullTokens: 20000, leanTokens: 19100, measuredAt: 1796800000000 },
  });

  const novSec = Date.UTC(2026, 10, 15, 12, 0, 0) / 1000;
  const decSec = Date.UTC(2026, 11, 9, 12, 0, 0) / 1000;
  write("repos/claude3-884d716e84/repo.json", { key: "claude3-884d716e84", label: "mark-hahn/claude3" });

  // Claude ledger: 1 imported, 1 Nov session, 2 Dec sessions + 1 Dec async judge overhead.
  write(
    "repos/claude3-884d716e84/claude/ledger.jsonl",
    [
      { kind: "session", session_id: "imp1", imported: true, ended: novSec - 86400, effective_tokens: 999999, requests: 99 },
      { kind: "session", session_id: "nov1", ended: novSec, effective_tokens: 50000, requests: 10, prompts: 3, turns: 3, overhead: { optimizer_tokens: 500 }, injected_chars: 400, untool_applied: ["NotebookEdit"], nudges: 0, aborts: 0 },
      { kind: "session", session_id: "dec1", ended: decSec, effective_tokens: 100000, requests: 20, prompts: 4, turns: 4, overhead: { optimizer_tokens: 1200 }, injected_chars: 600, untool_applied: ["NotebookEdit", "Task"], nudges: 1, aborts: 0 },
      { kind: "session", session_id: "dec2", folded_at: decSec + 60, effective_tokens: 20000, requests: 5, prompts: 2, turns: 2, overhead: {}, injected_chars: 0, untool_applied: [], nudges: 0, aborts: 1 },
      { kind: "overhead", session_id: "dec1", at: decSec + 120, overhead: { spiral_judge_tokens: 800, spiral_nudge_writer_tokens: 400 } },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );
  write("repos/claude3-884d716e84/claude/folded.json", { imp1: { imported: true }, nov1: {}, dec1: {}, dec2: {} });
  write("repos/claude3-884d716e84/claude/sessions/dec1.json", { started: decSec });
  write("repos/claude3-884d716e84/claude/sessions/live1.json", { started: decSec + 300 });
  write("repos/claude3-884d716e84/claude/injection.json", {
    rendered: "Repo facts:\n- Run tests with npm test\n- Typecheck with npx vue-tsc -b\n",
    facts: {
      _meta: { state: "ignored" },
      f1: { state: "active", inject: true },
      f2: { state: "candidate", inject: false },
      f3: { state: "retired", inject: false },
    },
    sessions: 4,
  });
  write("repos/claude3-884d716e84/claude/untool.json", {
    used_tools: ["Bash", "Edit", "Read"],
    catalog_tools: ["Bash", "Edit", "NotebookEdit", "Read", "Task", "Monitor"],
    streaks: { Bash: 0, Edit: 0, NotebookEdit: 6, Task: 5, Monitor: 3 },
    prompt_streaks: { NotebookEdit: 18, Task: 14, Monitor: 9 },
    proposal: ["NotebookEdit", "Task", "Monitor"],
    auto_pending: { items: ["Monitor"] },
    sessions: 6,
    prompts: 18,
  });
  write("repos/claude3-884d716e84/claude/untool_applied.json", {
    by_path: { "/root/apps/claude3/.claude/settings.local.json": ["NotebookEdit"] },
    kept: { "/root/apps/claude3/.claude/settings.local.json": ["Task"] },
  });
  write("repos/claude3-884d716e84/claude/envelope.json", { resolved_turns: [10, 12, 16, 20, 30] });

  // Phantom 0-prompt repo (e.g. a startup model probe with "transcript unreadable") must be excluded completely.
  write("repos/tv-301d7c5fe7/repo.json", { key: "tv-301d7c5fe7", label: "mark-hahn/tv" });
  write(
    "repos/tv-301d7c5fe7/claude/ledger.jsonl",
    JSON.stringify({ kind: "session", session_id: "probe1", ended: decSec, error: "transcript unreadable", prompts: 0, turns: 0, injected_chars: 0, nudges: 0, aborts: 0, untool_applied: [], overhead: { optimizer_tokens: 0 } }) + "\n",
  );
  write("repos/tv-301d7c5fe7/claude/folded.json", { probe1: {} });

  // December summary: only Dec sessions + Dec overhead + Dec active session counted (phantom excluded).
  const dec = readTokenEconomizer("2026-12", tmp);
  assert.equal(dec.installed, true);
  assert.equal(dec.earliestMonth, "2026-11");
  assert.equal(dec.config.microskills, "envfacts+distiller");
  assert.equal(dec.catalogs.claude.tools, 5);
  assert.equal(dec.paused.copilot.reason, "Please run /login");
  assert.equal(dec.errors.count, 2);
  assert.match(dec.errors.last, /timed out/);

  assert.equal(dec.totals.sessions, 2);
  assert.equal(dec.totals.activeSessions, 1);
  assert.equal(dec.totals.importedSessions, 1);
  assert.equal(dec.totals.proposerTokens, 1200);
  assert.equal(dec.totals.proposerRuns, 1);
  assert.equal(dec.totals.judgeTokens, 1200);
  assert.equal(dec.totals.judgeCalls, 1);
  assert.equal(dec.totals.overheadTokens, 2400);
  assert.equal(dec.totals.injectedSessions, 1);
  assert.equal(dec.totals.injectedTokens, 150);
  assert.equal(dec.totals.prunedSessions, 1);
  assert.equal(dec.totals.prunedRequests, 20);
  assert.equal(dec.totals.prunedToolRequests, 40);
  // dec1 ran 20 requests with ["NotebookEdit", "Task"] -> 900 * 20 = 18000 measured prompt tokens saved.
  assert.equal(dec.totals.savedTokens, 18000);
  assert.equal(dec.totals.nudges, 1);
  assert.equal(dec.totals.aborts, 1);

  assert.equal(dec.repos.length, 1);
  const r = dec.repos[0];
  assert.equal(r.label, "mark-hahn/claude3");
  assert.deepEqual(r.microskills.facts, ["Run tests with npm test", "Typecheck with npx vue-tsc -b"]);
  assert.equal(r.microskills.activeFacts, 2);
  assert.equal(r.microskills.formingFacts, 1);
  assert.deepEqual(r.toolprune.applied, ["NotebookEdit"]);
  assert.equal(r.toolprune.savedPerRequest, 500);
  assert.equal(r.toolprune.measuring, false);
  assert.deepEqual(r.toolprune.kept, ["Task"]);
  assert.deepEqual(r.toolprune.proposed, ["Monitor"]);
  assert.deepEqual(r.toolprune.pending, ["Monitor"]);
  assert.deepEqual(r.toolprune.topUnused, [{ tool: "Monitor", sessions: 3, prompts: 9 }]);
  // p90 of [10, 12, 16, 20, 30] = 20 + 0.6*(30-20) = 26; * 1.25 = 32.5 -> 33
  assert.equal(r.loopguard.envelope, 33);
  assert.equal(r.loopguard.greenTurns, 5);

  // November summary: only Nov session counted (10 reqs * 500 tok/req = 5000 saved), no Dec active sessions.
  const nov = readTokenEconomizer("2026-11", tmp);
  assert.equal(nov.totals.sessions, 1);
  assert.equal(nov.totals.activeSessions, 0);
  assert.equal(nov.totals.overheadTokens, 500);
  assert.equal(nov.totals.proposerRuns, 1);
  assert.equal(nov.totals.savedTokens, 5000);
  assert.equal(nov.totals.prunedToolRequests, 10);
  assert.equal(nov.repos[0].microskills.activeFacts, 2);

  // Jan 2027 (monthly reset): accumulated stats reset to 0 while learned state persists.
  const jan = readTokenEconomizer("2027-01", tmp);
  assert.equal(jan.totals.sessions, 0);
  assert.equal(jan.totals.savedTokens, 0);
  assert.equal(jan.totals.overheadTokens, 0);
  assert.equal(jan.repos[0].microskills.activeFacts, 2);
  assert.deepEqual(jan.repos[0].toolprune.applied, ["NotebookEdit"]);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("tokenEconomizer.check: ok");
