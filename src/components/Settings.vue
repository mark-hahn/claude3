<script setup lang="ts">
// claude2's management pane, in the column the Snips use. Only its Quotas tab so far, ported from
// claude2's quotaHtml (webviews.ts) nearly verbatim: the graphs are built by script, as there, so
// the styles are global, prefixed `.settings`. Data comes from the tab's backend (server/quota.ts).
// The script uses element ids, looked up inside this pane: every tab with it open has its own.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { HOSTS, type HostName, type Tab } from "../../shared/config.ts";
import { geminiCreditSpend, modelPickLabel, olderCli, shortModel, TURN_MODELS, type TurnModel, type TokenEconomizerRepo, type TokenEconomizerSummary, type TokenEconomizerTotals } from "../../shared/types.ts";
import { modelPicks, post, postHost } from "../api.ts";
import { say } from "../say.ts";
import { checkModels, modelsChanged, modelsChanges, type ModelRow } from "../modelsWatch.ts";

// active: this is the tab on show; a tab out of sight stops asking the backend.
const props = defineProps<{ tab: Tab; active: boolean }>();
const emit = defineEmits<{ close: [] }>();

// claude2's "Quota pane timezone" setting, at its default. ponytail: fixed until a Settings tab exists.
const timeZone = "America/Los_Angeles";
const zoom = 1;

type Reply = { ok: boolean; payload?: any; error?: string };
const backs: Record<string, number> = { five: 0, seven: 0 };
// Months back from the current one that the credits bar and TokenEconomizer monthly stats show.
const creditMonth = ref(0);
// The tv project's Speechmatics spend by month: { usd, hrs, at, error }, undefined while an ask is out.
const speechmatics: Record<string, any> = {};
let payload: any = { readAt: null, rows: [], state: { error: null } };
const expanded = ref<string | null>(null);
let loading = true;
let updating = false;
let resizeObserver: ResizeObserver | null = null;
let unmounted = false;
const timers: number[] = [];

// TokenEconomizer monthly savings & learned state, asked of every host (wsl, win, srv).
type TeEntry = { loading: boolean; error: string; data: TokenEconomizerSummary | null };
const teHosts = Object.keys(HOSTS) as HostName[];
const teNotes = ref<HTMLDialogElement>();
function positionTeNotes(): void {
  const dlg = teNotes.value;
  const pane = root.value;
  if (!dlg || !pane) return;
  const rect = pane.getBoundingClientRect();
  const gap = 12;
  const width = Math.min(620, Math.max(280, Math.floor(rect.left - gap * 2)));
  const left = Math.max(gap, Math.floor(rect.left - gap - width));
  const top = Math.max(12, Math.floor(rect.top));
  dlg.style.left = `${left}px`;
  dlg.style.top = `${top}px`;
  dlg.style.width = `${width}px`;
  dlg.style.maxHeight = `${Math.max(240, Math.floor(window.innerHeight - top - 16))}px`;
}
function toggleTeNotes(): void {
  const dlg = teNotes.value;
  if (!dlg) return;
  if (dlg.open) return dlg.close();
  positionTeNotes();
  // Non-modal so the Settings pane beside it stays scrollable and clickable while reading the notes.
  dlg.show();
}
function onNotesKey(event: KeyboardEvent): void {
  if (event.key === "Escape" && teNotes.value?.open) {
    event.preventDefault();
    teNotes.value.close();
  }
}
const teByHost = ref<Record<HostName, TeEntry>>(
  Object.fromEntries(teHosts.map((host) => [host, { loading: true, error: "", data: null }])) as Record<HostName, TeEntry>,
);
let teSeq = 0;

function monthBounds(back: number): { start: number; end: number; key: string; label: string } {
  const now = new Date();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back + 1, 1);
  return {
    start,
    end,
    key: new Date(start).toISOString().slice(0, 7),
    label: new Date(start).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
  };
}

const teMonthLabel = computed(() => monthBounds(creditMonth.value).label);
const teOlder = computed(() => {
  const { key } = monthBounds(creditMonth.value);
  return teHosts.some((host) => {
    const first = teByHost.value[host]?.data?.earliestMonth;
    return Boolean(first && first < key);
  });
});

// Asks the hosts only while its own view shows; openTe asks on the way in.
async function loadTe(): Promise<void> {
  if (view.value !== "te") return;
  const month = monthBounds(creditMonth.value).key;
  const seq = ++teSeq;
  const results = await Promise.all(
    teHosts.map((host) =>
      postHost<{ payload: TokenEconomizerSummary }>(host, "tokenEconomizer", { month }).then(
        (reply) => ({ host, data: reply.payload, error: "" }),
        (error: unknown) => ({ host, data: null as TokenEconomizerSummary | null, error: error instanceof Error ? error.message : String(error) }),
      ),
    ),
  );
  if (unmounted || seq !== teSeq) return;
  const next = { ...teByHost.value };
  for (const res of results) {
    next[res.host] = { loading: false, error: res.error, data: res.data };
  }
  teByHost.value = next;
}
function openTe(): void {
  view.value = "te";
  void loadTe();
}

const teFleet = computed(() => {
  let sessions = 0, active = 0, savedTokens = 0, overhead = 0, proposerRuns = 0, judgeCalls = 0, activeFacts = 0, formingFacts = 0, injectedSessions = 0, pruned = 0, prunedReqs = 0, nudges = 0, aborts = 0, hostsReady = 0;
  for (const host of teHosts) {
    const d = teByHost.value[host]?.data;
    if (!d?.installed) continue;
    hostsReady += 1;
    sessions += d.totals.sessions;
    active += d.totals.activeSessions;
    savedTokens += d.totals.savedTokens;
    overhead += d.totals.overheadTokens;
    proposerRuns += d.totals.proposerRuns;
    judgeCalls += d.totals.judgeCalls;
    injectedSessions += d.totals.injectedSessions;
    prunedReqs += d.totals.prunedRequests;
    nudges += d.totals.nudges;
    aborts += d.totals.aborts;
    for (const r of d.repos) {
      activeFacts += r.microskills.activeFacts;
      formingFacts += r.microskills.formingFacts;
      pruned += r.toolprune.applied.length;
    }
  }
  const hasData = sessions > 0 || active > 0 || savedTokens > 0 || overhead > 0 || activeFacts > 0 || formingFacts > 0 || injectedSessions > 0 || pruned > 0 || nudges > 0 || aborts > 0;
  return { hostsReady, hasData, sessions, active, savedTokens, overhead, proposerRuns, judgeCalls, activeFacts, formingFacts, injectedSessions, pruned, prunedReqs, nudges, aborts };
});

function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(Math.round(n));
}

function teConfigLine(d: TokenEconomizerSummary): string {
  const parts = [`ms=${d.config.microskills}`, `tp=${d.config.toolprune}`, `lg=${d.config.loopguard}`];
  if (d.config.repomap !== "off") parts.push(`map=${d.config.repomap}`);
  if (d.config.historyImport) parts.push("history=on");
  if (d.config.shadow) parts.push("shadow");
  if (!d.config.enabled) parts.unshift("DISABLED");
  return parts.join(" · ");
}

function teCatalogLine(d: TokenEconomizerSummary): string {
  const entries = Object.entries(d.catalogs);
  if (!entries.length) return "";
  return "catalog: " + entries.map(([agent, c]) => `${agent} ${c.tools}${c.version ? ` (v${c.version})` : ""}`).join(", ");
}

function tePendingOnly(repo: TokenEconomizerRepo): string[] {
  const pend = new Set(repo.toolprune.pending);
  return repo.toolprune.proposed.filter((t) => !pend.has(t));
}

