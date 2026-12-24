// Self-check for the markdown renderer, answer text and trash-list picking ported from claude2: `node src/render.check.mjs`.
// The ports un-doubled every backslash of claude2's template-literal source, so a missed one shows here.
import assert from "node:assert/strict";
import { AUTH_FAILED, autoModel, awaitingPlan, compactLimit, defaultContextWindow, fableSide, fableSwitch, geminiCreditSpend, imageNote, modelChoice, modelPickLabel, olderCli, quotaSpend, shortModel, sortModels, TURN_MODELS, turnModelCode, typedPrompt } from "../shared/types.ts";
import { extraBlankLines, headingEnter, joinLines } from "./blankLines.ts";
import { cropRect } from "./cropRect.ts";
import { modifiedLine } from "./diffLine.ts";
import { modelsDiff } from "./modelsDiff.ts";
import { overPace } from "./overPace.ts";
import { keepOpen } from "./keepOpen.ts";
import { MessageHistory } from "./messageHistory.ts";
import { pick } from "./pick.ts";
import { ruleSources, ruleSpan } from "./ruleSource.ts";
import { answerText, filePaths, matchCount, occurrences, renderMarkdown, webAddresses } from "./render.ts";
import { byName, folderName, foldersBetween, inOrder, nextTab, parentFolder, sameName } from "./tabList.ts";
import { findBack, lineDots, STAMP } from "./termFind.ts";
import { wheelZoom } from "./wheelZoom.ts";
import { fileActions, numberedName } from "../server/files.ts";
import { headText, layoutGraph, MESSAGE_ARGS, parseMessages, rewordHead, webUrl } from "../server/gitGraph.ts";
import { modelScopedWindow } from "../server/quota.ts";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// The footer's red spend: none below 95%, $0.00 from 95%, the month's spend from 100%, and a window past its reset counts for nothing.
{
  const now = 1_000_000_000_000;
  const use = (pct, resetsAt = now / 1000 + 60) => ({ at: now, windows: [{ pct: 10, resetsAt: null }, { pct, resetsAt }], spentUsd: 3.5 });
  assert.equal(quotaSpend(null, now), null);
  assert.equal(quotaSpend(use(94.9), now), null);
  assert.equal(quotaSpend(use(95), now), "$0.00");
  assert.equal(quotaSpend(use(100), now), "$3.50");
  assert.equal(quotaSpend({ ...use(100), spentUsd: null }, now), "$0.00");
  assert.equal(quotaSpend(use(100, now / 1000 - 1), now), null, "reset since the reading");
  // Neon's windows warn from 95% too, but have no spend of their own.
  const neon = (pct, resetsAt = now / 1000 + 60) => ({ ...use(10), gemini: [{ pct: 5, resetsAt }, { pct, resetsAt }] });
  assert.equal(quotaSpend(neon(94.9), now), null);
  assert.equal(quotaSpend(neon(95), now), "$0.00");
  assert.equal(quotaSpend(neon(100), now), "$0.00");
  assert.equal(quotaSpend(neon(100, now / 1000 - 1), now), null, "Neon reset since the reading");
  assert.equal(quotaSpend({ ...use(100), gemini: [{ pct: 96, resetsAt: null }] }, now), "$3.50");
}

// Gemini monthly overage charges: sums drops in remaining Google One AI credits at $0.01/credit,
// ignoring top-ups and missing readings, seeded by the last reading before the month starts.
{
  const start = Date.UTC(2026, 11, 1);
  const end = Date.UTC(2027, 0, 1);
  const rows = [
    { at: start - 300_000, g_credits: 2500 },
    { at: start + 1000, g_credits: 2420 }, // -80 across the month boundary
    { at: start + 2000, g_credits: null }, // host without agy: skipped
    { at: start + 3000, g_credits: 2400 }, // -20
    { at: start + 4000, g_credits: 4900 }, // top-up (+2500): ignored
    { at: start + 5000, g_credits: 4850 }, // -50
    { at: end + 1000, g_credits: 4000 }, // next month: ignored
  ];
  assert.deepEqual(geminiCreditSpend(rows, start, end), { credits: 150, usd: 1.5, remaining: 4850 });
  assert.deepEqual(geminiCreditSpend(rows, start, end, { at: start + 5000, g_credits: 4850 }), { credits: 150, usd: 1.5, remaining: 4850 }, "same timestamp not double-counted");
  assert.deepEqual(geminiCreditSpend(rows, start, end, { at: start + 6000, g_credits: 4820 }), { credits: 180, usd: 1.8, remaining: 4820 }, "newer live reading extends the month");
  assert.deepEqual(geminiCreditSpend([{ at: start + 1000, g_credits: 0 }], start, end), { credits: 0, usd: 0, remaining: 0 });
  assert.equal(geminiCreditSpend([{ at: start - 1000, g_credits: 500 }, { at: start + 1000, g_credits: null }], start, end), null, "month with no g_credits readings");
}

