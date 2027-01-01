// One claude3 backend: `node --experimental-strip-types server/main.ts <wsl|win|srv>`. It runs the
// claude CLI for the tabs whose host is this one, keeps their sessions, and streams them to the page.
//   GET  /events               -> server-sent events (StreamEvent) for all this host's projects: the list, then each one's full state
//   POST /api/<action>         body: { tab, sessionId?, ... } -> JSON (tab is the project's id; the actions about the host ignore it)
//        folders { path, files? } -> { path, file?, entries: [{ name, path, file? }] } (the folders in a folder, and with files its files; path is "" when it isn't one, or with files the file's own path)
//        busy -> { projects: [{ label, path }] } (those with a session running, which a restart would cut: ./deploy asks before restarting this backend)
//        attachFile { path } -> { name, path, size, mtime, kind, dataUri } (a file for a prompt: "image", "pdf" or "text"; anything else is refused)
//        listFiles { paths } -> { listings: { [folder]: entries | null } } | findFile { root, text, nodeModules, id } -> { paths } | findProgress { id } -> { folder } (the folder that search's walk is in, "" when it isn't running) | readFile { path, known? } -> { mtime, text? }
//        saveFile { path, text, mtime } -> { mtime } | { conflict } | newFile { folder, dir? } | renamePath { path, name } -> { path } | deletePath { path }
//        freePath { folder, name } -> { path } | clipCopy { host, path } | clipPaste { host, folder } | fileInfo { path } -> { kind, size, times, ... } (the Files pane, server/files.ts)
//        findPath { path, base } -> { found: { path, dir } | null } (a file path clicked in a box: is it on this host)
//        setRoots { roots, rootIdx } -> {} (the Files tree's list of roots and the one on show)
//        createProject { label, path } -> { path } | newProject { label, scaffold, deploy, description } -> { path } (from nothing: a folder of that name in the host's apps folder, scaffolded, a git repo with nothing committed; then as createProject. deploy "now" starts a session that sets its deploy up, "never" is deploySetup's "none", "later" leaves it to be asked)
//        proposeProject { name, description } -> Proposal (Opus's host, scaffold, visibility, deploy and corrected description for a new project, which the user approves)
//        githubRepo { name, create?: { visibility, description } } -> {} (create: makes the repo mark-hahn/<name>; without it, an error when there is one; laptop backends only, srv has no gh)
//        renameProject { label } -> {} | openProject { open } -> {}
//        deleteProject -> {} (the project, its sessions and what they keep on disk; never its folder)
//        moveSessions { moveTo } -> {} (before deleteProject: the sessions with turns go to the trash of the project moveTo on this host, marked fromProject; the rest are dropped)
//        exportSessions -> { sessions, blobs } | importSessions { from, sessions, blobs } -> {} (the same move between hosts: blobs are the pictures' and files' bytes, base64 by their old paths; the importing project is tab)
//        prompt  { prompt, images?, files? } -> { sessionId } (an empty sessionId starts a session; images are PNG data URIs, files AttachedFiles with a dataUri)
//        capture { hideWindow } -> { dataUri } (a shot of the desktop; laptop backends only)
//        openUrl { url } -> {} (an http(s) address in the Windows default browser, through rundll32's url.dll; laptop backends only)
//        image { turnId, index } -> { dataUri } (a sent picture)
//        stop | rename { name } | trash { trashed } | touch (updatedAt to now) | ctx -> { table }
//        fork { turnId } -> { warning } (copy the session, then drop every run after that one; warning is "" when Claude's transcript went along)
//        new { keep } -> { session } (an empty "New session"; sweeps other empty ones, as discard does)
//        discard { keep } -> {} (drop every session with no turns, except the ids in keep)
//        open -> { session } (for a page with none open: any empty card, or a new one; sweeps nothing)
//        run { restartVite, force, id } -> { output } (the project's ./run, the Run button; one at a time; id is the page's name for this run; force is the Run button's ctrl-click: FORCE_DEPLOY=1)
//        runResult -> { done, code, output, id } (the last ./run's output so far and, when it's over, its exit code; id says whose run it is)
//        deployNeeded -> { script, files } (project files changed or deleted since .deployed; see deployNeeded)
//        deploySetup { state } -> {} (the project's deploySetup: "started" or "none")
//        deployCheck -> { problems, empty, settingUp } (./run and ./deploy against the deployable skill; none sets deploySetup "done"; empty: the folder has nothing but dot entries; settingUp: the session setting it up is still running, and nothing is set)
//        lastCommit -> { at, subject } (HEAD's commit time in ms, 0 with no commits, and its subject)
//        clean -> {} (every session to the trash) | git { log? } -> { files: [{ x, y, path, full? }], log?: { hash, subject, messages } } (git status; log, sent while the popup is open: the branch's newest commit and its last 100 messages, and each file's full path)
//        gitHead { path, rev?, same? } -> { text, same? } (a file's text in the last commit, or in rev, a commit hash maybe with ^; path from the repo's top: "" when not in it, null when not text or too big; same, when asked: the file on disk is as rev has it)
//        gitCommit { hash } -> { files: [{ x, y, path, from?, full }] } (the files that commit changed, against its first parent, as status entries)
//        delete { sessionIds } -> {} (permanently remove those of them that are in the trash)
//        model { sessionId, model } -> {} (sonnet, opus, fable or neon, as TURN_MODELS: the session's model choice, the footer's model button; neon turns run on agy, server/agy.ts)
//        planMode { sessionId, mode } -> {} (the footer's plan button, mode "", "question" or "plan": with plan every prompt is a read-only plan turn,
//                                          with question a Q turn, which puts back whatever it changed (claudeCli.ts's QUESTION_RULE); `prompt` with approve: true is
//                                          Enter on an empty prompt with a plan waiting: it turns plan mode off and sends PLAN_APPROVED as an ordinary turn)
//        commit { message } -> {} (add everything, commit, push; the commit is marked on the last turn of each session that ran one since the commit before) | push {} -> {} (git push, for a commit whose push failed) | gitWeb {} -> { url } (origin's https page) | gitGraph -> { lines: [{ text, hash, message }] } (git log --graph)
//        each with term, 0 to 2: which of the tab's terminals, and cwd, the folder its shell starts in (the tab needn't be this host's). termRead { id, at, cols, rows } -> { id, at, text, reset, idle, exited } (its pty, started on first ask: its output past at, waiting up to 2s for some; reset: the whole last 1000 lines; idle: ms since the last output or key)
//        termSend { data } -> {} (keys as typed) | termResize { cols, rows } -> {} | termClear {} -> {} (the buffer down to the prompt line) | termClose {} -> {} (a terminal the page took out, by its Close or its shell's exit: forgotten, a pty still running ended) (server/term.ts)
//        reword { hash, message } -> {} (a new subject for the branch's newest commit, pushed)
//        revert { tracked, untracked } -> {} (tracked paths back as HEAD has them, staged and on disk; untracked ones deleted)
//        describeChanges -> { text } (Opus's commit message for the uncommitted changes)
//        snips { text? } -> { text } (the global Snips' text, kept on claude-stats; text saves it)
//        projectSnips { text? } -> { text } (the same for this project's own Snips, kept under "<host>:<project id>"; a project action, so an old backend refuses it as unknown)
//        quota { force } -> { readAt, rows, state, apiCosts } (the Quotas pane; force is its Update)
//        quotaSync { readAt, error } -> { payload } (null when the pane already shows the newest)
//        speechmatics { month, rescan } -> { payload } (the tv project's Speechmatics spend)
//        models {} -> { payload: ModelList + contextTokens, limitsError, agy: { rows, error } } (the CLI's model list asked fresh, and agy's)
//        updateCli {} -> {} (this host's `claude update` and `agy update`, the Models pane's Update; answers when both are done, a failure having gone out as cliUpdateFailed)
//        defaultModel { model } -> {} (the Models pane's Default Model, as TURN_MODELS: what a new session starts on, kept in ~/.claude3/default-model)
//        autoDefault { on } -> {} (the Models pane's Auto-switch box: whether the Default Model follows Fable's pace line, kept as ~/.claude3/default-model-auto)
//        login -> { url } (starts this host's `claude auth login`) | loginCode { code } -> {} | loginCancel -> {}
//        loginResult -> { done, account, error } (the page polls this; error is "" on success)
//        fakeAuthNeeded -> {} (a test: raises this host's expired-login flag)
//   POST /upload?folder=&name= body: the file's bytes -> {} (a file dropped on the Files tree)
//   GET  /version             -> the deployed version, the hash ./deploy wrote ("dev" in the repo)
//   GET  anything else         -> the built page in dist/, when there is one (the WSL backend's)
import { execFile, spawn } from "child_process";
import { createHash, randomUUID } from "crypto";
import * as fs from "fs";
import { createServer, type IncomingMessage, type ServerResponse } from "http";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { FIRST_TABS, HOSTS, ORIGINS, STATS_URL, type HostName, type Tab } from "../shared/config.ts";
import { ANSWER_MARK, AUTH_FAILED, autoModel, awaitingPlan, CLI_MISSING, defaultContextWindow, fableSide, fableSwitch, fileNote, imageNote, isGemini, isSetup, modelChoice, PLAN_APPROVED, TURN_MODELS, typedPrompt, type AttachedFile, type ClaudeSession, type ClaudeTurn, type ModelList, type ModelMap, type PonySkip, type QuotaUse, type RunningStatus, type ServerEvent, type StreamEvent, type TurnModel } from "../shared/types.ts";
import { agyEnv, agyModels, AgyRunner, AgyUnavailable, agyUsage, handoff } from "./agy.ts";
import { captureScreen, PNG_DATA_URI } from "./capture.ts";
import { childEnv, ClaudeCliRunner, copySessionTranscript, modeNote, pruneCliDebug, setCliLog, swapSessionTranscripts, transcriptPath, truncateSessionTranscript, type RunLimits } from "./claudeCli.ts";
import { contextTable } from "./contextStats.ts";
import { fileActions, upload } from "./files.ts";
import { commitFiles, GRAPH_ARGS, headText, layoutGraph, MESSAGE_ARGS, parseMessages, rewordHead, webUrl } from "./gitGraph.ts";
import { cancelLogin, loginResult, sendLoginCode, startLogin } from "./login.ts";
import { githubRepo, newFolder, propose, setupPrompt } from "./newProject.ts";
import { checkCosts, QuotaService, speechmaticsCost, type QuotaState } from "./quota.ts";
import { changedFiles, FROZEN_LINE, stampProblem, stampTime } from "./stamp.ts";
import { GIT_BASH, termClear, termClose, termRead, termResize, termSend } from "./term.ts";

const hostName = process.argv[2] as HostName;
const host = HOSTS[hostName];
if (!host) {
  console.error("usage: node --experimental-strip-types server/main.ts wsl|win|srv");
  process.exit(1);
}

// Sessions live here, outside the project folders, so no repo gets an untracked file and a
// redeploy of the backend leaves them alone.
const DATA_DIR = path.join(os.homedir(), ".claude3");
fs.mkdirSync(path.join(DATA_DIR, "sessions"), { recursive: true });
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
// ./deploy writes the hash of server/ and shared/ here; ./run compares it with the repo's.
const VERSION = (() => {
  try {
    return fs.readFileSync(path.join(ROOT, "version"), "utf8").trim();
  } catch {
    return "dev";
  }
})();
// claude2's Settings-pane values as the user has them. ponytail: fixed until a Settings pane exists.
const LIMITS: RunLimits = { maxTurns: 100, maxBudgetUsd: 0, permissionMode: "bypassPermissions" };

