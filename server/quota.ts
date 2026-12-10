// claude2's QuotaService (src/quota.ts), ported nearly verbatim for the Settings pane's Quotas tab.
// Left out: claude2's footer alert (main.ts's sendQuota sends every reading to the footers instead)
// and claude2's Windows-side VS Code storage; the local history and meta files live in ~/.claude3 instead. The stats server
// (claude-stats/server.mjs, STATS_URL) holds the account's one history and the lease, for every backend.
import { spawn } from "child_process";
import { watchFile } from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { STATS_URL } from "../shared/config.ts";
import type { GeminiUse } from "./agy.ts";
import { childEnv, noteCliStart } from "./claudeCli.ts";

// The g fields are the Google plan's Gemini windows (5h, 7d), from agy on the host that took the
// reading: null where agy is missing or signed out. claude-stats keeps rows whole, so it needn't know them.
export interface QuotaReadingRow extends GeminiUse {
  at: number;
  five_pct: number | null;
  five_resets: number | null;
  seven_pct: number | null;
  seven_resets: number | null;
  fable_pct: number | null;
  fable_resets: number | null;
  spent_usd: number | null;
  limit_usd: number | null;
}

export interface QuotaWindowState {
  key: "five" | "seven" | "model";
  label: string;
  pct: number | null;
  resetsAt: number | null;
}

export interface QuotaState {
  at: number | null;
  available: boolean;
  subscription: string | null;
  credits: { enabled: boolean; spentUsd: number | null; limitUsd: number | null } | null;
  windows: QuotaWindowState[];
  // Kept out of windows, which hold Claude's in a fixed order; sendQuota sends its two windows to the page beside them.
  gemini?: GeminiUse | null;
  error: string | null;
  pausedUntil: number | null;
}

export interface QuotaHistoryPayload {
  readAt: number | null;
  rows: QuotaReadingRow[];
  state: QuotaState;
}

const usageUrl = "https://api.anthropic.com/api/oauth/usage";
const oneMinuteMs = 60 * 1000;
const fifteenMinutesMs = 15 * 60 * 1000;
// The reading before a window resets (armFinalReading): first tried 2 minutes ahead, retried every
// 35s (just past the stats server's 30s hold on a claim) until one lands, and abandoned 10s from the reset.
const finalReadingLeadMs = 2 * 60 * 1000;
const finalRetryMs = 35 * 1000;
const finalGiveUpMs = 10 * 1000;
// The endpoint rate-limits the whole account (ten calls in five minutes draws a 429), so the stats
// server's lease shares one reading across every backend and window. Every backend asks `due` every
// 30s and reads once the newest reading is leaseMs old, so the graphs never fall more than about
// five minutes behind, pane open or not. Readings are also taken when a Quotas pane opens, at a
// turn's end, on Update, and just before a window resets (armFinalReading).
// claude-stats' quotaFreshMs: the lease refuses a reading sooner than this after the last.
const leaseMs = 4.5 * 60 * 1000;
const fetchTimeoutMs = 5000;
const SIGNED_OUT = "Claude is signed out on this host";
const sharedTimeoutMs = 3000;

interface HttpJsonResponse {
  statusCode: number;
  retryAfter: string | undefined;
  body: unknown;
  rawBody: string;
}

// claude2's pluginStats httpJson: null rather than a throw when the stats server is out.
export async function httpJson(method: string, urlPath: string, body: unknown, timeoutMs: number, log: (line: string) => void): Promise<Record<string, unknown> | null> {
  const fail = (reason: string): null => {
    log(`stats server: ${method} ${urlPath} failed — ${reason}`);
    return null;
  };
  try {
    const response = await fetch(`${STATS_URL}${urlPath}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (response.status !== 200) {
      return fail(`HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return fail(`unparseable body (${text.length} bytes): ${text.slice(0, 200)}`);
    }
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return fail(`no response in ${timeoutMs}ms`);
    }
    const cause = (error as { cause?: NodeJS.ErrnoException }).cause;
    return fail(cause?.code ? `${cause.code} ${cause.message}` : String(error instanceof Error ? error.message : error));
  }
}

