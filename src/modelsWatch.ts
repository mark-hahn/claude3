// The Settings Models pane's content, asked of every host: when the Models button opens it, and once
// an hour in the background. `modelsChanged` is on while any host's list or CLI version differs from
// what the pane last showed (it lights the gear and the Models button). Kept in localStorage so a
// reload keeps both the flag and the hour's count.
import { ref } from "vue";
import { HOSTS, type HostName } from "../shared/config.ts";
import { sortModels, type ModelList } from "../shared/types.ts";
import { modelsDiff } from "./modelsDiff.ts";
import { postHost } from "./api.ts";

// agy: a row of agy's list (Gemini's models, and what else Antigravity offers), which goes under Claude's.
export type ModelRow = { model: string; id: string; name: string; effort: string; tokens: string; agy?: true };
// agyError: why this host's agy gave no list (not installed, or signed out there).
export type HostModels = { rows: ModelRow[]; version: string; limitsError: string; agyError: string };
type AgyList = { rows: { model: string; name: string; effort: string; tokens: number }[]; error: string };

const KEY = "claude3.models";
const HOUR = 3600e3;
const hosts = Object.keys(HOSTS) as HostName[];
// Per host, a string of what its pane would show: `seen` when the pane last opened, `latest` at the last check.
// `changes`: what had changed when the pane last opened on a change (modelsDiff), kept, with when, until an open finds another.
export type ModelsChanges = { at: number; lines: [string, string][] };
type Saved = { at: number; seen: Partial<Record<HostName, string>>; latest: Partial<Record<HostName, string>>; changes?: ModelsChanges };
const saved = (): Saved => JSON.parse(localStorage.getItem(KEY) ?? "null") ?? { at: 0, seen: {}, latest: {} };
const differs = (s: Saved): boolean => hosts.some((host) => s.seen[host] !== s.latest[host]);
export const modelsChanged = ref(differs(saved()));
export const modelsChanges = ref<ModelsChanges | null>(saved().changes ?? null);

async function loadHost(host: HostName): Promise<HostModels> {
  const [reply, version] = await Promise.all([
    postHost<{ payload: ModelList & { contextTokens: Record<string, number>; limitsError: string; agy?: AgyList } }>(host, "models", {}),
    postHost<{ version: string }>(host, "cliVersion", {}).then((r) => r.version, () => "?"),
  ]);
  const { models, names, ids, contextTokens, limitsError, agy } = reply.payload;
  // A model's window is known once a turn has run on it there (1,048,576 reads 1M). A backend not yet redeployed sends no agy list.
  const agyRows = (agy?.rows ?? []).map((row): ModelRow => ({ model: row.model, id: "", name: row.name, effort: row.effort, tokens: !row.tokens ? "" : row.tokens >= 1e6 ? `${+(row.tokens / 1e6).toFixed(1)}M` : `${Math.round(row.tokens / 1000)}K`, agy: true }));
  // The CLI lists a model's efforts weakest first, so the last is its max (none for Haiku 4.5).
  const rows = sortModels(Object.keys(models), ids).map((model) => {
    const tokens = contextTokens[ids[model] ?? ""];
    return { model, id: ids[model] || "", name: names[model] || "", effort: models[model].at(-1) ?? "", tokens: !tokens ? "" : tokens >= 1e6 ? `${tokens / 1e6}M` : `${tokens / 1000}K` };
  });
  return { rows: [...rows, ...agyRows], version, limitsError, agyError: agy?.error ?? "" };
}

// Asks every host. `opened`: the pane is showing this, so it counts as seen. A host that didn't answer
// (an Error, a CLI version of "?", or a failed token-limits read) leaves its last state alone, so an
// outage is no change.
export async function checkModels(opened = false): Promise<Record<HostName, HostModels | Error>> {
  const got = await Promise.all(hosts.map((host) => loadHost(host).catch((error) => (error instanceof Error ? error : new Error(String(error))))));
  const s = saved();
  const seenBefore = { ...s.seen };
  s.at = Date.now();
  hosts.forEach((host, i) => {
    const m = got[i];
    // A failed token-limits read (limitsError) leaves every Tokens cell empty, which would look like a change.
    if (m instanceof Error || m.version === "?" || m.limitsError) return;
    // With no network yet (the laptop just woke) the CLI lists only its built-in aliases (opus, sonnet...),
    // none of the older models by id, which would look like those were removed (win, 2026-12-31).
    if (!m.rows.some((row) => !row.agy && row.model.startsWith("claude-"))) return;
    // A failed agy list keeps the agy rows last seen, so a host where agy is signed out, or fails once, is no change.
    const agyBefore = m.agyError && s.latest[host] ? (JSON.parse(s.latest[host]!) as [string, ModelRow[]])[1].filter((row) => row.agy) : [];
    s.latest[host] = JSON.stringify([m.version, [...m.rows, ...agyBefore]]);
    // A copy saved while the CLI's aliases were part of it (three parts) is taken as seen, not as a change.
    const before = s.seen[host] === undefined ? undefined : (JSON.parse(s.seen[host]!) as unknown[]).length;
    if (opened || before !== 2) s.seen[host] = s.latest[host];
  });
  // What the pane last showed against the latest, for each host that lit the red (a host that didn't
  // answer now still shows the hourly check's change). No copy, or one with aliases, has nothing to compare.
  if (opened) {
    const pairs = hosts.flatMap((host): [HostName, string, string][] => {
      const [before, after] = [seenBefore[host], s.latest[host]];
      return before && after && before !== after && (JSON.parse(before) as unknown[]).length === 2 ? [[host, before, after]] : [];
    });
    const lines = modelsDiff(pairs);
    if (lines.length) s.changes = modelsChanges.value = { at: s.at, lines };
  }
  localStorage.setItem(KEY, JSON.stringify(s));
  modelsChanged.value = differs(s);
  // Debug: what lit the red, per host (seen = what the pane last showed, latest = this check).
  if (modelsChanged.value) console.log("modelsWatch differs", opened ? "(pane open)" : "(hourly)", JSON.stringify(hosts.filter((h) => s.seen[h] !== s.latest[h]).map((h) => ({ host: h, seen: s.seen[h], latest: s.latest[h] }))));
  return Object.fromEntries(hosts.map((host, i) => [host, got[i]])) as Record<HostName, HostModels | Error>;
}

// The hourly check, the first one an hour after the last (any page's, kept in localStorage).
export function watchModels(): void {
  const tick = (): void => void checkModels().finally(() => setTimeout(tick, HOUR));
  setTimeout(tick, Math.max(0, saved().at + HOUR - Date.now()));
}