function teSessionsText(t: TokenEconomizerTotals, short = false): string {
  const parts: string[] = [];
  if (t.sessions > 0) parts.push(`${t.sessions} folded`);
  if (t.activeSessions > 0) parts.push(parts.length ? `(+${t.activeSessions} active)` : `${t.activeSessions} active`);
  if (t.importedSessions > 0) parts.push(`(+${t.importedSessions} ${short ? "imp" : "imported"})`);
  return parts.join(" ");
}

function teOverheadText(t: TokenEconomizerTotals): string {
  if (t.overheadTokens <= 0) return "";
  const split: string[] = [];
  if (t.proposerTokens > 0) split.push(`${t.proposerRuns} proposer ${t.proposerRuns === 1 ? "run" : "runs"} (${fmtTok(t.proposerTokens)})`);
  if (t.judgeTokens > 0) split.push(`${t.judgeCalls} judge ${t.judgeCalls === 1 ? "call" : "calls"} (${fmtTok(t.judgeTokens)})`);
  if (t.otherOverheadTokens > 0) split.push(`other ${fmtTok(t.otherOverheadTokens)}`);
  return `${fmtTok(t.overheadTokens)} tok` + (split.length ? ` [${split.join(", ")}]` : "");
}

function teHostMicroskillsLine(d: TokenEconomizerSummary): string {
  let active = 0, forming = 0, learned = 0;
  for (const r of d.repos) {
    active += r.microskills.activeFacts;
    forming += r.microskills.formingFacts;
    learned += r.microskills.sessionsLearned;
  }
  const parts: string[] = [];
  const facts: string[] = [];
  if (active > 0) facts.push(`${active} active`);
  if (forming > 0) facts.push(`${forming} forming`);
  if (facts.length) parts.push(facts.join(", "));
  if (d.totals.injectedSessions > 0) {
    parts.push(`injected in ${d.totals.injectedSessions} sess` + (d.totals.injectedTokens > 0 ? ` (~${fmtTok(d.totals.injectedTokens)} tok)` : ""));
  }
  if (learned > 0) parts.push(`${learned} sess learned`);
  return parts.join(" · ");
}

function teHostToolpruneLine(d: TokenEconomizerSummary): string {
  const applied = d.repos.reduce((sum, r) => sum + r.toolprune.applied.length, 0);
  const pending = d.repos.reduce((sum, r) => sum + r.toolprune.pending.length, 0);
  const proposed = d.repos.reduce((sum, r) => sum + tePendingOnly(r).length, 0);
  const measuring = d.repos.some((r) => r.toolprune.measuring);
  const parts: string[] = [];
  if (d.totals.savedTokens > 0) parts.push(`saved ${fmtTok(d.totals.savedTokens)} prompt tok`);
  else if (measuring) parts.push("measuring savings…");
  const state: string[] = [];
  if (applied > 0) state.push(`${applied} pruned`);
  if (pending > 0) state.push(`${pending} pending`);
  if (proposed > 0) state.push(`${proposed} proposed`);
  if (state.length) parts.push(state.join(", "));
  if (d.totals.prunedSessions > 0) {
    parts.push(`active in ${d.totals.prunedSessions} sess` + (d.totals.prunedRequests > 0 ? `, ${d.totals.prunedRequests} reqs` : "") + (d.totals.prunedToolRequests > 0 ? ` (${fmtTok(d.totals.prunedToolRequests)} tool-schemas omitted)` : ""));
  }
  return parts.join(" · ");
}

function teLoopguardText(nudges: number, aborts: number): string {
  const parts: string[] = [];
  if (nudges > 0) parts.push(`${nudges} redirect${nudges === 1 ? "" : "s"}`);
  if (aborts > 0) parts.push(`${aborts} still-stuck notice${aborts === 1 ? "" : "s"}`);
  return parts.join(", ");
}

function teRepoMicroskillsLine(r: TokenEconomizerRepo): string {
  const parts: string[] = [];
  const facts: string[] = [];
  if (r.microskills.activeFacts > 0) facts.push(`${r.microskills.activeFacts} active`);
  if (r.microskills.formingFacts > 0) facts.push(`${r.microskills.formingFacts} forming`);
  if (facts.length) parts.push(facts.join(", ") + (r.microskills.injectedTokens > 0 ? ` (~${r.microskills.injectedTokens} tok block)` : ""));
  if (r.microskills.sessionsLearned > 0) parts.push(`${r.microskills.sessionsLearned} sess learned`);
  if (r.month.injectedSessions > 0) parts.push(`month: injected ${r.month.injectedSessions} sess` + (r.month.injectedTokens > 0 ? ` (~${fmtTok(r.month.injectedTokens)} tok)` : ""));
  return parts.join(" · ");
}

function teRepoToolpruneLine(r: TokenEconomizerRepo): string {
  if (!r.toolprune.supported) return "";
  const parts: string[] = [];
  if (r.month.savedTokens > 0) {
    parts.push(`saved ${fmtTok(r.month.savedTokens)} prompt tok` + (r.toolprune.savedPerRequest ? ` (${fmtTok(r.toolprune.savedPerRequest)}/req × ${r.month.prunedRequests} reqs)` : ""));
  } else if (r.toolprune.savedPerRequest) {
    parts.push(`saves ${fmtTok(r.toolprune.savedPerRequest)} tok/req`);
  } else if (r.toolprune.measuring) {
    parts.push("measuring tok/req…");
  }
  if (r.toolprune.applied.length > 0) parts.push(`${r.toolprune.applied.length}/${r.toolprune.catalogCount} pruned`);
  if (r.toolprune.usedCount > 0 || r.toolprune.sessionsObserved > 0) {
    const obs: string[] = [];
    if (r.toolprune.sessionsObserved > 0) obs.push(`${r.toolprune.sessionsObserved} sess`);
    if (r.toolprune.promptsObserved > 0) obs.push(`${r.toolprune.promptsObserved} prompts`);
    const used = r.toolprune.usedCount > 0 ? `used ${r.toolprune.usedCount}/${r.toolprune.catalogCount}` : "";
    parts.push([used, obs.length ? `(${obs.join(", ")})` : ""].filter(Boolean).join(" "));
  }
  if (r.month.prunedSessions > 0 && r.month.savedTokens <= 0) {
    parts.push(`month: ${r.month.prunedSessions} sess` + (r.month.prunedRequests > 0 ? `, ${r.month.prunedRequests} reqs` : "") + (r.month.prunedToolRequests > 0 ? ` (${fmtTok(r.month.prunedToolRequests)} tool-schemas omitted)` : ""));
  }
  return parts.join(" · ");
}

function teRepoLoopguardLine(r: TokenEconomizerRepo): string {
  const parts: string[] = [];
  if (r.loopguard.envelope !== null) parts.push(`envelope ${r.loopguard.envelope} tool calls (${r.loopguard.greenTurns} green turns)`);
  else if (r.loopguard.greenTurns > 0) parts.push(`learning ${r.loopguard.greenTurns}/${r.loopguard.minSamples} green turns`);
  const acts = teLoopguardText(r.month.nudges, r.month.aborts);
  if (acts) parts.push(`month: ${acts}`);
  return parts.join(" · ");
}

