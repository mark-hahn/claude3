// Self-check for stamp.ts: `node server/stamp.check.mjs` (part of `npm test`).
import assert from "node:assert/strict";
import { changedFiles, FROZEN_LINE, stampProblem, stampTime } from "./stamp.ts";

const ok = (...texts) => assert.equal(stampProblem(texts), "", texts.join(" | "));
const bad = (word, ...texts) => assert.match(stampProblem(texts), word, texts.join(" | "));

// Paths redirected into the stamp, however it is addressed.
ok(`printf '%s\\n' src "my dir" > .deployed`);
ok(`printf '%s\\n' "\${SOURCES[@]}" > .deployed # claude3's page warns`);
ok(`printf '%s\\n' src > "$(dirname "$0")/.deployed"`);
ok(`printf '%s\\n' src >./.deployed`);
ok(`deploy_ps -List | tr -d '\\r' > .deployed\necho "== stamped .deployed"`);
ok(`exec ./deploy`, `echo "== stamping"; printf '%s\\n' src > .deployed`);
ok(`{ echo src; echo server; } > .deployed`);

// A touch, with or without another command's redirect beside it.
bad(/only touched/, `./srvr --if-stale && touch .deployed # newer than this`);
bad(/only touched/, `make > build.log 2>&1 && touch .deployed`);
bad(/only touched/, `# printf '%s\\n' src > .deployed\ntouch .deployed`);
bad(/Neither/, `npm run build`);

// An echo's paths land on one line.
bad(/echo/, `echo src server > .deployed`);
bad(/echo/, `echo "\${SOURCES[@]}" > "$here/.deployed"`);

// A stamp written during a run counts from the run's start; any other keeps its own time.
assert.equal(stampTime(500, null), 500);
assert.equal(stampTime(500, { started: 400, ended: 600 }), 400);
assert.equal(stampTime(500, { started: 400 }), 400); // still going
assert.equal(stampTime(700, { started: 400, ended: 600 }), 700); // stamped later, from a terminal
assert.equal(stampTime(300, { started: 400, ended: 600 }), 300); // the run wrote no stamp
assert.equal(stampTime(400 + 600_001, { started: 400 }), 400 + 600_001); // a run that never ended
// A run that printed its frozen line counts from that time, when it falls between start and stamp.
assert.equal(stampTime(500, { started: 400, ended: 600, frozen: 450 }), 450);
assert.equal(stampTime(500, { started: 400, ended: 600, frozen: 550 }), 400); // after the stamp: ignored
assert.equal(stampTime(500, { started: 400, ended: 600, frozen: 300 }), 400); // before the run: ignored
assert.equal(stampTime(700, { started: 400, ended: 600, frozen: 450 }), 700); // stamped later, from a terminal
assert.equal(FROZEN_LINE.exec("x\n== sources frozen 1763002343123\r\ny")?.[1], "1763002343123");
assert.equal(FROZEN_LINE.exec("echo == sources frozen 1"), null);

// Stamped at 500: a newer file counts unless it holds what was deployed.
const deployed = { old: "a", undone: "b", edited: "c", unreadable: "d" };
const now = { old: "changed, same time", undone: "b", edited: "C", unreadable: "", added: "e" };
const times = new Map([["old", 400], ["undone", 600], ["edited", 600], ["unreadable", 600], ["added", 600]]);
const changed = (run, hashes = deployed) => changedFiles(times, 500, 500, run, hashes, (file) => now[file]);
assert.deepEqual(changed(null), ["edited", "unreadable", "added"]);
assert.deepEqual(changed({ started: 450 }), ["edited", "unreadable", "added"]); // the run that stamped
assert.deepEqual(changed({ started: 550 }), ["undone", "edited", "unreadable", "added"]); // a later run never stamped
assert.deepEqual(changed(null, {}), ["undone", "edited", "unreadable", "added"]); // no hashes kept

console.log("stamp.check: ok");
