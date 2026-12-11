#!/usr/bin/env node
// claude-stats: what claude3's backends on the three hosts share, kept in one place: the account's
// quota history and the lease on reading it, the Snips' text (the global one and each project's), the rules catalogue, and two spend figures for the Quotas
// pane. Runs on hahnca.com under pm2 as "claude-stats" (port 7313, data in
// ~/.claude-stats/data.json); `./deploy stats` puts it there. It began as claude2's claude2-stats,
// cut down to what claude3 calls, and shares nothing with it: its own port, process and data.
//
//   GET  /version                        -> the deployed version, the hash ./deploy wrote ("dev" in the repo)
//   GET  /quota                          -> { rows, readAt, pausedUntil, state }
//   GET  /quota/meta                     -> { readAt, pausedUntil } : open panes poll this every 30s
//   POST /quota   body: { rows?, readAt?, pausedUntil?, state? } -> merge a reading
//   POST /quota/claim  body: { final? }  -> { poll } : the right to call the usage endpoint; final: the reading before a window resets
//   GET  /checks                         -> { months: { <YYYY-MM>: { usd, count } } } : the API key's spend as claude2 recorded it; nothing adds to it
//   GET  /snips                          -> { text } : the Snips' text ({} until first saved)
//   POST /snips  body: { text }          -> replace it
//   GET/POST /snips/<key>                -> the same for one project's Snips (key: "<host>:<project id>", URL-encoded); an old server has no such path and answers 404
//   GET  /speechmatics/<YYYY-MM>[?rescan=1] -> { usd, hrs, at?, error? } : the tv project's Speechmatics spend
//   GET  /rules                          -> { rules, version } : the rules catalogue (shared/types.ts Rule); version changes with every change
//   POST /rules  body: { rule }          -> { rule, version } : change the rule of that id, or add it under a new id
//   DELETE /rules/<id>                   -> { version }
//
// The quota block is the account's one reading history. Anthropic's usage endpoint rate-limits
// per account, not per machine, so with a pane open on three hosts the fleet would spend its
// whole budget on itself. /quota/claim leases the right to poll: the check-and-set in it is
// atomic because node handles one request at a time, so any number of backends asking at once
// still yields exactly one poller per cycle. Everyone else reads the answer from GET /quota.
// ponytail: no auth — personal server on the LAN, low-value data; add a token header check if that changes.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const port = process.env.PORT === undefined ? 7313 : Number(process.env.PORT);
const dataDir = process.env.CLAUDE_STATS_DIR || path.join(os.homedir(), ".claude-stats");
const dataPath = path.join(dataDir, "data.json");
// ./deploy writes the hash of this folder beside the server; --if-stale compares it with the repo's.
let version = "dev";
try {
  version = fs.readFileSync(path.join(import.meta.dirname, "version"), "utf8").trim();
} catch {
  // run from the repo
}

// The least time between two readings of the usage endpoint, counted from the last one that got
// through: the backends' timer (server/quota.ts `due`) asks again once the newest reading is this
// old, so the fleet calls it about 13 times an hour at most (Update aside). claimedAt expires on its
// own: a backend that claims and then dies mid-read costs one skipped cycle, not a stuck fleet.
const quotaFreshMs = 4.5 * 60 * 1000;
const quotaClaimMs = 30 * 1000;
// The endpoint forgets a window at its reset, so a claim marked final (the backends' reading just
// before a reset) is held back only by a reading from the last minute, and a 429 pause doesn't stop it.
const quotaFinalFreshMs = 60 * 1000;
const emptyQuota = { rows: [], readAt: 0, pausedUntil: 0, claimedAt: 0, state: null };

let data = { quota: { ...emptyQuota }, checks: {}, speechmatics: {}, snips: null, projectSnips: {} };
try {
  // The first data.json is a copy of claude2-stats'; what claude3 never used of it goes at the next save.
  const saved = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  data = { quota: { ...emptyQuota, ...(saved.quota || {}) }, checks: saved.checks || {}, speechmatics: saved.speechmatics || {}, snips: typeof saved.snips === "string" ? saved.snips : null, projectSnips: saved.projectSnips && typeof saved.projectSnips === "object" ? saved.projectSnips : {} };
} catch {
  // first run, or an unreadable file: start empty
}

function save() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(dataPath + ".tmp", JSON.stringify(data, null, 2));
  fs.renameSync(dataPath + ".tmp", dataPath);
}