function teHostHasData(d: TokenEconomizerSummary): boolean {
  return Boolean(
    d.repos.length
      || teSessionsText(d.totals)
      || teOverheadText(d.totals)
      || teHostMicroskillsLine(d)
      || teHostToolpruneLine(d)
      || teLoopguardText(d.totals.nudges, d.totals.aborts),
  );
}
// Plots are drawn at their real pixel size so the axis text stays at the pane's CSS size.
const plotObserver = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const plot = entry.target as any;
    if (plot.clientWidth > 0 && plot.clientHeight > 0) plot.innerHTML = plot.draw(plot.clientWidth, plot.clientHeight);
  }
});
const root = ref<HTMLElement>();
const byId = (id: string): HTMLElement => root.value?.querySelector<HTMLElement>(`#${id}`) as HTMLElement;

// claude2's request(): the webview's message round trip, here a POST to the tab's backend.
async function request(action: string, data: Record<string, unknown>): Promise<Reply> {
  try {
    const reply = await post<any>(props.tab, action, data);
    return { ok: true, payload: "payload" in reply ? reply.payload : reply };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// The Models view: what this host's CLI lists now, asked each time it opens, and under it the Default Model.
// claude3 has no presets, so claude2's Show, Preset and Alias columns have nothing to act on here.
const view = ref<"quota" | "te" | "models">("quota");
watch(() => props.active && view.value === "te", (shown) => {
  if (!shown) teNotes.value?.close();
});
const modelRows = ref<ModelRow[]>([]);
const modelsNote = ref("");
const cliVersions = ref<Partial<Record<HostName, string>>>({});
const olderHosts = computed(() => olderCli(cliVersions.value));
// Sends one action to every host; the answer is a "host: error" line for each that failed.
async function postEveryHost(action: string, body: Record<string, unknown>): Promise<string[]> {
  const hosts = Object.keys(HOSTS) as HostName[];
  const results = await Promise.allSettled(hosts.map((host) => postHost(host, action, body)));
  return hosts.flatMap((host, index) => { const result = results[index]; return result.status === "rejected" ? [`${host}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`] : []; });
}
// The Models view's Update: Claude Code and agy on every host, then the table asked again. A CLI's own failed
// update comes as that backend's cliUpdateFailed dialog (api.ts); here only a host that couldn't be asked.
const cliUpdating = ref(false);
async function updateClis(): Promise<void> {
  cliUpdating.value = true;
  const failed = await postEveryHost("updateCli", {});
  cliUpdating.value = false;
  if (failed.length) void say("The update didn't run on every host:\n" + failed.join("\n"));
  if (!unmounted && view.value === "models") await openModels();
}
// The whole table is for reference: what a turn runs on is hardwired (shared/types.ts's modelChoice).
// The Default Model is what a new session starts on, set on every host at once. Shown is this tab's host's,
// blank while it has none (new sessions there follow autoModel).
// ponytail: a host down at the change keeps its old default; pick again once it is back.
async function setDefaultModel(select: HTMLSelectElement): Promise<void> {
  const failed = await postEveryHost("defaultModel", { model: select.value as TurnModel });
  // A refusal here changes nothing Vue sees, so the select is put back by hand to what this host holds.
  select.value = modelPicks[props.tab.host]?.defaultModel ?? "";
  if (failed.length) void say("The Default Model wasn't set on every host:\n" + failed.join("\n"));
}
// Whether the Default Model follows Fable's pace line by itself (server/main.ts's sendQuota), on every host at once too.
async function setAutoDefault(box: HTMLInputElement): Promise<void> {
  const failed = await postEveryHost("autoDefault", { on: box.checked });
  box.checked = modelPicks[props.tab.host]?.autoDefault ?? false;
  if (failed.length) void say("Auto-switch wasn't set on every host:\n" + failed.join("\n"));
}
// Asks every host (src/modelsWatch.ts), which also counts the pane as seen, clearing its light red; this tab's host fills the table.
async function openModels(): Promise<void> {
  view.value = "models";
  modelsNote.value = "Asking the CLI...";
  cliVersions.value = {};
  const got = await checkModels(true);
  if (unmounted) return;
  modelsNote.value = "";
  cliVersions.value = Object.fromEntries((Object.keys(HOSTS) as HostName[]).map((host) => [host, got[host] instanceof Error ? "?" : (got[host] as { version: string }).version]));
  const mine = got[props.tab.host];
  if (mine instanceof Error) {
    void say("Could not load the model list: " + mine.message);
    return;
  }
  if (mine.limitsError) void say("Could not load the models' token limits: " + mine.limitsError);
  if (mine.agyError) void say("Could not load Gemini's models from agy on " + props.tab.host + ": " + mine.agyError);
  modelRows.value = mine.rows;
}

async function load(force: boolean): Promise<void> {
  updating = force;
  // The first render asks for the current month itself; later loads refresh it, and only Update
  // makes the server rescan Speechmatics' job list instead of serving its copy.
  if (force || !loading) loadSpeechmatics(new Date().toISOString().slice(0, 7), force);
  void loadTe();
  render();
  const reply = await request("quota", { force });
  if (unmounted) return;
  loading = false;
  updating = false;
  if (reply.ok) payload = reply.payload;
  else payload.state = Object.assign({}, payload.state, { error: reply.error || "Could not load quota history." });
  render();
}

// Every 30s the stats server's newest reading (never the usage endpoint), so the panes of every
// window match. apiCosts comes only with a full load, so it is kept.
async function sync(): Promise<void> {
  if (!loading && !updating) {
    void loadTe();
    const reply = await request("quotaSync", { readAt: payload.readAt || 0, error: (payload.state && payload.state.error) || "" });
    if (unmounted) return;
    if (reply.ok && reply.payload && !updating) payload = Object.assign({}, payload, reply.payload);
  }
  render();
}

// A rescan shows "..." while it runs.
function loadSpeechmatics(month: string, rescan = false): void {
  const prior = speechmatics[month];
  if (rescan || !(month in speechmatics)) speechmatics[month] = undefined;
  void request("speechmatics", { month, rescan }).then((reply) => {
    if (unmounted) return;
    speechmatics[month] = reply.ok && reply.payload ? reply.payload : Object.assign({}, prior, { error: true });
    renderCredits();
  });
}

function render(): void {
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const update = byId("q-update") as HTMLButtonElement;
  update.disabled = updating;
  update.textContent = updating ? "Updating..." : "Update";
  const errorNode = byId("q-error");
  const error = payload.state && payload.state.error ? payload.state.error : null;
  errorNode.hidden = !error;
  errorNode.textContent = error || "";
  renderCredits();
  const graphsNode = byId("q-graphs");
  const pane = root.value!;
  const five = buildWindowGraph("five", "5h", 5 * 60 * 60 * 1000, [{ field: "five_pct", reset: "five_resets", name: "5h", color: "#000" }], rows);
  const seven = buildWindowGraph("seven", "7d", 7 * 24 * 60 * 60 * 1000, [{ field: "seven_pct", reset: "seven_resets", name: "7d", color: "#2457d6" }, { field: "fable_pct", reset: "fable_resets", name: modelLabel(), color: "#c62828" }], rows);
  // The Google plan's two Gemini windows, read from agy with each reading (rows' g fields), under
  // Claude's two: the grid is two wide. No Fable line, and no reading from a host where agy is signed out.
  const g5 = buildWindowGraph("g5", "Gemini 5h", 5 * 60 * 60 * 1000, [{ field: "g5_pct", reset: "g5_resets", name: "5h", color: "#000" }], rows);
  const g7 = buildWindowGraph("g7", "Gemini 7d", 7 * 24 * 60 * 60 * 1000, [{ field: "g7_pct", reset: "g7_resets", name: "7d", color: "#2457d6" }], rows);
  const graphs = [five, seven, g5, g7];
  const visibleGraphs = expanded.value ? graphs.filter((graph) => graph.key === expanded.value) : graphs;
  pane.className = "settings" + (expanded.value ? " expanded" : "");
  graphsNode.className = "graphs" + (expanded.value ? " single" : "");
  plotObserver.disconnect();
  graphsNode.replaceChildren();
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = loading ? "Taking a reading..." : "Nothing recorded yet...";
    graphsNode.appendChild(empty);
    return;
  }
  for (const graph of visibleGraphs) graphsNode.appendChild(graphElement(graph));
  bindGraphControls(graphsNode);
  measureExpandedPlot();
}

function renderAge(): void {
  const age = byId("q-age");
  if (age) {
    age.textContent = payload.readAt ? elapsed(payload.readAt) : "";
    age.style.background = payload.state && payload.state.pausedUntil > Date.now() ? "#ffd0d0" : "";
  }
}

function elapsed(at: number): string {
  const ageMs = Math.max(0, Date.now() - at);
  return Math.floor(ageMs / 60000) + ":" + String(Math.floor((ageMs % 60000) / 1000)).padStart(2, "0");
}

// The month selector drives all three figures (Claude, Gemini, ASR); the TokenEconomizer view shares its month.
// Claude is the extra-usage dollars spent: the current month takes the live reading first;
// otherwise, and for past months, the newest row in that month with a credits block.
// Gemini sums drops in remaining Google One AI credits across the month at $0.01/credit.
// Months are UTC: Claude's credits reset at 00:00 UTC on the 1st.
function renderCredits(): void {
  const node = byId("q-credits");
  if (!node) return;
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const { start, end, key, label } = monthBounds(creditMonth.value);
  const older = rows.length > 0 && rows[0].at < start;
  const nav = '<span class="q-nav"><button data-month="older"' + (older ? "" : " disabled") + ">‹</button><span>" + label + '</span><button data-month="newer"' + (creditMonth.value === 0 ? " disabled" : "") + ">›</button></span>";
  const live = creditMonth.value === 0 && payload.state && payload.state.credits;
  let spent = live ? numeric(live.spentUsd) : null;
  if (spent === null) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (rows[index].at >= start && rows[index].at < end && numeric(rows[index].spent_usd) !== null) {
        spent = numeric(rows[index].spent_usd);
        break;
      }
    }
  }
  const claudeValue = spent === null ? (loading && creditMonth.value === 0 ? "..." : "—") : escapeHtml(money(spent));
  const claude = '<span class="q-cost">Claude: ' + claudeValue + "</span>";
  const liveGemini = creditMonth.value === 0 && payload.state?.at && payload.state?.gemini
    ? { at: payload.state.at, g_credits: payload.state.gemini.g_credits }
    : null;
  const gem = geminiCreditSpend(rows, start, end, liveGemini);
  const gemValue = gem === null ? (loading && creditMonth.value === 0 ? "..." : "—") : escapeHtml(money(gem.usd));
  const gemTitle = gem === null
    ? "Gemini overage charges (tracked from Google One AI credit drops)"
    : "Gemini AI credit overages: " + gem.credits + " cr spent (~" + money(gem.usd) + " at $0.01/cr)"
      + (creditMonth.value === 0 && gem.remaining !== null ? ", " + gem.remaining + " cr left" : "");
  const gemini = '<span class="q-cost" title="' + escapeHtml(gemTitle) + '">Gemini: ' + gemValue + "</span>";
  // Speechmatics months are Los Angeles time. ERR marks a failed latest read.
  if (!(key in speechmatics)) loadSpeechmatics(key);
  const asr = speechmatics[key];
  let speech = '<span class="q-cost">ASR: ...</span>';
  if (asr !== undefined) {
    const parts = ["ASR:"];
    if (asr.error) parts.push("ERR");
    if (typeof asr.usd === "number") parts.push(escapeHtml(money(asr.usd)));
    const hours = typeof asr.hrs === "number" ? escapeHtml(asr.hrs.toFixed(1)) + " audio hours" : "never read";
    speech = '<span class="q-cost" title="tv ASR on Speechmatics: ' + hours + '">' + parts.join(" ") + "</span>";
  }
  node.innerHTML = nav + claude + gemini + speech;
  renderAge();
}

