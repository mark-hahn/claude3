#!/usr/bin/env node
// The check of claude-stats (part of `npm test`): the server on a spare port, its data folder
// holding a file as claude2-stats left one. The quota lease is what stops every backend's Quotas
// pane from spending the account's whole rate-limit budget on reading the rate limit.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-stats-test-"));
const dataPath = path.join(dir, "data.json");
fs.writeFileSync(dataPath, JSON.stringify({ installs: { a: {} }, checks: { "2026-10": { usd: 0.75, count: 2 } }, snips: "kept" }));
const child = spawn(process.execPath, [path.join(import.meta.dirname, "server.mjs")], { env: { ...process.env, PORT: "0", CLAUDE_STATS_DIR: dir }, stdio: ["ignore", "pipe", "inherit"] });

const port = new Promise((resolve, reject) => {
  child.stdout.on("data", (chunk) => {
    const found = /listening on (\d+)/.exec(String(chunk));
    if (found) resolve(Number(found[1]));
  });
  child.once("exit", () => reject(new Error("the server stopped before it listened")));
});

async function call(method, urlPath, body) {
  const response = await fetch(`http://127.0.0.1:${await port}${urlPath}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return urlPath === "/version" ? await response.text() : await response.json();
}

async function main() {
  assert.equal(await call("GET", "/version"), "dev");
  assert.deepEqual(await call("GET", "/checks"), { months: { "2026-10": { usd: 0.75, count: 2 } } }, "claude2-stats' check costs are read");
  assert.deepEqual(await call("GET", "/snips"), { text: "kept" }, "and its Snips");
  await call("POST", "/snips", { text: "" });
  assert.deepEqual(await call("GET", "/snips"), { text: "" }, "empty Snips are still set");
  const kept = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  assert.deepEqual(Object.keys(kept).sort(), ["checks", "projectSnips", "quota", "snips", "speechmatics"], "what claude3 never used of claude2-stats' data is dropped");
  assert.equal((await call("POST", "/snips", { text: 1 })).error, "expected { text: string }");
  assert.deepEqual(await call("GET", "/snips/wsl%3Aa"), {}, "a project's Snips never saved read as unset, not as the global text");
  await call("POST", "/snips/wsl%3Aa", { text: "mine" });
  await call("POST", "/snips/srv%3Aa", { text: "other" });
  assert.deepEqual(await call("GET", "/snips/wsl%3Aa"), { text: "mine" });
  assert.deepEqual(await call("GET", "/snips/srv%3Aa"), { text: "other" }, "one host's project of the same id has its own");
  assert.deepEqual(await call("GET", "/snips"), { text: "" }, "and the global text is left alone");
  assert.deepEqual(await call("GET", "/snips/constructor"), {}, "a key that is an Object property reads as unset");
  assert.equal((await call("POST", "/snips/wsl%3Aa", { text: 1 })).error, "expected { text: string }");
  assert.equal((await call("GET", "/stats")).error, "not found", "claude2's own endpoints are gone");

  assert.deepEqual(await call("GET", "/rules"), { rules: [], version: 0 }, "no catalogue yet reads as an empty one");
  const added = (await call("POST", "/rules", { rule: { id: "mine", text: "never commit", level: "ask", hosts: ["srv", "wsl"], projects: ["wsl:a", "wsl:a"], extra: 1 } })).rule;
  assert.notEqual(added.id, "mine", "a new rule gets its id here");
  assert.deepEqual({ ...added, id: "", date: "" }, { id: "", text: "never commit", level: "ask", hosts: ["wsl", "srv"], projects: ["wsl:a"], why: "", source: "", reviewed: false, by: "", date: "" }, "stored whole, hosts in order, nothing extra");
  assert.match(added.date, /^\d{4}-\d{2}-\d{2}$/);
  await call("POST", "/rules", { rule: { text: "second", level: "design" } });
  const changed = await call("POST", "/rules", { rule: { ...added, level: "never", reviewed: true } });
  assert.equal(changed.rule.id, added.id);
  let listed = await call("GET", "/rules");
  assert.deepEqual(listed.rules.map((rule) => [rule.text, rule.level, rule.reviewed]), [["never commit", "never", true], ["second", "design", false]], "a change keeps the rule's place");
  assert.equal(listed.version, changed.version);
  assert.match((await call("POST", "/rules", { rule: { text: "x", level: "maybe" } })).error, /level is one of/);
  assert.match((await call("POST", "/rules", { rule: { text: "x", level: "ask", hosts: ["mars"] } })).error, /hosts are a list of/);
  assert.match((await call("POST", "/rules", { rule: { text: "x", level: "ask", projects: ["tv"] } })).error, /projects are a list of/);
  assert.equal((await call("DELETE", "/rules/nope")).error, "no rule of that id");
  await call("DELETE", `/rules/${added.id}`);
  listed = await call("GET", "/rules");
  assert.deepEqual(listed.rules.map((rule) => rule.text), ["second"]);
  assert.equal(fs.readFileSync(path.join(dir, "rules.jsonl"), "utf8").trim().split("\n").length, 1, "one line per rule");
  assert.deepEqual(fs.readFileSync(path.join(dir, "rules-history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).op), ["add", "add", "update", "delete"], "every change is kept");

  const claim = () => call("POST", "/quota/claim");
  assert.equal((await claim()).poll, true, "an idle fleet lets the first asker poll");
  assert.equal((await claim()).poll, false, "a claim in flight blocks every other backend");

  const now = Date.now();
  await call("POST", "/quota", { rows: [{ at: now, five_pct: 12 }], readAt: now, state: { windows: [{ key: "five" }] } });
  assert.equal((await claim()).poll, false, "a fresh reading blocks the next cycle");
  assert.deepEqual(await call("GET", "/quota/meta"), { readAt: now, pausedUntil: 0 });

  const stored = await call("GET", "/quota");
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.readAt, now);
  assert.equal(stored.state.windows[0].key, "five", "state rides along with the reading");

  await call("POST", "/quota", { rows: [{ at: now, five_pct: 12 }], readAt: now - 1000 });
  const replayed = await call("GET", "/quota");
  assert.equal(replayed.rows.length, 1, "a replayed row merges on its timestamp");
  assert.equal(replayed.readAt, now, "an older readAt never drags the lease backwards");

  const judged = (at, pct) => call("POST", "/quota", { readAt: at, state: { windows: [{ key: "five", pct, resetsAt: 1 }] } });
  await judged(now + 1000, 30);
  let rows = (await call("GET", "/quota")).rows;
  assert.deepEqual([rows.length, rows[1].five_pct, rows[1].five_resets], [2, 30, 1], "a reading sent with no row gets one made from its state");
  await judged(now + 2000, 30);
  assert.equal((await call("GET", "/quota")).rows.length, 2, "an unchanged reading folds into the newest point");
  await judged(now + 1000 + 3_600_000, 30);
  rows = (await call("GET", "/quota")).rows;
  assert.equal(rows.length, 3, "unless that point is an hour old");

  const paused = now + 60_000;
  await call("POST", "/quota", { pausedUntil: paused });
  assert.deepEqual(await claim(), { poll: false, pausedUntil: paused }, "one host's 429 quiets them all");
  await call("POST", "/quota", { pausedUntil: now });
  assert.equal((await claim()).pausedUntil, paused, "nobody can cut another host's pause short");

  await finalClaims();
  console.log("claude-stats checks passed");
}

// The claim before a window resets, on servers that last read 10 minutes ago: a final claim is
// not held back by the 30 minutes or a 429 pause, only by a reading from the last minute.
async function finalClaims() {
  const now = Date.now();
  await onServer({ quota: { readAt: now - 600_000, claimedAt: now - 300_000, pausedUntil: now + 600_000 } }, async (post) => {
    assert.equal((await post("/quota/claim", {})).poll, false, "a normal claim waits out the pause");
    assert.equal((await post("/quota/claim", { final: true })).poll, true, "the final claim ignores the pause and the 30 minutes");
    assert.equal((await post("/quota/claim", { final: true })).poll, false, "and still leaves one caller per claim");
  });
  await onServer({ quota: { readAt: now - 600_000, claimedAt: now - 300_000 } }, async (post) => {
    await post("/quota", { readAt: Date.now() });
    assert.equal((await post("/quota/claim", { final: true })).poll, false, "a reading from the last minute stands in for it");
  });
}

async function onServer(seed, run) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "claude-stats-final-"));
  fs.writeFileSync(path.join(folder, "data.json"), JSON.stringify(seed));
  const other = spawn(process.execPath, [path.join(import.meta.dirname, "server.mjs")], { env: { ...process.env, PORT: "0", CLAUDE_STATS_DIR: folder }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const base = await new Promise((resolve, reject) => {
      other.stdout.on("data", (chunk) => {
        const found = /listening on (\d+)/.exec(String(chunk));
        if (found) resolve(`http://127.0.0.1:${found[1]}`);
      });
      other.once("exit", () => reject(new Error("the server stopped before it listened")));
    });
    await run(async (urlPath, body) => (await fetch(base + urlPath, { method: "POST", body: JSON.stringify(body) })).json());
  } finally {
    other.kill();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});