// Every month's Git changes check total (the API-key spend claude2 recorded; nothing in claude3 adds to it), keyed YYYY-MM. Null when the server can't be reached.
export async function checkCosts(log: (line: string) => void): Promise<Record<string, { usd: number; count: number }> | null> {
  const reply = await httpJson("GET", "/checks", undefined, 3000, log);
  return reply && typeof reply.months === "object" && reply.months !== null ? reply.months as Record<string, { usd: number; count: number }> : null;
}

// The tv project's Speechmatics spend for a month (YYYY-MM, Los Angeles), which the stats server
// reads from tv-srvr; rescan skips the server's hourly copy.
export async function speechmaticsCost(month: string, rescan: boolean, log: (line: string) => void): Promise<{ usd: number; hrs: number; at: number | null; error: boolean } | null> {
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`bad month ${JSON.stringify(month)}`);
  }
  const reply = await httpJson("GET", `/speechmatics/${month}${rescan ? "?rescan=1" : ""}`, undefined, 30000, log);
  return reply && typeof reply.usd === "number" && typeof reply.hrs === "number"
    ? { usd: reply.usd, hrs: reply.hrs, at: typeof reply.at === "number" ? reply.at : null, error: reply.error === true }
    : null;
}

export class QuotaService {
  private state: QuotaState = emptyState(null);
  private readings: QuotaReadingRow[] = [];
  private loaded = false;
  private inFlight: Promise<QuotaState> | null = null;
  private probeInFlight: Promise<void> | null = null;
  private lastReadAt = 0;
  // When this backend last went to the endpoint, so `due` retries a failed reading every 2 minutes, not every 30s.
  private triedAt = 0;
  private lastFailureReason: string | null = null;
  private pausedUntil = 0;
  private finalReadingFor = 0;
  private rateLimitedAt = 0;
  private finalReadingTimer: NodeJS.Timeout | undefined;
  private readonly dir: string;
  private readonly cwd: string;
  private readonly log: (line: string) => void;
  // Gemini's use, asked of this host's agy with each reading (agy.ts's agyUsage); none in the self-check.
  private readonly gemini: (() => Promise<GeminiUse>) | undefined;
  private lastGeminiFailure = "";

  public constructor(dir: string, cwd: string, log: (line: string) => void, gemini?: () => Promise<GeminiUse>) {
    this.dir = dir;
    this.cwd = cwd;
    this.log = log;
    this.gemini = gemini;
  }

  public async history(force: boolean): Promise<QuotaHistoryPayload> {
    await this.ensureLoaded();
    await this.read(force);
    return this.payload();
  }

  // An open Quotas pane asks every 30s so the panes of every window match. Never calls the usage
  // endpoint. Null when the pane already shows this reading and message.
  public async shared(paneReadAt: number, paneError: string): Promise<QuotaHistoryPayload | null> {
    await this.ensureLoaded();
    const meta = await httpJson("GET", "/quota/meta", undefined, sharedTimeoutMs, this.log);
    if (meta === null || (numberOf(meta.readAt) ?? 0) > this.lastReadAt || (numberOf(meta.pausedUntil) ?? 0) > this.pausedUntil) {
      await this.adoptShared();
    }
    if (this.pausedUntil > Date.now()) {
      this.state = { ...this.state, pausedUntil: this.pausedUntil, error: rateLimitedMessage(this.pausedUntil) };
    }
    const payload = this.payload();
    return (payload.readAt ?? 0) === paneReadAt && (payload.state.error ?? "") === paneError ? null : payload;
  }