// Windows has no journal or pm2 log, so every host keeps its own file too.
function log(line: string): void {
  const stamped = `${new Date().toISOString()} ${line}`;
  console.log(stamped);
  fs.appendFile(path.join(DATA_DIR, `${hostName}.log`), `${stamped}\n`, () => undefined);
}

const runner = new ClaudeCliRunner(log);
setCliLog(log);
// Gemini turns (the footer's N) run on agy. A session has one turn going at most, on either runner.
const agy = new AgyRunner(log);
const turnStatus = (sessionId: string): RunningStatus | null => runner.status(sessionId) ?? agy.status(sessionId);
const stopTurn = (sessionId: string): boolean => runner.stop(sessionId) || agy.stop(sessionId);

interface Project {
  tab: Tab;
  file: string;
  // Newest first, the sidebar's order.
  sessions: ClaudeSession[];
}

const projects = new Map<string, Project>();
// Every page connected here; each gets every project's events on the one stream.
const clients = new Set<ServerResponse>();
const TABS_FILE = path.join(DATA_DIR, "projects.json");
// This host's own list, which the Tabs dialog changes. Before it has one, config.ts's first list.
for (const tab of fs.existsSync(TABS_FILE) ? (JSON.parse(fs.readFileSync(TABS_FILE, "utf8")) as Tab[]) : FIRST_TABS.filter((entry) => entry.host === hostName)) {
  addProject(tab);
}

function addProject(tab: Tab): Project {
  const file = sessionsFile(tab.path);
  const project = { tab, file, sessions: loadSessions(file) };
  projects.set(tab.id, project);
  return project;
}

function sessionsFile(folder: string): string {
  return path.join(DATA_DIR, "sessions", `${folder.replace(/[^a-zA-Z0-9]/g, "-")}.json`);
}

const tabList = (): Tab[] => [...projects.values()].map((project) => project.tab);

// Written whole through a temp file, as the sessions are, and sent to every page.
function saveTabs(): void {
  const temp = `${TABS_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(tabList(), null, 1));
  fs.renameSync(temp, TABS_FILE);
  broadcast({ type: "projects", tabs: tabList() });
}

// The real location of a folder, on this host, or "" when wanted isn't an absolute path to one.
async function realFolder(wanted: string): Promise<string> {
  if (!path.isAbsolute(wanted)) {
    return "";
  }
  try {
    const real = await fs.promises.realpath(wanted);
    return (await fs.promises.stat(real)).isDirectory() ? real : "";
  } catch {
    return "";
  }
}

// What a picker lists: "..", then the folders inside, then for the file picker (File) the files.
// ponytail: no list of drives on Windows; typing D:\ gets there.
async function folders(wanted: string, files: boolean): Promise<{ path: string; file?: boolean; entries: { name: string; path: string; file?: boolean }[] }> {
  const real = await realFolder(wanted);
  if (!real) {
    // The file picker takes a typed file's path as it is.
    const file = files && path.isAbsolute(wanted) && (await fs.promises.stat(wanted).then((stat) => stat.isFile(), () => false));
    return file ? { path: wanted, file, entries: [] } : { path: "", entries: [] };
  }
  const found = await fs.promises.readdir(real, { withFileTypes: true }).catch(() => []);
  const listed = await Promise.all(found.map(async (entry) => {
    const full = path.join(real, entry.name);
    const target = entry.isSymbolicLink() ? await fs.promises.stat(full).catch(() => null) : entry;
    return target?.isDirectory() ? { name: entry.name, path: full } : target?.isFile() ? { name: entry.name, path: full, file: true } : null;
  }));
  const entries = listed.filter((entry) => entry !== null).sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const parent = path.dirname(real);
  return { path: real, entries: parent === real ? entries : [{ name: "..", path: parent }, ...entries] };
}

// Two projects on one sessions file would overwrite each other, so a folder can only be one project.
async function createProject(label: string, wanted: string, deploySetup?: Tab["deploySetup"]): Promise<Project> {
  const real = await realFolder(wanted);
  if (!label || !real) {
    throw new Error(label ? `${wanted} is not a folder on ${hostName}.` : "A project needs a name.");
  }
  const taken = [...projects.values()].find((project) => project.file === sessionsFile(real));
  if (taken) {
    throw new Error(`${taken.tab.label} already uses ${taken.tab.path}.`);
  }
  const project = addProject({ id: randomUUID(), label, host: hostName, path: real, open: true, ...(deploySetup && { deploySetup }) });
  saveTabs();
  send(project, { type: "state", sessions: project.sessions, statuses: statuses(project) });
  return project;
}

// A turn going, or a CLI process still alive (a restart of this backend would kill it).
const hasRun = (project: Project): boolean => project.sessions.some((session) => runs.has(session.id) || runner.isRunning(session.id) || agy.isRunning(session.id));

function refuseIfRunning(project: Project, what: string): void {
  if (hasRun(project)) {
    throw new Error(`${project.tab.label} has a session running, so it can't be ${what}.`);
  }
}

// A deleted project's sessions, kept in this project's trash for reading: fromProject marks each as
// never to leave it. Sessions with no turns are scratch and dropped, and one already here (a move
// tried again) is skipped. From one host the ids stay and so do the pictures' and files' folders;
// from another (blobs) the bytes are written under this host's ~/.claude3 and the paths follow.
function receiveSessions(dest: Project, from: string, sessions: ClaudeSession[], blobs?: Record<string, string>): void {
  const fresh = sessions.filter((session) => session.turns.length && !dest.sessions.some((have) => have.id === session.id));
  for (const session of fresh) {
    for (const turn of blobs ? session.turns : []) {
      if (turn.images) turn.images = turn.images.map((file) => storeBlob("images", file, blobs!));
      for (const file of turn.files ?? []) file.stored &&= storeBlob("files", file.stored, blobs!);
    }
    Object.assign(session, { trashed: true, fromProject: from });
  }
  dest.sessions.unshift(...fresh);
  save(dest);
  for (const session of fresh) sendSession(dest, session);
}

// A picture's or file's bytes from another host, written where this host keeps them (images/<session>/<file>,
// files/<session>/<uuid>/<name>); the old path stays when the bytes didn't come.
function storeBlob(kind: "images" | "files", old: string, blobs: Record<string, string>): string {
  const parts = old.split(/[\\/]/).slice(kind === "images" ? -2 : -3);
  if (blobs[old] === undefined || parts.some((part) => !part || part === "..")) return old;
  const file = path.join(DATA_DIR, kind, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(blobs[old], "base64"));
  return file;
}

// What a session deleted for good leaves on disk. The CLI's transcripts stay, as in claude2.
function removeSessionFiles(ids: string[]): Promise<unknown> {
  return Promise.all(ids.flatMap((id) => [
    fs.promises.rm(path.join(DATA_DIR, "debug", `${id}.jsonl`), { force: true }),
    fs.promises.rm(path.join(DATA_DIR, "images", id), { recursive: true, force: true }),
    fs.promises.rm(path.join(DATA_DIR, "files", id), { recursive: true, force: true }),
  ]));
}

function loadSessions(file: string): ClaudeSession[] {
  let sessions: ClaudeSession[];
  try {
    sessions = JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeSession[];
  } catch {
    return [];
  }
  // Fable at medium effort is no longer a pick (the user, 2026-12-25: every model runs at xhigh).
  for (const session of sessions) {
    if ((session.model as string) === "medium") {
      session.model = "fable";
    }
  }
  // A turn still open on load was cut off when this backend last stopped; its CLI died with it.
  for (const turn of sessions.flatMap((session) => session.turns)) {
    if (!turn.finished) {
      Object.assign(turn, { finished: true, completedAt: turn.completedAt ?? Date.now(), error: "The backend stopped during this response." });
    }
  }
  return sessions;
}

