// Ported from claude2's src/types.ts: the session and turn records, and the marks the runner
// writes into a response for the pane to find.
import type { HostName, Tab } from "./config.ts";

export const DEFAULT_CONTEXT_WINDOW = 1000000;
// Gemini 4 Neon's 1M window is binary (2^20), as agy reports in usage_update.size.
export const NEON_CONTEXT_WINDOW = 1048576;

// The CLI never lets the context reach the window: it holds back up to 20,000 tokens for the reply
// and a further 13,000 of headroom, and auto-compacts the conversation at what is left. That figure,
// not the window, is the ceiling the gauge is really counting towards.
export const COMPACT_RESERVE = 33000;

// U+2063 INVISIBLE SEPARATOR, prefixed to every tool-call line in a response. It is what the
// pane hides on: bold alone is not the tell, since the model opens its own prose with **bold**
// runs too. Zero width, so it shows as nothing wherever a response is read as plain text.
export const TOOL_LINE_MARK = "⁣";

// U+2062 INVISIBLE TIMES, after the tool mark on a tool line's detail lines: the call's long form,
// stored under its short line. A box shows them in the line's place when it is clicked.
export const TOOL_DETAIL_MARK = "⁢";

// A line of just this, put in when the run ends, is where the closing answer starts; the pane
// draws a rule there. Zero width like the tool mark, and a different character.
export const ANSWER_MARK = "⁤";

