// Self-check for newProject.ts and scaffold.sh: `node server/newProject.check.mjs` (part of `npm test`).
// Makes no GitHub repo and runs no generator: only the scaffold "none" and one made from scaffolds/.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameProblem, NO_SCAFFOLD, SCAFFOLDS, scaffoldHosts } from "../shared/newProject.ts";
import { isSetup } from "../shared/types.ts";
import { newFolder, propose, setupPrompt } from "./newProject.ts";

for (const name of ["tv", "ham-srvr", "hvac2", "a.b_c"]) assert.equal(nameProblem(name), "", name);
for (const name of ["", "Foo", "2do", "a b", "../x", "a/b", "-x", ".x", "x.", "x-", "$(id)", "a\nb"]) assert.ok(nameProblem(name), JSON.stringify(name));

// Every scaffold in the dialog has a case in scaffold.sh, and every case is in the dialog.
const ids = [NO_SCAFFOLD, ...SCAFFOLDS.flatMap(({ items }) => items.map((item) => item.id))];
const script = readFileSync(new URL("scaffold.sh", import.meta.url), "utf8");
const body = script.slice(script.indexOf("case $id in"), script.lastIndexOf("\nesac"));
const cases = [...body.matchAll(/^([a-z][a-z0-9 |-]*)\)/gm)].flatMap(([, names]) => names.split(" | "));
assert.deepEqual([...cases].sort(), [...ids].sort());
assert.deepEqual([scaffoldHosts("csharp"), scaffoldHosts(NO_SCAFFOLD), scaffoldHosts("vue"), scaffoldHosts("nope")], [["win"], ["wsl", "win", "srv"], ["wsl", "win", "srv"], []]);

// Claude's proposal (a stand-in here): its description on one line, and a scaffold its host can't make refused.
const answer = { description: "Splits a\n bill. ", host: "wsl", scaffold: "vue-ts", visibility: "private", why: {}, note: "" };
assert.equal((await propose(async () => answer, "tipjar", "splits a bil")).description, "Splits a bill.");
await assert.rejects(propose(async () => ({ ...answer, scaffold: "csharp" }), "tipjar", "x"), /csharp on wsl/);
await assert.rejects(propose(async () => answer, "tipjar", " \n"), /needs a description/);

// The setup prompt of a new project is known for one, whatever follows; another session's isn't.
assert.ok(isSetup({ turns: [{ prompt: setupPrompt("android-java", "Shows\n notes.") }] }));
assert.match(setupPrompt("android-java", "Shows\n notes."), /plain Java.*going to be: Shows notes\./);
assert.ok(!isSetup({ turns: [{ prompt: "hi" }] }) && !isSetup({ turns: [] }) && !isSetup(null));

const apps = mkdtempSync(join(tmpdir(), "new-project-"));
try {
  const git = (folder, ...args) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();
  const plain = await newFolder("wsl", apps, "plain", NO_SCAFFOLD);
  assert.deepEqual(readdirSync(plain), [".git"]);
  assert.equal(git(plain, "remote", "get-url", "origin"), "git@github.com:mark-hahn/plain.git");

  // A Java keyword can't be a package name.
  const java = await newFolder("wsl", apps, "switch", "android-java");
  assert.match(readFileSync(join(java, "app/src/main/java/com/hahnca/switchapp/MainActivity.java"), "utf8"), /^package com\.hahnca\.switchapp;/);
  assert.match(readFileSync(join(java, "settings.gradle"), "utf8"), /rootProject\.name = 'switch'/);
  assert.match(git(java, "status", "--porcelain"), /\?\? gradlew/);

  // A folder that was there is refused and left alone; one a failed scaffold made is gone.
  writeFileSync(join(plain, "mine.txt"), "mine");
  await assert.rejects(newFolder("wsl", apps, "plain", NO_SCAFFOLD), /already exists/);
  assert.ok(existsSync(join(plain, "mine.txt")));
  await assert.rejects(newFolder("wsl", apps, "sharp", "csharp"), /no scaffold/);
  const path = process.env.PATH;
  process.env.PATH = "/usr/bin/nothing";
  await assert.rejects(newFolder("wsl", apps, "broken", "node"));
  process.env.PATH = path;
  assert.ok(!existsSync(join(apps, "broken")));
} finally {
  rmSync(apps, { recursive: true });
}
console.log(`newProject: ${ids.length} scaffolds, ok`);