// The sidebar's red $: a window above its pace line at the reading's time, a reset window ignored.
{
  const now = 1_000_000_000_000;
  const hour = 3600;
  // 5h window half gone at the reading: pace is 50%.
  const use = (fivePct, fableReset = null, fablePct = 0) => ({ at: now, windows: [{ pct: fivePct, resetsAt: now / 1000 + 2.5 * hour }, { pct: 0, resetsAt: now / 1000 + 84 * hour }, { pct: fablePct, resetsAt: fableReset }], spentUsd: null });
  assert.equal(overPace(null, now), false);
  assert.equal(overPace(use(50), now), false, "on the line");
  assert.equal(overPace(use(51), now), true);
  assert.equal(overPace(use(51), now + 3 * hour * 1000), false, "reset since the reading");
  assert.equal(overPace(use(0, null, 51), now), true, "Fable takes the 7d reset when it has none");
  assert.equal(overPace({ ...use(51), windows: [{ pct: null, resetsAt: now / 1000 + hour }] }, now), false);
  // Neon's 5h and 7d, the same way: 7d window half gone at the reading.
  const neon = (fivePct, sevenPct) => ({ ...use(0), gemini: [{ pct: fivePct, resetsAt: now / 1000 + 2.5 * hour }, { pct: sevenPct, resetsAt: now / 1000 + 84 * hour }] });
  assert.equal(overPace(neon(50, 50), now), false, "Neon on the line");
  assert.equal(overPace(neon(51, 0), now), true, "Neon 5h");
  assert.equal(overPace(neon(0, 51), now), true, "Neon 7d");
  assert.equal(overPace(neon(51, 51), now + 85 * hour * 1000), false, "Neon reset since the reading");
  assert.equal(overPace({ ...neon(0, 0), gemini: [{ pct: null, resetsAt: null }] }, now), false);
  assert.equal(overPace({ ...neon(0, 0), gemini: [{ pct: 0, resetsAt: now / 1000 + 5 * hour + 2 }] }, now), false, "idle Neon 5h resetting just over 5h out");

  // A new session's model: N when Gemini's worse window is further under pace than Claude's worse one, else O.
  // use(x) puts Claude at x - 50 (its 7d at -50), neon(a, b) puts Gemini's windows at a - 50 and b - 50.
  const both = (claudeFive, geminiFive, geminiSeven) => ({ ...neon(geminiFive, geminiSeven), windows: use(claudeFive).windows });
  assert.equal(autoModel(null, now), "neon", "no reading yet");
  assert.equal(autoModel(use(0), now), "opus", "no Gemini numbers");
  assert.equal(autoModel({ ...use(0), gemini: [{ pct: null, resetsAt: null }, { pct: null, resetsAt: null }] }, now), "opus", "Gemini signed out");
  assert.equal(autoModel(both(40, 30, 30), now), "neon");
  assert.equal(autoModel(both(40, 30, 41), now), "opus", "Gemini's worse window counts");
  assert.equal(autoModel(both(40, 40, 0), now), "opus", "a tie is O");
  assert.equal(autoModel(both(90, 60, 60), now), "neon", "both over pace: the one less over");
  assert.equal(autoModel({ ...both(0, 30, 30), windows: use(0, null, 99).windows }, now), "opus", "Fable's window is not counted");
  assert.equal(autoModel({ ...both(60, 0, 30), gemini: [{ pct: 99, resetsAt: now / 1000 - 1 }, neon(0, 30).gemini[1]] }, now), "neon", "a window past its reset scores 0");
  // The Default Model's auto-switch: Fable's window (7d reset, half gone) against its pace line, switching only on a crossing.
  assert.equal(fableSide(use(0, null, 51)), "over");
  assert.equal(fableSide(use(0, null, 49)), "under");
  assert.equal(fableSide(use(0, null, 50)), null, "on the line");
  assert.equal(fableSide({ ...use(0), windows: [] }), null, "no Fable numbers");
  assert.equal(fableSwitch("over", "under"), "fable");
  assert.equal(fableSwitch("under", "over"), "opus");
  assert.equal(fableSwitch("under", "under"), null, "same side");
  assert.equal(fableSwitch("", "under"), null, "no side known yet");
  assert.equal(fableSwitch("over", null), null, "a reading without a side");
  // The reading of 2026-12-10 20:29 UTC: Claude -33.6 (5h), -46.5 (7d); Gemini -10.6 (5h), +13.9 (7d).
  const live = { at: 1796934581142, windows: [{ pct: 3, resetsAt: 1796946000 }, { pct: 49, resetsAt: 1796961600 }, { pct: 53, resetsAt: 1796961600 }], spentUsd: 48.66, gemini: [{ pct: 24.2, resetsAt: 1796946309 }, { pct: 27.4, resetsAt: 1797457532 }] };
  assert.equal(autoModel(live, live.at), "opus");
  // The Models pane's Default Model list, in the user's own example's form.
  assert.equal(modelPickLabel("opus"), "O: Opus / xhigh / advisor Fable");
  assert.equal(modelPickLabel("fable"), "F: Fable / xhigh");
  // M (Fable medium) is in neither picker; a session stored on it still runs on it (modelChoice, below).
  assert.deepEqual([...TURN_MODELS], ["sonnet", "opus", "fable", "neon"]);
  assert.equal(modelPickLabel("neon"), "N: Gemini 4 Neon / xhigh");
}

// Always a session open: Clean lands before the card is made, a burst of events makes one card,
// and a failed open doesn't jam the queue.
{
  const log = [];
  let isOpen = false;
  let fail = false;
  let land;
  const check = keepOpen(() => !isOpen, async () => {
    if (fail) throw new Error("no answer");
    log.push("open");
    isOpen = true;
  }, (error) => log.push(error.message));
  check(new Promise((resolve) => (land = resolve)).then(() => log.push("cleaned")));
  check();
  const burst = check();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(log, [], "nothing opens before Clean has landed");
  land();
  await burst;
  assert.deepEqual(log, ["cleaned", "open"]);
  isOpen = false;
  fail = true;
  await check();
  fail = false;
  await check();
  assert.deepEqual(log.slice(2), ["no answer", "open"]);
}

// The Files pane: a clash's index goes before the extension, and a picked folder opens down from the root.
assert.equal(numberedName("new-file", 0), "new-file");
assert.equal(numberedName("new-file", 2), "new-file(2)");
assert.equal(numberedName("report.pdf", 1), "report(1).pdf");
assert.equal(numberedName(".bashrc", 1), ".bashrc(1)");
assert.deepEqual(foldersBetween("/a/b", "/a/b/c/d"), ["/a/b/c", "/a/b/c/d"]);
assert.deepEqual(foldersBetween("/", "/a"), ["/a"]);
assert.deepEqual(foldersBetween("C:\\x", "C:\\x\\y"), ["C:\\x\\y"]);
assert.equal(foldersBetween("/a/b", "/a/bc"), null, "a sibling with the root's name in it");
assert.equal(foldersBetween("/a/b", "/a/b"), null);
for (const [from, to] of [["/a/b", "/a"], ["/a/b/", "/a"], ["/a", "/"], ["/", ""], ["C:\\Users\\mark", "C:\\Users"], ["C:\\Users", "C:\\"], ["c:\\", ""], ["C:", ""]]) assert.equal(parentFolder(from), to, from);

