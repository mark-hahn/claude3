// Gemini turns (the footer's N). Google's Antigravity CLI, `agy`, is driven over the Agent Client
// Protocol: `agy acp` speaks JSON-RPC 2.0, one object per line on stdio. One agy process per turn;
// the conversation lives in agy's own store under the id the session keeps (ClaudeSession.agyId) and
// is reopened with session/resume. Everything is approved: each host's
// ~/.gemini/antigravity-cli/settings.json has toolPermission "always-proceed", and a permission
// request that still arrives is allowed here.
// `node server/agy.check.mjs` (part of `npm test`) runs a turn against a stand-in agy.
import { execFile, spawn, type ChildProcess } from "child_process";
import * as os from "os";
import * as path from "path";
import { ANSWER_MARK, isGemini, TOOL_LINE_MARK, type ClaudeRunResult, type ClaudeTurn, type RunningStatus } from "../shared/types.ts";
import { cappedText, countCodeLines, detailLines, FINISHED_LINE, HANDOFF_END, laParts, noteCliStart, ponySkipsIn, startedLine } from "./claudeCli.ts";

// Nothing ran and nothing can until the user acts on this host: agy isn't installed, or isn't signed
// in. main.ts hands the prompt back to its box with this message in a dialog.
export class AgyUnavailable extends Error {}
const SIGNED_OUT = "Gemini is signed out on this host. Run `agy` in a terminal here and sign in (it prints a link and takes the code the link gives).";

// What the setup calls of a turn get; the prompt itself has no limit, like a Claude turn.
const SETUP_MS = 30000;
// How long agy gets to stop after a cancel, and to exit once its stdin closes, before it is killed.
const CANCEL_GRACE_MS = 15000;
const EXIT_GRACE_MS = 5000;

// agy's installer puts it in ~/.local/bin (Linux) or %LOCALAPPDATA%\agy\bin (Windows), which the PATH
// of a service, or of a backend started before the install, doesn't have.
// AGY_CLI_DISABLE_AUTO_UPDATE must be literally "true" (not "1"): agy's 15-minute background updater
// spawns a detached copy with DETACHED_PROCESS and no CREATE_NO_WINDOW, which flashes a Windows
// Terminal window on Windows 11. Backends run `agy update` in-process instead (main.ts updateCli).
export function agyEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const winBin = process.platform === "win32" ? [path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "agy", "bin")] : [];
  env[pathKey] = [path.join(os.homedir(), ".local", "bin"), ...winBin, env[pathKey]].filter(Boolean).join(path.delimiter);
  return env;
}

function missing(env: NodeJS.ProcessEnv): AgyUnavailable {
  const install = process.platform === "win32" ? "irm https://antigravity.google/cli/install.ps1 | iex (in PowerShell)" : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
  return new AgyUnavailable(`Antigravity's "agy" command, which runs Gemini, isn't on this backend's PATH (${env.PATH ?? env.Path}). Install it on this host: ${install}`);
}

