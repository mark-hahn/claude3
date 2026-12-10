// Reads this host's local ~/.tokeneconomizer state directly from disk: monthly accumulated
// activity & savings counters (UTC YYYY-MM, resetting each month) plus persistent learned state
// (micro-skills, pruned/proposed tools, loop-guard envelope) per repository and agent.
// When tools are pruned on Claude Code, caches one background `te toolprune measure` probe per
// unique pruned tool set so tool pruning reports measured prompt tokens saved.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TokenEconomizerRepo, TokenEconomizerSummary, TokenEconomizerTotals } from "../shared/types.ts";

const PRUNE_AGENTS = new Set(["claude", "codex", "copilot"]);
const AGENT_MARKERS = ["ledger.jsonl", "sessions", "injection.json", "untool.json", "untool_applied.json", "envelope.json", "folded.json"];
const AGGR_PRESETS: Record<string, { minSamples: number; pct: number; margin: number }> = {
  conservative: { minSamples: 7, pct: 90, margin: 1.5 },
  default: { minSamples: 5, pct: 90, margin: 1.25 },
  aggressive: { minSamples: 3, pct: 90, margin: 1.0 },
};
const MEASURE_FILE = "claude3-prune-measure.json";
const MEASURE_RETRY_MS = 60 * 60 * 1000;

type Obj = Record<string, unknown>;
type MeasureEntry = { savedPerRequest: number; fullTokens: number; leanTokens: number; measuredAt: number };

const measureInFlight = new Set<string>();
const measureFailedAt = new Map<string, number>();

const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function readJson(file: string): Obj | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Obj) : null;
  } catch {
    return null;
  }
}

function readJsonLines(file: string): Obj[] {
  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: Obj[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) out.push(parsed as Obj);
    } catch {
      // Ignore partial or malformed lines.
    }
  }
  return out;
}

function listDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

export function emptyTotals(): TokenEconomizerTotals {
  return {
    sessions: 0, activeSessions: 0, importedSessions: 0,
    overheadTokens: 0, proposerTokens: 0, proposerRuns: 0, judgeTokens: 0, judgeCalls: 0, otherOverheadTokens: 0,
    injectedSessions: 0, injectedTokens: 0,
    prunedSessions: 0, prunedRequests: 0, prunedToolRequests: 0, savedTokens: 0,
    nudges: 0, aborts: 0,
  };
}

function addTotals(dst: TokenEconomizerTotals, src: TokenEconomizerTotals): void {
  dst.sessions += src.sessions;
  dst.activeSessions += src.activeSessions;
  dst.importedSessions += src.importedSessions;
  dst.overheadTokens += src.overheadTokens;
  dst.proposerTokens += src.proposerTokens;
  dst.proposerRuns += src.proposerRuns;
  dst.judgeTokens += src.judgeTokens;
  dst.judgeCalls += src.judgeCalls;
  dst.otherOverheadTokens += src.otherOverheadTokens;
  dst.injectedSessions += src.injectedSessions;
  dst.injectedTokens += src.injectedTokens;
  dst.prunedSessions += src.prunedSessions;
  dst.prunedRequests += src.prunedRequests;
  dst.prunedToolRequests += src.prunedToolRequests;
  dst.savedTokens += src.savedTokens;
  dst.nudges += src.nudges;
  dst.aborts += src.aborts;
}

function parseMonth(month: string, now = new Date()): { key: string; startSec: number; endSec: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(month.trim());
  const y = match ? Number(match[1]) : now.getUTCFullYear();
  const m = match ? Number(match[2]) : now.getUTCMonth() + 1;
  const valid = Number.isInteger(y) && Number.isInteger(m) && m >= 1 && m <= 12;
  const year = valid ? y : now.getUTCFullYear();
  const mon = valid ? m : now.getUTCMonth() + 1;
  return {
    key: `${String(year).padStart(4, "0")}-${String(mon).padStart(2, "0")}`,
    startSec: Date.UTC(year, mon - 1, 1) / 1000,
    endSec: Date.UTC(year, mon, 1) / 1000,
  };
}

const monthOfSec = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 7);

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0]!;
  const i = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(i);
  if (lo + 1 >= sorted.length) return sorted[sorted.length - 1]!;
  return sorted[lo]! + (i - lo) * (sorted[lo + 1]! - sorted[lo]!);
}