// Written whole, through a temp file, so a crash mid-write never leaves half a file.
// ponytail: the whole project on every save, sync; split per session if files grow large.
function save(project: Project): void {
  // A session's name can arrive after its project was deleted; that mustn't bring the file back.
  if (projects.get(project.tab.id) !== project) {
    return;
  }
  const temp = `${project.file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(project.sessions));
  fs.renameSync(temp, project.file);
}

function broadcast(event: StreamEvent): void {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of clients) {
    client.write(data);
  }
}

function send(project: Project, event: ServerEvent): void {
  broadcast({ ...event, tab: project.tab.id });
}

function sendSession(project: Project, session: ClaudeSession): void {
  send(project, { type: "session", session, status: turnStatus(session.id) });
}

function statuses(project: Project): Record<string, RunningStatus> {
  const out: Record<string, RunningStatus> = {};
  for (const session of project.sessions) {
    const status = turnStatus(session.id);
    if (status) {
      out[session.id] = status;
    }
  }
  return out;
}

// The CLI's model list, asked once at start and again until it answers.
let models: ModelMap = {};
let modelNames: Record<string, string> = {};
let modelIds: Record<string, string> = {};
// The Models pane's Default Model, kept per host; absent (never picked here), new sessions follow autoModel.
const DEFAULT_MODEL_FILE = path.join(DATA_DIR, "default-model");
let defaultModel: TurnModel | undefined = TURN_MODELS.find((model) => fs.existsSync(DEFAULT_MODEL_FILE) && model === fs.readFileSync(DEFAULT_MODEL_FILE, "utf8").trim());
// The Models pane's Auto-switch box, on while the file exists: off until it is ticked (the user, 2026-12-25).
const AUTO_DEFAULT_FILE = path.join(DATA_DIR, "default-model-auto");
let autoDefault = fs.existsSync(AUTO_DEFAULT_FILE);
const modelPick = (): ModelList => ({ models, names: modelNames, ids: modelIds, defaultModel, autoDefault });
function setModels(list: ModelList): void {
  ({ models, names: modelNames, ids: modelIds } = list);
  broadcast({ type: "modelPick", pick: modelPick() });
}
// Set by the Models pane and by the Fable pace auto-switch (sendQuota). Empty sessions whose model button was
// never clicked move to it now, as they would at a quota reading.
function setDefaultModel(model: TurnModel): void {
  fs.writeFileSync(DEFAULT_MODEL_FILE, model);
  defaultModel = model;
  broadcast({ type: "modelPick", pick: modelPick() });
  repickModels();
}
// The Fable window's side of its pace line at the last reading that had one (fableSide), in a file so a crossing
// across a restart still switches; "" until the first such reading, which then switches nothing. Kept up to date
// with autoDefault off too, so ticking the box waits for the next crossing.
const FABLE_SIDE_FILE = path.join(DATA_DIR, "fable-side");
let fableSideWas = fs.existsSync(FABLE_SIDE_FILE) ? fs.readFileSync(FABLE_SIDE_FILE, "utf8").trim() : "";
async function loadModels(): Promise<void> {
  const cwd = [...projects.values()][0]?.tab.path ?? os.homedir();
  try {
    setModels(await runner.listModels(cwd));
  } catch (error) {
    log(`Model list failed: ${errorText(error)}`);
    setTimeout(() => void loadModels(), 60000);
  }
}

// Each model's window as the CLI last reported it; until then the default. The CLI reports it only
// when a run ends, so it is kept on disk or every first run after a restart would start on the default.
const WINDOWS_FILE = path.join(DATA_DIR, "windows.json");
const windows = (fs.existsSync(WINDOWS_FILE) ? JSON.parse(fs.readFileSync(WINDOWS_FILE, "utf8")) : {}) as Record<string, number>;
// The run in progress per session, so a new prompt can wait for a stopped one to settle.
const runs = new Map<string, Promise<void>>();
// One per backend; its token-refresh probe runs in DATA_DIR so no project gets its transcript.
// agyUsage: each reading also takes the Google plan's use of Gemini from this host's agy, for the Gemini graphs.
const quota = new QuotaService(DATA_DIR, DATA_DIR, log, agyUsage);

// The newest reading sent to the pages: what a new session's model is picked from (autoModel) while there is no defaultModel.
let lastUse: QuotaUse | null = null;
const newSessionModel = (): ClaudeSession["model"] => defaultModel ?? autoModel(lastUse, Date.now());

// A session not yet used keeps following the pick, so its footer shows what its first prompt will run on:
// every empty one whose model button was never clicked (modelFixed) is set again at each reading.
function repickModels(): void {
  const model = newSessionModel();
  for (const project of projects.values()) {
    const stale = project.sessions.filter((session) => !session.turns.length && !session.modelFixed && !session.trashed && session.model !== model);
    for (const session of stale) {
      session.model = model;
      sendSession(project, session);
    }
    if (stale.length) {
      save(project);
    }
  }
}

// The plan's use for every footer (QuotaUse), to every page. state: one the caller already holds;
// otherwise a reading, which the stats server's lease keeps to one endpoint call per cycle for the fleet.
async function sendQuota(state?: QuotaState): Promise<void> {
  try {
    state ??= await quota.read(false);
    // A CLI that has lost its login (the Windows one did, 2026-11-16 and -19) shows Re-Auth.
    if (await quota.signedOut()) {
      setAuthNeeded(true);
    }
    if (state.at) {
      const gemini = state.gemini ? [{ pct: state.gemini.g5_pct, resetsAt: state.gemini.g5_resets }, { pct: state.gemini.g7_pct, resetsAt: state.gemini.g7_resets }] : [];
      lastUse = { at: state.at, windows: state.windows.map(({ pct, resetsAt }) => ({ pct, resetsAt })), spentUsd: state.credits?.spentUsd ?? null, gemini };
      broadcast({ type: "quota", use: lastUse });
      const side = fableSide(lastUse);
      const switchTo = fableSwitch(fableSideWas, side);
      if (switchTo && autoDefault) {
        log(`Fable went ${side} its pace: Default Model ${switchTo}`);
        setDefaultModel(switchTo);
      }
      if (side && side !== fableSideWas) {
        fableSideWas = side;
        fs.writeFileSync(FABLE_SIDE_FILE, side);
      }
      repickModels();
    }
  } catch (error) {
    log(`Quota for the footer failed: ${errorText(error)}`);
  }
}

// claude2's authNeeded, per host as each host has its own login: set when a turn dies on an
// expired login, cleared by a sign-in or an answered turn. A file, so it outlasts a restart.
// ponytail: only this backend writes it; watch it if claude2 ever uses the same file.
const AUTH_FLAG = path.join(DATA_DIR, "auth-needed");
let authNeeded = fs.existsSync(AUTH_FLAG);
function setAuthNeeded(value: boolean): void {
  if (authNeeded === value) {
    return;
  }
  authNeeded = value;
  if (value) {
    fs.writeFileSync(AUTH_FLAG, "");
  } else {
    fs.rmSync(AUTH_FLAG, { force: true });
  }
  broadcast({ type: "auth", needed: value });
}

// A returned prompt's pictures, as the page holds them, gone from the session's folder.
function returnImages(files: string[]): string[] {
  return files.map((file) => {
    const dataUri = PNG_DATA_URI + fs.readFileSync(file).toString("base64");
    fs.rmSync(file, { force: true });
    return dataUri;
  });
}

async function submitPrompt(project: Project, body: Record<string, unknown>): Promise<{ sessionId: string }> {
  // approve: Enter on an empty prompt with a plan waiting. The turn that follows is an ordinary one, so
  // plan mode is turned off here, in this same request, never by a second one that could be lost.
  const approve = body.approve === true;
  const prompt = approve ? PLAN_APPROVED : String(body.prompt ?? "");
  const images = Array.isArray(body.images) ? body.images.map(String) : [];
  const attached = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : [];
  if (!prompt.trim() && !images.length && !attached.length) {
    throw new Error("Empty prompt.");
  }
  if (!images.every((image) => image.startsWith(PNG_DATA_URI))) {
    throw new Error("An attached image is not a PNG.");
  }
  let session = project.sessions.find((entry) => entry.id === body.sessionId);
  if (!session) {
    // The pane's draft (no card picked): the session exists from its first prompt on.
    session = { id: randomUUID(), name: firstWords(prompt), createdAt: Date.now(), updatedAt: Date.now(), trashed: false, turns: [], model: newSessionModel() };
    project.sessions.unshift(session);
  }
  // From its first prompt on, the model is no longer picked for it (repickModels).
  session.modelFixed = true;
  if (!session.turns.length && !session.name) {
    session.name = firstWords(prompt);
  }
  if (session.trashed) {
    throw new Error("A trashed session takes no prompts.");
  }
  const id = session.id;
  if (approve) {
    if (!awaitingPlan(session)) {
      throw new Error("There is no plan waiting for approval.");
    }
    session.planMode = false;
    save(project);
    sendSession(project, session);
  }
  // While the CLI waits on a background task the prompt joins that process instead; otherwise a
  // prompt sent during a run replaces it (the page asked first).
  const { model, effort, advisor } = modelChoice(session.model);
  if (!runner.canFollowUp(id, model, effort, advisor, permissionModeOf(session)) && (runs.has(id) || runner.isRunning(id) || agy.isRunning(id))) {
    stopTurn(id);
    await runs.get(id);
  }
  const files = keepImages(id, images);
  const kept = keepFiles(id, attached);
  const notes = [...files.map(imageNote), ...kept.map(fileNote)];
  const run = runTurn(project, session, notes.length ? `${prompt}\n\n${notes.join("\n\n")}` : prompt, files, kept).catch((error) => log(`Turn failed: ${errorText(error)}`));
  runs.set(id, run);
  void run.finally(() => {
    if (runs.get(id) === run) {
      runs.delete(id);
    }
  });
  return { sessionId: id };
}

// A prompt's pictures, as files the CLI can read on this host, kept with the session until it is
// deleted for good.
function keepImages(sessionId: string, images: string[]): string[] {
  const directory = path.join(DATA_DIR, "images", sessionId);
  return images.map((image) => {
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${randomUUID()}.png`);
    fs.writeFileSync(file, Buffer.from(image.slice(PNG_DATA_URI.length), "base64"));
    return file;
  });
}

// A prompt's files, copied where the CLI reads them, each in a folder of its own so its name stays,
// and kept with the session as its pictures are.
function keepFiles(sessionId: string, files: Record<string, unknown>[]): AttachedFile[] {
  return files.map((file) => {
    const name = String(file.name ?? "").replace(/[\\/]/g, "_") || "file";
    const stored = path.join(DATA_DIR, "files", sessionId, randomUUID(), name);
    fs.mkdirSync(path.dirname(stored), { recursive: true });
    fs.writeFileSync(stored, Buffer.from(String(file.dataUri ?? "").replace(/^[^,]*,/, ""), "base64"));
    return { name, host: String(file.host) as AttachedFile["host"], path: String(file.path ?? ""), size: Number(file.size) || 0, mtime: Number(file.mtime) || 0, kind: file.kind === "pdf" ? "pdf" : "text", stored };
  });
}

// A returned prompt's files, as the page holds them, gone from the session's folder.
function returnFiles(files: AttachedFile[]): (AttachedFile & { dataUri: string })[] {
  return files.map(({ stored, ...file }) => {
    const dataUri = `data:${file.kind === "pdf" ? "application/pdf" : "text/plain"};base64,${fs.readFileSync(stored!).toString("base64")}`;
    fs.rmSync(path.dirname(stored!), { recursive: true, force: true });
    return { ...file, dataUri };
  });
}

// From graft's cumulative per-session metrics, priced as graft prices them: at the input rate the
// session actually paid. 0 when graft never ran in the session or no turn has been billed yet.
function graftSavedUsd(workspacePath: string, sessionId: string): number {
  try {
    const metrics = JSON.parse(fs.readFileSync(path.join(workspacePath, "graft", ".cache", "session", `${sessionId}.json`), "utf8"));
    const usd = (metrics.savedTokens * metrics.inputCostMicros) / metrics.inputTokensBilled / 1e6;
    return Number.isFinite(usd) ? usd : 0;
  } catch {
    return 0;
  }
}

// Tells the page how many "ponytail:" comments the project holds, ponytail's marks for a corner
// deliberately cut. Git-ignored files and scratch notes don't count. git grep exits 1 for no matches, so any failure reads as none.
async function sendCeilings(project: Project): Promise<void> {
  const found = await git(project, "grep", "-IE", "--untracked", "(//|#|;|<!--|/\\*)[[:space:]]*ponytail:", "--", ":(exclude,glob)**/scratch.md", ":(exclude,glob)**/*.scratch.md").catch(() => "");
  send(project, { type: "ceilings", count: found.split("\n").filter(Boolean).length });
}

// The CLI permission mode the session's next Claude turn runs in, by the plan button (- Q P).
function permissionModeOf(session: ClaudeSession): string {
  return session.planMode ? "plan" : session.questionMode ? "question" : LIMITS.permissionMode;
}