  // The backends' 30s timer: true when the stats server holds a reading this backend hasn't sent its
  // pages, or the newest reading is old enough for the lease to allow the next. Never during a 429
  // pause. With the stats server out it falls back on this backend's own last reading, and the
  // failure is logged by that reading every few minutes rather than here every 30s.
  public async due(): Promise<boolean> {
    await this.ensureLoaded();
    const meta = await httpJson("GET", "/quota/meta", undefined, sharedTimeoutMs, () => {});
    const sharedAt = numberOf(meta?.readAt) ?? 0;
    const paused = Math.max(numberOf(meta?.pausedUntil) ?? 0, this.pausedUntil) > Date.now();
    return sharedAt > this.lastReadAt || (!paused && Date.now() - Math.max(sharedAt, this.lastReadAt) >= leaseMs && Date.now() - this.triedAt >= 2 * oneMinuteMs);
  }

  private payload(): QuotaHistoryPayload {
    return { readAt: this.lastReadAt || null, rows: [...this.readings].sort((left, right) => left.at - right.at), state: this.state };
  }

  public async read(force: boolean, why = force ? "Update" : "lease won", final = false): Promise<QuotaState> {
    await this.ensureLoaded();
    await this.adoptShared();
    if (!force && this.lastReadAt && Date.now() - this.lastReadAt < oneMinuteMs) {
      return this.state;
    }
    if (this.inFlight) {
      if (!force) {
        return await this.inFlight;
      }
      await this.inFlight;
    }
    this.inFlight = this.takeReading(force, why, final).finally(() => {
      this.inFlight = null;
    });
    return await this.inFlight;
  }

  private async takeReading(force: boolean, why: string, final: boolean): Promise<QuotaState> {
    const now = Date.now();
    // Update (force) always tries the endpoint; a reading that succeeds ends the pause for everyone.
    // The reading before a window resets (final) tries through a pause too: after the reset the value is gone.
    if ((!force && !final && this.pausedUntil > now) || !(await this.claim(force, final))) {
      const paused = this.pausedUntil > now;
      this.state = { ...this.state, pausedUntil: this.pausedUntil || null, error: paused ? rateLimitedMessage(this.pausedUntil) : this.state.error };
      return this.state;
    }
    this.triedAt = now;
    try {
      const credentials = await this.credentials();
      if (credentials.expiresAt !== null && credentials.expiresAt <= now) {
        await this.probeQuotaRefresh();
      }
      const state = await this.fetchUsageAfterRefresh(why);
      state.gemini = await this.geminiUse();
      this.state = state;
      this.armFinalReading();
      this.lastReadAt = state.at ?? Date.now();
      this.lastFailureReason = null;
      this.pausedUntil = 0;
      await this.recordReading(state);
      await this.writeSharedMeta();
      return this.state;
    } catch (error) {
      this.noteFailure(error);
      this.state = { ...this.state, available: this.lastReadAt > 0, error: errorMessage(error), pausedUntil: this.pausedUntil || null };
      if (this.pausedUntil > Date.now()) {
        await this.sharePause();
      }
      return this.state;
    }
  }

  private async fetchUsageAfterRefresh(why: string, retried = false): Promise<QuotaState> {
    const credentials = await this.credentials();
    // One line per call, so the run-up to a 429 can be counted in the log.
    this.log(`quota: calling usage endpoint (${retried ? "retry after 401" : why})`);
    const response = await getJson(credentials.accessToken);
    if (response.statusCode === 429) {
      // Capped: the endpoint has asked for 8-11 hour waits yet answered fine within the hour.
      this.pausedUntil = Math.min(retryAfterMs(response.retryAfter), Date.now() + fifteenMinutesMs);
      this.rateLimitedAt = Date.now();
      this.log(`quota: 429 from usage endpoint, retry-after ${response.retryAfter ?? "(none)"}, pausing until ${new Date(this.pausedUntil).toLocaleTimeString()}: ${response.rawBody.slice(0, 300)}`);
      throw new Error(rateLimitedMessage(this.pausedUntil));
    }
    if (response.statusCode === 401 && !retried) {
      await this.probeQuotaRefresh();
      return await this.fetchUsageAfterRefresh(why, true);
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(`Claude usage endpoint returned ${response.statusCode}: ${response.rawBody.slice(0, 200)}`);
    }
    return reshapeUsage(response.body, Date.now());
  }