// Matches tokeneconomizer/plugin/denylist.py's applied_by_path / kept_by_path union across checkouts.
function unionTools(doc: Obj | null, field: "by_path" | "kept"): string[] {
  if (!doc) return [];
  const set = new Set<string>();
  const map = obj(doc[field]);
  for (const list of Object.values(map)) for (const t of strs(list)) set.add(t);
  if (field === "by_path") for (const t of strs(doc.tools)) set.add(t);
  return [...set].sort();
}

function overheadSum(oh: Obj): number {
  return num(oh.optimizer_tokens) + num(oh.spiral_judge_tokens) + num(oh.spiral_nudge_writer_tokens)
    + num(oh.untool_classify_tokens) + num(oh.untool_judge_tokens) + num(oh.codex_untool_adapt_tokens);
}

// A 0-prompt, 0-token, 0-action record (e.g. a CLI probe or aborted start with "transcript unreadable")
// has nothing to learn from or save on; skip it so it doesn't clutter the summary.
function isPhantomSession(rec: Obj): boolean {
  return num(rec.prompts) === 0
    && num(rec.requests) === 0
    && num(rec.turns) === 0
    && num(rec.effective_tokens) === 0
    && num(rec.input_tokens) === 0
    && num(rec.output_tokens) === 0
    && num(rec.injected_chars) === 0
    && num(rec.nudges) === 0
    && num(rec.aborts) === 0
    && strs(rec.untool_applied).length === 0
    && overheadSum(obj(rec.overhead)) === 0;
}

function repoHasData(r: TokenEconomizerRepo): boolean {
  const m = r.month;
  return m.sessions > 0 || m.activeSessions > 0 || m.importedSessions > 0
    || m.overheadTokens > 0 || m.savedTokens > 0
    || m.injectedSessions > 0 || m.prunedSessions > 0 || m.nudges > 0 || m.aborts > 0
    || r.microskills.activeFacts > 0 || r.microskills.formingFacts > 0 || r.microskills.sessionsLearned > 0
    || r.toolprune.applied.length > 0 || r.toolprune.proposed.length > 0 || r.toolprune.pending.length > 0
    || r.toolprune.kept.length > 0 || r.toolprune.topUnused.length > 0 || r.toolprune.sessionsObserved > 0
    || r.loopguard.greenTurns > 0;
}

function addOverhead(dst: TokenEconomizerTotals, oh: Obj): void {
  const proposer = num(oh.optimizer_tokens);
  const judge = num(oh.spiral_judge_tokens) + num(oh.spiral_nudge_writer_tokens);
  const other = num(oh.untool_classify_tokens) + num(oh.untool_judge_tokens) + num(oh.codex_untool_adapt_tokens);
  if (proposer > 0) dst.proposerRuns += 1;
  if (judge > 0) dst.judgeCalls += 1;
  dst.proposerTokens += proposer;
  dst.judgeTokens += judge;
  dst.otherOverheadTokens += other;
  dst.overheadTokens += proposer + judge + other;
}

function readMeasures(root: string): Record<string, MeasureEntry> {
  const doc = readJson(path.join(root, MEASURE_FILE));
  if (!doc) return {};
  const out: Record<string, MeasureEntry> = {};
  for (const [k, v] of Object.entries(doc)) {
    const m = obj(v);
    if (typeof m.savedPerRequest === "number" && Number.isFinite(m.savedPerRequest)) {
      out[k] = {
        savedPerRequest: Math.max(0, Math.round(m.savedPerRequest)),
        fullTokens: num(m.fullTokens),
        leanTokens: num(m.leanTokens),
        measuredAt: num(m.measuredAt),
      };
    }
  }
  return out;
}