// On disk: nothing is overwritten, folders sort first, and a stale save is refused.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "claude3-files-"));
await fileActions.newFile({ folder });
await fileActions.newFile({ folder });
await fileActions.newFile({ folder, dir: true });
fs.mkdirSync(path.join(folder, "zdir"));
fs.mkdirSync(path.join(folder, ".git"));
const { listings } = await fileActions.listFiles({ paths: [folder] });
assert.deepEqual(listings[folder].map((entry) => entry.name), ["new-dir", "zdir", "new-file", "new-file(1)"]);
fs.rmdirSync(path.join(folder, "new-dir"));
await assert.rejects(async () => fileActions.renamePath({ path: path.join(folder, "new-file"), name: "new-file(1)" }), /already exists/);
await assert.rejects(async () => fileActions.renamePath({ path: path.join(folder, "new-file"), name: "../out" }), /can't be a file name/);
await assert.rejects(async () => fileActions.deletePath({ path: "relative" }), /not a full path/);
const edited = path.join(folder, "new-file");
const { mtime } = await fileActions.readFile({ path: edited });
const saved = await fileActions.saveFile({ path: edited, text: "mine", mtime });
assert.deepEqual((await fileActions.saveFile({ path: edited, text: "stale", mtime: saved.mtime - 5000 })).conflict, true);
assert.equal(fs.readFileSync(edited, "utf8"), "mine");
assert.equal((await fileActions.readFile({ path: edited, known: saved.mtime })).text, undefined, "unchanged: no text");
fs.writeFileSync(edited, Buffer.from([0x61, 0x00]));
assert.equal((await fileActions.readFile({ path: edited })).text, null, "binary");
fs.writeFileSync(edited, Buffer.from([0xe9]));
assert.equal((await fileActions.readFile({ path: edited })).text, null, "not UTF-8");
// Search finds every match in the tree's own order, into closed folders; a link back up the tree
// can't trap it.
const inner = path.join(folder, "zdir", "New-inner");
fs.writeFileSync(inner, "");
fs.symlinkSync(folder, path.join(folder, "zdir", "loop"));
const find = async (text, nodeModules) => (await fileActions.findFile({ root: folder, text, nodeModules })).paths;
assert.deepEqual(await find("NEW"), [inner, edited, `${edited}(1)`], "folders first, whatever the case");
assert.deepEqual(await find("absent"), []);
// A search the page has stopped quits.
await assert.rejects(fileActions.findFile({ root: folder, text: "NEW" }, AbortSignal.abort()), { name: "AbortError" });
// node_modules only when asked, the folder's own name included.
const buried = path.join(folder, "zdir", "node_modules", "buried");
fs.mkdirSync(path.dirname(buried));
fs.writeFileSync(buried, "");
assert.deepEqual(await find("buried", false), []);
assert.deepEqual(await find("node_modules", false), []);
assert.deepEqual(await find("buried", true), [buried]);
// .git, dist and graft never.
for (const skipped of [".git", "dist", "graft"]) {
  fs.mkdirSync(path.join(folder, skipped), { recursive: true });
  fs.writeFileSync(path.join(folder, skipped, "hidden-one"), "");
}
assert.deepEqual(await find("hidden-one", true), []);
fs.rmSync(folder, { recursive: true });

// Ctrl-X's move: nothing in its own folder, a free name on a clash, and across disks (/dev/shm is another one).
const moves = fs.mkdtempSync(path.join(os.tmpdir(), "claude3-move-"));
const moving = path.join(moves, "item.txt");
const into = path.join(moves, "into");
fs.writeFileSync(moving, "x");
fs.mkdirSync(into);
fs.writeFileSync(path.join(into, "item.txt"), "already here");
assert.deepEqual(await fileActions.movePath({ path: moving, folder: moves }), { path: moving }, "its own folder");
const landed = (await fileActions.movePath({ path: moving, folder: into })).path;
assert.equal(landed, path.join(into, "item(1).txt"));
assert.equal(fs.readFileSync(landed, "utf8"), "x");
assert.equal(fs.readFileSync(path.join(into, "item.txt"), "utf8"), "already here");
assert.ok(!fs.existsSync(moving));
if (fs.existsSync("/dev/shm")) {
  const otherDisk = fs.mkdtempSync("/dev/shm/claude3-move-");
  const crossed = (await fileActions.movePath({ path: landed, folder: otherDisk })).path;
  assert.equal(fs.readFileSync(crossed, "utf8"), "x");
  assert.ok(!fs.existsSync(landed), "the original goes too");
  fs.rmSync(otherDisk, { recursive: true });
}
// The editor's tail mode: a change is answered at once with its text; a missing file is refused.
const tailed = path.join(into, "tailed.txt");
fs.writeFileSync(tailed, "one");
const waitStarted = Date.now();
const waited = fileActions.waitFile({ path: tailed, known: fs.statSync(tailed).mtimeMs });
setTimeout(() => fs.appendFileSync(tailed, " two"), 100);
assert.equal((await waited).text, "one two");
assert.ok(Date.now() - waitStarted < 1500, "a change doesn't wait out the 2s");
await assert.rejects(async () => fileActions.waitFile({ path: path.join(into, "absent"), known: 0 }), /ENOENT/);
fs.rmSync(moves, { recursive: true });

// The CLI's own words for a login that's gone send the prompt back; any other failure keeps its turn.
assert.ok(AUTH_FAILED.test("Failed to authenticate: OAuth session expired and could not be refreshed"));
assert.ok(AUTH_FAILED.test("Not logged in · Please run /login"));
assert.ok(!AUTH_FAILED.test("Claude CLI exited with code 1."));

// A new project's default name is its folder's, written as the path writes it, on either host's paths.
assert.equal(folderName("/root/apps/MyProj/"), "MyProj");
assert.equal(folderName("C:\\Users\\mark\\apps\\ham"), "ham");
assert.equal(folderName(""), "");
assert.ok(sameName("TV", "tv"));
assert.ok(!sameName("tv", "tv srvr"));

// Tabs sort without regard to case, or in the dragged order with new ones after it by name; closing
// the one on show moves on to the next open one in the order it had.
const named = (label, open = true) => ({ id: label, label, host: "wsl", path: `/${label}`, open });
const list = [named("alpha"), named("Beta", false), named("gamma"), named("Zed")];
assert.deepEqual([named("Zed"), named("gamma"), named("alpha")].sort(byName).map((tab) => tab.label), ["alpha", "gamma", "Zed"]);
assert.deepEqual(inOrder(list, ["Zed", "gone", "gamma"]).map((tab) => tab.id), ["Zed", "gamma", "alpha", "Beta"]);
const zedClosed = [...list.slice(0, 3), named("Zed", false)];
assert.equal(nextTab(zedClosed, list, "Zed"), "gamma", "the last when it was the last");
assert.equal(nextTab([named("Zed"), named("alpha"), named("gamma", false)], [named("Zed"), named("gamma"), named("alpha")], "gamma"), "alpha", "the next open one after it");
assert.equal(nextTab(list.filter((tab) => tab.id !== "alpha"), list, "alpha"), "gamma", "the next after a deleted one");
assert.equal(nextTab(list, undefined, ""), "alpha", "the first with nothing to go by");
assert.equal(nextTab([named("a", false)], [named("a")], "a"), "", "none open");

const T = "⁣"; // TOOL_LINE_MARK
const A = "⁤"; // ANSWER_MARK

// A picture's sentence comes back off what the prompt bar shows, on either host's paths.
const notes = `\n\n${imageNote("/root/.claude3/images/s/a.png")}\n\n${imageNote("C:\\Users\\mark\\.claude3\\images\\s\\b.png")}`;
assert.equal(typedPrompt(`look at this${notes}`), "look at this");
assert.equal(typedPrompt(notes), "");
assert.equal(typedPrompt("no pictures\n\n[but brackets]"), "no pictures\n\n[but brackets]");

// A 200x100 picture letterboxed in a 400x400 box sits at y 100-300, twice its size.
const box = { left: 0, top: 0, width: 400, height: 400 };
const natural = { width: 200, height: 100 };
const crop = (fromX, fromY, toX, toY) => {
  const { x, y, w, h } = cropRect(box, natural, { x: fromX, y: fromY }, { x: toX, y: toY });
  return [x, y, w, h];
};
assert.deepEqual(crop(40, 120, 240, 220), [20, 10, 100, 50]);
// Dragged backwards, the same rectangle.
assert.deepEqual(crop(240, 220, 40, 120), [20, 10, 100, 50]);
// Both ends clamp onto the picture, off the letterbox bands and past the box.
assert.deepEqual(crop(-50, 0, 900, 900), [0, 0, 200, 100]);

assert.equal(renderMarkdown("# Title ##"), "<h1>Title</h1>");
assert.equal(renderMarkdown("a **b** *c* `<d>` [e](https://x.y)"), '<p>a <strong>b</strong> <em>c</em> <code data-help="inline code">&lt;d&gt;</code> <a href="https://x.y" target="_blank" rel="noreferrer">e</a></p>');
assert.equal(renderMarkdown("line one\nline two\n\nnext"), "<p>line one<br>line two</p><p>next</p>");
assert.equal(renderMarkdown("line one\nline two  \nline three\n\n- a\n  b\n\n> q\n> r", true), "<p>line one line two<br>line three</p><ul><li><p>a b</p></li></ul><blockquote><p>q r</p></blockquote>");
assert.equal(renderMarkdown("```js\nif (a < b) {}\n```"), '<pre data-help="code block"><code>if (a &lt; b) {}</code></pre>');
assert.equal(renderMarkdown("- a\n  - b\n- c"), "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>");
assert.equal(renderMarkdown("1. one\n2. two"), "<ol><li>one</li><li>two</li></ol>");
assert.equal(renderMarkdown("| h1 | h2 |\n|---|---|\n| a | b |"), "<table><tr><th>h1</th><th>h2</th></tr><tr><td>a</td><td>b</td></tr></table>");
assert.equal(renderMarkdown("> quoted\n\n---"), "<blockquote><p>quoted</p></blockquote><hr>");

// Web addresses in text: closing punctuation and markup stay out, a ")" the address opened stays in.
const addresses = (text) => webAddresses(text).map(({ start, end }) => text.slice(start, end));
assert.deepEqual(addresses("see https://x.y/a?b=1&c=2#d, then (http://z.w/p). **https://q.r** [t](https://m.n/o)"), ["https://x.y/a?b=1&c=2#d", "http://z.w/p", "https://q.r", "https://m.n/o"]);
assert.deepEqual(addresses("https://en.wikipedia.org/wiki/Foo_(bar) and <https://a.b> and https:// alone"), ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://a.b"]);

// File paths in text, as written with their line: only shapes that can hardly be anything else.
const paths = (text) => filePaths(text).map(({ start, end, path, line }) => [text.slice(start, end), path, line]);
assert.deepEqual(paths("see src/render.ts:112, `./run`, ~/.claude3/x.json and /root/apps/tv."), [["src/render.ts:112", "src/render.ts", 112], ["./run", "./run", 0], ["~/.claude3/x.json", "~/.claude3/x.json", 0], ["/root/apps/tv", "/root/apps/tv", 0]]);
assert.deepEqual(paths("C:\\Users\\mark\\.wslconfig, wsl:/mnt/c/x, .claude/rules, src/ and ab/c.ts.").map(([shown]) => shown), ["C:\\Users\\mark\\.wslconfig", "/mnt/c/x", ".claude/rules", "src/", "ab/c.ts"]);
assert.deepEqual(paths("and/or S/O/F/N POST /api/prompt /clear 12/23/2026 text/html @types/node e.g. 10:00:05 // note https://x.y/a/b.html localhost:7310/a/b.js sed 's/aa/bb/' $D/tcmp.png a/src/x.ts \"name\": \"x\"\n"), []);
// A markdown link to a file is the same link, Gemini's file:// one included.
assert.equal(renderMarkdown("[a.ts](file:///root/a.ts#L5-L9) [b](CLAUDE.md) [c](src/c.ts:7) [d](#top)"), '<p><a class="file-link" data-path="/root/a.ts" data-line="5">a.ts</a> <a class="file-link" data-path="CLAUDE.md" data-line="">b</a> <a class="file-link" data-path="src/c.ts" data-line="7">c</a> [d](#top)</p>');
// Found on this host or not: a relative one from the base, ~ from home.
assert.deepEqual((await fileActions.findPath({ path: "src/../src/render.ts", base: process.cwd() })).found, { path: path.resolve("src/render.ts"), dir: false });
assert.deepEqual((await fileActions.findPath({ path: "~/", base: process.cwd() })).found, { path: os.homedir(), dir: true });
assert.equal((await fileActions.findPath({ path: "C:\\Users\\nobody", base: process.cwd() })).found, null);

// Tools hidden: the work above the answer mark goes, and so do tool lines and graft tallies.
const response = `${T}10:00:00 **Started:** Sat\nworking prose\n\n${A}\n\nThe answer.\n\n🌱 graft saved 1k\n${T}10:00:05 **Finished:** =======\n`;
assert.equal(answerText(response), "The answer.");
// A run with no mark (stopped, still streaming) keeps its prose.
assert.equal(answerText(`${T}10:00:00 **Started:** Sat\npartial text\n`), "partial text");

// A search counts what a bar and a default box show: the typed prompt, the answer, a failure's reason.
assert.equal(occurrences("aAa", "a"), 3);
assert.equal(occurrences("aaa", "aa"), 1, "matches don't overlap");
assert.equal(occurrences("abc", ""), 0);
const searched = { prompt: `find it${notes}`, response: `it in the work\n${T}10:00:00 **Read** it\n${A}\nIt, the answer`, error: "it failed" };
assert.equal(matchCount([searched], "it"), 3, "prompt, answer and error, but not the work above the answer or the tool line");
assert.equal(matchCount([searched], "screenshot"), 0, "a picture's sentence isn't typed text");
// Only what the box shows counts: not a link's address, the markdown's marks or a fence's language.
const marked = { prompt: "", response: "**bold** [the issue](https://x.y/242) & `code`\n```bash\nls <dir>\n```\nsee https://a.b/c." };
for (const [needle, count] of [["http", 1], ["x.y", 0], ["issue", 1], ["**", 0], ["bash", 0], ["`", 0], ["& ", 1], ["<dir>", 1], ["see http", 0], ["a.b/c", 1], ["c.", 0]]) assert.equal(matchCount([marked], needle), count, needle);
// A file path is a link too, so a node of its own.
assert.equal(matchCount([{ prompt: "", response: "in src/render.ts now" }], "src/render"), 1);
assert.equal(matchCount([{ prompt: "", response: "in src/render.ts now" }], "in src"), 0);

const ids = ["a", "b", "c", "d"];
const plain = { ctrlKey: false, shiftKey: false };
const ctrl = { ctrlKey: true, shiftKey: false };
const shift = { ctrlKey: false, shiftKey: true };
const picked = new Set();
let anchor = pick(picked, ids, "b", "", plain);
assert.deepEqual([...picked], ["b"]);
// A plain click on the only picked card keeps it picked.
assert.equal(pick(picked, ids, "b", anchor, plain), "b");
assert.deepEqual([...picked], ["b"]);
anchor = pick(picked, ids, "d", anchor, ctrl);
assert.deepEqual([...picked].sort(), ["b", "d"]);
anchor = pick(picked, ids, "d", anchor, ctrl);
assert.deepEqual([...picked], ["b"]);
// Shift adds the run, from either side of the anchor, and keeps the anchor.
assert.equal(pick(picked, ids, "c", "a", shift), "a");
assert.deepEqual([...picked].sort(), ["a", "b", "c"]);
pick(picked, ids, "d", anchor, plain);
assert.equal(pick(picked, ids, "b", "d", shift), "d");
assert.deepEqual([...picked].sort(), ["b", "c", "d"]);
// A shift-click with no anchor on show picks just that card.
assert.equal(pick(picked, ids, "a", "gone", shift), "a");
assert.deepEqual([...picked], ["a"]);

// Ctrl-J: trailing and leading white space go, one space between, the caret left of it.
assert.deepEqual(joinLines(["foo  ", "   bar "]), { text: "foo bar ", column: 4 });
assert.deepEqual(joinLines(["foo", "   "]), { text: "foo", column: 4 });
assert.deepEqual(joinLines(["  ", "  bar"]), { text: "bar", column: 1 });
assert.deepEqual(joinLines(["a ", " b ", " c"]), { text: "a b c", column: 4 });

// Enter at the end of a heading: a blank line above unless one is there, an item at the left edge.
assert.equal(headingEnter("## modes", "", "- a"), "\n## modes\n- ");
assert.equal(headingEnter("  # x", "", "  "), "# x\n- ");
assert.equal(headingEnter("# top", "", ""), "# top\n- ");
// White space and a "- " before the # come off; a dash later in the heading stays.
assert.equal(headingEnter("- ## modes", "", "- a"), "\n## modes\n- ");
assert.equal(headingEnter("  -   # x", "", ""), "# x\n- ");
assert.equal(headingEnter("# a - b", "", ""), "# a - b\n- ");
assert.equal(headingEnter("- a # x", "", "b"), null);
// Not at the end of the line, or no heading before the caret.
assert.equal(headingEnter("# x", "y", "a"), null);
assert.equal(headingEnter("", "", "a"), null);
assert.equal(headingEnter("a # x", "", "a"), null);

// The Snips' blank lines after a removal: only those at or beside it come down to one.
const extras =(lines, removedAt) => extraBlankLines(lines.length, (line) => !lines[line - 1].trim(), removedAt);
assert.deepEqual(extras(["a", "", "", "", "b"], [3]), [3, 4]);
assert.deepEqual(extras(["a", "", "", "b", "", "", "c"], [2]), [3]);
assert.deepEqual(extras(["a", "", "b"], [2]), []);
// A removal that left text on its line: the runs on each side of that line.
assert.deepEqual(extras(["", "", "x", " ", ""], [3]), [2, 5]);
// Two removals in one run name each line once, or Monaco throws on the overlap.
assert.deepEqual(extras(["a", "", "", "b"], [2, 3]), [3]);
// The Git pane: names keep the first line and the message goes under the other messages' column,
// both lines knowing the hash. A straight history loses the column its stars leave empty.
const when = "2026-11-09 04:13", under = " ".repeat(when.length + 2);
const commit = (graph, hash, names, message) => `${graph}\0${hash}\0${when}\0${names}\0${message}`;
assert.deepEqual(layoutGraph(`${commit("* ", "aaa", " (HEAD -> master)", "two")}\n${commit("* ", "bbb", "", "one")}\n`), [
  { text: `${when} (HEAD -> master)`, hash: "aaa", message: "two" },
  { text: `${under}two`, hash: "aaa", message: "two" },
  { text: `${when}  one`, hash: "bbb", message: "one" },
]);
// A branching history keeps its other lines, and a row of graph alone has no hash or message.
assert.deepEqual(layoutGraph(`${commit("* | ", "aaa", " (x)", "m")}\n|/  `), [
  { text: `  | ${when} (x)`, hash: "aaa", message: "m" },
  { text: `  | ${under}m`, hash: "aaa", message: "m" },
  { text: "|/", hash: "", message: "" },
]);
// An empty message under names can't upset the layout.
assert.deepEqual(layoutGraph(`${commit("* ", "aaa", " (x)", "")}\n${commit("* ", "bbb", "", "n")}`).map((row) => row.text), [`${when} (x)`, under, `${when}  n`]);
// Editing the newest commit's message, in a throwaway repo and remote: the body stays, a staged file
// stays out of the commit, the remote follows, and whatever can't be done changes nothing.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude3-reword-"));
  const remote = path.join(root, "remote.git"), work = path.join(root, "work"), other = path.join(root, "other");
  const sh = (cwd, ...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const git = async (...args) => sh(work, ...args);
  const add = (dir, name) => (fs.writeFileSync(path.join(dir, name), name), sh(dir, "add", name));
  const head = () => sh(work, "rev-parse", "HEAD");
  sh(root, "init", "-q", "--bare", "-b", "master", remote);
  sh(root, "clone", "-q", remote, work);
  add(work, "a");
  sh(work, "commit", "-qm", "one");
  add(work, "b");
  sh(work, "commit", "-qm", "two", "-m", "the body");
  sh(work, "push", "-qu", "origin", "HEAD");
  const older = sh(work, "rev-parse", "HEAD^");
  add(work, "staged");
  await rewordHead(git, head(), "edited");
  assert.equal(sh(work, "log", "-1", "--format=%B"), "edited\n\nthe body");
  assert.equal(sh(work, "show", "--name-only", "--format=", "HEAD"), "b");
  assert.equal(sh(work, "diff", "--cached", "--name-only"), "staged");
  assert.equal(sh(remote, "rev-parse", "master"), head());
  assert.deepEqual(parseMessages(sh(work, ...MESSAGE_ARGS)), { hash: head(), subject: "edited", messages: ["edited\n\nthe body", "one"] });
  assert.deepEqual(parseMessages(""), { hash: "", subject: "", messages: [] });
  const pushed = head();
  await assert.rejects(rewordHead(git, older, "x"), /newest/);
  const hook = path.join(remote, "hooks", "pre-receive");
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(rewordHead(git, pushed, "x"), /push failed/);
  assert.equal(head(), pushed);
  fs.rmSync(hook);
  sh(root, "clone", "-q", remote, other);
  add(other, "c");
  sh(other, "commit", "-qm", "theirs");
  sh(other, "push", "-q");
  await assert.rejects(rewordHead(git, pushed, "x"), /Pull first/);
  assert.equal(head(), pushed);
  sh(work, "switch", "-qc", "local");
  await rewordHead(git, pushed, "no upstream");
  assert.equal(sh(work, "log", "-1", "--format=%s"), "no upstream");
  fs.rmSync(root, { recursive: true });
}
// A click on an old line number in the Git popup's diff: that line's place in the new file. Lines
// before a change keep their number, lines after it move by what it added or took out, a rewritten
// line lands in what replaced it, and a removed line on the line it was removed after.
{
  const change = (originalStartLineNumber, originalEndLineNumber, modifiedStartLineNumber, modifiedEndLineNumber) => ({ originalStartLineNumber, originalEndLineNumber, modifiedStartLineNumber, modifiedEndLineNumber });
  const at = (changes, lines) => lines.map((line) => modifiedLine(changes, line));
  assert.deepEqual(at([], [1, 7]), [1, 7]);
  // Line 5 and line 100 rewritten, one line added after 150.
  assert.deepEqual(at([change(5, 5, 5, 5), change(100, 100, 100, 100), change(150, 0, 151, 151)], [3, 5, 120, 150, 151, 153]), [3, 5, 120, 150, 152, 154]);
  // Lines 10-12 removed, after line 9; then at the very top.
  assert.deepEqual(at([change(10, 12, 9, 0)], [9, 10, 12, 13]), [9, 9, 9, 10]);
  assert.deepEqual(at([change(1, 2, 0, 0)], [1, 2, 3]), [1, 1, 1]);
  // Two lines become four, and four become two.
  assert.deepEqual(at([change(20, 21, 20, 23)], [20, 21, 22]), [20, 21, 24]);
  assert.deepEqual(at([change(20, 23, 20, 21)], [21, 22, 23, 24]), [21, 21, 21, 22]);
}
// The Git popup's diff, left side: a file's text in the last commit, asked from a folder below the
// repo's top by its path from the top. Nothing before the first commit or for a file not in it, the
// committed text whatever is on disk now, and no text for a binary file.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude3-head-"));
  const below = path.join(root, "below");
  fs.mkdirSync(below);
  const git = async (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: below, encoding: "utf8", stdio: "pipe" });
  await git("init", "-q", root);
  fs.writeFileSync(path.join(below, "a [1].txt"), "old\n");
  fs.writeFileSync(path.join(below, "binary"), Buffer.from([1, 0, 2]));
  assert.equal(await headText(git, "below/a [1].txt"), "");
  await git("add", "-A");
  await git("commit", "-qm", "one");
  fs.writeFileSync(path.join(below, "a [1].txt"), "new\n");
  fs.rmSync(path.join(below, "binary"));
  assert.equal(await headText(git, "below/a [1].txt"), "old\n");
  assert.equal(await headText(git, "below/a"), "");
  assert.equal(await headText(git, "a [1].txt"), "");
  assert.equal(await headText(git, "below/binary"), null);
  fs.rmSync(root, { recursive: true });
}