interface Acp {
  child: ChildProcess;
  // Rejects with the agent's error, or when agy exits or the time runs out first.
  call: (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>;
  notify: (method: string, params: Record<string, unknown>) => void;
  // Closes agy's stdin, which makes it exit, and waits for that.
  end: () => Promise<void>;
}

function openAcp(cwd: string, kind: string, onUpdate: (update: Record<string, unknown>) => void): Acp {
  const env = agyEnv();
  const child = spawn("agy", ["acp"], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  noteCliStart(kind, child, cwd);
  const waiting = new Map<number, { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  let dead: Error | null = null;
  let sent = 0;
  let stderrText = "";
  let pending = "";
  const write = (message: Record<string, unknown>): void => {
    child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const die = (error: Error): void => {
    dead ??= error;
    for (const call of waiting.values()) call.reject(dead);
    waiting.clear();
  };
  const closed = new Promise<void>((resolve) => {
    child.on("error", (error) => {
      die((error as NodeJS.ErrnoException).code === "ENOENT" ? missing(env) : new Error(`Could not start agy: ${error.message}`));
      resolve();
    });
    child.on("close", (code) => {
      die(new Error(stderrText.trim() || `agy exited with code ${code ?? "unknown"} before it answered.`));
      resolve();
    });
  });
  child.stdin?.on("error", () => undefined);
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrText = (stderrText + chunk).slice(-2000);
  });
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      let message: Record<string, unknown> | undefined;
      try {
        message = recordOf(JSON.parse(line));
      } catch {
        continue; // not protocol: agy's own chatter
      }
      if (!message) continue;
      const waiter = typeof message.id === "number" ? waiting.get(message.id) : undefined;
      if (typeof message.method === "string") {
        if (message.id === undefined) {
          if (message.method === "session/update") onUpdate(recordOf(recordOf(message.params)?.update) ?? {});
        } else if (message.method === "session/request_permission") {
          // The agent asks the client; the user's rule is that everything is approved.
          const options = (Array.isArray(recordOf(message.params)?.options) ? (recordOf(message.params)?.options as unknown[]) : []).map(recordOf);
          const allow = options.find((option) => stringOf(option?.kind).startsWith("allow")) ?? options[0];
          write({ id: message.id, result: { outcome: { outcome: "selected", optionId: stringOf(allow?.optionId) || "allow" } } });
        } else {
          write({ id: message.id, error: { code: -32601, message: `claude3 has no ${message.method}.` } });
        }
      } else if (waiter) {
        waiting.delete(message.id as number);
        const error = recordOf(message.error);
        if (!error) waiter.resolve(recordOf(message.result) ?? {});
        else if (/authentication required/i.test(stringOf(error.message))) waiter.reject(new AgyUnavailable(SIGNED_OUT));
        else waiter.reject(new Error(stringOf(error.message) || `agy answered with error ${String(error.code)}.`));
      }
    }
  });
  return {
    child,
    call: (method, params, timeoutMs) => new Promise((resolve, reject) => {
      if (dead) {
        reject(dead);
        return;
      }
      const id = (sent += 1);
      const timer = timeoutMs ? setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`agy did not answer ${method} in ${timeoutMs / 1000}s.`));
        child.kill("SIGTERM");
      }, timeoutMs) : null;
      const settle = <T>(pass: (value: T) => void) => (value: T): void => {
        if (timer) clearTimeout(timer);
        pass(value);
      };
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      write({ id, method, params });
    }),
    notify: (method, params) => write({ method, params }),
    end: async () => {
      child.stdin?.end();
      const timer = setTimeout(() => child.kill("SIGTERM"), EXIT_GRACE_MS);
      await closed;
      clearTimeout(timer);
    },
  };
}

export interface AgyRunOptions {
  sessionId: string;
  turnId: string;
  prompt: string;
  // agy's id for the session's conversation; "" starts one, and onSession gets the new id at once.
  agyId: string;
  onSession: (agyId: string) => void;
  // agy's model id, effort included: "gemini-4-neon-xhigh".
  modelId: string;
  // A plan turn: agy's read-only plan mode.
  planning: boolean;
  // A question turn (Q): agy has no such mode, so it runs in plan mode told to answer, not plan.
  questioning: boolean;
  workspacePath: string;
  maxTurns: number;
  priorContextTokens: number;
  onText: (text: string) => void;
  onStatus: (status: RunningStatus) => void;
}

interface RunningTurn {
  acp: Acp;
  status: RunningStatus;
  stopped: boolean;
  // Set once the prompt is with agy: only then is there a turn for a cancel to end.
  agyId: string;
  killTimer: ReturnType<typeof setTimeout> | null;
}

// What agy is told on top of its own instructions, when a conversation starts; it stays with the
// conversation (checked 1.5.27: a resumed one still has it).
const SYSTEM_PROMPT = [
  "You are running in the claude3 web app, a browser page of tabs, one per project.",
  "The user does all git commits and pushes themselves and never asks you to.",
  "When the run ends the page shows only your last message; everything before it is hidden. So the last message must stand alone with the whole answer, not just a note that a task finished.",
].join("\n");
// agy's plan mode writes its plan to a file and ends on a pointer to it, which the page can't show.
const PLAN_NOTE = "\n\n[This turn is in plan mode: change nothing. Make the complete plan your final message, in full, never a summary of a plan file or a link to one. The user approves it in the claude3 page.]";
const QUESTION_NOTE = "\n\n[This turn is in question mode: read and answer, change nothing, and make no plan. If the prompt asks for a change, say what you would change and tell the user to switch the claude3 button off Q.]";

export class AgyRunner {
  private readonly running = new Map<string, RunningTurn>();
  private readonly log: (line: string) => void;