function numberOf(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

// Every reading leaves a point on the graphs, whoever took it: claude3's backends send their own
// row, and a reader that sends only its state (finance's judge) gets one made here. A reading equal
// to the newest point folds into it unless that point is an hour old. server/quota.ts's
// rowFromState and rowChanged, copied, as this server imports nothing.
const rowKeys = ["five_pct", "five_resets", "seven_pct", "seven_resets", "fable_pct", "fable_resets", "spent_usd", "limit_usd"];
const foldMs = 60 * 60 * 1000;
function rowFromState(state, at) {
  const windows = Array.isArray(state.windows) ? state.windows : [];
  const find = (key) => windows.find((window) => window && window.key === key) || {};
  const value = (number) => (typeof number === "number" && Number.isFinite(number) ? number : null);
  const [five, seven, model] = [find("five"), find("seven"), find("model")];
  return {
    at,
    five_pct: value(five.pct), five_resets: value(five.resetsAt),
    seven_pct: value(seven.pct), seven_resets: value(seven.resetsAt),
    fable_pct: value(model.pct), fable_resets: value(model.resetsAt),
    spent_usd: value(state.credits?.spentUsd), limit_usd: value(state.credits?.limitUsd),
  };
}
function addReadingRow(quota, state, at) {
  const row = rowFromState(state, at);
  const newest = quota.rows[quota.rows.length - 1];
  if (quota.rows.some((kept) => kept.at === at) || (newest && at - newest.at < foldMs && rowKeys.every((key) => (newest[key] ?? null) === row[key]))) {
    return;
  }
  quota.rows = [...quota.rows, row].sort((left, right) => left.at - right.at);
}

// Rows are identified by their timestamp, so a replayed push is idempotent. readAt and pausedUntil
// only ever move forward: a client with a slow clock can neither re-arm a spent lease nor cut short
// someone else's 429 pause. Only a newer reading ends a pause.
function mergeQuota(body) {
  const quota = data.quota;
  const incoming = Array.isArray(body.rows) ? body.rows : [];
  if (incoming.length) {
    const byAt = new Map(quota.rows.map((row) => [row.at, row]));
    for (const row of incoming) {
      if (row && typeof row === "object" && typeof row.at === "number" && Number.isFinite(row.at)) {
        byAt.set(row.at, row);
      }
    }
    quota.rows = [...byAt.values()].sort((left, right) => left.at - right.at);
  }
  quota.pausedUntil = Math.max(numberOf(quota.pausedUntil), numberOf(body.pausedUntil));
  const readAt = numberOf(body.readAt);
  if (readAt > numberOf(quota.readAt)) {
    quota.readAt = readAt;
    // A reading that got through (an Update click overrides the pause) shows the endpoint answers again.
    quota.pausedUntil = 0;
    // The state travels with the reading that produced it: a row carries percentages, but not the
    // subscription or window labels the pane needs before its first local reading lands.
    if (body.state && typeof body.state === "object") {
      quota.state = body.state;
      addReadingRow(quota, body.state, readAt);
    }
  }
}

// The rules catalogue: every rule the AI follows on the three hosts, one JSON object per line of
// rules.jsonl beside data.json, in the order the pane lists them. Read from the file on every
// request, so a file put there by hand is served as it is; every change is also appended to
// rules-history.jsonl, which nothing reads: it is the way back from a wrong edit. The levels and
// hosts are shared/types.ts's and shared/config.ts's, copied, as this server imports nothing.
const rulesPath = path.join(dataDir, "rules.jsonl");
const ruleLevels = ["never", "ask", "tell", "silent", "always", "design"];
const ruleHosts = ["wsl", "win", "srv"];
function readRules() {
  try {
    return fs.readFileSync(rulesPath, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error(`${rulesPath} can't be read: ${error.message}`);
  }
}
function rulesVersion() {
  try {
    return fs.statSync(rulesPath).mtimeMs;
  } catch {
    return 0;
  }
}
function writeRules(rules, op, rule) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(rulesPath + ".tmp", rules.map((kept) => JSON.stringify(kept) + "\n").join(""));
  fs.renameSync(rulesPath + ".tmp", rulesPath);
  fs.appendFileSync(path.join(dataDir, "rules-history.jsonl"), JSON.stringify({ at: new Date().toISOString(), op, rule }) + "\n");
}
// The rule as it is stored, or an Error naming what is wrong with it.
function cleanRule(sent) {
  if (!sent || typeof sent !== "object") throw new Error("expected { rule }");
  const text = (value, name, limit) => {
    if (value === undefined) return "";
    if (typeof value !== "string" || value.length > limit) throw new Error(`a rule's ${name} is text of at most ${limit} characters`);
    return value;
  };
  if (!ruleLevels.includes(sent.level)) throw new Error(`a rule's level is one of: ${ruleLevels.join(", ")}`);
  const hosts = sent.hosts ?? [];
  if (!Array.isArray(hosts) || hosts.some((host) => !ruleHosts.includes(host))) throw new Error(`a rule's hosts are a list of: ${ruleHosts.join(", ")}`);
  const projects = sent.projects ?? [];
  if (!Array.isArray(projects) || projects.some((key) => typeof key !== "string" || !ruleHosts.includes(key.split(":")[0]) || key.length > 200 || !key.split(":")[1])) {
    throw new Error('a rule\'s projects are a list of "<host>:<project id>"');
  }
  return {
    id: text(sent.id, "id", 40),
    text: text(sent.text, "text", 4000),
    level: sent.level,
    hosts: ruleHosts.filter((host) => hosts.includes(host)),
    projects: [...new Set(projects)],
    why: text(sent.why, "why", 2000),
    source: text(sent.source, "source", 500),
    reviewed: sent.reviewed === true,
    by: text(sent.by, "by", 40),
    date: new Date().toLocaleDateString("en-CA"),
  };
}

function readBody(request, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      text += chunk;
      if (text.length > limit) {
        reject(new Error("body too large"));
        request.destroy();
      }
    });
    request.on("end", () => resolve(text));
    request.on("error", reject);
  });
}

