// Self-check for rules.ts: `node server/rules.check.mjs` (part of `npm test`).
import assert from "node:assert/strict";
import path from "node:path";
import { GENERATED_LINE, renderRules, rulesFiles } from "./rules.ts";

const rule = (text, level, extra = {}) => ({ id: text, text, level, hosts: [], projects: [], why: "", source: "", reviewed: true, by: "user", date: "2026-12-10", ...extra });
const tabs = [
  { id: "a", label: "Alpha", host: "wsl", path: "/apps/alpha", open: true },
  { id: "b", label: "Beta", host: "wsl", path: "/apps/beta", open: false },
];
const rules = [
  rule("how work is done", "design"),
  rule("commit", "ask", { why: "the user commits" }),
  rule("prune the backups", "never", { hosts: ["srv"] }),
  rule("deploy", "ask", { projects: ["wsl:a", "srv:a"] }),
  rule("two\nlines", "tell", { projects: ["wsl:a"] }),
  rule("not looked at yet", "never", { reviewed: false }),
  rule("  ", "never"),
];

const [host, alpha, beta] = rulesFiles(rules, "wsl", tabs, "/home/me");
assert.equal(host.file, path.join("/home/me", ".claude", "rules", "generated.md"));
assert.equal(host.text, [
  GENERATED_LINE,
  "It is written from the rules catalogue, which is changed in claude3's Rules pane.",
  "",
  "# Rules for every project on wsl",
  "",
  "## Ask first",
  "",
  "Do these only after the user says yes. Asking is always allowed.",
  "",
  "- commit (Why: the user commits)",
  "",
  "## How the work is done",
  "",
  "Follow these wherever they apply.",
  "",
  "- how work is done",
  "",
].join("\n"), "levels in their fixed order, another host's rule, an unreviewed one and an empty one left out");

assert.equal(alpha.file, path.join("/apps/alpha", ".claude", "rules", "generated.md"));
assert.equal(alpha.text, [
  GENERATED_LINE,
  "It is written from the rules catalogue, which is changed in claude3's Rules pane.",
  "",
  "# Rules for Alpha",
  "",
  "## Ask first",
  "",
  "- deploy",
  "",
  "## Do, then tell",
  "",
  "- two",
  "  lines",
  "",
].join("\n"), "a project's file has no legend, and a second line stays in its bullet");
assert.equal(beta.text, "", "a project with no rules gets no file");

const [srv] = rulesFiles(rules, "srv", [], "/root");
assert.match(srv.text, /## Never\n\nDon't do these, and don't ask to\.\n\n- prune the backups\n/, "a rule for one host goes in that host's file");
assert.equal(renderRules([rule("x", "always")], "T", false), renderRules([rule("x", "always")], "T", false), "the same rules give the same text");

console.log("rules checks passed");