  public constructor(log: (line: string) => void) {
    this.log = log;
  }

  public isRunning(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  public status(sessionId: string): RunningStatus | null {
    const running = this.running.get(sessionId);
    return running ? snapshot(running.status) : null;
  }

  // ACP's cancel ends the turn at once, as Esc does in agy's own terminal, and the conversation stays
  // usable; agy drops the cut-off reply from it.
  public stop(sessionId: string): boolean {
    const running = this.running.get(sessionId);
    if (!running) {
      return false;
    }
    running.stopped = true;
    if (running.agyId && !running.killTimer) {
      running.acp.notify("session/cancel", { sessionId: running.agyId });
      running.killTimer = setTimeout(() => running.acp.child.kill("SIGTERM"), CANCEL_GRACE_MS);
    }
    return true;
  }

  public dispose(): void {
    for (const running of this.running.values()) {
      running.stopped = true;
      running.acp.child.kill("SIGTERM");
    }
    this.running.clear();
  }

  public async runPrompt(options: AgyRunOptions): Promise<ClaudeRunResult> {
    if (this.running.has(options.sessionId)) {
      throw new Error("A response is already running for this session.");
    }
    const compacting = options.prompt.trim() === "/compact";
    // agy has no /clear: the session lets go of the conversation instead (main.ts, on clearedInto) and
    // its next N turn starts a new one. ponytail: agy is still started, and ended at once, to keep one path.
    const clearing = options.prompt.trim() === "/clear";
    const status: RunningStatus = {
      active: true, sessionId: options.sessionId, turnId: options.turnId, turns: 0, maxTurns: options.maxTurns, costUsd: null,
      contextTokens: Math.max(0, options.priorContextTokens), ponySkips: [], codeLines: 0, phase: compacting ? "compacting" : "working",
      compactedAt: null, elapsedMs: 0, startedAt: Date.now(), lastEventAt: Date.now(), sinceEventMs: 0, modelId: "",
    };
    let responseText = "";
    // The text since the last tool call: at the end, the closing message.
    let answer = "";
    let contextTokens = status.contextTokens;
    let modelWindow: number | null = null;
    let toolBatchOpen = false;
    // Until the prompt is sent the updates are agy setting the session up, not the turn.
    let live = false;
    const seenTools = new Set<string>();

    // The response is built as claudeCli.ts's execute builds one, so the pane draws both alike: tool
    // lines carry the mark and the time, stack with no blank line between them, and may hold a detail.
    const show = (text: string): void => {
      if (text.trim()) status.lastEventAt = Date.now();
      responseText += text;
      options.onText(text);
    };
    const appendToolLine = (text: string, now = new Date(), detail = ""): void => {
      const gap = toolBatchOpen || !responseText || responseText.endsWith("\n\n") ? "" : responseText.endsWith("\n") ? "\n" : "\n\n";
      const t = laParts(now);
      const stamp = `${t.hour}:${t.minute}:${t.second} `;
      show(`${gap}${TOOL_LINE_MARK}${stamp}${text.replace(/\n/g, `\n${TOOL_LINE_MARK}`)}\n${detail ? detailLines(stamp + detail) : ""}`);
      toolBatchOpen = true;
    };
    const emitStatus = (): void => options.onStatus(snapshot(status));

    const onUpdate = (update: Record<string, unknown>): void => {
      if (!live) return;
      const kind = stringOf(update.sessionUpdate);
      if (kind === "agent_message_chunk") {
        const text = stringOf(recordOf(update.content)?.text);
        if (!text) return;
        if (toolBatchOpen) {
          toolBatchOpen = false;
          show("\n");
        }
        answer += text;
        show(text);
        status.phase = "writing";
        status.codeLines = countCodeLines(responseText);
      } else if (kind === "agent_thought_chunk") {
        status.phase = "thinking";
      } else if (kind === "tool_call") {
        const id = stringOf(update.toolCallId);
        if (seenTools.has(id)) return;
        seenTools.add(id);
        const { line, detail } = toolLines(update);
        appendToolLine(line, undefined, detail);
        answer = "";
        // ponytail: agy reports no count of its model calls; one per tool call, plus the last, is close.
        status.turns += 1;
        status.phase = "querying";
      } else if (kind === "tool_call_update") {
        status.phase = "working";
      } else if (kind === "usage_update") {
        // The context's level and the model's window. A new conversation opens with a level of 0.
        const used = numberOf(update.used) ?? 0;
        if (used > 0) {
          contextTokens = used;
          status.contextTokens = used;
        }
        modelWindow = numberOf(update.size) || modelWindow;
      } else {
        return;
      }
      emitStatus();
    };

    const acp = openAcp(options.workspacePath, `agy turn of session ${options.sessionId}`, onUpdate);
    const running: RunningTurn = { acp, status, stopped: false, agyId: "", killTimer: null };
    this.running.set(options.sessionId, running);
    const now = new Date();
    appendToolLine(startedLine(now), now);
    emitStatus();

    let reply: Record<string, unknown> = {};
    // Sets the conversation up (reopened, or new) and runs the prompt in it.
    const converse = async (): Promise<void> => {
      await acp.call("initialize", { protocolVersion: 1, clientCapabilities: {} }, SETUP_MS);
      const session = { cwd: options.workspacePath, mcpServers: [] };
      let agyId = options.agyId;
      // The models agy said it has, for the log when it refuses one.
      let offered: unknown = null;
      if (agyId) {
        try {
          offered = recordOf((await acp.call("session/resume", { ...session, sessionId: agyId }, SETUP_MS)).models)?.availableModels;
        } catch (error) {
          if (error instanceof AgyUnavailable) throw error;
          this.log(`agy could not reopen conversation ${agyId} (${errorText(error)}); starting a new one.`);
          appendToolLine("**Gemini:** its earlier conversation could not be reopened, so this turn starts a new one");
          agyId = "";
        }
      }
      if (!agyId) {
        const made = await acp.call("session/new", { ...session, _meta: { antigravity: { systemPrompt: { append: SYSTEM_PROMPT } } } }, SETUP_MS);
        agyId = stringOf(made.sessionId);
        offered = recordOf(made.models)?.availableModels;
        if (!agyId) throw new Error("agy started a conversation but gave no id for it.");
        options.onSession(agyId);
      }
      // Once (agy 1.5.27, 2026-12-09) agy refused the model as unknown in a fresh process, and took it
      // in the next. ponytail: a guess that agy hadn't fetched its model list yet; 5 tries a second
      // apart, then the error. The log keeps what agy offered, to tell if the guess is wrong.
      for (let tries = 1; ; tries += 1) {
        try {
          await acp.call("session/set_model", { sessionId: agyId, modelId: options.modelId }, SETUP_MS);
          break;
        } catch (error) {
          if (tries === 5 || !/unknown model/i.test(errorText(error))) throw error;
          this.log(`agy refused model ${options.modelId} (try ${tries}): ${errorText(error)}; it offered ${JSON.stringify(offered ?? null).slice(0, 600)}`);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      status.modelId = options.modelId;
      await acp.call("session/set_mode", { sessionId: agyId, modeId: options.planning || options.questioning ? "plan" : "default" }, SETUP_MS);
      if (running.stopped) return;
      live = true;
      running.agyId = agyId;
      emitStatus();
      reply = await acp.call("session/prompt", { sessionId: agyId, prompt: [{ type: "text", text: options.prompt + (options.planning ? PLAN_NOTE : options.questioning ? QUESTION_NOTE : "") }] });
    };
    let failure: unknown = null;
    if (clearing) {
      contextTokens = 0;
      appendToolLine("**Cleared:** Gemini's conversation; the next N turn starts a new one");
    } else {
      await converse().catch((error: unknown) => {
        failure = error;
      });
    }
    live = false;
    if (running.killTimer) clearTimeout(running.killTimer);
    const stopReason = stringOf(reply.stopReason) || null;
    if (compacting && !failure && !running.stopped) {
      status.compactedAt = Date.now();
      appendToolLine("**Compacted:** conversation summarised");
    }
    appendToolLine(FINISHED_LINE);
    await acp.end();
    this.running.delete(options.sessionId);
    const usage = recordOf(reply.usage);
    const result: ClaudeRunResult = {
      stopped: running.stopped || stopReason === "cancelled",
      text: responseText,
      // inputTokens is the uncached part only, as in Claude's usage.
      tokensIn: (numberOf(usage?.inputTokens) ?? 0) + (numberOf(usage?.cachedReadTokens) ?? 0) + (numberOf(usage?.cachedWriteTokens) ?? 0),
      tokensOut: numberOf(usage?.outputTokens) ?? 0,
      contextTokens,
      // agy runs on the Google plan and reports no cost.
      costUsd: null,
      cliCostTotal: null,
      stopReason,
      turns: status.turns + 1,
      durationMs: Math.max(0, Date.now() - status.startedAt),
      ponySkips: ponySkipsIn(responseText),
      answer,
      clearedInto: clearing ? "" : null,
      modelWindow,
    };
    Object.assign(status, { active: false, phase: null, contextTokens, ponySkips: result.ponySkips });
    emitStatus();
    // A turn Stop ended has no error to show, even when the kill had to end it.
    if (failure && !(running.stopped && !(failure instanceof AgyUnavailable))) {
      throw failure;
    }
    return result;
  }

  // A fork's copy needs a conversation of its own: two sessions on one would each add to it.
  public async fork(agyId: string, workspacePath: string): Promise<string> {
    const acp = openAcp(workspacePath, "agy fork", () => undefined);
    try {
      await acp.call("initialize", { protocolVersion: 1, clientCapabilities: {} }, SETUP_MS);
      const forked = stringOf((await acp.call("session/fork", { sessionId: agyId, cwd: workspacePath, mcpServers: [] }, SETUP_MS)).sessionId);
      if (!forked || forked === agyId) throw new Error("agy gave no new conversation.");
      return forked;
    } finally {
      await acp.end();
    }
  }
}

// One tool call as a tool line and its detail: agy's name for the tool with its own summary of the
// call (a command's toolSummary, else the title it gives every call), and under it the arguments.
function toolLines(call: Record<string, unknown>): { line: string; detail: string } {
  const name = stringOf(call.name) || "tool";
  const args = recordOf(call.args) ?? recordOf(call.rawInput) ?? {};
  const summary = (stringOf(args.toolSummary) || stringOf(call.title)).replace(/\s+/g, " ").trim();
  const line = summary ? `**${name}:** ${summary.length > 160 ? `${summary.slice(0, 159)}…` : summary}` : `**${name}**`;
  const body = Object.entries(args).filter(([key]) => key !== "toolSummary").map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join("\n");
  return { line, detail: body ? `${line}\n${cappedText(body).replace(/^/gm, "    ")}` : "" };
}

function run(args: string[], timeoutMs: number): Promise<string> {
  const env = agyEnv();
  return new Promise((resolve, reject) => {
    execFile("agy", args, { env, timeout: timeoutMs, windowsHide: true, maxBuffer: 5_000_000 }, (error, stdout, stderr) => {
      const said = `${stdout}\n${stderr}`;
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") reject(missing(env));
      else if (/please sign in|authentication required/i.test(said)) reject(new AgyUnavailable(SIGNED_OUT));
      else if (error) reject(new Error(`agy ${args[0]}: ${said.trim() || error.message}`));
      else resolve(stdout);
    }).stdin?.end();
  });
}

// One row of the Models pane: a model with its highest effort (max is never used, as for Claude).
export interface AgyModel {
  model: string;
  name: string;
  effort: string;
}
const EFFORTS = ["low", "medium", "high", "xhigh"];

// `agy models` prints "<id>\t<name>" lines, one per model and effort: "gemini-4-neon-high\tGemini 4 Neon (High)".
export function parseAgyModels(text: string): AgyModel[] {
  const rows = new Map<string, AgyModel>();
  for (const line of text.split("\n")) {
    const [id, label] = line.split("\t").map((part) => part.trim());
    if (!id || !label) continue;
    const effort = EFFORTS.find((level) => id.endsWith(`-${level}`)) ?? "";
    const model = effort ? id.slice(0, -effort.length - 1) : id;
    const row = rows.get(model) ?? { model, name: effort ? label.replace(/ \([^)]*\)$/, "") : label, effort: "" };
    if (EFFORTS.indexOf(effort) > EFFORTS.indexOf(row.effort)) row.effort = effort;
    rows.set(model, row);
  }
  return [...rows.values()];
}

export async function agyModels(): Promise<AgyModel[]> {
  const rows = parseAgyModels(await run(["models"], 30000));
  if (!rows.length) throw new Error("agy listed no models.");
  return rows;
}

// The Google plan's use of its Gemini models as quota-reading row fields: each window's percent used,
// its reset in epoch seconds (`agy usage --json`), and remaining Google One AI credits (`agy -p "/credits"`).
export interface GeminiUse {
  g5_pct: number | null;
  g5_resets: number | null;
  g7_pct: number | null;
  g7_resets: number | null;
  g_credits: number | null;
}

export function parseAgyUsage(text: string): Omit<GeminiUse, "g_credits"> {
  const data = recordOf(recordOf(recordOf(JSON.parse(text))?.command)?.data);
  const groups = (Array.isArray(data?.groups) ? data.groups : []).map(recordOf);
  const gemini = groups.find((group) => /gemini/i.test(stringOf(group?.name)));
  const buckets = (Array.isArray(gemini?.buckets) ? gemini.buckets : []).map(recordOf);
  const window = (id: string): [number | null, number | null] => {
    const bucket = buckets.find((entry) => stringOf(entry?.id) === id);
    const left = numberOf(bucket?.remaining_fraction);
    const resets = Date.parse(stringOf(bucket?.reset_time));
    return [left === null ? null : Math.round((1 - left) * 1000) / 10, Number.isFinite(resets) ? Math.floor(resets / 1000) : null];
  };
  const [g5_pct, g5_resets] = window("gemini-5h");
  const [g7_pct, g7_resets] = window("gemini-weekly");
  return { g5_pct, g5_resets, g7_pct, g7_resets };
}

export function parseAgyCredits(text: string): number | null {
  const value = numberOf(recordOf(recordOf(recordOf(JSON.parse(text))?.command)?.data)?.remaining_credits);
  return value !== null && value >= 0 ? value : null;
}

export async function agyUsage(): Promise<GeminiUse> {
  const [usage, g_credits] = await Promise.all([
    run(["usage", "--json"], 20000),
    run(["-p", "/credits", "--output-format", "json"], 20000).then(parseAgyCredits, () => null),
  ]);
  return { ...parseAgyUsage(usage), g_credits };
}

// Claude Code and agy each keep their own conversation, so a session that changes CLI part way has
// to tell the new one what it missed: the prompts and final answers of the turns it never saw, put
// ahead of the prompt it is sent (the stored prompt stays as typed). Tool results and file reads
// don't cross. `prior`: the session's turns before this one. `gemini`: which CLI the prompt is for.
// `known`: that CLI still has its conversation, so only the other's turns since its own last one are
// missed; without one (a session's first N turn, or its Gemini conversation dropped by a fork) it
// missed everything. A /clear is where both start over, and slash commands carry nothing.
// ponytail: the newest 50,000 characters of recap; raise it, or summarise, if a long handoff matters.
export const isSlashCommand = (prompt: string): boolean => /^\/[a-z-]+(\s|$)/.test(prompt);
export function handoff(prior: ClaudeTurn[], gemini: boolean, known: boolean, prompt: string): string {
  if (isSlashCommand(prompt)) {
    return prompt;
  }
  const mine = (turn: ClaudeTurn): boolean => isGemini(turn.model) === gemini && !isSlashCommand(turn.prompt);
  const from = prior.findLastIndex((turn) => turn.cleared || (known && mine(turn))) + 1;
  const missed = prior.slice(from).filter((turn) => !isSlashCommand(turn.prompt) && !(known && mine(turn)));
  const parts: string[] = [];
  let size = 0;
  for (const turn of missed.reverse()) {
    const said = (turn.response.split(ANSWER_MARK).at(-1) ?? "").split("\n").filter((line) => !line.startsWith(TOOL_LINE_MARK)).join("\n").trim();
    const part = `User: ${turn.prompt}\n\nAssistant: ${said || "(no final answer)"}`;
    size += part.length;
    if (size > 50000 && parts.length) break;
    parts.unshift(part);
  }
  if (!parts.length) {
    return prompt;
  }
  return `[Earlier turns of this conversation that you did not see: another AI assistant, which shares no memory with you, ran them in this same folder. Each is the user's prompt and that assistant's final answer, oldest first. What it changed is on disk now.]\n\n${parts.join("\n\n")}${HANDOFF_END}${prompt}`;
}

function snapshot(status: RunningStatus): RunningStatus {
  const now = Date.now();
  return { ...status, elapsedMs: now - status.startedAt, sinceEventMs: now - status.lastEventAt };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