// The sentence each attached picture adds to the prompt, which is what gets the CLI to read it.
export const imageNote = (file: string): string => `[An image is attached. Read the image file ${file} to view it.]`;
// A file attached to a prompt by the footer's File (a picked image goes as a picture instead): where
// it was picked, and once sent, the copy the CLI reads, under ~/.claude3/files on the session's host.
export interface AttachedFile {
  name: string;
  host: HostName;
  path: string;
  size: number;
  mtime: number;
  kind: "text" | "pdf";
  stored?: string;
}
// The sentence each attached file adds to the prompt.
export const fileNote = (file: AttachedFile): string => `[A file is attached: ${file.path} on the ${file.host} host, copied to ${file.stored} when attached. Read that copy to view it.]`;
// A stored prompt as it was typed, without those sentences: a prompt bar draws icons for them.
// The screenshot wording is the old image note, still in older sessions' transcripts.
export const typedPrompt = (prompt: string): string => prompt.replace(/\n\n\[(?:An image|A screenshot of the user's desktop) is attached\. Read the image file [^\]]* to view it\.\]/g, "").replace(/\n\n\[A file is attached: .*? Read that copy to view it\.\]/g, "");

// What the CLI says when this host's Claude login is gone: claude2's test, plus its words for no login at all.
export const AUTH_FAILED = /failed to authenticate|oauth session expired|not logged in/i;
// Starts the error a backend gives when the claude command isn't there (spawn ENOENT).
export const CLI_MISSING = "Claude Code is not installed where this backend can find it.";

// One ponytail skip line out of a response: "skipped: <x>, add when <y>".
export interface PonySkip {
  x: string;
  y: string;
}

export type ClaudePhase = "thinking" | "writing" | "querying" | "working" | "compacting" | "background" | null;

// Model id -> its effort levels, as the CLI lists them.
export type ModelMap = Record<string, string[]>;

export interface ClaudeTurn {
  id: string;
  prompt: string;
  response: string;
  createdAt: number;
  completedAt: number | null;
  // The value sent with --model, as the CLI's model list gave it: often an alias like "opus[1m]".
  model: string;
  // What actually answered ("claude-opus-5-5"), read off the reply itself.
  modelId: string;
  effort: string;
  advisor: string;
  tokensIn: number;
  tokensOut: number;
  contextWindow: number;
  contextUsed: number;
  // /clear ran in this turn: Claude's context starts over here, so the gauge takes this turn's level, even 0.
  cleared: boolean;
  finished: boolean;
  stopped: boolean;
  error: string | null;
  costUsd: number | null;
  // The CLI's running cost for the whole session when this turn ended. A resumed CLI process
  // starts its total_cost_usd there, so the next turn's own cost is measured from it.
  cliCostTotal: number | null;
  stopReason: string | null;
  turns: number;
  maxTurns: number;
  durationMs: number;
  ponySkips: PonySkip[];
  // The pictures sent with this prompt: PNG files on the session's host, under ~/.claude3/images.
  images?: string[];
  // The files sent with this prompt.
  files?: AttachedFile[];
  // A plan turn: it ran in the CLI's plan mode (read-only), so its response is a plan.
  plan?: boolean;
  // A question turn: the plan button showed Q, so it ran read-only (claudeCli.ts's question mode).
  question?: boolean;
  // The plan button was clicked after this plan turn: that ended the planning, so turning plan mode
  // on again never brings this plan back to wait for an answer.
  planClosed?: boolean;
}

export interface ClaudeSession {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  trashed: boolean;
  // The name of the deleted project this session was moved from: set, it is trashed for good (no
  // restore, no fork), only readable and deletable. Absent on every session made here.
  fromProject?: string;
  turns: ClaudeTurn[];
  // What graft has saved this session, as of its last finished turn. Absent until then.
  graftSavedUsd?: number;
  // The footer's model button (S, O, F, N; M on an old session); see modelChoice. Absent, on a session from before 2026-12-09, is opus.
  model?: TurnModel;
  // The model button was clicked or a prompt sent: the model is the user's now. Until then an empty
  // session's model follows its host's Default Model, or with none autoModel at every quota reading
  // (server/main.ts's newSessionModel and repickModels).
  modelFixed?: boolean;
  // agy's own id for this session's Gemini conversation (server/agy.ts). Absent until an N turn runs,
  // and again after a /clear or a fork that dropped Gemini turns: the next N turn then starts a new one.
  agyId?: string;
  // The footer's plan button: while it shows P every prompt is a plan turn (see awaitingPlan), while
  // it shows Q a question turn. At most one of the two is set.
  planMode?: boolean;
  questionMode?: boolean;
}

// The CLI's model list: each value's effort levels, its Anthropic name and its resolved id.
export interface ModelList {
  models: ModelMap;
  names: Record<string, string>;
  ids: Record<string, string>;
  // The host's Default Model (the Models pane's list): what a new session starts on. Absent, never picked
  // on that host, new sessions follow autoModel. Only the backend's modelPick sets it, never the CLI's list.
  defaultModel?: TurnModel;
}

// A model value or id as shown on the page: no "claude-" prefix, no date suffix (a number past 100).
export const shortModel = (model: string) => model.replace(/^claude-/, "").replace(/-\d{3,}$/, "");

// Every family, weakest first: the order sortModels keeps the Models tab in.
const FAMILIES = ["haiku", "sonnet", "opus", "fable"];

// The hosts whose CLI version is below the newest one shown. A "?" (the CLI wouldn't answer) or a host
// not heard from yet has no version to compare.
const compareVersions = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
export function olderCli(versions: Partial<Record<string, string>>): string[] {
  const known = Object.entries(versions).filter((entry): entry is [string, string] => /^\d+(\.\d+)*$/.test(entry[1] ?? ""));
  const newest = known.reduce((best, [, version]) => (compareVersions(version, best) > 0 ? version : best), "0");
  return known.filter(([, version]) => compareVersions(version, newest) < 0).map(([host]) => host);
}

// A list's values weakest first: by family, then version (read from the resolved id), then name, so
// an alias (`opus`) lands next to the id it resolves to. A family this doesn't know goes last.
export function sortModels(values: string[], ids: Record<string, string>): string[] {
  const key = (value: string) => {
    const id = ids[value] || value;
    const family = FAMILIES.findIndex((name) => id.includes(name));
    const [, major, minor] = id.match(/^claude-[a-z]+-(\d+)(?:-(\d{1,2})(?!\d))?/) ?? [];
    return [family === -1 ? FAMILIES.length : family, Number(major ?? 0), Number(minor ?? 0)];
  };
  return [...values].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.localeCompare(b);
  });
}

// The footer's model button steps through these in turn; its label is the first letter (S, O, F, N). The
// Models pane's Default Model lists the same ones, and a backend takes no other pick.
// "neon" is Google's Gemini 4 Neon, run by the Antigravity CLI (server/agy.ts), not by Claude Code.
export const TURN_MODELS = ["sonnet", "opus", "fable", "neon"] as const;
// "medium" (M) is Fable at medium effort. It left the pickers on 2026-12-22: nothing can choose it now, but a
// session stored on it still shows M and runs on it until its model button is clicked.
export type TurnModel = (typeof TURN_MODELS)[number] | "medium";
// What a new session starts on while there is no quota reading to pick from (autoModel); a session with no
// model stored, every one from before 2026-12-09, is O.
export const NEW_SESSION_MODEL: TurnModel = "neon";
// ponytail: the one Gemini model, hardwired like Claude's three; agy's id for a run is this plus "-<effort>".
export const NEON = "gemini-4-neon";
// A turn's model says which CLI ran it.
export const isGemini = (model: string): boolean => model.startsWith("gemini-");

// What a session's turns run on, in every tab on every host, hardwired by the user's rules (2026-11-29)
// from the footer's model button alone; the plan button only makes them plan turns. Only the plain names
// sonnet, opus and fable are ever run or advise; the whole Models tab is for reference. The CLI resolves
// each to its family's newest as that CLI build knows it (5.5, 5.5 and 5.2 on 2.1.325): an old CLI means
// old models. srv ran fable as 5.1 until 2026-11-29, from a stale 2.1.319 in ~/.local/bin (see the
// architecture note's gotchas).
//   S: Sonnet xhigh, Fable advisor    O (no model stored): Opus xhigh, Fable advisor
//   F: Fable xhigh, no advisor        M (old sessions only): Fable medium, no advisor
// An advisor takes a model only: neither the CLI nor the API has an effort for it.
// Max is never used: it cost 2.3x xhigh for no better result.
// `names` (the host's list) only dresses the title: "Sonnet 5.5" for sonnet.
//   N: Gemini 4 Neon xhigh through agy, no advisor (the user's pick, 2026-12-09).
export function modelChoice(pick: TurnModel | undefined, names: Record<string, string> = {}) {
  if (pick === "neon") {
    return { model: NEON, effort: "xhigh", advisor: "", title: "Gemini 4 Neon xhigh (Antigravity), no advisor" };
  }
  const model = pick === "medium" ? "fable" : (pick ?? "opus");
  const effort = pick === "medium" ? "medium" : "xhigh";
  const advisor = model === "fable" ? "" : "fable";
  const name = (value: string) => names[value] || value;
  return { model, effort, advisor, title: `${name(model)} ${effort}, ${advisor ? "advisor " + name(advisor) : "no advisor"}` };
}

// A pick as the Models pane's Default Model list shows it, in the bar hover's order: "O: Opus / xhigh / advisor Fable",
// "N: Gemini 4 Neon / xhigh". Plain names, so no version.
export function modelPickLabel(pick: TurnModel): string {
  const { model, effort, advisor } = modelChoice(pick);
  const name = (value: string) => value.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  return `${pick[0].toUpperCase()}: ${[name(model), effort, advisor && "advisor " + name(advisor)].filter(Boolean).join(" / ")}`;
}

export const defaultContextWindow = (model: string): number => (isGemini(model) ? NEON_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW);

// The context gauge's ceiling: the running turn's window while active, else the selected model's
// last recorded window (or its default, so Neon starts at 1016K rather than 967K), minus reserve.
export function compactLimit(session: Pick<ClaudeSession, "model" | "turns"> | null | undefined, active = false): number {
  const model = modelChoice(session ? session.model : NEW_SESSION_MODEL).model;
  const turns = session?.turns ?? [];
  const last = active ? turns.at(-1) : turns.filter((turn) => turn.model === model).at(-1);
  return Math.max(1000, (last?.contextWindow || defaultContextWindow(model)) - COMPACT_RESERVE);
}

// Single-letter model code (S, O, M, F, N) for a turn's model & effort; "" when unknown or absent.
export function turnModelCode(turn: Pick<ClaudeTurn, "model" | "modelId" | "effort"> | undefined): string {
  if (!turn) return "";
  const m = (turn.model || turn.modelId || "").toLowerCase();
  if (isGemini(m) || m.includes("gemini")) return "N";
  if (m.includes("fable")) return turn.effort === "medium" ? "M" : "F";
  if (m.includes("opus")) return "O";
  if (m.includes("sonnet")) return "S";
  return "";
}

// What Enter on an empty prompt sends to approve a plan, and the line under a plan that waits for it.
export const PLAN_APPROVED = "The plan is approved. Implement it.";
export const PLAN_WAIT = "======= Response to this plan is needed =======";
// A plan waits for an answer while plan mode is still on and the last turn was a plan turn that ended
// well. Typed text then makes another plan turn, Enter approves, the plan button ends the planning.
export function awaitingPlan(session: ClaudeSession | null | undefined): boolean {
  const last = session?.turns.at(-1);
  return !!session?.planMode && !!last?.plan && !last.planClosed && last.finished && !last.stopped && !last.error;
}

export interface RunningStatus {
  active: boolean;
  sessionId: string;
  turnId: string;
  turns: number;
  maxTurns: number;
  costUsd: number | null;
  contextTokens: number;
  ponySkips: PonySkip[];
  codeLines: number;
  phase: ClaudePhase;
  // When the conversation was last compacted in this run. Null until a compaction happens.
  compactedAt: number | null;
  elapsedMs: number;
  startedAt: number;
  // When the pane last got something visible to show, and how long ago that was as of the
  // snapshot, so the footer can show how long the response has looked stalled.
  lastEventAt: number;
  sinceEventMs: number;
  // The model id the API answered the main conversation with; empty until the first reply starts.
  modelId: string;
}

export interface ClaudeRunResult {
  stopped: boolean;
  text: string;
  tokensIn: number;
  tokensOut: number;
  contextTokens: number;
  costUsd: number | null;
  cliCostTotal: number | null;
  stopReason: string | null;
  turns: number;
  durationMs: number;
  ponySkips: PonySkip[];
  // The text of the last message, the one that ended the run: what the CLI's result repeats.
  answer: string;
  // /clear moved Claude's conversation to this new CLI session; null when nothing was cleared.
  clearedInto: string | null;
  // The context window the CLI reported for the main model; null when no result said.
  modelWindow: number | null;
}

// What a backend sends about one project.
export type ServerEvent =
  // On connect: everything the tab shows.
  | { type: "state"; sessions: ClaudeSession[]; statuses: Record<string, RunningStatus> }
  // One session changed shape (new, renamed, trashed, a turn started or settled).
  | { type: "session"; session: ClaudeSession; status: RunningStatus | null }
  // Streamed text, spliced in at `at` of the turn's response, plus the run's latest status.
  | { type: "delta"; sessionId: string; turnId: string; at: number; delta: string; status: RunningStatus | null }
  // Sessions gone for good (empty ones swept away).
  | { type: "removed"; ids: string[] }
  // How many "ponytail:" comments the project holds; on connect and when a turn ends.
  | { type: "ceilings"; count: number }
  // A prompt that never ran because the login had expired or the CLI couldn't start, for its session's box. Pictures as PNG data URIs, files with theirs.
  // notice: why, for a dialog (the CLI-missing case; an expired login has its own banner).
  | { type: "returned"; sessionId: string; prompt: string; images: string[]; files: (AttachedFile & { dataUri: string })[]; notice?: string };

// A backend's one event stream: its list of projects and whether its Claude login needs renewing,
// on connect and at every change, the model list and default likewise, the plan's use on connect and at each turn's end,
// a failed `claude update` (for a dialog), and each project's events marked with its id.
export type StreamEvent = { type: "projects"; tabs: Tab[] } | { type: "auth"; needed: boolean } | { type: "quota"; use: QuotaUse } | { type: "modelPick"; pick: ModelList } | { type: "cliUpdateFailed"; text: string } | (ServerEvent & { tab: string });

// The account's plan use from the backend's newest reading (one account behind every host): each
// window's (5h, 7d, Fable) percent and reset in epoch seconds, and the month's extra-usage spend.
// gemini: the Google plan's Neon windows (5h, 7d) the same way; missing from a backend older than it.
export interface QuotaUse {
  at: number;
  windows: { pct: number | null; resetsAt: number | null }[];
  spentUsd: number | null;
  gemini?: { pct: number | null; resetsAt: number | null }[];
}

// The footer's red spend in place of the ponytail stat: $0.00 once a window not yet reset is at 95%,
// Claude's or Neon's, where extra usage (real dollars) is next; past 100% of a Claude window the
// month's extra-usage spend. Null below 95%.
export function quotaSpend(use: QuotaUse | null, nowMs: number): string | null {
  const top = (windows: QuotaUse["windows"] = []): number => Math.max(0, ...windows.filter((window) => window.resetsAt === null || window.resetsAt * 1000 > nowMs).map((window) => window.pct ?? 0));
  const claude = top(use?.windows);
  return Math.max(claude, top(use?.gemini)) < 95 ? null : "$" + (claude >= 100 ? use!.spentUsd ?? 0 : 0).toFixed(2);
}

const HOUR_MS = 60 * 60 * 1000;
// The windows' lengths, in QuotaUse's order: Claude's 5h, 7d and Fable (weekly); Neon's 5h and 7d.
const CLAUDE_LENGTHS = [5 * HOUR_MS, 7 * 24 * HOUR_MS, 7 * 24 * HOUR_MS];
const GEMINI_LENGTHS = [5 * HOUR_MS, 7 * 24 * HOUR_MS];

// Each window's score: its use in the reading minus the Settings graphs' pace line, the diagonal from 0% at
// the window's start to 100% at its reset, at the reading's time. Above 0 is over pace. Null where the
// reading has no percent or no reset; 0 for a window past its reset, which has started over. Fable's
// missing reset falls back to the 7d one, as the graph does. The line starts at 0%: an idle Neon 5h
// window reports its reset a second or two more than 5h out, which put the line just under 0% and
// an unused window over pace.
export function paceScores(use: QuotaUse, nowMs: number): { claude: (number | null)[]; gemini: (number | null)[] } {
  const score = (pct: number | null, length: number | undefined, resetsAt: number | null): number | null =>
    length === undefined || pct === null || resetsAt === null ? null : resetsAt * 1000 <= nowMs ? 0 : pct - (100 * Math.max(0, use.at - (resetsAt * 1000 - length))) / length;
  return {
    claude: use.windows.map((window, index) => score(window.pct, CLAUDE_LENGTHS[index], window.resetsAt ?? (index === 2 ? use.windows[1]?.resetsAt ?? null : null))),
    gemini: (use.gemini ?? []).map((window, index) => score(window.pct, GEMINI_LENGTHS[index], window.resetsAt)),
  };
}

// What a new session starts on while its host has no Default Model (ModelList.defaultModel; the user, 2026-12-10): of Claude and Gemini, the one further from running
// over, each judged by the worse of its 5h and 7d scores. N when Gemini's is the lower, else O (a tie too).
// Never F: a Fable turn spends Claude's 5h and 7d windows as well as its own, so it is never further from a
// limit than O. Fable's window stays out of Claude's score: O's advisor hardly moves it (1 point over 358
// O and S turns, 2026-11 to -12). No Gemini numbers (agy missing or signed out) is O; no reading at all is
// NEW_SESSION_MODEL.
export function autoModel(use: QuotaUse | null, nowMs: number): TurnModel {
  if (!use) return NEW_SESSION_MODEL;
  const { claude, gemini } = paceScores(use, nowMs);
  const worst = (scores: (number | null)[]): number | null => scores.reduce((top, score) => (score === null || (top !== null && top >= score) ? top : score), null);
  const [claudeScore, geminiScore] = [worst(claude.slice(0, 2)), worst(gemini)];
  if (claudeScore === null && geminiScore === null) return NEW_SESSION_MODEL;
  return geminiScore !== null && (claudeScore === null || geminiScore < claudeScore) ? "neon" : "opus";
}

// The Default Model's auto-switch (the user, 2026-12-20; server/main.ts's sendQuota): which side of its pace line
// the Fable window is on at a reading, by paceScores' Fable score taken at the reading's own time, so the same
// reading sent again never changes side. Null on the line or with no numbers: such a reading doesn't count.
export function fableSide(use: QuotaUse): "over" | "under" | null {
  const score = paceScores(use, use.at).claude[2] ?? null;
  return score === null || score === 0 ? null : score > 0 ? "over" : "under";
}

// The Default Model a reading's side switches to, only on a crossing from a known other side: F once Fable drops
// under its pace, O once it rises over. Null otherwise, so a pick made between crossings stands.
export function fableSwitch(was: string, side: "over" | "under" | null): TurnModel | null {
  return side && was && side !== was ? (side === "under" ? "fable" : "opus") : null;
}

// ponytail: agy reports only remaining Google One AI credits, not USD spent; 100 credits = $1
// (US packs: 2,500 for $25). Monthly spend is the sum of drops between readings (top-ups ignored;
// spend during the same polling interval as a top-up or by other Google One apps can't be separated).
export const GEMINI_USD_PER_CREDIT = 0.01;

// Gemini overage charges for a UTC month [start, end): sums drops in g_credits across readings,
// seeded by the last reading before `start` so drops across the 1st aren't missed. Null when no
// reading in the month carried g_credits.
export function geminiCreditSpend(
  rows: readonly { at: number; g_credits?: number | null }[],
  start: number,
  end: number,
  live?: { at: number; g_credits?: number | null } | null,
): { credits: number; usd: number; remaining: number | null } | null {
  let prev: number | null = null;
  let credits = 0;
  let seen = false;
  let lastAt = -Infinity;
  const step = (at: number, raw: number | null | undefined): void => {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return;
    if (at < start) {
      prev = raw;
      return;
    }
    if (at >= end) return;
    if (prev !== null && raw < prev) credits += prev - raw;
    prev = raw;
    seen = true;
    lastAt = at;
  };
  for (const row of rows) step(row.at, row.g_credits);
  if (live && live.at > lastAt) step(live.at, live.g_credits);
  return seen ? { credits, usd: Math.round(credits * GEMINI_USD_PER_CREDIT * 100) / 100, remaining: prev } : null;
}

// One line of the Files tree.
export interface FileEntry {
  name: string;
  path: string;
  dir: boolean;
}

// Monthly accumulated TokenEconomizer activity & savings counters (UTC YYYY-MM; resets monthly).
export interface TokenEconomizerTotals {
  sessions: number;
  activeSessions: number;
  importedSessions: number;
  overheadTokens: number;
  proposerTokens: number;
  proposerRuns: number;
  judgeTokens: number;
  judgeCalls: number;
  otherOverheadTokens: number;
  injectedSessions: number;
  injectedTokens: number;
  prunedSessions: number;
  prunedRequests: number;
  prunedToolRequests: number;
  savedTokens: number;
  nudges: number;
  aborts: number;
}

// One repository x agent entry under ~/.tokeneconomizer/repos/<key>/<agent>.
export interface TokenEconomizerRepo {
  key: string;
  label: string;
  agent: string;
  lastAt: number;
  month: TokenEconomizerTotals;
  // Persistent learned state (naturally carries across months).
  microskills: {
    activeFacts: number;
    formingFacts: number;
    injectedTokens: number;
    sessionsLearned: number;
    facts: string[];
  };
  toolprune: {
    supported: boolean;
    applied: string[];
    proposed: string[];
    pending: string[];
    kept: string[];
    usedCount: number;
    catalogCount: number;
    sessionsObserved: number;
    promptsObserved: number;
    topUnused: { tool: string; sessions: number; prompts: number }[];
    // Measured prompt tokens saved per request for `applied` (cached from `te toolprune measure`), null if unmeasured.
    savedPerRequest: number | null;
    measuring: boolean;
  };
  loopguard: {
    envelope: number | null;
    greenTurns: number;
    minSamples: number;
  };
}

// One host's TokenEconomizer summary, returned by the `tokenEconomizer` host action.
export interface TokenEconomizerSummary {
  installed: boolean;
  month: string;
  earliestMonth: string | null;
  config: {
    enabled: boolean;
    microskills: string;
    toolprune: string;
    loopguard: string;
    repomap: string;
    historyImport: boolean;
    shadow: boolean;
  };
  catalogs: Record<string, { tools: number; version: string | null; probedAt: number | null }>;
  paused: Record<string, { at: number; reason: string }>;
  errors: { count: number; last: string };
  totals: TokenEconomizerTotals;
  repos: TokenEconomizerRepo[];
}

// A rule the AI follows: one line of the catalogue (claude-stats' rules.jsonl). The Rules pane edits
// them, and each backend writes its host's generated rule files from them (server/rules.ts).
// "design" is a rule about how the work is done; the rest say whether a thing may be done.
export const RULE_LEVELS = ["never", "ask", "tell", "silent", "always", "design"] as const;
export type RuleLevel = (typeof RULE_LEVELS)[number];
// Each level's heading in a generated file, and its name in the pane.
export const RULE_LEVEL_NAMES: Record<RuleLevel, string> = { never: "Never", ask: "Ask first", tell: "Do, then tell", silent: "Do without asking", always: "Always", design: "How the work is done" };
export interface Rule {
  // Given by claude-stats when the rule is added.
  id: string;
  // The rule, as the AI reads it.
  text: string;
  level: RuleLevel;
  // The hosts it covers, every project on them; empty is all three. Only read when projects is empty.
  hosts: HostName[];
  // "<host>:<project id>" of each project it covers; empty is every project on hosts.
  projects: string[];
  why: string;
  // Where it came from: "<host>:<file>:<line>", or who added it.
  source: string;
  // Only a reviewed rule is written to the generated files.
  reviewed: boolean;
  // Who added it: user, claude or gemini.
  by: string;
  // YYYY-MM-DD it was added or last changed, set by claude-stats.
  date: string;
}