function saveMeasure(root: string, key: string, entry: MeasureEntry): void {
  const file = path.join(root, MEASURE_FILE);
  const current = readMeasures(root);
  current[key] = entry;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

// Runs `te --host claude toolprune measure <tools...>` once in the background per unique pruned
// tool set and caches `saved_per_request` in ~/.tokeneconomizer/claude3-prune-measure.json.
function triggerMeasure(root: string, tools: string[], env: NodeJS.ProcessEnv): boolean {
  const sorted = [...new Set(tools)].sort();
  if (!sorted.length) return false;
  const key = sorted.join(",");
  const flightKey = `${root}::${key}`;
  if (measureInFlight.has(flightKey)) return true;
  const failed = measureFailedAt.get(flightKey) ?? 0;
  if (failed && Date.now() - failed < MEASURE_RETRY_MS) return false;
  const bootstrap = path.join(root, "src", "plugin", "scripts", "te_bootstrap.py");
  if (!fs.existsSync(bootstrap)) return false;

  measureInFlight.add(flightKey);
  const py = process.platform === "win32" ? "python" : "python3";
  execFile(
    py,
    ["-X", "utf8", bootstrap, "cli", "--host", "claude", "toolprune", "measure", ...sorted],
    { env: { ...env, PYTHONUTF8: "1" }, timeout: 120_000, maxBuffer: 1024 * 1024, windowsHide: true },
    (err, stdout) => {
      measureInFlight.delete(flightKey);
      if (err) {
        measureFailedAt.set(flightKey, Date.now());
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as Obj;
        if (typeof parsed.saved_per_request === "number" && Number.isFinite(parsed.saved_per_request)) {
          saveMeasure(root, key, {
            savedPerRequest: Math.max(0, Math.round(parsed.saved_per_request)),
            fullTokens: num(parsed.prompt_tokens_full),
            leanTokens: num(parsed.prompt_tokens_lean),
            measuredAt: Date.now(),
          });
          measureFailedAt.delete(flightKey);
          return;
        }
      } catch {
        // Non-JSON reply -> cool down before retrying.
      }
      measureFailedAt.set(flightKey, Date.now());
    },
  );
  return true;
}

function readErrors(root: string): { count: number; last: string } {
  const file = path.join(root, "errors.log");
  try {
    const stat = fs.statSync(file);
    if (!stat.size) return { count: 0, last: "" };
    const cap = 65536;
    const fd = fs.openSync(file, "r");
    try {
      const len = Math.min(stat.size, cap);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, stat.size - len);
      const text = buf.toString("utf8");
      const entries = text.split(/^--- /m).filter((part) => part.trim());
      const lastBlock = entries[entries.length - 1] ?? "";
      const lastLine = lastBlock.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] ?? "";
      return { count: entries.length, last: lastLine.slice(0, 160) };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { count: 0, last: "" };
  }
}

function readConfig(globalCfg: Obj | null, repoCfg?: Obj | null): TokenEconomizerSummary["config"] & { aggr: string; thresholds: Obj } {
  const pick = (k: string, old?: string): unknown => {
    for (const src of [repoCfg, globalCfg]) {
      if (!src) continue;
      if (k in src && src[k] !== undefined && src[k] !== null) return src[k];
      if (old && old in src && src[old] !== undefined && src[old] !== null) return src[old];
    }
    return undefined;
  };
  const enabledVal = pick("enabled");
  return {
    enabled: enabledVal === undefined ? true : Boolean(enabledVal),
    microskills: str(pick("microskills", "inject")) || "off",
    toolprune: str(pick("toolprune", "untool")) || "auto",
    loopguard: str(pick("loopguard", "spiral")) || "nudge",
    repomap: str(pick("repomap")) || "off",
    historyImport: Boolean(pick("history_import")),
    shadow: Boolean(pick("shadow")),
    aggr: str(pick("loopguard_aggr", "spiral_aggr")) || "default",
    thresholds: obj(pick("loopguard_thresholds", "spiral_thresholds")),
  };
}