function creditsClick(event: MouseEvent): void {
  const button = (event.target as HTMLElement).closest("button");
  if (!button) return;
  creditMonth.value = Math.max(0, creditMonth.value + (button.dataset.month === "older" ? 1 : -1));
  renderCredits();
  void loadTe();
}

function money(value: number): string {
  return "$" + Number(value).toFixed(2);
}

function graphElement(graph: any): HTMLElement {
  const graphNode = document.createElement("section");
  graphNode.className = "graph";
  const periods = graph.periods;
  const back = Math.min(backs[graph.key] || 0, Math.max(0, periods.length - 1));
  backs[graph.key] = back;
  const period = periods[periods.length - 1 - back];
  graphNode.innerHTML = '<div class="graph-head"><span class="graph-name">' + escapeHtml(graph.title) + "</span>" + legendHtml(graph) + "</div>";
  if (!period) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Nothing recorded yet...";
    graphNode.appendChild(empty);
    return graphNode;
  }
  const periodBar = document.createElement("div");
  periodBar.className = "period";
  periodBar.dataset.help = "quota graph period";
  periodBar.innerHTML = '<button data-page="older" data-key="' + graph.key + '" ' + (back >= periods.length - 1 ? "disabled" : "") + ">‹</button><span>" + escapeHtml(period.label) + '</span><button data-page="newer" data-key="' + graph.key + '" ' + (back === 0 ? "disabled" : "") + ">›</button>";
  const plot = document.createElement("div") as any;
  plot.className = "plot";
  plot.dataset.expand = graph.key;
  plot.dataset.help = "quota graph";
  plot.draw = (width: number, height: number) => drawSvg(period, width, height);
  plot.innerHTML = plot.draw(256, 140);
  plotObserver.observe(plot);
  const figures = document.createElement("div");
  figures.className = "figures";
  figures.innerHTML = figuresHtml(period);
  graphNode.append(periodBar, plot, figures);
  return graphNode;
}

function bindGraphControls(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>("[data-page]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const key = button.dataset.key!;
      backs[key] = Math.max(0, (backs[key] || 0) + (button.dataset.page === "older" ? 1 : -1));
      render();
    });
  });
  root.querySelectorAll<HTMLElement>("[data-expand]").forEach((plot) => {
    plot.addEventListener("click", () => {
      expanded.value = expanded.value === plot.dataset.expand ? null : plot.dataset.expand!;
      render();
    });
  });
}

function measureExpandedPlot(): void {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (!expanded.value) return;
  fitExpanded();
  resizeObserver = new ResizeObserver(() => fitExpanded());
  resizeObserver.observe(byId("q-graphs"));
}

// The expanded card keeps the small graphs' 256x140 plot shape, so its width is whatever
// the leftover height allows (capped by the pane width); the flex row then centres it.
function fitExpanded(): void {
  const container = byId("q-graphs");
  const card = container && container.querySelector<HTMLElement>(".graph");
  const plot = card && card.querySelector(".plot");
  if (!container || !card || !plot) return;
  const styles = getComputedStyle(card);
  const frameX = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight) + parseFloat(styles.borderLeftWidth) + parseFloat(styles.borderRightWidth);
  const chromeY = card.getBoundingClientRect().height - plot.getBoundingClientRect().height;
  const roomWidth = container.clientWidth - frameX;
  const roomHeight = container.clientHeight - chromeY;
  const width = Math.max(256, Math.floor(Math.min(roomWidth, roomHeight * (256 / 140))));
  card.style.width = width + frameX + "px";
}

