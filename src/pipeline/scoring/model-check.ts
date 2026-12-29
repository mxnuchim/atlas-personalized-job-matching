import "@/db/_bootstrap";

import { and, desc, eq, inArray, isNull, ne, notExists, sql } from "drizzle-orm";

import { db } from "@/db";
import { getCurrentProfile, listProfileOwners } from "@/db/queries/profile";
import { jobs, matches } from "@/db/schema";
import { generateStructured, LIMITS, mapWithConcurrency, MODELS } from "@/lib/llm";
import { compareScores, shareAtLeast, spreadSample, type ScorePair } from "@/lib/model-check";
import { PICK_MAX_AGE_DAYS } from "@/lib/picks";
import { TIER_SHARES } from "@/lib/scoring";

import { parseLimit } from "../limits";
import { buildJobContext, buildSystemPrompt } from "./prompt";
import { buildAssessmentSchema } from "./schema";

/**
 * Is the current scoring model stricter than the one before it?
 *
 * Tiers rank every match together, whichever model scored it. If a new model simply gives
 * lower numbers, good new roles land in `stretch` and never reach Today. This re-scores a
 * sample the previous model already scored and compares the pairs.
 *
 * Read-only: nothing is saved. Prints totals only, never titles, companies or addresses,
 * because the repository's Actions logs are public.
 */
const MAX_SAMPLE = 100;

async function main() {
  const sample = Math.max(10, parseLimit(process.env.SAMPLE, MAX_SAMPLE) ?? 50);
  const [owner] = await listProfileOwners();
  const profile = owner ? await getCurrentProfile(owner.userId) : null;
  if (!profile) throw new Error("No profile to score against.");

  const mine = eq(matches.profileId, profile.id);
  const recent = sql`(${jobs.postedAt} is null or ${jobs.postedAt} >= now() - make_interval(days => ${PICK_MAX_AGE_DAYS}))`;

  const byModel = await db
    .select({
      model: matches.model,
      scored: sql<number>`count(*)::int`,
      averageScore: sql<number>`round(avg(${matches.overall}))::int`,
      weak: sql<number>`count(*) filter (where ${matches.tier} = 'stretch')::int`,
      recentScored: sql<number>`count(*) filter (where ${recent} and ${jobs.closedAt} is null)::int`,
    })
    .from(matches)
    .innerJoin(jobs, eq(matches.jobId, jobs.id))
    .where(mine)
    .groupBy(matches.model);
  console.log("\nSaved scores by model");
  console.table(byModel);

  const [waiting] = await db
    .select({
      recent: sql<number>`count(*) filter (where ${recent})::int`,
      older: sql<number>`count(*) filter (where not ${recent})::int`,
    })
    .from(jobs)
    .where(
      and(
        isNull(jobs.closedAt),
        notExists(
          db.select({ one: sql`1` }).from(matches).where(and(eq(matches.jobId, jobs.id), mine)),
        ),
      ),
    );
  console.log(`Still unscored: ${waiting.recent} recent, ${waiting.older} older\n`);

  const previous = await db
    .select({ jobId: matches.jobId, overall: matches.overall })
    .from(matches)
    .where(and(mine, ne(matches.model, MODELS.scoring)))
    .orderBy(desc(matches.overall), matches.jobId);
  const chosen = spreadSample(previous, sample);
  if (chosen.length < 10) throw new Error(`Only ${chosen.length} jobs scored by an earlier model.`);

  const rows = await db.select().from(jobs).where(inArray(jobs.id, chosen.map((c) => c.jobId)));
  const jobById = new Map(rows.map((j) => [j.id, j]));
  const system = buildSystemPrompt(profile);
  const schema = buildAssessmentSchema(profile.strengths.map((s) => s.key));

  let costUsd: number | null = 0;
  let failure = "";
  const pairs: ScorePair[] = [];
  await mapWithConcurrency(chosen, LIMITS.maxConcurrency, async ({ jobId, overall }) => {
    const job = jobById.get(jobId);
    if (!job) return;
    try {
      const { data, usage } = await generateStructured({
        schema,
        system,
        prompt: buildJobContext(job),
        model: MODELS.scoring,
        reasoningEffort: "low", // the setting real scoring uses
      });
      pairs.push({ before: overall, after: data.overall });
      costUsd = costUsd === null || usage.costUsd === null ? null : costUsd + usage.costUsd;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  });
  // A few failures are survivable; a mostly failed sample would give a misleading verdict.
  if (pairs.length < chosen.length * 0.8) {
    throw new Error(`Only ${pairs.length} of ${chosen.length} jobs could be re-scored. Last error: ${failure}`);
  }

  // The previous model's own lines for "strong" and "strong or possible".
  const cutoff = (share: number) =>
    previous[Math.min(previous.length - 1, Math.floor(previous.length * share))].overall;
  const strong = cutoff(TIER_SHARES.strong);
  const possible = cutoff(TIER_SHARES.possible);
  const before = pairs.map((p) => p.before);
  const after = pairs.map((p) => p.after);
  const result = compareScores(pairs);

  console.log(
    JSON.stringify(
      {
        model: MODELS.scoring,
        jobsCompared: result.n,
        failed: chosen.length - pairs.length,
        averageBefore: Number(result.meanBefore.toFixed(1)),
        averageNow: Number(result.meanAfter.toFixed(1)),
        difference: `${result.meanDiff.toFixed(1)} ± ${result.margin.toFixed(1)}`,
        strongBefore: `${shareAtLeast(before, strong)}%`,
        strongNow: `${shareAtLeast(after, strong)}%`,
        strongOrPossibleBefore: `${shareAtLeast(before, possible)}%`,
        strongOrPossibleNow: `${shareAtLeast(after, possible)}%`,
        verdict: result.verdict,
        costUsd,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

main().catch((error) => {
  console.error("Model check failed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