export function readTokenEconomizer(
  month = "",
  root = process.env.TOKENECONOMIZER_HOME || path.join(os.homedir(), ".tokeneconomizer"),
  now = new Date(),
  options?: { measureEnv?: NodeJS.ProcessEnv },
): TokenEconomizerSummary {
  const { key: monthKey, startSec, endSec } = parseMonth(month, now);
  const installed = fs.existsSync(root);
  const globalCfg = installed ? readJson(path.join(root, "config.json")) : null;
  const cfg = readConfig(globalCfg);
  const totals = emptyTotals();
  const catalogs: TokenEconomizerSummary["catalogs"] = {};
  const paused: TokenEconomizerSummary["paused"] = {};
  const repos: TokenEconomizerRepo[] = [];
  let earliestMonth: string | null = null;
  const noteMonth = (sec: number): void => {
    if (sec <= 0) return;
    const m = monthOfSec(sec);
    if (!earliestMonth || m < earliestMonth) earliestMonth = m;
  };

  if (!installed) {
    return {
      installed: false,
      month: monthKey,
      earliestMonth: null,
      config: { enabled: cfg.enabled, microskills: cfg.microskills, toolprune: cfg.toolprune, loopguard: cfg.loopguard, repomap: cfg.repomap, historyImport: cfg.historyImport, shadow: cfg.shadow },
      catalogs, paused, errors: { count: 0, last: "" }, totals, repos,
    };
  }

  const measures = readMeasures(root);

  for (const agent of listDirs(path.join(root, "hosts"))) {
    const cat = readJson(path.join(root, "hosts", agent, "catalog.json"));
    if (cat) {
      const tools = strs(cat.tools);
      const version = str(cat.claude_code_version) || str(cat.copilot_version) || null;
      const probedAt = num(cat.probed_at) > 0 ? Math.round(num(cat.probed_at) * 1000) : null;
      catalogs[agent] = { tools: tools.length, version, probedAt };
    }
    const pause = readJson(path.join(root, "hosts", agent, "sidecall.json"));
    if (pause && num(pause.at) > 0) {
      paused[agent] = { at: Math.round(num(pause.at) * 1000), reason: str(pause.reason) };
    }
  }

  const reposDir = path.join(root, "repos");
  for (const key of listDirs(reposDir)) {
    const repoDir = path.join(reposDir, key);
    const repoDoc = readJson(path.join(repoDir, "repo.json"));
    const repoCfg = readJson(path.join(repoDir, "config.json"));
    const effCfg = readConfig(globalCfg, repoCfg);
    const preset = AGGR_PRESETS[effCfg.aggr] ?? AGGR_PRESETS.default!;
    const minSamples = num(effCfg.thresholds.envelope_min_samples) || preset.minSamples;
    const pct = num(effCfg.thresholds.envelope_pct) || preset.pct;
    const margin = num(effCfg.thresholds.envelope_margin) || preset.margin;

    for (const agent of listDirs(repoDir)) {
      if (agent.startsWith(".") || agent.startsWith("premerge-")) continue;
      const agentDir = path.join(repoDir, agent);
      if (!AGENT_MARKERS.some((marker) => fs.existsSync(path.join(agentDir, marker)))) continue;

      // Read persistent tool-pruning state first so ledger sessions can price omitted tools from cached measure.
      const unt = readJson(path.join(agentDir, "untool.json"));
      const appliedDoc = readJson(path.join(agentDir, "untool_applied.json"));
      const applied = unionTools(appliedDoc, "by_path");
      const kept = unionTools(appliedDoc, "kept");
      const excluded = new Set([...applied, ...kept]);
      const proposed = strs(unt?.proposal).filter((t) => !excluded.has(t));
      const pending = strs(obj(unt?.auto_pending).items).filter((t) => !excluded.has(t));
      const usedSet = new Set(strs(unt?.used_tools));
      const streaks = obj(unt?.streaks);
      const promptStreaks = obj(unt?.prompt_streaks);
      const topUnused = Object.entries(streaks)
        .filter(([tool, s]) => num(s) > 0 && !usedSet.has(tool) && !excluded.has(tool))
        .map(([tool, s]) => ({ tool, sessions: num(s), prompts: num(promptStreaks[tool]) || num(s) }))
        .sort((a, b) => b.sessions - a.sessions || b.prompts - a.prompts || a.tool.localeCompare(b.tool))
        .slice(0, 6);

      const appliedKey = applied.join(",");
      const currentMeasure = appliedKey ? measures[appliedKey] ?? null : null;
      let measuring = false;
      if (agent === "claude" && applied.length > 0 && !currentMeasure) {
        if (options?.measureEnv) measuring = triggerMeasure(root, applied, options.measureEnv);
        else measuring = measureInFlight.has(`${root}::${appliedKey}`);
      }

      const mTotals = emptyTotals();
      let lastAt = 0;
      let ledgerLabel = "";

      for (const rec of readJsonLines(path.join(agentDir, "ledger.jsonl"))) {
        const kind = str(rec.kind);
        if (kind === "session") {
          if (!ledgerLabel && str(rec.repo)) ledgerLabel = str(rec.repo);
          if (rec.imported === true) {
            mTotals.importedSessions += 1;
            continue;
          }
          if (isPhantomSession(rec)) continue;
          const ts = num(rec.ended) || num(rec.folded_at) || num(rec.started);
          noteMonth(ts);
          if (ts * 1000 > lastAt) lastAt = Math.round(ts * 1000);
          if (ts < startSec || ts >= endSec) continue;

          mTotals.sessions += 1;
          const reqs = num(rec.requests);
          addOverhead(mTotals, obj(rec.overhead));
          const injChars = num(rec.injected_chars);
          if (injChars > 0) {
            mTotals.injectedSessions += 1;
            mTotals.injectedTokens += Math.round(injChars / 4);
          }
          const appliedInSession = [...new Set(strs(rec.untool_applied))].sort();
          if (appliedInSession.length > 0) {
            mTotals.prunedSessions += 1;
            mTotals.prunedRequests += reqs;
            mTotals.prunedToolRequests += reqs * appliedInSession.length;
            const exact = measures[appliedInSession.join(",")];
            if (exact) {
              mTotals.savedTokens += exact.savedPerRequest * reqs;
            } else if (currentMeasure && applied.length > 0) {
              mTotals.savedTokens += Math.round((currentMeasure.savedPerRequest * appliedInSession.length) / applied.length) * reqs;
            }
          }
          mTotals.nudges += num(rec.nudges);
          mTotals.aborts += num(rec.aborts);
        } else if (kind === "overhead") {
          const ts = num(rec.at);
          noteMonth(ts);
          if (ts * 1000 > lastAt) lastAt = Math.round(ts * 1000);
          if (ts < startSec || ts >= endSec) continue;
          addOverhead(mTotals, obj(rec.overhead));
        }
      }

      // Count active (unfolded) sessions started in the selected month.
      const folded = readJson(path.join(agentDir, "folded.json")) ?? {};
      const sessionsDir = path.join(agentDir, "sessions");
      try {
        for (const name of fs.readdirSync(sessionsDir)) {
          if (!name.endsWith(".json")) continue;
          const sid = name.slice(0, -5);
          if (Object.hasOwn(folded, sid)) continue;
          const full = path.join(sessionsDir, name);
          const doc = readJson(full);
          const ts = num(doc?.ended) || num(doc?.started) || (fs.statSync(full).mtimeMs / 1000);
          noteMonth(ts);
          if (ts * 1000 > lastAt) lastAt = Math.round(ts * 1000);
          if (ts >= startSec && ts < endSec) mTotals.activeSessions += 1;
        }
      } catch {
        // No sessions dir yet.
      }

      // Persistent micro-skills state.
      const inj = readJson(path.join(agentDir, "injection.json"));
      const rendered = str(inj?.rendered);
      const facts = rendered.split(/\r?\n/).filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim()).filter(Boolean);
      let formingFacts = 0;
      for (const [fid, meta] of Object.entries(obj(inj?.facts))) {
        if (fid.startsWith("_")) continue;
        const m = obj(meta);
        const state = str(m.state);
        if (state && !m.inject && state !== "retired" && state !== "forgotten") formingFacts += 1;
      }
      if (inj && num(inj.updated) * 1000 > lastAt) lastAt = Math.round(num(inj.updated) * 1000);
      if (unt && num(unt.updated) * 1000 > lastAt) lastAt = Math.round(num(unt.updated) * 1000);

      // Persistent loop-guard envelope.
      const envDoc = readJson(path.join(agentDir, "envelope.json"));
      const resolvedTurns = Array.isArray(envDoc?.resolved_turns) ? envDoc.resolved_turns.map(num).filter((n) => n > 0) : [];
      const rawEnv = resolvedTurns.length >= minSamples ? percentile(resolvedTurns, pct) : null;
      const envelope = rawEnv !== null ? Math.round(rawEnv * margin) : null;

      const label = str(repoDoc?.label) || ledgerLabel || key.replace(/-[0-9a-f]{10}$/, "");
      const repoEntry: TokenEconomizerRepo = {
        key,
        label,
        agent,
        lastAt,
        month: mTotals,
        microskills: {
          activeFacts: facts.length,
          formingFacts,
          injectedTokens: Math.round(rendered.length / 4),
          sessionsLearned: num(inj?.sessions),
          facts,
        },
        toolprune: {
          supported: PRUNE_AGENTS.has(agent),
          applied,
          proposed,
          pending,
          kept,
          usedCount: usedSet.size,
          catalogCount: strs(unt?.catalog_tools).length || catalogs[agent]?.tools || 0,
          sessionsObserved: num(unt?.sessions),
          promptsObserved: num(unt?.prompts),
          topUnused,
          savedPerRequest: currentMeasure ? currentMeasure.savedPerRequest : null,
          measuring,
        },
        loopguard: {
          envelope,
          greenTurns: resolvedTurns.length,
          minSamples,
        },
      };
      addTotals(totals, mTotals);
      if (repoHasData(repoEntry)) repos.push(repoEntry);
    }
  }

  repos.sort((a, b) => b.month.savedTokens - a.month.savedTokens || b.lastAt - a.lastAt || a.label.localeCompare(b.label) || a.agent.localeCompare(b.agent));
  return {
    installed: true,
    month: monthKey,
    earliestMonth,
    config: { enabled: cfg.enabled, microskills: cfg.microskills, toolprune: cfg.toolprune, loopguard: cfg.loopguard, repomap: cfg.repomap, historyImport: cfg.historyImport, shadow: cfg.shadow },
    catalogs,
    paused,
    errors: readErrors(root),
    totals,
    repos,
  };
}