// Ported from claude2's runTurn, without files, stats, quota or notifications.
async function runTurn(project: Project, session: ClaudeSession, prompt: string, images: string[], files: AttachedFile[] = []): Promise<void> {
  const workspacePath = project.tab.path;
  // A plan turn runs the CLI in its read-only plan mode, on the model button's model like any other turn;
  // a question turn (Q) is an ordinary one told to put back whatever it changed.
  const planning = session.planMode === true;
  const questioning = !planning && session.questionMode === true;
  const { model, effort, advisor } = modelChoice(session.model);
  // An N turn: agy runs it, not Claude Code. Each CLI keeps its own conversation of the session.
  const gemini = isGemini(model);
  const wasFirstPrompt = session.turns.length === 0;
  // Context is a level: a run inherits where the last one of its CLI that recorded one left off.
  // The other CLI's turns leave it alone, but for a /clear, which empties both.
  const priorContext = gemini && !session.agyId ? 0 : session.turns.reduce((level, prior) => (isGemini(prior.model) === gemini ? prior.contextUsed || (prior.cleared ? 0 : level) : prior.cleared ? 0 : level), 0);
  const priorCost = session.turns.reduce((total, prior) => prior.cliCostTotal ?? total, 0);
  // What the CLI is sent: the prompt behind a recap of the turns the session's other CLI ran since
  // this one's last (agy.ts's handoff). The turn keeps the prompt as it came.
  const sent = handoff(session.turns, gemini, !gemini || !!session.agyId, prompt);
  const turn: ClaudeTurn = {
    id: randomUUID(), prompt, response: "", createdAt: Date.now(), completedAt: null, model, modelId: "", effort, advisor,
    tokensIn: 0, tokensOut: 0, contextWindow: windows[model] ?? defaultContextWindow(model), contextUsed: priorContext, cleared: false,
    finished: false, stopped: false, error: null, costUsd: null, cliCostTotal: null, stopReason: null, turns: 0,
    maxTurns: LIMITS.maxTurns, durationMs: 0, ponySkips: [], ...(images.length ? { images } : {}), ...(files.length ? { files } : {}), ...(planning ? { plan: true } : {}), ...(questioning ? { question: true } : {}),
  };
  session.updatedAt = Date.now();
  session.turns.push(turn);
  save(project);
  sendSession(project, session);
  if (wasFirstPrompt) {
    void nameSession(project, session, typedPrompt(prompt) || prompt);
  }

  // Streaming is throttled: text collects for 80ms and goes out as one small delta, not a
  // whole-session post per token.
  let streamed = "";
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Set from the runner's callbacks; an object so the narrowing after `await` doesn't pin it to null.
  const last: { status: RunningStatus | null; ponySkips: PonySkip[] } = { status: null, ponySkips: [] };
  const flush = (): void => {
    timer = null;
    send(project, { type: "delta", sessionId: session.id, turnId: turn.id, at: streamed.length - pending.length, delta: pending, status: last.status });
    pending = "";
  };
  const queue = (): void => {
    timer ??= setTimeout(flush, 80);
  };
  try {
    const onText = (text: string): void => {
      streamed += text;
      turn.response = streamed;
      pending += text;
      queue();
    };
    const onStatus = (status: RunningStatus): void => {
      last.status = status;
      last.ponySkips = status.ponySkips.length ? status.ponySkips : last.ponySkips;
      queue();
    };
    const result = gemini ? await agy.runPrompt({
      sessionId: session.id,
      turnId: turn.id,
      prompt: sent,
      agyId: session.agyId ?? "",
      // Kept at once, not when the turn ends: a turn that dies still leaves its conversation to go on in.
      onSession: (agyId) => {
        session.agyId = agyId;
      },
      modelId: `${model}-${effort}`,
      planning,
      questioning,
      workspacePath,
      maxTurns: LIMITS.maxTurns,
      priorContextTokens: priorContext,
      onText,
      onStatus,
    }) : await runner.runPrompt({
      sessionId: session.id,
      turnId: turn.id,
      prompt: sent,
      note: modeNote(permissionModeOf(session), session.turns),
      model,
      effort,
      // Claude Code 2.1.334 cut its default ("auto") window to about 400K on 1M models; the user wants each
      // model's full window back (2026-12-09), which is also what the footer's context stat counts toward.
      compactWindow: turn.contextWindow,
      workspacePath,
      hasPriorTurns: !wasFirstPrompt,
      priorContextTokens: priorContext,
      priorCostTotal: priorCost,
      limits: { ...LIMITS, permissionMode: permissionModeOf(session) },
      longTools: false,
      fastMode: false,
      advisor,
      promptSuggestions: false,
      onSuggestion: () => undefined,
      debugDir: path.join(DATA_DIR, "debug"),
      onText,
      onStatus,
    });
    // A turn that got an answer proves the login works, however it was renewed (a terminal, claude2).
    if (!result.stopped && !gemini) {
      setAuthNeeded(false);
    }
    // After /clear this session goes on resuming its own id, so that transcript has to become the
    // cleared conversation. If the swap fails Claude keeps its context, and so does the gauge.
    const cleared = result.clearedInto !== null && (gemini || swapSessionTranscripts(workspacePath, session.id, result.clearedInto));
    // A /clear starts the session over whichever CLI ran it, so the other's conversation goes too:
    // Gemini's by forgetting its id, Claude's by setting its transcript aside (the next turn starts one).
    if (cleared) {
      delete session.agyId;
      if (gemini) {
        const transcript = transcriptPath(workspacePath, session.id);
        fs.rmSync(`${transcript}.bak`, { force: true });
        if (fs.existsSync(transcript)) fs.renameSync(transcript, `${transcript}.bak`);
      }
    }
    if (result.modelWindow && result.modelWindow !== windows[model]) {
      windows[model] = result.modelWindow;
      const temp = `${WINDOWS_FILE}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(windows));
      fs.renameSync(temp, WINDOWS_FILE);
    }
    Object.assign(turn, {
      response: markAnswer(streamed || result.text, result.stopped ? "" : result.answer),
      completedAt: Date.now(),
      contextWindow: windows[model] ?? turn.contextWindow,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      contextUsed: result.contextTokens,
      cleared,
      finished: true,
      stopped: result.stopped,
      costUsd: result.costUsd,
      cliCostTotal: result.cliCostTotal,
      stopReason: result.stopReason,
      turns: result.turns,
      durationMs: result.durationMs,
      ponySkips: result.ponySkips,
      modelId: last.status?.modelId ?? "",
    });
  } catch (error) {
    const text = errorText(error);
    // Nothing ran, so like an expired login the prompt goes back in the box, with a dialog saying why.
    if (text.includes(CLI_MISSING) || error instanceof AgyUnavailable) {
      session.turns = session.turns.filter((entry) => entry !== turn);
      send(project, { type: "returned", sessionId: session.id, prompt: typedPrompt(prompt), images: returnImages(images), files: returnFiles(files), notice: `${hostName} backend: ${text}` });
      return;
    }
    if (!gemini && AUTH_FAILED.test(text)) {
      setAuthNeeded(true);
      // claude2's rule: an auth-failed turn is noise, so the conversation reads as if it was never
      // sent and the prompt goes back in the box. A turn the API had started answering keeps its
      // work and shows the error. /compact is the gauge's, never the box's.
      if (!last.status?.modelId) {
        session.turns = session.turns.filter((entry) => entry !== turn);
        if (prompt !== "/compact") {
          send(project, { type: "returned", sessionId: session.id, prompt: typedPrompt(prompt), images: returnImages(images), files: returnFiles(files) });
        }
        return;
      }
    }
    const status = last.status;
    Object.assign(turn, {
      error: text,
      completedAt: Date.now(),
      contextUsed: status?.contextTokens || priorContext,
      durationMs: Math.max(0, Date.now() - turn.createdAt),
      ponySkips: last.ponySkips,
      turns: status?.turns ?? 0,
      modelId: status?.modelId ?? "",
      finished: true,
      stopped: false,
    });
  } finally {
    // A delta still queued after the closing post would re-append text the page already has.
    if (timer !== null) {
      clearTimeout(timer);
    }
    session.updatedAt = Date.now();
    session.graftSavedUsd = graftSavedUsd(workspacePath, session.id);
    save(project);
    sendSession(project, session);
    void sendCeilings(project);
    void sendQuota();
  }
}

async function nameSession(project: Project, session: ClaudeSession, prompt: string): Promise<void> {
  try {
    const name = await runner.generateTitle(prompt, "sonnet", project.tab.path);
    session.name = name;
    save(project);
    sendSession(project, session);
  } catch (error) {
    log(`Session naming failed: ${errorText(error)}`);
  }
}

// The Ctx popup's table: the transcript's counts with the CLI's own split of the fixed parts.
async function ctxTable(project: Project, session: ClaudeSession): Promise<unknown> {
  let usage: Record<string, unknown> | null = null;
  // The table is Claude's side of the session; with the button on N it is measured as the default pick would run.
  const { model, advisor } = modelChoice(session.model === "neon" ? undefined : session.model);
  try {
    usage = await runner.contextUsage({
      sessionId: session.id,
      workspacePath: project.tab.path,
      model,
      compactWindow: windows[model] ?? defaultContextWindow(model),
      permissionMode: LIMITS.permissionMode,
      advisor,
    });
  } catch (error) {
    log(`Ctx: the CLI's context count failed: ${errorText(error)}`);
  }
  return { table: await contextTable(project.tab.path, session.id, usage) };
}

// claude2's sweep: a session "+" made that never got a prompt is scratch, dropped as soon as
// attention moves elsewhere. The page keeps the one it opens and any holding unsent text.
// ponytail: another page showing an empty session can lose it; per-client keeps if that matters.
function discardEmpty(project: Project, keep: string[]): void {
  removeSessions(project, project.sessions.filter((session) => !session.turns.length && !keep.includes(session.id) && !runs.has(session.id)).map((session) => session.id));
}

function addSession(project: Project): ClaudeSession {
  const session: ClaudeSession = { id: randomUUID(), name: "", createdAt: Date.now(), updatedAt: Date.now(), trashed: false, turns: [], model: newSessionModel() };
  project.sessions.unshift(session);
  save(project);
  sendSession(project, session);
  return session;
}

// claude2's fork, the mark on a bar: the whole conversation is kept as a copy beside this session,
// and this one goes back to just after that run, here and in the CLI's transcript, so its next
// prompt goes on as if the dropped runs never happened. On the last bar it is only the copy.
async function forkSession(project: Project, session: ClaudeSession, turnId: string): Promise<{ warning: string }> {
  const index = session.turns.findIndex((turn) => turn.id === turnId);
  if (index < 0) {
    throw new Error("No such prompt.");
  }
  const busy = (): boolean => runs.has(session.id) || !!turnStatus(session.id)?.active;
  if (busy()) {
    throw new Error("Claude is still responding in this session; stop it before forking.");
  }
  if (session.fromProject) {
    throw new Error(`This session came from the deleted project ${session.fromProject} and stays in the trash, so it can't be forked.`);
  }
  // Gemini's conversation is copied by agy itself (two sessions on one would each add to it), before
  // anything here changes, as it takes a second or two.
  const problems: string[] = [];
  let forkedAgy = "";
  if (session.agyId) {
    forkedAgy = await agy.fork(session.agyId, project.tab.path).catch((error) => {
      problems.push(`Gemini's conversation wasn't copied (${errorText(error)}), so in the copy Gemini starts from a recap of the prompts and answers.`);
      return "";
    });
    if (busy()) {
      throw new Error("A prompt went to this session while it was being forked; fork it again when that is done.");
    }
  }
  const base = session.name.replace(/ \(\d+\)$/, "");
  let version = 2;
  while (project.sessions.some((entry) => entry.name === `${base} (${version})`)) {
    version += 1;
  }
  // Every mention of the old id is swapped, the pictures' and files' folders in each prompt too, and
  // they are copied, so deleting either session for good leaves the other's in place.
  // The trash can show a session, and a fork of one is a live session of its own.
  const id = randomUUID();
  const copy = { ...JSON.parse(JSON.stringify(session).split(session.id).join(id)), name: `${base} (${version})`, trashed: false, updatedAt: Date.now() } as ClaudeSession;
  if (forkedAgy) copy.agyId = forkedAgy;
  else delete copy.agyId;
  for (const kept of ["images", "files"]) {
    const folder = path.join(DATA_DIR, kept, session.id);
    if (fs.existsSync(folder)) {
      fs.cpSync(folder, path.join(DATA_DIR, kept, id), { recursive: true });
    }
  }
  project.sessions.unshift(copy);
  sendSession(project, copy);
  // The copy's transcript has to be taken while the source's still holds every run.
  // Claude's transcript holds only the turns Claude ran, so those are what is copied, counted and cut.
  const claudes = (turns: ClaudeTurn[]): ClaudeTurn[] => turns.filter((turn) => !isGemini(turn.model));
  if (claudes(session.turns).length && !copySessionTranscript(project.tab.path, session.id, id)) {
    problems.push(`No Claude transcript was copied for "${copy.name}", so it starts without Claude's context.`);
  }
  const dropped = session.turns.slice(index + 1);
  if (dropped.length) {
    session.turns = session.turns.slice(0, index + 1);
    session.updatedAt = Date.now();
    const droppedClaude = claudes(dropped)[0];
    if (droppedClaude && !truncateSessionTranscript(project.tab.path, session.id, claudes(session.turns).length, droppedClaude.prompt)) {
      problems.push(`Claude's transcript of "${session.name}" wasn't cut, so the dropped runs may still be in Claude's context.`);
    }
    // agy can't cut a conversation, so one that holds a dropped run is let go: the session's next N
    // turn starts a new one from a recap of what is kept (handoff).
    if (session.agyId && dropped.some((turn) => isGemini(turn.model))) {
      delete session.agyId;
      problems.push(`Gemini's conversation can't be cut, so in "${session.name}" Gemini's next turn starts a new one from the prompts and answers kept.`);
    }
    sendSession(project, session);
  }
  save(project);
  return { warning: problems.join("\n\n") };
}

function removeSessions(project: Project, ids: string[]): void {
  if (!ids.length) {
    return;
  }
  project.sessions = project.sessions.filter((session) => !ids.includes(session.id));
  save(project);
  send(project, { type: "removed", ids });
}

// gone fires when the page drops the request (a Stop, a reload), so long work can quit.
async function action(name: string, body: Record<string, unknown>, gone: AbortSignal): Promise<unknown> {
  // About the host, not one project, so they still work when it has none.
  if (Object.hasOwn(fileActions, name)) {
    return await fileActions[name](body, gone);
  }
  if (name === "folders") {
    return await folders(String(body.path ?? ""), body.files === true);
  }
  if (name === "busy") {
    return { projects: [...projects.values()].filter(hasRun).map((project) => ({ label: project.tab.label, path: project.tab.path })) };
  }
  if (name === "createProject") {
    return { path: (await createProject(String(body.label ?? "").trim(), String(body.path ?? ""))).tab.path };
  }
  if (name === "newProject") {
    const [label, scaffold] = [String(body.label ?? "").trim(), String(body.scaffold ?? "")];
    const project = await createProject(label, await newFolder(hostName, host.appsFolder, label, scaffold), body.deploy === "now" ? "started" : body.deploy === "never" ? "none" : undefined);
    if (body.deploy === "now") await submitPrompt(project, { prompt: setupPrompt(scaffold, String(body.description ?? "")) });
    return { path: project.tab.path };
  }
  if (name === "proposeProject") {
    return await propose((system, prompt, schema) => runner.askJson(system, prompt, schema, DATA_DIR, "new project"), String(body.name ?? ""), String(body.description ?? ""));
  }
  if (name === "githubRepo") {
    const create = body.create as { visibility?: unknown; description?: unknown } | undefined;
    await githubRepo(String(body.name ?? ""), create && { visibility: create.visibility === "public" ? "public" : "private", description: String(create.description ?? "") });
    return {};
  }
  if (name === "capture") {
    return { dataUri: await captureScreen(body.hideWindow === true) };
  }
  if (name === "openUrl") {
    const url = String(body.url ?? "");
    if (!/^https?:\/\/[^\s"]+$/.test(url)) throw new Error("Not a web address.");
    // url.dll hands the address to the Windows default browser, and no shell parses it (& is safe). Not explorer.exe,
    // which opens the Documents folder for an address with "=" in it. Only a failure to start (a string code) is an error.
    await new Promise<void>((resolve, reject) => execFile(WINDOWS_RUNDLL, ["url.dll,FileProtocolHandler", url], { timeout: 15_000 }, (error) => (error && typeof error.code !== "number" ? reject(error) : resolve())));
    return {};
  }
  if (name === "snips") {
    return await snips(body.text);
  }
  if (name === "quota") {
    const [history, apiCosts] = await Promise.all([quota.history(body.force === true), checkCosts(log)]);
    void sendQuota(history.state);
    return { ...history, apiCosts };
  }
  if (name === "quotaSync") {
    return { payload: await quota.shared(Number(body.readAt) || 0, String(body.error ?? "")) };
  }
  if (name === "models") {
    // A fresh ask of the CLI each time the pane opens; a failure comes back as the pane's error.
    let limitsError = "";
    // One after the other: the list's CLI refreshes an expired login, so the limits need no probe of their
    // own. The Windows CLI signed out (2026-11-19) as the two started together, though the CLI locks its
    // refresh across processes, so that may not have been the cause.
    // agy's list goes under Claude's in the pane, each model with the window its last run reported. A
    // failure (agy missing or signed out here) is the pane's to say and leaves Claude's list alone.
    const agyList = agyModels().then((rows) => ({ rows: rows.map((row) => ({ ...row, tokens: windows[row.model] ?? 0 })), error: "" }), (error: unknown) => ({ rows: [], error: errorText(error) }));
    const list = await runner.listModels([...projects.values()][0]?.tab.path ?? os.homedir());
    const contextTokens = await quota.modelLimits().catch((error) => { limitsError = errorText(error); return {} as Record<string, number>; });
    setModels(list);
    return { payload: { ...modelPick(), contextTokens, limitsError, agy: await agyList } };
  }
  if (name === "defaultModel") {
    const model = TURN_MODELS.find((entry) => entry === body.model);
    if (!model) {
      throw new Error(`Unknown model ${String(body.model)}.`);
    }
    setDefaultModel(model);
    return {};
  }
  if (name === "autoDefault") {
    if (body.on === true) {
      fs.writeFileSync(AUTO_DEFAULT_FILE, "");
    } else {
      fs.rmSync(AUTO_DEFAULT_FILE, { force: true });
    }
    autoDefault = body.on === true;
    broadcast({ type: "modelPick", pick: modelPick() });
    return {};
  }
  if (name === "updateCli") {
    await updateCli();
    return {};
  }
  if (name === "cliVersion") {
    return await new Promise<{ version: string }>((resolve) => {
      // The runs' PATH, not the backend's own: srv had an old CLI in ~/.local/bin that only the runs found.
      execFile("claude", ["--version"], { env: childEnv() }, (err, stdout) => resolve({ version: err ? "?" : (stdout.trim().split(/\s+/)[0] ?? "?") }));
    });
  }
  if (name === "speechmatics") {
    return { payload: await speechmaticsCost(String(body.month ?? ""), body.rescan === true, log) };
  }
  if (name === "login") {
    return { url: await startLogin(DATA_DIR, () => setAuthNeeded(false), log) };
  }
  if (name === "loginCode") {
    sendLoginCode(String(body.code ?? "").trim());
    return {};
  }
  if (name === "loginResult") {
    return loginResult();
  }
  if (name === "loginCancel") {
    cancelLogin();
    return {};
  }
  // A test of Re-Auth: raises this host's flag as an expired login would, with the login still good.
  if (name === "fakeAuthNeeded") {
    setAuthNeeded(true);
    return {};
  }
  // The Term pane's terminals: the host's too, since a tab's pane can have one on a host that doesn't
  // have its project. Each its own pty, three a tab at most here, started in the folder the page names.
  if (["termRead", "termSend", "termResize", "termClear", "termClose"].includes(name)) {
    const shell = `${String(body.tab)}#${[1, 2].includes(Number(body.term)) ? Number(body.term) : 0}`;
    const cwd = String(body.cwd ?? "") || os.homedir();
    if (name === "termRead") return await termRead(shell, cwd, String(body.id ?? ""), Number(body.at), Number(body.cols), Number(body.rows));
    if (name === "termSend") termSend(shell, cwd, String(body.data ?? ""));
    if (name === "termResize") termResize(shell, Number(body.cols), Number(body.rows));
    if (name === "termClear") termClear(shell);
    if (name === "termClose") termClose(shell);
    return {};
  }
  const project = projects.get(String(body.tab));
  if (!project) {
    throw new Error(`No tab ${JSON.stringify(body.tab)} on ${hostName}.`);
  }
  if (name === "projectSnips") {
    return await snips(body.text, `${hostName}:${project.tab.id}`);
  }
  if (name === "setRoots") {
    project.tab.roots = Array.isArray(body.roots) ? body.roots.map(String) : [];
    project.tab.rootIdx = Number(body.rootIdx);
    saveTabs();
    return {};
  }
  if (name === "renameProject") {
    project.tab.label = String(body.label ?? "").trim() || project.tab.label;
    saveTabs();
    return {};
  }
  if (name === "openProject") {
    if (body.open !== true) {
      refuseIfRunning(project, "closed");
    }
    project.tab.open = body.open === true;
    saveTabs();
    return {};
  }
  // Before deleteProject, which then has no sessions left to remove. Another host's project takes them
  // through exportSessions here and importSessions there.
  if (name === "moveSessions") {
    const dest = projects.get(String(body.moveTo));
    if (!dest || dest === project) {
      throw new Error(`No other project ${JSON.stringify(body.moveTo)} on ${hostName}.`);
    }
    refuseIfRunning(project, "deleted");
    receiveSessions(dest, project.tab.label, project.sessions);
    removeSessions(project, project.sessions.map((session) => session.id));
    return {};
  }
  if (name === "exportSessions") {
    refuseIfRunning(project, "deleted");
    const blobs: Record<string, string> = {};
    for (const turn of project.sessions.flatMap((session) => session.turns)) {
      for (const file of [...(turn.images ?? []), ...(turn.files ?? []).map((entry) => entry.stored ?? "")]) {
        const data = file && !(file in blobs) ? await fs.promises.readFile(file, "base64").catch(() => "") : "";
        if (data) blobs[file] = data;
      }
    }
    return { sessions: project.sessions, blobs };
  }
  if (name === "importSessions") {
    const from = String(body.from ?? "").trim();
    if (!from || !Array.isArray(body.sessions)) {
      throw new Error("importSessions needs the project's name and its sessions.");
    }
    receiveSessions(project, from, body.sessions as ClaudeSession[], (body.blobs ?? {}) as Record<string, string>);
    return {};
  }
  if (name === "deleteProject") {
    refuseIfRunning(project, "deleted");
    projects.delete(project.tab.id);
    saveTabs();
    await Promise.all([
      fs.promises.rm(project.file, { force: true }),
      ...(["log", "status", "start", "files"] as const).map((kind) => fs.promises.rm(runFile(project, kind), { force: true })),
      removeSessionFiles(project.sessions.map((session) => session.id)),
    ]);
    return {};
  }
  if (name === "prompt") {
    return await submitPrompt(project, body);
  }
  if (name === "git") {
    const files = parseStatus(await git(project, "status", "--porcelain", "-z", "--untracked-files=all"));
    if (body.log !== true) return { files };
    // Status paths are from the repo's top, which the project may be below: the Files pane needs them whole.
    const top = (await git(project, "rev-parse", "--show-toplevel")).trim();
    // A repo with no commits yet fails the log, which only means there's nothing to show.
    return { files: files.map((file) => ({ ...file, full: path.join(top, file.path) })), log: parseMessages(await git(project, ...MESSAGE_ARGS).catch(() => "")) };
  }
  if (name === "gitHead") {
    const [file, rev] = [String(body.path ?? ""), String(body.rev ?? "HEAD")];
    const text = await headText((...args) => git(project, ...args), file, rev);
    if (body.same !== true) return { text };
    // Whether the file on disk is still as rev has it (git's own compare, so line-ending conversion counts as the same).
    return { text, same: await git(project, "diff", "--quiet", rev, "--", `:(top,literal)${file}`).then(() => true, () => false) };
  }
  if (name === "gitCommit") {
    const top = (await git(project, "rev-parse", "--show-toplevel")).trim();
    return { files: (await commitFiles((...args) => git(project, ...args), String(body.hash ?? ""))).map((file) => ({ ...file, full: path.join(top, file.path) })) };
  }
  if (name === "gitGraph") {
    return { lines: layoutGraph(await git(project, ...GRAPH_ARGS)) };
  }
  if (name === "reword") {
    await rewordHead((...args) => git(project, ...args), String(body.hash ?? ""), String(body.message ?? "").trim());
    // The amend gave the commit a new hash: the bars marked with the old one follow it.
    markCommit(project, { hash: (await git(project, "rev-parse", "HEAD")).trim(), subject: String(body.message ?? "").trim() }, (turn) => turn.commit?.hash === body.hash);
    return {};
  }
  if (name === "commit") {
    return await commit(project, String(body.message ?? "").trim());
  }
  if (name === "push") {
    await git(project, "push");
    return {};
  }
  if (name === "gitWeb") {
    // ponytail: origin only; pick the upstream's remote if a project ever pushes elsewhere.
    return { url: webUrl(await git(project, "remote", "get-url", "origin")) };
  }
  if (name === "revert") {
    // Status paths are from the repo's top, the project may be below it, and a name may hold * or [.
    const spec = (paths: unknown): string[] => (Array.isArray(paths) ? paths.map((each) => `:(top,literal)${String(each)}`) : []);
    const untracked = spec(body.untracked);
    const tracked = spec(body.tracked);
    if (untracked.length) await git(project, "clean", "-f", "--", ...untracked);
    // A path HEAD lacks (added, a rename's new name) goes from the index and the disk.
    if (tracked.length) await git(project, "restore", "--source=HEAD", "--staged", "--worktree", "--", ...tracked);
    return {};
  }
  if (name === "run") {
    return { output: await runScript(project, body.restartVite === true, body.force === true, String(body.id ?? "")) };
  }
  if (name === "runResult") {
    return runResult(project);
  }
  if (name === "deployNeeded") {
    return await deployNeeded(project);
  }
  if (name === "deploySetup") {
    if (body.state !== "started" && body.state !== "none") {
      throw new Error(`No deploy setup state ${JSON.stringify(body.state)}.`);
    }
    project.tab.deploySetup = body.state;
    saveTabs();
    return {};
  }
  if (name === "deployCheck") {
    return await deployCheck(project);
  }
  if (name === "lastCommit") {
    // No repo or no commits yet: nothing was committed, so at is 0.
    const line = await git(project, "log", "-1", "--format=%ct %s").catch(() => "");
    const space = line.indexOf(" ");
    return { at: Number(line.slice(0, space)) * 1000 || 0, subject: line.slice(space + 1).trim() };
  }
  if (name === "describeChanges") {
    return { text: await describeChanges(project) };
  }
  if (name === "new" || name === "discard") {
    discardEmpty(project, Array.isArray(body.keep) ? body.keep.map(String) : []);
    return name === "discard" ? {} : { session: addSession(project) };
  }
  if (name === "open") {
    // Unlike new it sweeps nothing and shares an empty card, or pages showing one project would
    // sweep each other's card and answer by opening another, forever.
    return { session: project.sessions.find((session) => !session.trashed && !session.turns.length && !runs.has(session.id)) ?? addSession(project) };
  }
  if (name === "clean") {
    for (const entry of project.sessions.filter((session) => !session.trashed)) {
      stopTurn(entry.id);
      entry.trashed = true;
      sendSession(project, entry);
    }
    save(project);
    return {};
  }
  if (name === "delete") {
    // claude2's delete for good. Trashed, idle sessions only, so a stale list from the page can't reach a live
    // or running one.
    const asked = Array.isArray(body.sessionIds) ? body.sessionIds.map(String) : [];
    const ids = project.sessions.filter((session) => session.trashed && asked.includes(session.id) && !runs.has(session.id) && !turnStatus(session.id)?.active).map((session) => session.id);
    removeSessions(project, ids);
    await removeSessionFiles(ids);
    return {};
  }
  const session = project.sessions.find((entry) => entry.id === body.sessionId);
  if (!session) {
    throw new Error("No such session.");
  }
  switch (name) {
    case "stop":
      return { stopped: stopTurn(session.id) };
    case "ctx":
      return await ctxTable(project, session);
    case "fork":
      return await forkSession(project, session, String(body.turnId ?? ""));
    case "image": {
      const file = session.turns.find((turn) => turn.id === body.turnId)?.images?.[Number(body.index)];
      if (!file) {
        throw new Error("No such image.");
      }
      return { dataUri: PNG_DATA_URI + (await fs.promises.readFile(file)).toString("base64") };
    }
    case "rename":
      session.name = String(body.name ?? "").trim() || session.name;
      break;
    case "trash":
      if (session.fromProject && body.trashed !== true) {
        throw new Error(`This session came from the deleted project ${session.fromProject} and stays in the trash.`);
      }
      session.trashed = body.trashed === true;
      break;
    case "touch":
      session.updatedAt = Date.now();
      break;
    case "model":
      if (!TURN_MODELS.some((model) => model === body.model)) {
        throw new Error(`Unknown model ${String(body.model)}.`);
      }
      session.model = body.model as ClaudeSession["model"];
      session.modelFixed = true;
      break;
    case "planMode": {
      // The plan button ends any plan that waited: turning plan mode on again must not revive it.
      const last = session.turns.at(-1);
      if (last?.plan) {
        last.planClosed = true;
      }
      session.planMode = body.mode === "plan";
      session.questionMode = body.mode === "question";
      break;
    }
    default:
      throw new Error(`Unknown action ${name}.`);
  }
  save(project);
  sendSession(project, session);
  return {};
}

// The answer mark goes on its own line where the closing answer starts. The result repeats the
// final message's text, so the last place that text shows up in the stream is the start. With
// nothing above it (no tools ran) there is nothing to set it apart from, so no mark.
function markAnswer(text: string, answer: string): string {
  const head = answer.trim().slice(0, 200);
  const at = head ? text.lastIndexOf(head) : -1;
  if (at <= 0 || !text.slice(0, at).trim()) {
    return text;
  }
  return `${text.slice(0, at).trimEnd()}\n\n${ANSWER_MARK}\n\n${text.slice(at)}`;
}

function firstWords(text: string): string {
  const words = text.split(/\s+/).filter(Boolean).slice(0, 5).join(" ").replace(/[.,;:!?]+$/, "");
  return (words.length > 42 ? `${words.slice(0, 42).trimEnd()}…` : words) || "New session";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// git in the tab's project folder. With no terminal prompt, a push that wants a password fails
// instead of hanging on a question nobody can see.
// The project's ./run, its output combined. On WSL and srv it runs as a transient systemd unit,
// outside this backend's cgroup (claude3.service on WSL, pm2-root.service on srv): a restart of
// that unit (claude3's own ./run deploys on WSL; needrestart after a libc6 upgrade restarted
// pm2-root on srv, 2026-11-14, and took finance's vite with it) would otherwise kill it and
// whatever it leaves running. KillMode=process lets those outlive it.
// Its output and exit code go to files, not a pipe back here, so they survive that restart and
// the next backend can answer runResult. The unit needs a fresh name each time: one that leaves
// vite running stays loaded as long as vite does, so a fixed name would refuse every later ./run.
// Done at the script's exit, not its pipes' close: a detached child may hold them open.
// restartVite sets RESTART_VITE=1 for it (the Run button's ctrl-click); claude3's ./run then restarts vite.
// force sets FORCE_DEPLOY=1 (also the ctrl-click): claude3's ./run then deploys every host whatever its version.
// Windows can't start a script by its #! line, so there ./run goes through Git Bash; every
// project's ./run is bash on every host. The ~/.claude/skills/deployable skill (skills/ here) is
// what tells a project's Claude how to write one; keep it in step with this, deployNeeded and deployCheck.
// GIT_BASH is term.ts's, the Term pane's shell on Windows too.
// Whether the project has that file. A folder of the name isn't one: a project at / has /run.
const isFile = (cwd: string, name: string): boolean => fs.statSync(path.join(cwd, name), { throwIfNoEntry: false })?.isFile() ?? false;
// How long a ./run may take. coreutils' timeout (Git Bash's own on Windows) then stops the script
// and what it started, all but what it detached with setsid, and exits 124. Killing the child from
// here stopped nothing: on WSL and srv that is only systemd-run's client, on Windows only Git Bash's
// launcher, and the script ran on under both.
const RUN_LIMIT_S = 300;
const TIMED_OUT = 124;
function runScript(project: Project, restartVite: boolean, force: boolean, id: string): Promise<string> {
  const cwd = project.tab.path;
  if (!isFile(cwd, "run")) {
    return Promise.reject(new Error(`No ./run in ${cwd}.`));
  }
  // One at a time: a second would remove the first's log and deploy on top of it. A run whose end
  // was never written (its backend was stopped under it) stops counting a minute past the limit.
  const last = lastRun(project);
  if (last && last.ended === undefined && Date.now() - last.started < (RUN_LIMIT_S + 60) * 1000) {
    return Promise.reject(new Error(`./run is already going in ${cwd} (started ${Math.round((Date.now() - last.started) / 1000)}s ago).`));
  }
  const logFile = runFile(project, "log");
  const statusFile = runFile(project, "status");
  fs.rmSync(logFile, { force: true });
  fs.rmSync(statusFile, { force: true });
  // When it started and the page's id for it: see lastRun.
  fs.writeFileSync(runFile(project, "start"), `${Date.now()} ${id}`);
  const detached = hostName !== "win";
  const limit = String(RUN_LIMIT_S);
  const [command, ...args] = detached
    ? ["systemd-run", "--quiet", "--collect", "--wait", "--expand-environment=no", "-p", "KillMode=process", "-p", `WorkingDirectory=${cwd}`, "-E", `PATH=${process.env.PATH}`, "-E", `HOME=${os.homedir()}`, ...(restartVite ? ["-E", "RESTART_VITE=1"] : []), ...(force ? ["-E", "FORCE_DEPLOY=1"] : []), "/bin/sh", "-c", 'timeout "$3" ./run > "$1" 2>&1; code=$?; echo $code > "$2"; exit $code', "sh", logFile, statusFile, limit]
    : hostName === "win"
      ? [GIT_BASH, "-c", `/usr/bin/timeout ${limit} bash ./run`]
      : ["timeout", limit, "./run"];
  log(`./run in ${cwd}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...(restartVite ? { RESTART_VITE: "1" } : {}), ...(force ? { FORCE_DEPLOY: "1" } : {}) }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    let exited = false; // something the script left running may hold the pipes and keep writing
    const take = (chunk: Buffer): void => {
      output = (output + chunk.toString()).slice(-20_000);
      if (!detached && !exited) fs.appendFileSync(logFile, chunk);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) => {
      fs.writeFileSync(statusFile, "1"); // nothing started; with no end written it would count as going
      reject(error);
    });
    child.on("exit", (code, signal) => {
      exited = true;
      // The systemd-run wrapper has written its own, unless systemd-run never got as far as running it.
      if (!fs.existsSync(statusFile)) fs.writeFileSync(statusFile, String(code ?? 1));
      if (detached && !output && fs.existsSync(logFile)) {
        // Output from systemd-run itself would mean it failed, and that's the message to show.
        output = fs.readFileSync(logFile, "utf8").slice(-20_000);
      }
      if (code === 0) resolve(output.trim());
      else reject(new Error(`${code === TIMED_OUT ? `./run was stopped after ${RUN_LIMIT_S / 60} minutes` : `./run failed (${signal ?? `exit ${code}`})`}:\n${output.trim()}`));
    });
  });
}

// What the backend keeps about a project's ./run and stamp, in its own folder: the run's output
// (log), exit code (status), start time and id (start), and what the stamp covered (files: stampSeen).
function runFile(project: Project, extension: "log" | "status" | "start" | "files"): string {
  return path.join(DATA_DIR, `run-${project.tab.id.replace(/\W/g, "-")}.${extension}`);
}

// The Run button's last ./run: when it started, its page's id for it, and when it ended (the
// status file's time; none while it goes on). null before the first. Files, not memory, since
// claude3's own ./run restarts this backend under itself.
function lastRun(project: Project): { started: number; id: string; ended?: number; frozen?: number } | null {
  try {
    const [started, id = ""] = fs.readFileSync(runFile(project, "start"), "utf8").split(" ");
    let frozen: number | undefined; // the run's frozen line, if it printed one (stampTime)
    try {
      const line = FROZEN_LINE.exec(fs.readFileSync(runFile(project, "log"), "utf8"));
      if (line) frozen = Number(line[1]);
    } catch {} // no output yet
    return { started: Number(started), id, ended: fs.statSync(runFile(project, "status"), { throwIfNoEntry: false })?.mtimeMs, frozen };
  } catch {
    return null; // none yet
  }
}

// The last ./run's output so far, for the page's live view, and its result, for a page that lost
// the answer to `run` (the backend restarted under it, or the page reloaded). No exit code written
// yet means it's still going: both files are removed when a ./run starts. id is the run they
// belong to, so a page whose request never arrived doesn't take an older run's result for its own.
function runResult(project: Project): { done: boolean; code: number; output: string; id: string } {
  const read = (extension: "log" | "status"): string => {
    try {
      return fs.readFileSync(runFile(project, extension), "utf8").slice(-20_000).trim();
    } catch {
      return "";
    }
  };
  const status = read("status");
  return { done: !!status, code: Number(status), output: read("log"), id: lastRun(project)?.id ?? "" };
}

// A file's contents as a hash; "" when it can't be read (gone, or a folder).
function fileHash(file: string): string {
  try {
    return createHash("sha1").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "";
  }
}

// What a stamp covered when this backend first saw it, kept on disk too, since the backend restarts
// more often than most projects deploy.
// files: the tracked ones. One of them gone later was deleted or renamed after the deploy, which no
// newer file shows. Tracked ones only: an untracked file there one moment and gone the next is an
// editor's swap or temp file.
// hashes: the contents deployed, of every covered file no newer than `since`; one already newer by
// then has none, since what was deployed of it is gone. A record from before hashes gets them added.
type StampSeen = { stamp: number; files: string[]; hashes: Record<string, string> };
const stampSeen = new Map<string, StampSeen>();
function stampFiles(project: Project, stamp: number, since: number, tracked: Set<string>, covered: Iterable<string>): StampSeen {
  const kept = runFile(project, "files");
  let seen = stampSeen.get(project.tab.id);
  if (!seen) {
    try {
      seen = JSON.parse(fs.readFileSync(kept, "utf8")) as StampSeen;
    } catch {} // none kept yet
  }
  if (seen?.stamp === stamp && seen.hashes) {
    stampSeen.set(project.tab.id, seen);
    return seen;
  }
  const hashes: Record<string, string> = {};
  for (const name of covered) {
    const file = path.join(project.tab.path, name);
    const hash = fileHash(file);
    // Its time is read after its contents, so a save in between can't pass for what was deployed.
    if (hash && (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) <= since) hashes[name] = hash;
  }
  const fresh: StampSeen = { stamp, files: seen?.stamp === stamp ? seen.files : [...tracked], hashes };
  fs.writeFileSync(kept, JSON.stringify(fresh));
  stampSeen.set(project.tab.id, fresh);
  return fresh;
}

// Whether the project needs a deploy before a prompt: its ./deploy (or ./run when it has none)
// stamps .deployed when it finishes, and any git-visible file newer than that is undeployed, unless
// it still holds what was deployed (changedFiles).
// A script can write paths into .deployed, what its deploy depends on, and then only those count;
// a file named there on a line of its own counts even when git ignores it (an .env).
// Also undeployed: a tracked file gone since the stamp was first seen (stampFiles) and, with paths
// in the stamp, a file saved while the Run button's ./run was writing it (stampTime).
// A project with neither script, or no stamp yet, never needs one. ponytail: an empty stamp counts every file, docs included.
// ponytail: a stamp from a ./run in a terminal keeps its own time, so a file saved during that deploy is missed unless the script back-dates its stamp, as claude3's deploy does.
async function deployNeeded(project: Project): Promise<{ script: string; files: string[] }> {
  const cwd = project.tab.path;
  const script = ["deploy", "run"].find((name) => isFile(cwd, name)) ?? "";
  if (!script) return { script, files: [] };
  let stamp: number;
  let paths: string[];
  try {
    const deployed = path.join(cwd, ".deployed");
    stamp = fs.statSync(deployed).mtimeMs;
    // One path (git pathspec, globs allowed) per line, so a path may hold spaces: printf '%s\n' src "my dir" > .deployed
    paths = fs.readFileSync(deployed, "utf8").split(/\r?\n/).filter(Boolean);
  } catch {
    return { script, files: [] }; // never stamped: unknown, so no warning
  }
  let listed: string[];
  try {
    // -t: "H path" for a tracked file, "? path" for an untracked one.
    listed = (await git(project, "ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard", "--", ...paths)).split("\0").filter(Boolean);
  } catch (error) {
    // No repo (a new project's ./run can come before its `git init`): git lists nothing, so only the
    // plain files the stamp names are checked, below; a stamp with no paths means no warning.
    if (!/not a git repository/i.test(String(error))) throw error;
    listed = [];
  }
  // Each file that is on disk, with its time; the tracked ones are what the stamp covers.
  const times = new Map<string, number>();
  const tracked = new Set<string>();
  const take = (file: string, known: boolean): void => {
    try {
      times.set(file, fs.statSync(path.join(cwd, file)).mtimeMs);
      if (known) tracked.add(file);
    } catch {} // in git's index but not on disk
  };
  for (const entry of listed) take(entry.slice(2), !entry.startsWith("?"));
  for (const entry of paths) if (!times.has(entry) && isFile(cwd, entry)) take(entry, false);
  const last = lastRun(project);
  const since = paths.length ? stampTime(stamp, last) : stamp;
  const seen = stampFiles(project, stamp, since, tracked, times.keys());
  const deleted = seen.files.filter((file) => !fs.existsSync(path.join(cwd, file)));
  const files = changedFiles(times, stamp, since, last, seen.hashes, (file) => fileHash(path.join(cwd, file)));
  return { script, files: [...files, ...deleted.map((file) => `${file} (deleted)`)] };
}

// The deploy-setup dialog's Check: what the deployable skill promises of ./run and ./deploy, read
// without running either. No problems marks the project's deploySetup "done", so the page stops
// asking before prompts; it still checks before each ./run, and a done project that fails then is
// asked about again. It can't tell whether a deploy skips what is unchanged; the first Runs show that.
async function deployCheck(project: Project): Promise<{ problems: string[]; empty: boolean; settingUp: boolean }> {
  const cwd = project.tab.path;
  // Scripts that pass while Claude is still writing them don't count as done yet.
  const settingUp = project.sessions.some((session) => isSetup(session) && (runs.has(session.id) || !!turnStatus(session.id)?.active));
  const problems: string[] = [];
  const texts: string[] = [];
  let run: string | undefined;
  for (const name of ["run", "deploy"]) {
    const file = path.join(cwd, name);
    if (!isFile(cwd, name)) continue;
    const text = fs.readFileSync(file, "utf8");
    texts.push(text);
    if (name === "run") run = text;
    if (text.includes("\r")) problems.push(`./${name} has CR line endings; bash needs LF.`);
    // Windows runs it through Git Bash, which needs no mode bits.
    if (hostName !== "win") {
      try {
        fs.accessSync(file, fs.constants.X_OK);
      } catch {
        problems.push(`./${name} isn't executable (chmod +x ${name}).`);
      }
    }
    const syntax = await new Promise<string>((resolve) =>
      execFile(hostName === "win" ? GIT_BASH : "bash", ["-n", name], { cwd, timeout: 20_000, windowsHide: true }, (error, _out, stderr) => resolve(error ? (stderr || error.message).trim() : "")),
    );
    if (syntax) problems.push(`./${name} doesn't parse: ${syntax}`);
  }
  const stamped = stampProblem(texts);
  if (run === undefined) problems.push("There is no ./run.");
  // The skill's stub for a project with no code yet says this; it isn't a deploy.
  else if (run.includes("nothing to deploy yet")) problems.push("./run is still the stub that deploys nothing. Once the project has code, ask Claude to finish it with the deployable skill.");
  // How one of them writes the stamp: its paths, one per line (stampProblem).
  else if (stamped) problems.push(stamped);
  if (!problems.length && !settingUp && project.tab.deploySetup !== "done") {
    project.tab.deploySetup = "done";
    saveTabs();
  } else if (problems.length && project.tab.deploySetup === "done") {
    // It passed once and no longer does (the page checks a done project again at each ./run): the page asks again.
    delete project.tab.deploySetup;
    saveTabs();
  }
  // An empty folder (dot entries aside) has nothing to set up yet: the page sends its prompt unasked.
  return { problems, empty: fs.readdirSync(cwd).every((name) => name.startsWith(".")), settingUp };
}

// The Git popup's "Describe changes": everything a commit would take (the diff against HEAD, plus
// the text of untracked files), written up by Opus as a commit message.
// ponytail: cut at 300k characters (the model is told), so a giant generated file can't run up the bill.
async function describeChanges(project: Project): Promise<string> {
  // A repo with no commits yet (a new project) has no HEAD: git's own empty tree stands in for it.
  const base = await git(project, "rev-parse", "--verify", "HEAD").then(() => "HEAD", () => "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  const diff = await git(project, "diff", base);
  const untracked = (await git(project, "ls-files", "-z", "--others", "--exclude-standard")).split("\0").filter(Boolean);
  const added = untracked.map((file) => {
    let body = "";
    try {
      body = fs.readFileSync(path.join(project.tab.path, file), "utf8");
    } catch {} // an untracked folder or a dangling link: its name is enough
    return body && !body.includes("\0") ? `New file ${file}:\n${body}` : `New file ${file}`;
  });
  let text = [diff, ...added].join("\n\n").trim();
  if (!text) throw new Error("No uncommitted changes to describe.");
  if (text.length > 300_000) text = `${text.slice(0, 300_000)}\n\n(The changes were cut off here: there are more.)`;
  return await runner.describeChanges(text, project.tab.path);
}

// Windows' rundll32: on WSL through interop, as capture.ts reaches PowerShell.
const WINDOWS_RUNDLL = process.platform === "win32" ? "rundll32.exe" : "/mnt/c/Windows/System32/rundll32.exe";

function git(project: Project, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // No optional locks: the page polls `status`, which must never hold the index lock against a real `git add`.
    const options = { cwd: project.tab.path, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" }, timeout: 120_000, maxBuffer: 20_000_000 };
    execFile("git", args, options, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]}: ${(stderr || stdout || error.message).trim()}`));
      else resolve(stdout);
    });
  });
}

// `git status --porcelain -z`: "XY path" entries split by NULs (X the index, Y the work tree), a
// rename's or copy's entry followed by its old path (from, so a revert can bring it back).
function parseStatus(out: string): { x: string; y: string; path: string; from?: string }[] {
  const files: { x: string; y: string; path: string; from?: string }[] = [];
  const parts = out.split("\0");
  for (let at = 0; at < parts.length; at++) {
    const entry = parts[at] ?? "";
    if (entry.length < 4) continue;
    const from = "RC".includes(entry.charAt(0)) ? parts[++at] : undefined;
    files.push({ x: entry.charAt(0), y: entry.charAt(1), path: entry.slice(3), ...(from ? { from } : {}) });
  }
  return files;
}

// The bars' commit marks (↑): set on the turns picked, saved, and sent to the pages.
function markCommit(project: Project, mark: { hash: string; subject: string }, picked: (turn: ClaudeTurn, session: ClaudeSession) => boolean): void {
  for (const session of project.sessions) {
    const turns = session.turns.filter((turn) => picked(turn, session));
    for (const turn of turns) turn.commit = mark;
    if (turns.length) sendSession(project, session);
  }
  save(project);
}

// The Git popup's Commit: everything staged, committed, and pushed. Each session that ran a turn
// since the commit before gets the new one marked on its last bar.
async function commit(project: Project, message: string): Promise<object> {
  if (!message) throw new Error("A commit message is needed.");
  // The commit before this one, in ms: 0 with none yet, so every session's last turn counts as new.
  const before = Number(await git(project, "log", "-1", "--format=%ct").catch(() => "")) * 1000 || 0;
  await git(project, "add", "-A");
  await git(project, "commit", "-m", message);
  // Marked ahead of the push: a failed push still leaves the commit.
  const mark = { hash: (await git(project, "rev-parse", "HEAD")).trim(), subject: message.split("\n")[0]! };
  markCommit(project, mark, (turn, session) => turn === session.turns.at(-1) && (turn.completedAt ?? Date.now()) > before);
  try {
    await git(project, "push");
  } catch (error) {
    throw new Error(`Committed, but the push failed. ${errorText(error)}`);
  }
  return {};
}

// The Snips' text lives on the stats server (claude-stats), so every tab on every host shares one
// copy. Never saved yet reads as empty.
// A project's own Snips are the same under /snips/<key>, which an old claude-stats answers 404, so they never show the global text by mistake.
async function snips(text: unknown, key = ""): Promise<{ text: string }> {
  const saving = typeof text === "string";
  const res = await fetch(`${STATS_URL}/snips${key ? `/${encodeURIComponent(key)}` : ""}`, {
    method: saving ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: saving ? JSON.stringify({ text }) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`claude-stats ${res.status}: ${(await res.text()).slice(0, 200)}`);
  if (saving) return { text };
  const stored = ((await res.json()) as { text?: unknown }).text;
  return { text: typeof stored === "string" ? stored : "" };
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

// Why the built page (dist/, only ./deploy --build or ./run --build makes it) is out of date, or
// "" when it isn't: the repo files its build listed in dist/source.json (vite.config.ts), each
// hashed again here. Changed or gone is stale.
function stalePage(): string {
  let source: { repo: string; built: number; files: Record<string, string> };
  try {
    source = JSON.parse(fs.readFileSync(path.join(DIST, "source.json"), "utf8")) as typeof source;
  } catch {
    return "It has no dist/source.json, so it was built before builds listed their sources and may be out of date.";
  }
  const changed = Object.entries(source.files)
    .filter(([file, hash]) => fileHash(path.join(source.repo, file)) !== hash)
    .map(([file]) => file);
  if (!changed.length) return "";
  const more = changed.length > 20 ? `\nand ${changed.length - 20} more` : "";
  return `Built ${new Date(source.built).toLocaleString()}. Changed in ${source.repo} since:\n${changed.slice(0, 20).join("\n")}${more}`;
}

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  const wanted = path.join(DIST, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
  // Unknown paths (and anything climbing out of dist) get the page itself, the SPA fallback.
  const page = path.join(DIST, "index.html");
  const file = wanted.startsWith(DIST + path.sep) && fs.existsSync(wanted) && fs.statSync(wanted).isFile() ? wanted : page;
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404).end("No built page here: run vite, or ./run --build.");
      return;
    }
    // A stale build gets a modal dialog saying so, ahead of the page's own script.
    const stale = file === page ? stalePage() : "";
    const warning = `<dialog id="stale-page" style="font-size:14px;max-width:600px;padding:16px;border:1px solid #888;border-radius:4px;color:#000;background:#fff">` +
      `<p style="margin:0 0 10px;font-weight:bold">Stale page</p>` +
      `<p style="margin:0 0 10px">This is the built copy of the page (port 7310), and its source has changed since the build.</p>` +
      `<pre style="white-space:pre-wrap;word-break:break-word;user-select:text;margin:0 0 12px;font-size:14px">${stale.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>` +
      `<p style="margin:0 0 12px">The live page, with hot update, is http://localhost:5310. ./run --build rebuilds this one.</p>` +
      `<form method="dialog"><button autofocus style="padding:3px 10px;font-size:14px">OK</button></form></dialog>` +
      `<script>document.getElementById("stale-page").showModal()</script>`;
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" }).end(stale ? data.toString().replace("</body>", () => `${warning}</body>`) : data);
  });
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      text += chunk;
      // A prompt carries its screenshots: a full multi-monitor PNG is tens of MB as base64.
      if (text.length > 200_000_000) {
        req.destroy(new Error("Body too large."));
      }
    });
    req.on("end", () => {
      try {
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

const server = createServer((req, res) => {
  // Only the page's own origins, and only under this host's own names: a backend that runs
  // claude must not be reachable by whatever other website the browser has open.
  const origin = req.headers.origin;
  const hostHeader = (req.headers.host ?? "").replace(/:\d+$/, "");
  if ((origin && !ORIGINS.includes(origin)) || !host.names.includes(hostHeader)) {
    res.writeHead(403).end();
    return;
  }
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  const url = new URL(req.url ?? "/", "http://x");
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "content-type" }).end();
    return;
  }
  if (req.method === "GET" && url.pathname === "/version") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end(VERSION);
    return;
  }
  if (req.method === "GET" && url.pathname === "/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const events: StreamEvent[] = [{ type: "projects", tabs: tabList() }, { type: "auth", needed: authNeeded }, { type: "modelPick", pick: modelPick() }, ...[...projects.values()].map((project): StreamEvent => ({ type: "state", tab: project.tab.id, sessions: project.sessions, statuses: statuses(project) }))];
    res.write(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
    clients.add(res);
    for (const project of projects.values()) {
      void sendCeilings(project);
    }
    void sendQuota();
    req.on("close", () => clients.delete(res));
    return;
  }
  if (req.method === "POST" && (url.pathname === "/upload" || url.pathname.startsWith("/api/"))) {
    // Also fires once the reply is sent, when nothing is left to stop.
    const gone = new AbortController();
    res.once("close", () => gone.abort());
    (url.pathname === "/upload" ? upload(req, url.searchParams) : readBody(req).then((body) => action(url.pathname.slice(5), body, gone.signal)))
      .then((result) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result)))
      .catch((error) => res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: errorText(error) })));
    return;
  }
  if (req.method === "GET") {
    serveStatic(req, res);
    return;
  }
  res.writeHead(405).end();
});