  // Each model's context window (id -> max_input_tokens) from the Models API, called with the CLI's own
  // OAuth token, refreshed the same way the usage read refreshes it.
  public async modelLimits(): Promise<Record<string, number>> {
    const { expiresAt } = await this.credentials();
    if (expiresAt !== null && expiresAt <= Date.now()) await this.probeQuotaRefresh();
    let response = await getModels((await this.credentials()).accessToken);
    if (response.status === 401) {
      await this.probeQuotaRefresh();
      response = await getModels((await this.credentials()).accessToken);
    }
    if (!response.ok) throw new Error(`Models API returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
    const body = (await response.json()) as { data?: { id?: string; max_input_tokens?: number }[] };
    return Object.fromEntries((body.data ?? []).flatMap((model) => (model.id && model.max_input_tokens ? [[model.id, model.max_input_tokens]] : [])));
  }

  // ponytail: no reading before a Gemini window resets; its last regular one, at most 5 minutes old, stands.
  private async geminiUse(): Promise<GeminiUse | null> {
    try {
      const use = await this.gemini?.();
      this.lastGeminiFailure = "";
      return use ?? null;
    } catch (error) {
      // Logged once per cause: a host where agy is not signed in fails every reading.
      const reason = errorMessage(error);
      if (reason !== this.lastGeminiFailure) {
        this.lastGeminiFailure = reason;
        this.log(`Gemini quota read failed: ${reason}`);
      }
      return null;
    }
  }

  // Read from the file each time, so a sign-in shows at once; main.ts raises the page's Re-Auth on it.
  public async signedOut(): Promise<boolean> {
    return await this.credentials().then(() => false, (error: unknown) => errorMessage(error).startsWith(SIGNED_OUT));
  }

  // Logs each change to .credentials.json (never the token itself), so a lost login has its time to a
  // couple of seconds whoever caused it; onSignedOut raises the page's Re-Auth at once.
  public watchCredentials(onSignedOut: () => void, intervalMs = 2000): void {
    let last = "";
    const look = (): void => {
      void this.credentials().then(
        ({ expiresAt }) => `token expires ${expiresAt === null ? "(no expiry)" : Number.isNaN(new Date(expiresAt).getTime()) ? expiresAt : new Date(expiresAt).toISOString()}`,
        (error: unknown) => (errorMessage(error).startsWith(SIGNED_OUT) ? "signed out (no token)" : `unreadable (${(error as NodeJS.ErrnoException).code ?? "mid-write?"})`),
      ).then((summary) => {
        if (summary === last) return;
        last = summary;
        this.log(`credentials: ${summary}`);
        if (summary.startsWith("signed out")) onSignedOut();
      }).catch((error: unknown) => this.log(`credentials: watch failed: ${errorMessage(error)}`));
    };
    look();
    watchFile(credentialsPath(), { interval: intervalMs }, look);
  }

  private async credentials(): Promise<{ accessToken: string; expiresAt: number | null }> {
    const file = credentialsPath();
    const text = await fs.readFile(file, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not the parser's message: it quotes the text around the fault, which can be part of a token.
      throw new Error(`${file} is not valid JSON (caught mid-write?).`);
    }
    const oauth = recordOf(recordOf(parsed)?.claudeAiOauth);
    const accessToken = stringOf(oauth?.accessToken);
    if (!accessToken) {
      throw new Error(`${SIGNED_OUT} (no OAuth access token in ${file}). Run \`claude\` there and use /login.`);
    }
    return { accessToken, expiresAt: numberOf(oauth?.expiresAt) };
  }

  // A one-turn CLI run refreshes the expired OAuth token in .credentials.json. It is done when the file
  // holds a token that hasn't expired, not at the CLI's first output: that comes before the new token is
  // written, and a usage call made in between, with the old token, drew a 429 (every 429 to 2026-11-20).
  private async probeQuotaRefresh(): Promise<void> {
    if (this.probeInFlight) {
      await this.probeInFlight;
      return;
    }
    this.probeInFlight = new Promise<void>((resolve, reject) => {
      const child = spawn("claude", ["-p", "quota", "--model", "sonnet", "--max-turns", "1", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", ""], {
        cwd: this.cwd,
        // Token-refresh probe only: keep TokenEconomizer hooks off so it logs no phantom session.
        env: { ...childEnv(), TE_DISABLE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      noteCliStart("quota probe", child, this.cwd);
      let settled = false;
      let stderrText = "";
      const timeout = setTimeout(() => finish(new Error("Claude quota token refresh probe timed out.")), 20000);
      const poll = setInterval(() => {
        this.credentials().then(({ expiresAt }) => {
          if (expiresAt === null || expiresAt > Date.now()) finish(null);
        }, () => {
          // mid-write, or no token yet: look again
        });
      }, 250);
      const finish = (error: Error | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        clearInterval(poll);
        child.kill("SIGTERM");
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };
      child.stdout.resume();
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrText += chunk;
      });
      child.on("error", (error) => finish(error));
      child.on("close", (exitCode) => finish(exitCode !== 0 ? new Error(stderrText.trim() || `Claude quota probe exited with code ${exitCode ?? "unknown"}.`) : null));
    }).finally(() => {
      this.probeInFlight = null;
    });
    await this.probeInFlight;
  }

  // The right to call the endpoint is leased: the server hands out one claim per 4.5 minutes
  // and everyone else paints the winner's reading. Update skips the queue. A final claim (the reading
  // before a window resets) is held back only by a reading from the last minute. An unreachable server
  // means no lease to be had: poll anyway.
  private async claim(force: boolean, final: boolean): Promise<boolean> {
    if (force) {
      return true;
    }
    const reply = await httpJson("POST", "/quota/claim", final ? { final: true } : {}, sharedTimeoutMs, this.log);
    if (reply === null) {
      return true;
    }
    const pausedUntil = numberOf(reply.pausedUntil) ?? 0;
    if (pausedUntil > this.pausedUntil) {
      this.pausedUntil = pausedUntil;
    }
    return reply.poll === true;
  }

  // The server is the shared copy; the local meta file is what is left when it cannot be reached.
  private async fetchShared(): Promise<{ lastReadAt: number; pausedUntil: number; state: QuotaState | null; rows: QuotaReadingRow[] }> {
    const remote = await httpJson("GET", "/quota", undefined, sharedTimeoutMs, this.log);
    if (remote === null) {
      return { ...await this.readSharedMeta(), rows: [] };
    }
    const state = recordOf(remote.state);
    return {
      lastReadAt: numberOf(remote.readAt) ?? 0,
      pausedUntil: numberOf(remote.pausedUntil) ?? 0,
      state: state && Array.isArray(state.windows) ? state as unknown as QuotaState : null,
      rows: Array.isArray(remote.rows) ? remote.rows.map((row) => normalizeRow(row)).filter((row) => row !== null) : [],
    };
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    this.readings = await readRows(this.historyPath());
    const newest = [...this.readings].sort((left, right) => right.at - left.at)[0];
    if (newest) {
      this.lastReadAt = newest.at;
    }
  }

  private async recordReading(state: QuotaState): Promise<void> {
    const row = rowFromState(state);
    const merged = new Map<number, QuotaReadingRow>((await readRows(this.historyPath())).map((reading) => [reading.at, reading]));
    for (const reading of this.readings) {
      if (!merged.has(reading.at)) {
        merged.set(reading.at, reading);
      }
    }
    this.readings = [...merged.values()].sort((left, right) => left.at - right.at);
    const newest = this.readings[this.readings.length - 1];
    let kept = false;
    if (!newest || rowChanged(newest, row) || row.at - newest.at >= 60 * 60 * 1000) {
      if (!this.readings.some((reading) => reading.at === row.at)) {
        this.readings.push(row);
      }
      await fs.mkdir(this.dir, { recursive: true });
      await fs.writeFile(this.historyPath(), JSON.stringify(this.readings.sort((left, right) => left.at - right.at), null, 2), "utf8");
      kept = true;
    }
    // Told even when the row folded into the last one: readAt is what the lease counts from.
    await httpJson("POST", "/quota", { rows: kept ? [row] : [], readAt: row.at, state: this.state }, sharedTimeoutMs, this.log);
  }

  private async adoptShared(): Promise<void> {
    const shared = await this.fetchShared();
    // A reading newer than ours ends any pause we hold.
    if (shared.pausedUntil > this.pausedUntil || shared.lastReadAt > this.lastReadAt) {
      this.pausedUntil = shared.pausedUntil;
    }
    if (shared.rows.length) {
      const merged = new Map<number, QuotaReadingRow>(this.readings.map((row) => [row.at, row]));
      for (const row of shared.rows) {
        merged.set(row.at, row);
      }
      this.readings = [...merged.values()].sort((left, right) => left.at - right.at);
    }
    // Or no state yet: lastReadAt may come from the history file's newest row, often this very reading.
    if (shared.state && (shared.lastReadAt > this.lastReadAt || !this.state.windows.length)) {
      this.state = shared.state;
      this.lastReadAt = shared.lastReadAt;
      this.armFinalReading();
    }
  }

  // The endpoint forgets a window once it resets, so a reading just before the soonest reset keeps
  // that window's final value for the graph. Every backend runs the same chain from the same reset
  // time and the stats server's lease lets one of them call, so a call that fails is retried by all.
  // The chain is rearmed by every reading and by a backend's start (a deploy drops the timer).
  private armFinalReading(): void {
    const now = Date.now();
    const soonest = Math.min(...this.state.windows.map((window) => window.resetsAt ?? Infinity).filter((seconds) => seconds * 1000 - finalGiveUpMs > now));
    if (!Number.isFinite(soonest) || soonest === this.finalReadingFor) {
      return;
    }
    this.finalReadingFor = soonest;
    this.scheduleFinalReading(soonest, Math.max(now, soonest * 1000 - finalReadingLeadMs));
  }

  private scheduleFinalReading(resetSeconds: number, at: number): void {
    clearTimeout(this.finalReadingTimer);
    this.finalReadingTimer = setTimeout(() => void this.takeFinalReading(resetSeconds), at - Date.now());
    this.finalReadingTimer.unref();
  }

  private async takeFinalReading(resetSeconds: number): Promise<void> {
    const started = Date.now();
    const resetMs = resetSeconds * 1000;
    try {
      await this.read(false, "before window reset", true);
    } catch (error) {
      this.log(`quota: reading before window reset failed: ${errorMessage(error)}`);
    }
    // Done when a reading from the last minute exists (ours or another backend's, as the stats server
    // counts it), or the endpoint answered 429, which another try would only repeat.
    const got = this.lastReadAt >= started - oneMinuteMs;
    const limited = this.rateLimitedAt >= started;
    const next = Date.now() + finalRetryMs;
    if (got || limited || next > resetMs - finalGiveUpMs) {
      this.log(`quota: reading before the ${new Date(resetMs).toLocaleTimeString()} reset ${got ? "taken" : limited ? "refused with a 429" : "not taken in time"}`);
      return;
    }
    this.scheduleFinalReading(resetSeconds, next);
  }

  private async readSharedMeta(): Promise<{ lastReadAt: number; pausedUntil: number; state: QuotaState | null }> {
    try {
      const record = recordOf(JSON.parse(await fs.readFile(this.metaPath(), "utf8")));
      const state = recordOf(record?.state);
      return {
        lastReadAt: numberOf(record?.lastReadAt) ?? 0,
        pausedUntil: numberOf(record?.pausedUntil) ?? 0,
        state: state && Array.isArray(state.windows) ? state as unknown as QuotaState : null,
      };
    } catch {
      return { lastReadAt: 0, pausedUntil: 0, state: null };
    }
  }

  private async writeSharedMeta(): Promise<void> {
    try {
      await fs.mkdir(this.dir, { recursive: true });
      await fs.writeFile(this.metaPath(), JSON.stringify({ lastReadAt: this.lastReadAt, pausedUntil: this.pausedUntil, state: this.state }), "utf8");
    } catch (error) {
      this.noteFailure(error);
    }
  }

  private async sharePause(): Promise<void> {
    try {
      const meta = await this.readSharedMeta();
      if (this.pausedUntil > meta.pausedUntil) {
        await fs.mkdir(this.dir, { recursive: true });
        await fs.writeFile(this.metaPath(), JSON.stringify({ lastReadAt: meta.lastReadAt, pausedUntil: this.pausedUntil, state: meta.state }), "utf8");
      }
      await httpJson("POST", "/quota", { pausedUntil: this.pausedUntil }, sharedTimeoutMs, this.log);
    } catch (error) {
      this.noteFailure(error);
    }
  }

  private historyPath(): string {
    return path.join(this.dir, "quota-history.json");
  }

  private metaPath(): string {
    return path.join(this.dir, "quota-meta.json");
  }

  private noteFailure(error: unknown): void {
    const reason = errorMessage(error);
    if (reason !== this.lastFailureReason) {
      this.lastFailureReason = reason;
      this.log(`Claude quota read failed: ${reason}`);
    }
  }
}

