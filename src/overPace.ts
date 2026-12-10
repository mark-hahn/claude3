import type { QuotaUse } from "../shared/types.ts";

const HOUR = 60 * 60 * 1000;
// The windows' lengths, in QuotaUse's order: 5h, 7d, Fable (weekly); Neon's (gemini) 5h, 7d.
const LENGTHS = [5 * HOUR, 7 * 24 * HOUR, 7 * 24 * HOUR];
const GEMINI_LENGTHS = [5 * HOUR, 7 * 24 * HOUR];

// The header's red $ (left of Files): true when a window's use in the reading, Claude's or Neon's, is above the
// Settings graphs' pace line, the diagonal from 0% at the window's start to 100% at its reset, at the reading's
// time. A window past its reset counts for nothing; Fable's missing reset falls back to the 7d one, as the graph does.
export function overPace(use: QuotaUse | null, nowMs: number): boolean {
  if (!use) return false;
  const ahead = (pct: number | null, length: number | undefined, resetsAt: number | null): boolean =>
    length !== undefined && pct !== null && resetsAt !== null && resetsAt * 1000 > nowMs && pct > (100 * (use.at - (resetsAt * 1000 - length))) / length;
  return (
    use.windows.some((window, index) => ahead(window.pct, LENGTHS[index], window.resetsAt ?? (index === 2 ? use.windows[1]?.resetsAt ?? null : null))) ||
    (use.gemini ?? []).some((window, index) => ahead(window.pct, GEMINI_LENGTHS[index], window.resetsAt))
  );
}