// Claude Code updates itself only from an interactive session, never from the -p runs a backend
// starts, so the backend runs its updater, at start, every 6 hours and on the Models pane's Update (which
// joins one already running). The native install downloads
// beside the running version and then switches to it, so this is safe while turns run.
// agy's own 15-minute auto-updater is disabled in agyEnv() (on Windows it flashes a Terminal window),
// so the backend runs `agy update` on the same schedule; that runs in-process with windowsHide: true.
let cliUpdate: Promise<unknown> | null = null;
function updateCli(): Promise<unknown> {
  const update = (command: string, name: string, options: { env: NodeJS.ProcessEnv; windowsHide?: boolean }) => new Promise<void>((resolve) => {
    execFile(command, ["update"], { ...options, timeout: 10 * 60 * 1000 }, (error, stdout, stderr) => {
      const text = `${stdout}${stderr}`.trim();
      resolve();
      if (!error) return log(`${command} update: ${text.split(/\r?\n/).at(-1)}`);
      log(`${command} update failed: ${text || error.message}`);
      broadcast({ type: "cliUpdateFailed", text: `${hostName} backend: ${name} update failed. ${text || error.message}` });
    }).stdin?.end();
  });
  return (cliUpdate ??= Promise.all([
    update("claude", "Claude Code's", { env: childEnv() }),
    update("agy", "Antigravity's (agy)", { env: agyEnv(), windowsHide: true }),
  ]).finally(() => { cliUpdate = null; }));
}