function buildWindowGraph(key: string, title: string, lengthMs: number, seriesDefs: { field: string; reset: string; name: string; color: string }[], rows: any[]): any {
  const periods: any[] = [];
  function findPeriod(end: number): any {
    let existing = periods.find((period) => Math.abs(period.end - end) <= 600000);
    if (!existing) {
      existing = { key, start: end - lengthMs, end, label: stamp(end, lengthMs < 24 * 60 * 60 * 1000 ? undefined : "short"), series: seriesDefs.map((def) => ({ name: def.name, color: def.color, points: [] })) };
      periods.push(existing);
    }
    return existing;
  }
  for (const row of rows) {
    seriesDefs.forEach((def, index) => {
      const value = numeric(row[def.field]);
      const resetSeconds = numeric(row[def.reset]) || (key === "seven" ? numeric(row.seven_resets) : null);
      if (value === null || resetSeconds === null) return;
      const end = resetSeconds * 1000;
      if (row.at <= end || (value > 0 && row.at - end < 600000)) {
        findPeriod(end).series[index].points.push({ t: Math.min(row.at, end), v: value });
      }
    });
  }
  return { key, title, periods: periods.filter((period) => period.series.some((series: any) => series.points.length > 0)).sort((left, right) => left.end - right.end) };
}

function drawSvg(period: any, width: number, height: number): string {
  const yMax = 100;
  const yMin = 0;
  const fractions = [0, 0.5, 1];
  const labels = fractions.map((fraction) => axisLabel(yMin + (yMax - yMin) * fraction));
  // The gutter grows with the widest label or the labels run off the left edge of the viewBox.
  const fontSize = 14 * zoom;
  const labelWidth = Math.max(...labels.map((label) => label.length)) * 0.62 * fontSize;
  const margin = { left: Math.ceil(labelWidth) + 8, right: 6, top: Math.ceil(fontSize * 0.6), bottom: Math.ceil(fontSize * 0.6) + 12 };
  const plotWidth = Math.max(1, width - margin.left - margin.right);
  const plotHeight = Math.max(1, height - margin.top - margin.bottom);
  const x = (time: number) => margin.left + ((time - period.start) / (period.end - period.start)) * plotWidth;
  const y = (value: number) => margin.top + (1 - (Math.min(yMax, Math.max(yMin, value)) - yMin) / (yMax - yMin)) * plotHeight;
  let svg = '<svg viewBox="0 0 ' + width + " " + height + '" role="img">';
  fractions.forEach((fraction, index) => {
    const yValue = y(yMin + (yMax - yMin) * fraction);
    svg += '<line x1="' + margin.left + '" x2="' + (width - margin.right) + '" y1="' + yValue + '" y2="' + yValue + '" stroke="rgba(0,0,0,0.15)" />';
    svg += '<text x="' + (margin.left - 5) + '" y="' + (yValue + fontSize * 0.35) + '">' + escapeHtml(labels[index]!) + "</text>";
  });
  for (const time of gridTimes(period)) {
    const xValue = x(time);
    svg += '<line x1="' + xValue + '" x2="' + xValue + '" y1="' + margin.top + '" y2="' + (height - margin.bottom) + '" stroke="rgba(0,0,0,0.15)" />';
  }
  svg += '<line x1="' + margin.left + '" y1="' + y(0) + '" x2="' + (width - margin.right) + '" y2="' + y(yMax) + '" stroke="rgba(0,0,0,0.45)" stroke-dasharray="5 4" stroke-width="1" />';
  for (const series of period.series) {
    const points = carriedPoints(series.points, period).sort((left, right) => left.t - right.t);
    if (points.length === 1) {
      svg += '<circle cx="' + x(points[0]!.t) + '" cy="' + y(points[0]!.v) + '" r="2.4" fill="' + series.color + '" />';
    } else if (points.length > 1) {
      svg += '<polyline points="' + points.map((point) => x(point.t) + "," + y(point.v)).join(" ") + '" fill="none" stroke="' + series.color + '" stroke-width="1.6" />';
    }
  }
  return svg + "</svg>";
}

function carriedPoints(points: { t: number; v: number }[], period: any): { t: number; v: number }[] {
  const sorted = points.slice().sort((left, right) => left.t - right.t);
  if (sorted.length === 0) return sorted;
  // A window starts at 0, so the line runs from there to the first reading however late that came.
  if (sorted[0]!.t > period.start) sorted.unshift({ t: period.start, v: 0 });
  const knownTo = Math.min(period.end, payload.readAt || Date.now());
  const last = sorted[sorted.length - 1]!;
  if (last.t < knownTo) sorted.push({ t: knownTo, v: last.v });
  return sorted;
}

function figuresHtml(period: any): string {
  const parts: string[] = [];
  for (const series of period.series) {
    const points = carriedPoints(series.points, period);
    if (points.length) parts.push("<span>" + escapeHtml(series.name + " " + axisLabel(points[points.length - 1]!.v)) + "</span>");
  }
  const done = Math.max(0, Math.min(1, (Date.now() - period.start) / (period.end - period.start)));
  parts.push("<span>" + Math.round(done * 100) + "%</span>");
  parts.push("<span>" + escapeHtml(timeLeft(period.end - Date.now())) + "</span>");
  return parts.join("");
}

function gridTimes(period: any): number[] {
  const times: number[] = [];
  const step = period.end - period.start <= 6 * 60 * 60 * 1000 ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  for (let cursor = Math.ceil(period.start / step) * step; cursor < period.end; cursor += step) {
    if (cursor > period.start) times.push(cursor);
  }
  return times;
}

function modelLabel(): string {
  const windows = payload.state && Array.isArray(payload.state.windows) ? payload.state.windows : [];
  const model = windows.find((windowState: any) => windowState.key === "model");
  return model && model.label ? model.label : "Fable";
}

function legendHtml(graph: any): string {
  if (graph.key !== "seven") return "";
  return '<span class="legend"><span class="swatch blue"></span>7d <span class="swatch red"></span>' + escapeHtml(modelLabel()) + "</span>";
}

function axisLabel(value: number): string {
  return Math.round(value) + "%";
}
function timeLeft(ms: number): string {
  if (ms <= 0) return "period over";
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return days + "d " + (hours % 24) + "h left";
  if (hours > 0) return hours + "h " + (minutes % 60) + "m left";
  return minutes + "m left";
}
function stamp(ms: number, weekday?: "short"): string {
  const time = new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hourCycle: "h23", timeZone }).replace(/^0/, "");
  return new Date(ms).toLocaleDateString([], { weekday, month: "numeric", day: "numeric", timeZone }) + " " + time;
}
function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

onMounted(() => {
  window.addEventListener("focus", renderAge);
  window.addEventListener("keydown", onNotesKey, true);
  window.addEventListener("resize", positionTeNotes);
  document.addEventListener("visibilitychange", renderAge);
  document.addEventListener("click", renderAge);
  timers.push(window.setInterval(() => void (props.active && load(false)), 5 * 60 * 1000), window.setInterval(renderAge, 10 * 1000), window.setInterval(() => void (props.active && sync()), 30 * 1000));
  void load(false);
});
onBeforeUnmount(() => {
  unmounted = true;
  teNotes.value?.close();
  window.removeEventListener("focus", renderAge);
  window.removeEventListener("keydown", onNotesKey, true);
  window.removeEventListener("resize", positionTeNotes);
  document.removeEventListener("visibilitychange", renderAge);
  document.removeEventListener("click", renderAge);
  timers.forEach((timer) => window.clearInterval(timer));
  plotObserver.disconnect();
  resizeObserver?.disconnect();
});
</script>