// Ctrl-wheel text size: a remembered size comes back, a plain wheel is left alone, up grows and is
// remembered, down stops at 1px.
const cssVars = {}, stored = { "claude3.x": "2" };
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => (stored[key] = value) } });
Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { style: { setProperty: (name, value) => (cssVars[name] = value) } } } });
const zoom = wheelZoom("x");
const wheel = (ctrlKey, deltaY) => {
  let stopped = false;
  zoom({ ctrlKey, deltaY, preventDefault: () => (stopped = true) });
  return stopped;
};
assert.equal(cssVars["--x"], "2px");
assert.equal(wheel(false, -1), false);
assert.equal(cssVars["--x"], "2px");
assert.equal(wheel(true, -1), true);
assert.equal(cssVars["--x"], "3px");
assert.equal(stored["claude3.x"], "3");
for (let i = 0; i < 5; i++) wheel(true, 1);
assert.equal(cssVars["--x"], "1px");

// The commit box's history walks as VS Code's does: typed text waits at the end, and stops at either end.
const messages = new MessageHistory();
messages.fill(["b", "a", "b"]);
assert.equal(messages.previous("typed"), "b");
assert.equal(messages.previous("b"), "a");
assert.equal(messages.previous("a"), "a");
assert.equal(messages.next("a"), "b");
assert.equal(messages.next("b"), "typed");
assert.equal(messages.next("typed"), undefined);
// An edited old message takes the waiting text's place, and the walk starts over from the newest.
assert.equal(messages.previous("typed"), "b");
assert.equal(messages.previous("b edited"), "b");
assert.equal(messages.next("b"), "b edited");
// A commit moves the box's text into the history and leaves an empty box, with no repeats.
messages.replace("a", "");
assert.equal(messages.previous(""), "a");
assert.equal(messages.previous("a"), "b");
// What a command overwrites is one step back.
const generated = new MessageHistory();
generated.fill(["a"]);
generated.replace("typed", "made");
assert.equal(generated.previous("made"), "typed");
assert.equal(generated.previous("typed"), "a");
// A new log replaces the old messages, an amended one goes, and the waiting text and what's on show stay.
const relogged = new MessageHistory();
relogged.fill(["old"]);
assert.equal(relogged.previous("draft"), "old");
relogged.fill(["new", "old"]);
assert.equal(relogged.next("old"), "new");
assert.equal(relogged.next("new"), "draft");
relogged.fill(["amended"]);
assert.equal(relogged.previous("draft"), "amended");
// VS Code keeps 100, counting the slot, either way the list grows.
const oldest = (history) => {
  let shown = "";
  for (let step = 0; step < 200; step++) shown = history.previous(shown);
  return shown;
};
const typed = new MessageHistory();
for (let index = 0; index < 150; index++) typed.replace(String(index), "");
assert.equal(oldest(typed), "51");
const longLog = new MessageHistory();
longLog.fill(Array.from({ length: 150 }, (unused, index) => String(index)));
assert.equal(oldest(longLog), "98");

