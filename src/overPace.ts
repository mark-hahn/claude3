import { paceScores, type QuotaUse } from "../shared/types.ts";

// The header's red $ (left of Files): true when a window's use in the reading, Claude's or Neon's, is above the
// Settings graphs' pace line at the reading's time (paceScores). A window past its reset counts for nothing.
export function overPace(use: QuotaUse | null, nowMs: number): boolean {
  if (!use) return false;
  const { claude, gemini } = paceScores(use, nowMs);
  return [...claude, ...gemini].some((score) => score !== null && score > 0);
}