function getModels(accessToken: string): Promise<Response> {
  return fetch("https://api.anthropic.com/v1/models?limit=1000", {
    headers: { Authorization: `Bearer ${accessToken}`, "anthropic-beta": "oauth-2025-04-20", "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(fetchTimeoutMs),
  });
}

async function getJson(accessToken: string): Promise<HttpJsonResponse> {
  let response: Response;
  try {
    response = await fetch(usageUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}`, "anthropic-beta": "oauth-2025-04-20", "content-type": "application/json" },
      signal: AbortSignal.timeout(fetchTimeoutMs),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error("Claude usage endpoint timed out.");
    }
    throw error;
  }
  const rawBody = await response.text();
  let body: unknown = null;
  try {
    body = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    body = rawBody;
  }
  return { statusCode: response.status, retryAfter: response.headers.get("retry-after") ?? undefined, body, rawBody };
}

function reshapeUsage(body: unknown, at: number): QuotaState {
  const root = recordOf(body);
  return {
    at,
    available: true,
    subscription: stringOf(root?.subscription) || null,
    credits: creditsFrom(recordOf(root?.extra_usage)),
    windows: [windowFrom(recordOf(root?.five_hour), "five", "5h"), windowFrom(recordOf(root?.seven_day), "seven", "7d"), modelScopedWindow(root)],
    error: null,
    pausedUntil: null,
  };
}

function windowFrom(value: Record<string, unknown> | undefined, key: "five" | "seven", label: string): QuotaWindowState {
  return { key, label, pct: numberOrNull(value?.utilization), resetsAt: secondsFromIso(value?.resets_at) };
}

// The week's use of Fable: every weekly limit on a Fable model, added together, since each Fable
// version can have its own. An unrelated model's limit (say Opus) is left out.
export function modelScopedWindow(root: Record<string, unknown> | undefined): QuotaWindowState {
  const limits = (Array.isArray(root?.limits) ? root.limits : []).map(recordOf);
  const fables = limits.filter((record) => record?.kind === "weekly_scoped" && /fable/i.test(stringOf(recordOf(recordOf(record?.scope)?.model)?.display_name)));
  const percents = fables.flatMap((record) => numberOrNull(record?.percent) ?? []);
  const resets = fables.flatMap((record) => secondsFromIso(record?.resets_at) ?? []);
  return { key: "model", label: "Fable", pct: percents.length ? percents.reduce((sum, percent) => sum + percent, 0) : null, resetsAt: resets.length ? Math.max(...resets) : null };
}

function creditsFrom(value: Record<string, unknown> | undefined): QuotaState["credits"] {
  if (!value) {
    return null;
  }
  const divisor = 10 ** (numberOf(value.decimal_places) ?? 2);
  const spent = numberOf(value.used_credits);
  const limit = numberOf(value.monthly_limit);
  return { enabled: value.is_enabled === true, spentUsd: spent === null ? null : spent / divisor, limitUsd: limit === null ? null : limit / divisor };
}

function rowFromState(state: QuotaState): QuotaReadingRow {
  const find = (key: string): QuotaWindowState | undefined => state.windows.find((windowState) => windowState.key === key);
  const [five, seven, model] = [find("five"), find("seven"), find("model")];
  const g = state.gemini;
  return {
    at: state.at ?? Date.now(),
    five_pct: five?.pct ?? null,
    five_resets: five?.resetsAt ?? null,
    seven_pct: seven?.pct ?? null,
    seven_resets: seven?.resetsAt ?? null,
    fable_pct: model?.pct ?? null,
    fable_resets: model?.resetsAt ?? null,
    spent_usd: state.credits?.spentUsd ?? null,
    limit_usd: state.credits?.limitUsd ?? null,
    g5_pct: g?.g5_pct ?? null,
    g5_resets: g?.g5_resets ?? null,
    g7_pct: g?.g7_pct ?? null,
    g7_resets: g?.g7_resets ?? null,
    g_credits: g?.g_credits ?? null,
  };
}

const rowKeys = ["five_pct", "five_resets", "seven_pct", "seven_resets", "fable_pct", "fable_resets", "spent_usd", "limit_usd", "g5_pct", "g5_resets", "g7_pct", "g7_resets", "g_credits"] as const;

// A Gemini field the new row lacks is a host without agy's reading, not a change: or the rows of a
// host with it and one without would never fold.
function rowChanged(left: QuotaReadingRow, right: QuotaReadingRow): boolean {
  return rowKeys.some((key) => left[key] !== right[key] && !(key.startsWith("g") && right[key] === null));
}

function normalizeRow(value: unknown): QuotaReadingRow | null {
  const record = recordOf(value);
  const at = numberOf(record?.at);
  if (at === null) {
    return null;
  }
  const row = { at } as QuotaReadingRow;
  for (const key of rowKeys) {
    row[key] = numberOrNull(record?.[key]);
  }
  return row;
}

function emptyState(error: string | null): QuotaState {
  return { at: null, available: false, subscription: null, credits: null, windows: [], error, pausedUntil: null };
}

function credentialsPath(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), ".credentials.json");
}

function rateLimitedMessage(until: number): string {
  return `Anthropic's usage endpoint refused the quota check with a 429 (it limits this call on its own, not your usage limit). Quota checking is paused until ${new Date(until).toLocaleTimeString()}; Update checks now.`;
}

function retryAfterMs(firstValue: string | undefined): number {
  if (!firstValue) {
    return Date.now() + fifteenMinutesMs;
  }
  const seconds = Number(firstValue);
  if (Number.isFinite(seconds)) {
    return Date.now() + Math.max(oneMinuteMs, seconds * 1000);
  }
  const dateMs = Date.parse(firstValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(Date.now() + oneMinuteMs, dateMs);
  }
  return Date.now() + fifteenMinutesMs;
}

function secondsFromIso(value: unknown): number | null {
  if (typeof value !== "string" || !value) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

async function readRows(filePath: string): Promise<QuotaReadingRow[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed.map((row) => normalizeRow(row)).filter((row) => row !== null) : [];
  } catch {
    return [];
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : numberOf(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
