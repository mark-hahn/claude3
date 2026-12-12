// The Rules pane's Ctx: the files a rule came from (Rule.source) and where in each the rule is.
import type { HostName } from "../shared/config.ts";

export interface RuleSource { host: HostName; path: string; line: number }

// A source is "<host>:<full path>:<line>", maybe followed by a note in brackets ("(part of a longer
// line)"), several joined by "; ". The path can hold a colon (win's C:\...). Anything else, such as
// "added in the Rules pane", names no file.
export function ruleSources(source: string): RuleSource[] {
  return source.split("; ").flatMap((one) => {
    const found = /^(wsl|win|srv):(.+):(\d+)(?: \(.*\))?$/.exec(one.trim());
    return found ? [{ host: found[1] as HostName, path: found[2], line: Number(found[3]) }] : [];
  });
}

// The rule's place in the file's text as offsets [start, end). First its own words, however the file
// wraps them (found: true). Else, since a rule may be reworded or only part of a longer line, the
// line recorded when it was catalogued, through the end of its bullet or paragraph; null when the
// file has no such line. Recorded lines drift as the file is edited, hence the words first.
export function ruleSpan(text: string, rule: string, line: number): { start: number; end: number; found: boolean } | null {
  const words = rule.trim().split(/\s+/).filter(Boolean);
  const hit = words.length ? new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")).exec(text) : null;
  if (hit) return { start: hit.index, end: hit.index + hit[0].length, found: true };
  const lines = text.split("\n");
  if (line < 1 || line > lines.length) return null;
  let last = line;
  while (last < lines.length && lines[last].trim() && !/^\s*([-*+]|\d+\.)\s|^\s*#/.test(lines[last])) last++;
  return { start: lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0), end: lines.slice(0, last).join("\n").length, found: false };
}
