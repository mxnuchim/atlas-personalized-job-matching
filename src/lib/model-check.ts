/**
 * Statistics for comparing two scoring models on the same jobs (`npm run scoring:model-check`).
 * Pure, so the verdict can be tested without a database or a model.
 */

export type ScorePair = { before: number; after: number };

export type ModelComparison = {
  n: number;
  meanBefore: number;
  meanAfter: number;
  /** Average of after − before. Negative means the new model scores lower. */
  meanDiff: number;
  /** Half-width of the 95% interval around `meanDiff`. */
  margin: number;
  verdict: "stricter" | "more generous" | "no clear difference";
};

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Paired: each job is its own control, so the mix of good and bad jobs cancels out. */
export function compareScores(pairs: ScorePair[]): ModelComparison {
  if (pairs.length < 2) throw new Error("Need at least two scored jobs to compare.");
  const diffs = pairs.map((p) => p.after - p.before);
  const meanDiff = mean(diffs);
  const variance = diffs.reduce((sum, d) => sum + (d - meanDiff) ** 2, 0) / (diffs.length - 1);
  const margin = 2 * Math.sqrt(variance / diffs.length);

  return {
    n: pairs.length,
    meanBefore: mean(pairs.map((p) => p.before)),
    meanAfter: mean(pairs.map((p) => p.after)),
    meanDiff,
    margin,
    verdict:
      meanDiff + margin < 0
        ? "stricter"
        : meanDiff - margin > 0
          ? "more generous"
          : "no clear difference",
  };
}

/** `count` items spread evenly across a sorted list, so every score band is represented. */
export function spreadSample<T>(sorted: T[], count: number): T[] {
  if (sorted.length <= count) return sorted;
  return Array.from({ length: count }, (_, i) => sorted[Math.floor(((i + 0.5) * sorted.length) / count)]);
}

/** Share of scores at or above a cutoff, as a whole percentage. */
export function shareAtLeast(scores: number[], cutoff: number): number {
  return scores.length === 0 ? 0 : Math.round((100 * scores.filter((s) => s >= cutoff).length) / scores.length);
}