server.listen(host.port, host.bind, () => {
  log(`claude3 ${hostName} backend on ${host.bind}:${host.port} for ${tabList().map((tab) => tab.label).join(", ")}`);
  void loadModels();
  // Rearms the reading before each quota window resets, which a restart (a deploy) drops.
  quota.shared(0, "").catch((error) => log(`Quota at start failed: ${errorText(error)}`));
  // Keeps the graphs and footers within about five minutes of now, with no pane open or turn running.
  setInterval(() => void quota.due().then(async (due) => { if (due) await sendQuota(); }, (error: unknown) => log(`Quota timer failed: ${errorText(error)}`)), 30 * 1000);
  quota.watchCredentials(() => setAuthNeeded(true));
  void updateCli();
  setInterval(() => void updateCli(), 6 * 60 * 60 * 1000);
  if (process.platform === "win32") {
    pruneCliDebug();
    setInterval(pruneCliDebug, 24 * 60 * 60 * 1000).unref();
  }
});

// The CLI processes are children and go with the backend. Their turns keep the text streamed so
// far, marked cut off.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    runner.dispose();
    agy.dispose();
    for (const project of projects.values()) {
      const open = project.sessions.flatMap((session) => session.turns).filter((turn) => !turn.finished);
      for (const turn of open) {
        Object.assign(turn, { finished: true, completedAt: Date.now(), error: "The backend stopped during this response." });
      }
      if (open.length) {
        save(project);
      }
    }
    process.exit(0);
  });
}
