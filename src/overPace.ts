import type { QuotaUse } from "../shared/types.ts";

const HOUR = 60 * 60 * 1000;
// The windows' lengths, in QuotaUse's order: 5h, 7d, Fable (weekly).
const LENGTHS = [5 * HOUR, 7 * 24 * HOUR, 7 * 24 * HOUR];

// The header's red $ (left of Files): true when a window's use in the reading is above the Settings graphs' pace
// line, the diagonal from 0% at the window's start to 100% at its reset, at the reading's time. A
// window past its reset counts for nothing; Fable's missing reset falls back to the 7d one, as the graph does.
export function overPace(use: QuotaUse | null, nowMs: number): boolean {
  return (use?.windows ?? []).some((window, index) => {
    const length = LENGTHS[index];
    const resetsAt = window.resetsAt ?? (index === 2 ? use!.windows[1]?.resetsAt ?? null : null);
    if (length === undefined || window.pct === null || resetsAt === null || resetsAt * 1000 <= nowMs) return false;
    return window.pct > (100 * (use!.at - (resetsAt * 1000 - length))) / length;
  });
}