<template>
  <div id="q-pane" ref="root" class="settings">
    <div class="title">
      <div class="title-row top">
        <!-- Tabs act as radio buttons. -->
        <div class="tab-row"><button class="tab" :class="{ selected: view === 'quota' }" data-help="Settings Quotas" @click="view = 'quota'">Quotas</button><button class="tab" :class="{ selected: view === 'te' }" data-help="Settings TokenEconomizer" @click="openTe">TokenEconomizer</button><button class="tab" :class="{ selected: view === 'models', due: modelsChanged }" data-help="Settings Models" @click="openModels">Models</button></div>
        <div v-show="view === 'quota'" class="actions"><button id="q-update" data-help="Settings Update" @click="load(true)">Update</button><span id="q-age"></span></div>
        <button class="close" data-help="Settings Close" @click="emit('close')">Close</button>
      </div>
      <div v-show="view === 'quota'" class="title-row"><div id="q-credits" class="credits" data-help="Settings credits" @click="creditsClick"></div></div>
    </div>
    <div id="q-error" v-show="view === 'quota'" class="error" hidden></div>
    <div v-show="view === 'quota'" class="quota-body" :class="{ single: !!expanded }">
      <div id="q-graphs" class="graphs"></div>
    </div>
    <section v-show="view === 'te'" class="te-section" data-help="Settings TokenEconomizer Stats">
      <div class="te-head">
        <div class="credits" data-help="Settings TokenEconomizer month" @click="creditsClick"><span class="q-nav"><button data-month="older" :disabled="!teOlder">‹</button><span>{{ teMonthLabel }}</span><button data-month="newer" :disabled="creditMonth === 0">›</button></span></div>
        <button data-help="Settings TokenEconomizer Notes" @click="toggleTeNotes">Notes</button>
      </div>
      <div v-if="teFleet.hostsReady && teFleet.hasData" class="te-fleet">
        <span><b>All hosts:</b></span>
        <span v-if="teFleet.savedTokens" class="te-good">Saved: {{ fmtTok(teFleet.savedTokens) }} prompt tok</span>
        <span v-if="teFleet.pruned" class="te-good">Tool pruning: {{ teFleet.pruned }} pruned<template v-if="teFleet.prunedReqs"> ({{ teFleet.prunedReqs }} reqs)</template></span>
        <span v-if="teFleet.activeFacts || teFleet.formingFacts || teFleet.injectedSessions" class="te-good">Micro-skills: <template v-if="teFleet.activeFacts">{{ teFleet.activeFacts }} active</template><template v-if="teFleet.formingFacts"><template v-if="teFleet.activeFacts">, </template>{{ teFleet.formingFacts }} forming</template><template v-if="teFleet.injectedSessions"><template v-if="teFleet.activeFacts || teFleet.formingFacts"> · </template>injected {{ teFleet.injectedSessions }} sess</template></span>
        <span v-if="teFleet.nudges || teFleet.aborts" class="te-good">Loop guard: {{ teLoopguardText(teFleet.nudges, teFleet.aborts) }}</span>
        <span v-if="teFleet.overhead">Overhead: {{ fmtTok(teFleet.overhead) }} tok<template v-if="teFleet.proposerRuns || teFleet.judgeCalls"> ({{ [teFleet.proposerRuns ? `${teFleet.proposerRuns} proposer` : '', teFleet.judgeCalls ? `${teFleet.judgeCalls} judge` : ''].filter(Boolean).join(', ') }})</template></span>
        <span v-if="teFleet.sessions || teFleet.active">Sessions: <template v-if="teFleet.sessions">{{ teFleet.sessions }} folded</template><template v-if="teFleet.active"><template v-if="teFleet.sessions"> (+{{ teFleet.active }} active)</template><template v-else>{{ teFleet.active }} active</template></template></span>
      </div>
      <div v-for="host in teHosts" :key="host" class="te-host">
        <div class="te-host-head">
          <span class="te-host-name">{{ host }}</span>
          <template v-if="teByHost[host].data">
            <span v-if="!teByHost[host].data!.installed" class="te-warn">not installed</span>
            <template v-else>
              <span>{{ teConfigLine(teByHost[host].data!) }}</span>
              <span v-if="teCatalogLine(teByHost[host].data!)">{{ teCatalogLine(teByHost[host].data!) }}</span>
            </template>
          </template>
          <span v-else-if="teByHost[host].loading">Loading…</span>
          <span v-else-if="teByHost[host].error" class="te-warn">{{ teByHost[host].error }}</span>
        </div>

        <template v-if="teByHost[host].data?.installed">
          <div v-for="(p, agent) in teByHost[host].data!.paused" :key="'pause-' + agent" class="te-warn">
            Side calls paused for {{ agent }}: {{ p.reason || 'signed out' }}
          </div>
          <div v-if="teByHost[host].data!.errors.count" class="te-warn">
            {{ teByHost[host].data!.errors.count }} error(s) in errors.log — latest: {{ teByHost[host].data!.errors.last }}
          </div>

          <div v-if="!teHostHasData(teByHost[host].data!)" class="te-empty">No activity or savings yet.</div>
          <div v-else class="te-summary">
            <div v-if="teHostToolpruneLine(teByHost[host].data!)" class="te-row">
              <span class="te-good"><b>Tool pruning:</b> {{ teHostToolpruneLine(teByHost[host].data!) }}</span>
            </div>
            <div v-if="teHostMicroskillsLine(teByHost[host].data!)" class="te-row">
              <span class="te-good"><b>Micro-skills:</b> {{ teHostMicroskillsLine(teByHost[host].data!) }}</span>
            </div>
            <div v-if="teLoopguardText(teByHost[host].data!.totals.nudges, teByHost[host].data!.totals.aborts)" class="te-row">
              <span class="te-good"><b>Loop guard:</b> {{ teLoopguardText(teByHost[host].data!.totals.nudges, teByHost[host].data!.totals.aborts) }}</span>
            </div>
            <div v-if="teOverheadText(teByHost[host].data!.totals)" class="te-row">
              <span><b>Overhead:</b> {{ teOverheadText(teByHost[host].data!.totals) }}</span>
            </div>
            <div v-if="teSessionsText(teByHost[host].data!.totals)" class="te-row">
              <span><b>Sessions processed:</b> {{ teSessionsText(teByHost[host].data!.totals) }}</span>
            </div>
          </div>

          <div v-for="repo in teByHost[host].data!.repos" :key="repo.key + ':' + repo.agent" class="te-repo">
            <div class="te-repo-head">
              <span class="te-repo-name">{{ repo.label.replace(/^mark-hahn\//i, "") }}</span>
              <span class="te-agent">{{ repo.agent }}</span>
              <span v-if="teSessionsText(repo.month, true)">{{ teSessionsText(repo.month, true) }}</span>
              <span v-if="repo.month.savedTokens" class="te-good">saved {{ fmtTok(repo.month.savedTokens) }} tok</span>
              <span v-if="repo.month.overheadTokens">oh {{ fmtTok(repo.month.overheadTokens) }}</span>
            </div>
            <div v-if="teRepoToolpruneLine(repo)" class="te-detail">
              <b>Tool pruning:</b> {{ teRepoToolpruneLine(repo) }}
            </div>
            <div v-if="repo.toolprune.applied.length" class="te-detail te-tools"><b>Pruned:</b> {{ repo.toolprune.applied.join(", ") }}</div>
            <div v-if="repo.toolprune.pending.length" class="te-detail te-tools"><b>Pending auto-prune:</b> {{ repo.toolprune.pending.join(", ") }}</div>
            <div v-if="tePendingOnly(repo).length" class="te-detail te-tools"><b>Proposed:</b> {{ tePendingOnly(repo).join(", ") }}</div>
            <div v-if="repo.toolprune.kept.length" class="te-detail te-tools"><b>Restored (kept):</b> {{ repo.toolprune.kept.join(", ") }}</div>
            <div v-if="repo.toolprune.topUnused.length" class="te-detail te-tools">
              <b>Unused streaks:</b> {{ repo.toolprune.topUnused.map((u) => `${u.tool} (${u.sessions}s/${u.prompts}p)`).join(", ") }}
            </div>
            <div v-if="teRepoMicroskillsLine(repo)" class="te-detail">
              <b>Micro-skills:</b> {{ teRepoMicroskillsLine(repo) }}
            </div>
            <ul v-if="repo.microskills.facts.length" class="te-facts">
              <li v-for="(fact, idx) in repo.microskills.facts" :key="idx">{{ fact }}</li>
            </ul>
            <div v-if="teRepoLoopguardLine(repo)" class="te-detail">
              <b>Loop guard:</b> {{ teRepoLoopguardLine(repo) }}
            </div>
            <div v-if="teOverheadText(repo.month)" class="te-detail">
              <b>Overhead:</b> {{ teOverheadText(repo.month) }}
            </div>
          </div>
        </template>
      </div>
    </section>
    <div v-show="view === 'models'" class="models-view">
      <div class="models-head"><h2>Models By Value</h2><button data-help="Settings Models Update" :disabled="cliUpdating" @click="updateClis">{{ cliUpdating ? "Updating..." : "Update" }}</button></div>
      <div class="cli-versions"><span v-for="host in (Object.keys(HOSTS) as HostName[])" :key="host" :class="{ warn: olderHosts.includes(host) || cliVersions[host] === '?' }">{{ host }}: {{ cliVersions[host] ?? '…' }}</span></div>
      <div v-if="modelsChanges" class="models-changes">
        <h3>Changes found {{ new Date(modelsChanges.at).toLocaleString() }}</h3>
        <div v-for="[hosts, change] in modelsChanges.lines" :key="hosts + change"><b>{{ hosts }}:</b> {{ change }}</div>
      </div>
      <table>
        <thead><tr><th>Model</th><th>Descr</th><th>Effort</th><th>Tokens</th></tr></thead>
        <tbody><tr v-for="row in modelRows" :key="(row.agy ? 'agy ' : '') + row.model"><td>{{ row.agy ? row.model : shortModel(row.model) }}</td><td>{{ row.name }}</td><td>{{ row.effort }}</td><td>{{ row.tokens }}</td></tr></tbody>
      </table>
      <div>{{ modelsNote }}</div>
      <label class="default-model">Default Model <select :value="modelPicks[tab.host]?.defaultModel ?? ''" aria-label="Default Model" data-help="Settings Default Model" @change="setDefaultModel($event.target as HTMLSelectElement)"><option v-for="pick in TURN_MODELS" :key="pick" :value="pick">{{ modelPickLabel(pick) }}</option></select></label>
      <label class="auto-default" data-help="Settings Auto-switch"><input type="checkbox" :checked="modelPicks[tab.host]?.autoDefault ?? false" @change="setAutoDefault($event.target as HTMLInputElement)" />Auto-switch between O and F as Fable crosses its pace line</label>
    </div>
    <Teleport to="body">
      <dialog ref="teNotes" class="te-notes-pop">
        <h3>TokenEconomizer Notes</h3>
        <div class="te-notes-body">
          <p class="te-notes-reset"><b>Monthly counters reset 1st UTC · learned facts, pruned tools &amp; envelopes persist.</b></p>
          <h4>Config &amp; host header</h4>
          <dl>
            <dt>ms</dt><dd><b>Micro-skills</b> — learns repo facts (build/test commands, flags, quirks) and injects them at session start.</dd>
            <dt>envfacts</dt><dd>LLM-free micro-skills layer: learns from repeated command/environment failures with zero model calls (Claude Code and <code>agy</code>).</dd>
            <dt>distiller</dt><dd>Paid micro-skills proposer: every 3 sessions runs a small Sonnet call to distill extra facts from recent sessions (Claude Code only).</dd>
            <dt>envfacts+distiller</dt><dd>Both micro-skills layers enabled (what <code>microskills=on</code> sets).</dd>
            <dt>tp</dt><dd><b>Tool pruning</b> — removes persistently unused tools from future Claude Code sessions via <code>.claude/settings.local.json</code>.</dd>
            <dt>auto / propose / off</dt><dd><code>auto</code> writes the deny list after 60 min idle (protects warm prompt caches); <code>propose</code> waits for manual apply; <code>off</code> stops new pruning.</dd>
            <dt>lg</dt><dd><b>Loop guard</b> — watches for turns repeating the same errors/edits past the repo's learned baseline.</dd>
            <dt>nudge / off</dt><dd><code>nudge</code> asks a Sonnet judge if a turn is stuck, injects a redirect suggestion, then warns if still stuck (never kills a turn itself); <code>off</code> disables it.</dd>
            <dt>map / history=on / shadow</dt><dd>Optional flags when enabled: aider repo map, import of prior Claude logs, or dry-run logging without acting.</dd>
            <dt>catalog</dt><dd>Tools a fresh session loads on that host (and CLI version), recorded so tool pruning knows every eligible tool.</dd>
          </dl>
          <h4>Savings &amp; activity</h4>
          <dl>
            <dt>Saved / tok/req</dt><dd>Measured prompt tokens removed per API request by pruned tools (cached from one <code>te toolprune measure</code> probe per pruned set) × requests run without them.</dd>
            <dt>pruned / pending / proposed</dt><dd>Tools removed from sessions / waiting for the 60-min idle window / suggested for pruning.</dd>
            <dt>Restored (kept)</dt><dd>Tools you restored manually; auto-prune will not remove them again.</dd>
            <dt>tool-schemas omitted</dt><dd>Pruned tools × requests run without them this month.</dd>
            <dt>Unused streaks (Ns/Mp)</dt><dd>Never-used tools counting consecutive unused sessions (<code>s</code>) and prompts (<code>p</code>) toward pruning (10 prompts over 2+ sessions, or 5 sessions).</dd>
            <dt>active / forming</dt><dd>Confirmed micro-skill facts injected at session start (after 3 confirmations) vs. candidates still forming.</dd>
            <dt>envelope / green turns</dt><dd>Typical tool-call length learned from turns that finished cleanly (needs 5 green turns before Loop guard activates).</dd>
            <dt>redirects / notices</dt><dd>Mid-turn Loop guard redirect injections and still-stuck warnings fired this month.</dd>
            <dt>Overhead (oh)</dt><dd>Tokens spent by TokenEconomizer's own Sonnet <b>proposer runs</b> (micro-skills) and <b>judge calls</b> (loop guard).</dd>
            <dt>folded / active / imp</dt><dd>Finished sessions TokenEconomizer processed this month, currently open sessions, and imported historical sessions.</dd>
          </dl>
        </div>
        <div class="te-notes-foot"><button data-help="Settings TokenEconomizer Notes Close" @click="teNotes?.close()">Close</button></div>
      </dialog>
    </Teleport>
  </div>
</template>

<style>
/* claude2's Quotas pane styles at zoom 1, under .settings. */
.settings { --blue: #2457d6; --red: #c62828; min-height: 0; display: flex; flex-direction: column; gap: 16px; padding: 4px 32px 28px; background: var(--page); font-size: 14px; line-height: 1.4; overflow: hidden; }
/* Buttons are 20% smaller than claude2's (padding and height; the text stays within 14-18px). */
.settings button { padding: 3px 6.4px; min-height: 27px; }
/* The tabs, Update with the reading's age, and Close at the right on the first line; the month's costs on the second. */
.settings .title { display: flex; flex-direction: column; align-items: flex-start; gap: 15px; flex: none; padding-top: 6px; }
.settings .title-row { display: flex; align-items: center; gap: 15px 30px; }
.settings .title-row.top { align-self: stretch; }
.settings .title .close { margin: 0 20px 0 auto; }
.settings .tab-row { display: flex; gap: 6px; flex: none; }
.settings .tab-row .tab.selected { background: #e2e2e2; }
/* Light red (the Tabs button's): the Models list or a CLI version changed since the pane last showed it. */
.settings .tab-row .tab.due { background: #fbd9d9; border-color: #e4a7a7; }
.settings .tab-row .tab.due:hover:not(:disabled) { background: linear-gradient(var(--wash), var(--wash)), #fbd9d9; }
.settings .actions { display: flex; align-items: center; gap: 12px; font-size: 14px; }
/* align-self: the 900px rule below tops-aligns .actions, which left the age above Update's center. */
.settings #q-age { align-self: center; font-size: 14px; font-variant-numeric: tabular-nums; }
.settings .credits { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 18px; font-size: 14px; font-variant-numeric: tabular-nums; }
.settings .credits .q-nav { display: inline-flex; align-items: center; gap: 8px; }
.settings .credits button { min-height: 21px; padding: 0 4px; }
.settings .credits .q-cost { white-space: nowrap; }
.settings .quota-body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 16px; }
.settings .quota-body.single { overflow: hidden; }
.settings .graphs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; flex: none; }
.settings .graphs.single { display: flex; flex: 1; min-height: 0; overflow: auto; justify-content: center; align-items: flex-start; }
.settings .graph { width: 80%; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); padding: 11px; min-width: 0; }
.settings .graphs.single .graph { flex: none; display: flex; flex-direction: column; min-height: 0; max-width: 100%; }
.settings .graph-head { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; }
.settings .graph-name { font-weight: 700; }
.settings .legend { display: flex; align-items: center; gap: 8px; font-size: 14px; }
.settings .swatch { width: 12px; height: 2px; display: inline-block; background: var(--ink); vertical-align: middle; }
.settings .swatch.blue { background: var(--blue); }
.settings .swatch.red { background: var(--red); }
.settings .period { display: flex; align-items: center; justify-content: center; gap: 8px; margin-bottom: 8px; font-variant-numeric: tabular-nums; }
.settings .period button { min-height: 21px; padding: 0 4px; }
.settings .plot { position: relative; width: 100%; aspect-ratio: 256 / 140; border: 1px solid var(--border); cursor: pointer; background: #fff; }
.settings .graphs.single .plot { flex: none; }
.settings .plot svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.settings svg text { font-size: 14px; fill: var(--ink); text-anchor: end; }
.settings .figures { margin-top: 8px; font-size: 14px; font-variant-numeric: tabular-nums; display: flex; gap: 10px; flex-wrap: wrap; }
.settings .models-view { border: 1px solid var(--border); border-radius: 8px; background: var(--surface); padding: 12px 16px; min-height: 0; overflow: auto; }
.settings .models-view .models-head { display: flex; align-items: center; gap: 12px; margin: 0 0 6px; }
.settings .models-view .models-head h2, .settings .models-view .models-head button { font-size: 16.8px; }
.settings .models-view h2 { font-weight: 600; margin: 0; }
.settings .models-view .cli-versions { font-size: 14px; margin: 0 0 8px; }
.settings .models-view .cli-versions span { margin-right: 16px; }
.settings .models-view .cli-versions .warn { color: #c00; font-weight: 600; }
.settings .models-view .models-changes { font-size: 14px; margin: 0 0 8px; }
.settings .models-view .models-changes h3 { font-size: 14px; font-weight: 600; margin: 0 0 2px; }
.settings .models-view table { border-collapse: collapse; margin-bottom: 8px; }
.settings .models-view td, .settings .models-view th { padding: 3px 20px 3px 0; text-align: left; vertical-align: top; white-space: nowrap; }
.settings .models-view th { font-weight: 600; }
.settings .models-view .default-model { display: block; margin-top: 8px; font-size: 14px; font-weight: 600; }
.settings .models-view .auto-default { display: flex; align-items: center; gap: 6px; width: fit-content; margin-top: 8px; font-size: 14px; color: #000; cursor: pointer; }
.settings .models-view .default-model select { margin-left: 8px; font-size: 14px; font-weight: 400; color: #000; }
.settings .empty, .settings .error { border: 1px dashed var(--border); border-radius: 8px; padding: 18px; }
.settings .error { background: #fdecec; border-style: solid; }
.settings .error[hidden] { display: none; }
.settings .te-section { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 12px; font-size: 14px; font-variant-numeric: tabular-nums; color: var(--ink); }
.settings .te-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 14px; }
.settings .te-head > button { margin-right: 20px; }
.te-notes-pop { position: fixed; z-index: 40; margin: 0; padding: 14px 18px; border: 1px solid #000; border-radius: 8px; background: var(--surface); color: #000; font-size: 14px; line-height: 1.45; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.22); }
.te-notes-pop[open] { display: flex; flex-direction: column; gap: 10px; }
.te-notes-pop h3 { margin: 0; font-size: 16px; font-weight: 700; }
.te-notes-body { min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; user-select: text; }
.te-notes-reset { margin: 0; }
.te-notes-body h4 { margin: 6px 0 2px; font-size: 15px; font-weight: 700; color: #2457d6; }
.te-notes-body dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 4px 14px; }
.te-notes-body dt { font-weight: 700; white-space: nowrap; }
.te-notes-body dd { margin: 0; }
.te-notes-body code { font-size: 14px; }
.te-notes-foot { flex: none; text-align: right; }
.te-notes-foot button { padding: 3px 8px; min-height: 27px; font-size: 14px; }
.settings .te-fleet { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
.settings .te-host { display: flex; flex-direction: column; gap: 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); padding: 11px 14px; }
.settings .te-host-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
.settings .te-host-name { font-size: 15px; font-weight: 700; color: var(--blue); }
.settings .te-summary { display: flex; flex-direction: column; gap: 4px; }
.settings .te-row { display: flex; flex-wrap: wrap; gap: 2px 16px; }
.settings .te-repo { display: flex; flex-direction: column; gap: 3px; border-top: 1px solid var(--border); padding-top: 8px; }
.settings .te-repo-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; }
.settings .te-repo-name { font-weight: 700; }
.settings .te-agent { font-weight: 600; color: var(--blue); }
.settings .te-detail { padding-left: 12px; }
.settings .te-tools { overflow-wrap: anywhere; }
.settings .te-facts { margin: 2px 0 4px 28px; padding: 0; }
.settings .te-facts li { margin: 2px 0; }
.settings .te-good { color: #1b5e20; font-weight: 600; }
.settings .te-warn { color: var(--red); font-weight: 600; }
.settings .te-empty { font-size: 14px; }
/* claude2's webview-width breakpoints, measured on this column. */
.settings { container-type: inline-size; }
@container (max-width: 900px) { .settings .title-row, .settings .actions { align-items: flex-start; flex-wrap: wrap; } }
@container (max-width: 512px) { .settings .graphs { grid-template-columns: 1fr; } }
</style>