// The tv project's ASR runs on Speechmatics, and tv-srvr on this box keeps the job record: it
// answers audio hours per Los Angeles day of a month. Every answer costs tv-srvr a walk of
// Speechmatics' job list, which is rate-limited per account and shared with tv's own ASR -- a
// pane re-asking every five minutes drew 429s. So panes never reach tv-srvr directly: a
// past month is asked once and kept in data.json, the current month at most hourly, a failure
// holds off asking again for half an hour (the last figure is served meanwhile, flagged as an
// error until a read succeeds), and concurrent asks share one request. A rescan -- the quota
// pane's Update button, pressed by hand -- asks tv-srvr regardless. A month not yet kept also
// answers when it was last read. The price is tv's ASR_USD_PER_HOUR.
const tvAsrCostUrl = "http://127.0.0.1:8739/api/asr/cost";
const speechmaticsUsdPerHour = 0.38;
const speechmaticsFreshMs = 60 * 60 * 1000;
const speechmaticsRetryMs = 30 * 60 * 1000;
// month -> { result, at, failedAt, error, pending } for months not yet kept in data.json
const speechmaticsLive = {};

async function speechmatics(month, rescan) {
  if (data.speechmatics[month]) return data.speechmatics[month];
  const entry = (speechmaticsLive[month] ||= { result: null, at: 0, failedAt: 0, error: "", pending: null });
  const now = Date.now();
  const fresh = entry.result && now - entry.at < speechmaticsFreshMs;
  const holding = !entry.pending && now - entry.failedAt < speechmaticsRetryMs;
  if (rescan || !(fresh || holding)) {
    entry.pending ||= askTvAsrCost(month).then((result) => {
      entry.result = result;
      entry.at = Date.now();
      const current = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(new Date());
      if (month < current) {
        data.speechmatics[month] = result;
        save();
      }
    }, (error) => {
      entry.failedAt = Date.now();
      entry.error = String(error.message || error);
      console.log(`speechmatics ${month}: ${entry.error}; not asking again for ${speechmaticsRetryMs / 60000} minutes`);
    }).finally(() => {
      entry.pending = null;
    });
    await entry.pending;
  }
  if (!entry.result) throw new Error(entry.error);
  return { ...entry.result, at: entry.at, error: entry.failedAt > entry.at };
}

async function askTvAsrCost(month) {
  const response = await fetch(`${tvAsrCostUrl}?month=${month}`, { signal: AbortSignal.timeout(25000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`tv-srvr ${tvAsrCostUrl} HTTP ${response.status}: ${text.slice(0, 200)}`);
  const hrs = JSON.parse(text).hrs.reduce((sum, day) => sum + day, 0);
  return { usd: hrs * speechmaticsUsdPerHour, hrs };
}

const server = http.createServer((request, response) => {
  void handle(request, response).catch((error) => {
    response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: String(error.message || error) }));
  });
});