// The Quotas pane's Fable line: every weekly Fable limit added together, nothing else.
const weekly = (name, percent, resets) => ({ kind: "weekly_scoped", scope: { model: { display_name: name } }, percent, resets_at: resets });
const early = "2026-11-12T00:00:00Z";
const late = "2026-11-13T00:00:00Z";
const fableWindow = (...limits) => modelScopedWindow({ limits });
assert.deepEqual(fableWindow(weekly("Fable", 0, early), weekly("Opus", 50, late), weekly("Fable 5.2", 12, late), { kind: "five_hour_scoped", scope: { model: { display_name: "Fable" } }, percent: 9 }), { key: "model", label: "Fable", pct: 12, resetsAt: Date.parse(late) / 1000 });
assert.equal(fableWindow(weekly("Fable 5.2", 7, early), weekly("Fable 5.1", 3, early)).pct, 10);
assert.equal(fableWindow(weekly("Fable 5.2", 7, early), weekly("Fable 5.1", null, early)).pct, 7);
assert.deepEqual(fableWindow(weekly("Opus", 5, early)), { key: "model", label: "Fable", pct: null, resetsAt: null });
assert.equal(modelScopedWindow(undefined).pct, null);

// The model a turn runs on, hardwired by the footer's model button (the user's table, 2026-11-29).
{
  const choice = (pick) => { const { model, effort, advisor } = modelChoice(pick); return [model, effort, advisor].join(" "); };
  assert.equal(choice("sonnet"), "sonnet xhigh fable");
  assert.equal(choice("opus"), "opus xhigh fable");
  assert.equal(choice("medium"), "fable medium ");
  assert.equal(choice("fable"), "fable xhigh ");
  assert.equal(choice(undefined), "opus xhigh fable");
  const names = { opus: "Opus 5.5", sonnet: "Sonnet 5.5", fable: "Fable 5.2" };
  assert.equal(modelChoice("sonnet", names).title, "Sonnet 5.5 xhigh, advisor Fable 5.2");
  assert.equal(modelChoice(undefined, names).title, "Opus 5.5 xhigh, advisor Fable 5.2");
  // No list yet (a backend still asking its CLI): the names themselves.
  assert.equal(modelChoice("opus").title, "opus xhigh, advisor fable");
  assert.equal(turnModelCode(undefined), "");
  assert.equal(turnModelCode({ model: "sonnet", modelId: "claude-sonnet-5-5", effort: "xhigh" }), "S");
  assert.equal(turnModelCode({ model: "claude-opus-5-5", modelId: "claude-opus-5-5", effort: "xhigh" }), "O");
  assert.equal(turnModelCode({ model: "fable", modelId: "claude-fable-5-2", effort: "medium" }), "M");
  assert.equal(turnModelCode({ model: "fable", modelId: "claude-fable-5-2", effort: "xhigh" }), "F");
  assert.equal(turnModelCode({ model: "gemini-4-neon", modelId: "gemini-4-neon-xhigh", effort: "xhigh" }), "N");
  // Context gauge ceiling: Neon starts at 1016K (2^20 - 33K) before any turn and follows the selected model.
  assert.equal(defaultContextWindow("gemini-4-neon"), 1048576);
  assert.equal(defaultContextWindow("opus"), 1000000);
  assert.equal(compactLimit(null), 1015576, "draft pane defaults to Neon (1016K)");
  assert.equal(compactLimit({ model: "neon", turns: [] }), 1015576, "empty Neon session");
  assert.equal(compactLimit({ model: "opus", turns: [] }), 967000, "empty Opus session");
  assert.equal(compactLimit({ turns: [] }), 967000, "old session with no model stored is Opus");
  assert.equal(compactLimit({ model: "neon", turns: [{ model: "opus", contextWindow: 1000000 }] }), 1015576, "switching to Neon uses Neon's window");
  assert.equal(compactLimit({ model: "neon", turns: [{ model: "opus", contextWindow: 1000000 }] }, true), 967000, "active Opus turn keeps its window even if button changed");
  assert.equal(compactLimit({ model: "opus", turns: [{ model: "gemini-4-neon", contextWindow: 1048576 }] }), 967000, "switching to Opus uses Claude's window");
  assert.equal(compactLimit({ model: "neon", turns: [{ model: "gemini-4-neon", contextWindow: 2097152 }] }), 2064152, "recorded Neon window is kept");
  // A plan waits for an answer while its box is checked and the last turn was a plan turn that ended well.
  const planTurn = (extra = {}) => ({ plan: true, finished: true, stopped: false, error: null, ...extra });
  const planned = (turns, planMode = true) => awaitingPlan({ planMode, turns });
  assert.deepEqual([planned([planTurn()]), planned([{ ...planTurn(), plan: undefined }, planTurn()]), planned([planTurn(), planTurn()])], [true, true, true]);
  assert.deepEqual([planned([planTurn()], false), planned([planTurn(), planTurn({ plan: false })]), planned([planTurn({ error: "x" })]), planned([planTurn({ stopped: true })]), planned([planTurn({ finished: false })]), planned([]), planned([planTurn({ planClosed: true })])], [false, false, false, false, false, false, false]);
  assert.equal(awaitingPlan(undefined), false);
  assert.equal(shortModel("claude-haiku-4-5-20251001") + " " + shortModel("claude-sonnet-4-6") + " " + shortModel("opus"), "haiku-4-5 sonnet-4-6 opus");
  // Hosts' CLI versions: any below the newest is old (compared by number, so 2.1.9 < 2.1.325); "?" and unanswered ones are left out.
  assert.deepEqual(olderCli({ wsl: "2.1.325", win: "2.1.325", srv: "2.1.325" }), []);
  assert.deepEqual(olderCli({ wsl: "2.1.325", win: "2.1.9", srv: "2.1.319" }), ["win", "srv"]);
  assert.deepEqual(olderCli({ wsl: "2.1.325", win: "?", srv: undefined }), []);
  assert.deepEqual(olderCli({}), []);
  // The Models tab's order: haiku, sonnet, opus, fable; within one, by version, an alias beside its id.
  const resolved = { opus: "claude-opus-5-5", fable: "claude-fable-5-2", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5", "claude-fable-5-1": "claude-fable-5-1", "claude-haiku-4-5-20251001": "claude-haiku-4-5-20251001", "claude-sonnet-5": "claude-sonnet-5", "claude-opus-5": "claude-opus-5", "claude-fable-5": "claude-fable-5", "claude-opus-4-8": "claude-opus-4-8", "claude-opus-4-7": "claude-opus-4-7", "claude-opus-4-6": "claude-opus-4-6", "claude-sonnet-4-6": "claude-sonnet-4-6" };
  assert.equal(
    sortModels(Object.keys(resolved).reverse(), resolved).map(shortModel).join(" "),
    "haiku-4-5 haiku sonnet-4-6 sonnet-5 sonnet opus-4-6 opus-4-7 opus-4-8 opus-5 opus fable-5 fable-5-1 fable",
  );
  // The Models pane's changes: version, added, removed, a changed field (shown or not), agy rows apart, a change on two hosts on one line.
  const row = (model, extra = {}) => ({ model, id: model, name: model, effort: "xhigh", tokens: "1M", ...extra });
  const copy = (version, rows) => JSON.stringify([version, rows]);
  const old = copy("2.1.340", [row("claude-opus-5-5"), row("claude-sonnet-5-5"), row("gemini-4-neon", { id: "", agy: true })]);
  const now = copy("2.1.341", [row("claude-opus-5-5", { tokens: "2M", id: "x" }), row("claude-fable-5-2"), row("gemini-4-neon", { id: "", agy: true, effort: "high" })]);
  assert.deepEqual(modelsDiff([["wsl", old, now], ["win", copy("2.1.340", [row("claude-sonnet-5-5")]), copy("2.1.340", [])]]), [
    ["wsl", "CLI 2.1.340 → 2.1.341"],
    ["wsl", "opus-5-5: id claude-opus-5-5 → x, tokens 1M → 2M"],
    ["wsl", "added fable-5-2 (claude-fable-5-2, xhigh, 1M)"],
    ["wsl", "gemini-4-neon (agy): effort xhigh → high"],
    ["wsl, win", "removed sonnet-5-5 (claude-sonnet-5-5, xhigh, 1M)"],
  ]);
  assert.deepEqual(modelsDiff([["srv", copy("1", [row("a"), row("b")]), copy("1", [row("b"), row("a")])]]), [["srv", "order changed"]]);
  assert.deepEqual(modelsDiff([["srv", old, old]]), []);
}

// The Term pane's search: from the bottom up, case ignored, each next hit ending before the last, a wrapped line read as one.
{
  const rows = [["foo bar", false], ["01234567fo", false], ["o tail", true], ["a foo foo", false]];
  const buffer = { length: rows.length, getLine: (y) => rows[y] && { isWrapped: rows[y][1], translateToString: (trim) => (trim ? rows[y][0].trimEnd() : rows[y][0].padEnd(10)) } };
  const hits = [];
  for (let hit = findBack(buffer, 10, "FOO"); hit; hit = findBack(buffer, 10, "FOO", { x: hit.col, y: hit.row })) hits.push([hit.col, hit.row, hit.length]);
  assert.deepEqual(hits, [[6, 3, 3], [2, 3, 3], [8, 1, 3], [0, 0, 3]]);
  assert.deepEqual(findBack(buffer, 10, "o", { x: 3, y: 2 }), { col: 0, row: 2, length: 1 });
  assert.equal(findBack(buffer, 10, "zzz"), null);
  assert.equal(findBack(buffer, 10, ""), null);
}

// The Term pane's brown timestamps: each of the user's examples whole, a full date whole, no digits glued to a word.
{
  const stamps = (line) => [...line.matchAll(STAMP)].map((match) => match[0]);
  for (const stamp of ["11-11 16:02:27", "2026-11 16:02:27", "26-11 16:02", "11-11 16:02", "2026-11 16:02", "11/11 16:02:27", "2026/11 16:02:27", "26/11 16:02", "11/11 16:02", "2026/11 16:02", "2026-11-11 16:02:27", "2026-11-11T16:02:27.123", "Nov 11", "November 11", "Nov 11 2026", "November 11 2026", "Nov 11, 2026", "Sept 9", "Nov 11 16:02:27", "May 1 2026 16:02", "Nov  7 16:37", "Nov  7  2026", "11-11   16:02"]) assert.deepEqual(stamps(`at ${stamp}: ok`), [stamp]);
  assert.deepEqual(stamps("x11-11 16:02 1-11 16:02 11-11 1602 11-11 16:02am 11.11 16:02 nov 11 Novel 11 xNov 11 Nov 111 Nov 2026"), []);
}

// The Term pane's line dots: real lines get a dot, wrapped continuations, unused rows below the cursor and the alternate screen don't.
{
  const make = (rows, extra = {}) => ({
    type: "normal",
    viewportY: 0,
    baseY: 0,
    cursorY: 0,
    length: rows.length,
    getLine: (y) => rows[y] && { isWrapped: rows[y][1], translateToString: (trim) => (trim ? rows[y][0].trimEnd() : rows[y][0]) },
    ...extra,
  });
  const rows = [["abcdef", false], ["gh", true], ["", false], ["$ ", false], ["", false], ["", false]];
  assert.deepEqual(lineDots(make(rows, { cursorY: 3 }), 6), [true, false, true, true, false, false]);
  // Scrolled into a wrapped continuation at the top of the viewport, and non-empty text below cursorY.
  assert.deepEqual(lineDots(make([["a", false], ["b", true], ["c", false], ["d", false], ["", false]], { viewportY: 1, cursorY: 1 }), 4), [false, true, true, false]);
  // Alternate screen shows no dots.
  assert.deepEqual(lineDots(make(rows, { type: "alternate", cursorY: 3 }), 6), [false, false, false, false, false, false]);
}

// The Git popup's Web button: every form of a remote becomes the repo's https page; a local path has none.
{
  for (const remote of ["git@github.com:mark-hahn/claude3.git", "git@github.com:mark-hahn/claude3.git\n", "ssh://git@github.com/mark-hahn/claude3.git", "ssh://git@github.com:22/mark-hahn/claude3", "https://github.com/mark-hahn/claude3.git", "https://tok@github.com/mark-hahn/claude3/"]) assert.equal(webUrl(remote), "https://github.com/mark-hahn/claude3", remote);
  assert.equal(webUrl("git@gitlab.example.com:group/sub/repo.git"), "https://gitlab.example.com/group/sub/repo");
  for (const remote of ["/srv/repo.git", "C:\\repo", "../repo", ""]) assert.throws(() => webUrl(remote), /no web page/, remote);
}

// The Rules pane's Ctx: a rule's sources, and its place in a file by its words, else by its recorded line's bullet.
{
  assert.deepEqual(ruleSources("win:C:\\Users\\mark\\apps\\ham\\CLAUDE.md:12 (part of a longer line)"), [{ host: "win", path: "C:\\Users\\mark\\apps\\ham\\CLAUDE.md", line: 12 }]);
  assert.deepEqual(ruleSources("wsl:/a/CLAUDE.md:10; srv:/b/CLAUDE.md:3").map((one) => `${one.host} ${one.path} ${one.line}`), ["wsl /a/CLAUDE.md 10", "srv /b/CLAUDE.md 3"]);
  assert.deepEqual(ruleSources("added in the Rules pane"), []);
  const file = "# Rules\n\n- first rule\n- don't build the page (port 7310) until i say to;\n  then deploy (a.b)\n  - sub item\n- last\n";
  const at = (span) => file.slice(span.start, span.end);
  assert.equal(at(ruleSpan(file, "don't build the page (port 7310) until i say to; then deploy (a.b)", 99)), "don't build the page (port 7310) until i say to;\n  then deploy (a.b)");
  assert.equal(ruleSpan(file, "first rule", 4).found, true);
  const drifted = ruleSpan(file, "reworded entirely", 4);
  assert.equal(drifted.found, false);
  assert.equal(at(drifted), "- don't build the page (port 7310) until i say to;\n  then deploy (a.b)");
  assert.equal(at(ruleSpan(file, "nope", 1)), "# Rules");
  assert.equal(at(ruleSpan(file, "nope", 7)), "- last");
  assert.equal(ruleSpan(file, "nope", 20), null);
  const crlf = "a\r\n- b\r\n  c\r\n\r\nd";
  const span = ruleSpan(crlf, "nope", 2);
  assert.equal(crlf.slice(span.start, span.end), "- b\r\n  c\r");
}

console.log("render checks passed");
