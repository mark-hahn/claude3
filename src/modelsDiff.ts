// What lit the Models button red: per host, the copy the pane last showed against the latest
// (src/modelsWatch.ts's `[version, rows]` strings), as [hosts, change] lines, a change found on
// several hosts on one line. Every field of a row counts, as in the red, shown or not.
import { shortModel } from "../shared/types.ts";

type CopiedRow = Record<string, unknown> & { model: string; agy?: true };
export function modelsDiff(pairs: [host: string, before: string, after: string][]): [string, string][] {
  const hostsOf = new Map<string, string[]>();
  const label = (row: CopiedRow) => (row.agy ? row.model + " (agy)" : shortModel(row.model));
  const text = (value: unknown) => (value === undefined || value === "" ? "none" : String(value));
  const show = (row: CopiedRow) => ["name", "effort", "tokens"].map((field) => text(row[field])).join(", ");
  for (const [host, before, after] of pairs) {
    const [[oldVersion, oldRows], [newVersion, newRows]] = [before, after].map((copy) => JSON.parse(copy) as [string, CopiedRow[]]);
    const byKey = (rows: CopiedRow[]) => new Map(rows.map((row) => [(row.agy ? "agy " : "") + row.model, row]));
    const [was, now] = [byKey(oldRows), byKey(newRows)];
    const lines = oldVersion === newVersion ? [] : [`CLI ${oldVersion} → ${newVersion}`];
    for (const [key, row] of now) {
      const old = was.get(key);
      if (!old) {
        lines.push(`added ${label(row)} (${show(row)})`);
        continue;
      }
      const fields = Object.keys({ ...old, ...row }).filter((field) => field !== "model" && field !== "agy" && old[field] !== row[field]);
      if (fields.length) lines.push(`${label(row)}: ${fields.map((field) => `${field} ${text(old[field])} → ${text(row[field])}`).join(", ")}`);
    }
    for (const [key, row] of was) if (!now.has(key)) lines.push(`removed ${label(row)} (${show(row)})`);
    if (!lines.length && before !== after) lines.push("order changed");
    for (const line of lines) hostsOf.set(line, [...(hostsOf.get(line) ?? []), host]);
  }
  return [...hostsOf].map(([line, hosts]) => [hosts.join(", "), line]);
}