async function handle(request, response) {
  const url = new URL(request.url, "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  const json = (code, body) => {
    response.writeHead(code, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };

  if (request.method === "GET" && url.pathname === "/version") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    return response.end(version);
  }
  if (request.method === "GET" && url.pathname === "/quota/meta") {
    return json(200, { readAt: data.quota.readAt, pausedUntil: data.quota.pausedUntil });
  }
  if (request.method === "GET" && url.pathname === "/quota") {
    const { rows, readAt, pausedUntil, state } = data.quota;
    return json(200, { rows, readAt, pausedUntil, state });
  }
  if (request.method === "POST" && url.pathname === "/quota/claim") {
    const now = Date.now();
    const quota = data.quota;
    const final = JSON.parse((await readBody(request)) || "{}")?.final === true;
    if (!final && now < quota.pausedUntil) {
      return json(200, { poll: false, pausedUntil: quota.pausedUntil });
    }
    if (now - quota.claimedAt < quotaClaimMs || now - quota.readAt < (final ? quotaFinalFreshMs : quotaFreshMs)) {
      return json(200, { poll: false });
    }
    quota.claimedAt = now;
    save();
    return json(200, { poll: true });
  }
  if (request.method === "POST" && url.pathname === "/quota") {
    const body = JSON.parse((await readBody(request)) || "{}");
    if (typeof body !== "object" || body === null) {
      return json(400, { error: "expected a JSON object" });
    }
    mergeQuota(body);
    save();
    return json(200, { ok: true, rows: data.quota.rows.length });
  }
  if (parts[0] === "snips" && parts.length <= 2 && (request.method === "GET" || request.method === "POST")) {
    // /snips is the global text, /snips/<key> one project's.
    const key = parts.length === 2 ? decodeURIComponent(parts[1]) : null;
    if (key !== null && (key.length > 200 || !key)) {
      return json(400, { error: "bad Snips key" });
    }
    if (request.method === "GET") {
      const stored = key === null ? data.snips : Object.hasOwn(data.projectSnips, key) ? data.projectSnips[key] : null;
      return json(200, typeof stored === "string" ? { text: stored } : {});
    }
    const body = JSON.parse((await readBody(request)) || "{}");
    if (typeof body.text !== "string") {
      return json(400, { error: "expected { text: string }" });
    }
    if (key === null) {
      data.snips = body.text;
    } else {
      data.projectSnips[key] = body.text;
    }
    save();
    return json(200, { ok: true });
  }
  if (request.method === "GET" && url.pathname === "/rules") {
    return json(200, { rules: readRules(), version: rulesVersion() });
  }
  if (request.method === "POST" && url.pathname === "/rules") {
    const rule = cleanRule(JSON.parse((await readBody(request)) || "{}").rule);
    const rules = readRules();
    const at = rule.id ? rules.findIndex((kept) => kept.id === rule.id) : -1;
    if (at < 0) {
      // A new rule, whatever id it came with: ids are given here, so two pages can't pick the same one.
      do rule.id = crypto.randomUUID().slice(0, 8);
      while (rules.some((kept) => kept.id === rule.id));
      rules.push(rule);
    } else {
      rules[at] = rule;
    }
    writeRules(rules, at < 0 ? "add" : "update", rule);
    return json(200, { rule, version: rulesVersion() });
  }
  if (request.method === "DELETE" && parts[0] === "rules" && parts.length === 2) {
    const rules = readRules();
    const at = rules.findIndex((kept) => kept.id === decodeURIComponent(parts[1]));
    if (at < 0) return json(404, { error: "no rule of that id" });
    const [rule] = rules.splice(at, 1);
    writeRules(rules, "delete", rule);
    return json(200, { version: rulesVersion() });
  }
  if (request.method === "GET" && url.pathname === "/checks") {
    return json(200, { months: data.checks });
  }
  if (request.method === "GET" && parts[0] === "speechmatics" && /^\d{4}-\d{2}$/.test(parts[1] || "")) {
    return json(200, await speechmatics(parts[1], url.searchParams.get("rescan") === "1"));
  }
  json(404, { error: "not found" });
}

server.listen(port, () => {
  console.log(`claude-stats listening on ${server.address().port}, data in ${dataPath}`);
});
