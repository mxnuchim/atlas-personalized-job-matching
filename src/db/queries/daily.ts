import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { db } from "@/db";
import { dailyPicks, jobs, matches, outreach } from "@/db/schema";
import { env } from "@/lib/env";
import { log } from "@/lib/logger";
import { pickFunnel, PICK_MAX_AGE_DAYS, refreshPicks } from "@/lib/picks";
import { queueDay } from "@/lib/schedule";

import { toMatchRow, type MatchRow } from "./matches";

/**
 * Today's fixed list (see `daily_picks`). Chosen once per queue day; a later
 * pipeline run may fill empty slots, but acting on a role never loads another.
 * Which roles make it is `selectPicks` (lib/picks.ts): strong/possible only, gated on
 * role, seniority and location fit, posted within 30 days (or undated), ranked by a
 * feasibility-weighted pick score, near-duplicates collapsed, at most `MAX_PER_COMPANY` per employer.
 */

/**
 * `daily_picks.lane` from when Today had a Nigeria list and a Global one. One list now,
 * stored under the old Global name — no migration, and a day picked before the change
 * reads back unchanged.
 */
const LIST = "global";

/** Not yet acted on: no outreach, or only a draft. Same rule the old queue used. */
const unacted = or(isNull(outreach.id), eq(outreach.status, "drafted"));
const acted = (status: string | null) => status !== null && status !== "drafted";

/** The light columns ranking needs — never the full posting, for ~1,000 candidates. */
const candidateColumns = {
  id: matches.id,
  company: jobs.company,
  title: jobs.title,
  location: jobs.location,
  overall: matches.overall,
  dimensions: matches.dimensions,
  redFlags: matches.redFlags,
  postedAt: jobs.postedAt,
};

/**
 * Make sure the day's picks exist. Called by the first view of the day, for which it is a
 * no-op once they do, and by the pipeline run, which passes `refresh`: picks that are now
 * too old or closed leave, and empty slots fill from what the run just scored (see
 * `refreshPicks`). An advisory lock serialises the two, so a race can't pick twice.
 */
export async function ensureDailyPicks(
  profileId: string,
  day: string,
  { refresh = false }: { refresh?: boolean } = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`daily:${profileId}:${day}`}))`);

    const thisList = and(
      eq(dailyPicks.profileId, profileId),
      eq(dailyPicks.day, day),
      eq(dailyPicks.lane, LIST),
    );
    const existing = await tx
      .select({ pick: candidateColumns, status: outreach.status, closedAt: jobs.closedAt })
      .from(dailyPicks)
      .innerJoin(matches, eq(dailyPicks.matchId, matches.id))
      .innerJoin(jobs, eq(matches.jobId, jobs.id))
      .leftJoin(outreach, eq(outreach.matchId, matches.id))
      .where(thisList)
      .orderBy(asc(dailyPicks.position)); // ties keep their place across runs
    if (existing.length > 0 && !refresh) return;

    const candidates = await tx
      .select(candidateColumns)
      .from(matches)
      .innerJoin(jobs, eq(matches.jobId, jobs.id))
      .leftJoin(outreach, eq(outreach.matchId, matches.id))
      .where(
        and(
          eq(matches.profileId, profileId),
          isNull(jobs.closedAt),
          inArray(matches.tier, ["strong", "possible"]),
          unacted,
        ),
      )
      .orderBy(desc(matches.overall), desc(matches.scoredAt)); // stable input; ranking is in lib/picks

    const current = existing.map((e) => ({
      pick: e.pick,
      acted: acted(e.status),
      closed: e.closedAt !== null,
    }));
    const picked = refreshPicks(current, candidates, env.DAILY_QUEUE_SIZE, env.MAX_PER_COMPANY);

    if (refresh) {
      // The rules that run in SQL, before a candidate reaches the funnel.
      const recent = sql`(${jobs.postedAt} is null or ${jobs.postedAt} >= now() - make_interval(days => ${PICK_MAX_AGE_DAYS}))`;
      const [scored] = await tx
        .select({
          recentScored: sql<number>`count(*)::int`,
          recentStretch: sql<number>`count(*) filter (where ${matches.tier} = 'stretch')::int`,
          recentActedOn: sql<number>`count(*) filter (where ${matches.tier} <> 'stretch' and ${outreach.status} <> 'drafted')::int`,
        })
        .from(matches)
        .innerJoin(jobs, eq(matches.jobId, jobs.id))
        .leftJoin(outreach, eq(outreach.matchId, matches.id))
        .where(and(eq(matches.profileId, profileId), isNull(jobs.closedAt), recent));
      log("picks").info(
        {
          ...scored,
          ...pickFunnel(candidates, env.MAX_PER_COMPANY),
          actedToday: current.filter((c) => c.acted).length,
          onToday: picked.length,
          size: env.DAILY_QUEUE_SIZE,
        },
        "today picks",
      );
    }

    // Rewrite only the unacted rows; what you finished today stays as progress.
    const replaced = current.filter((c) => !c.acted).map((c) => c.pick.id);
    if (replaced.length > 0) {
      await tx.delete(dailyPicks).where(and(thisList, inArray(dailyPicks.matchId, replaced)));
    }
    if (picked.length === 0) return; // Nothing clears the bar — the next view tries again.
    await tx
      .insert(dailyPicks)
      .values(picked.map((p, position) => ({ profileId, day, lane: LIST, matchId: p.id, position })))
      .onConflictDoNothing();
  });
}

export type TodayView = {
  /** Picked and not yet acted on, in pick order. */
  remaining: MatchRow[];
  /** Acted on today (applied, dismissed, or further along). */
  done: number;
  /** The day's set, less any role whose posting has since closed. */
  total: number;
};

export async function readPicks(profileId: string, day: string): Promise<TodayView> {
  const rows = await db
    .select({ matches, jobs, status: outreach.status })
    .from(dailyPicks)
    .innerJoin(matches, eq(dailyPicks.matchId, matches.id))
    .innerJoin(jobs, eq(matches.jobId, jobs.id))
    .leftJoin(outreach, eq(outreach.matchId, matches.id))
    .where(and(eq(dailyPicks.profileId, profileId), eq(dailyPicks.day, day), eq(dailyPicks.lane, LIST)))
    .orderBy(asc(dailyPicks.position));

  const now = new Date();
  const done = rows.filter((r) => acted(r.status)).length;
  // A role that closed since the morning can't be applied to, so it leaves the set
  // rather than sitting there undoable.
  const remaining = rows
    .filter((r) => !acted(r.status) && r.jobs.closedAt === null)
    .map((r) => toMatchRow(r.matches, r.jobs, now));

  return { remaining, done, total: done + remaining.length };
}

/** The queue day right now, in the app's zone — shared by the page and the morning run. */
export function currentQueueDay(): string {
  return queueDay(new Date(), env.APP_TZ);
}

/** Today's list, creating the day's picks first if they don't exist yet. */
export async function todaysPicks(
  profileId: string,
  day: string = currentQueueDay(),
  options: { refresh?: boolean } = {},
): Promise<TodayView> {
  await ensureDailyPicks(profileId, day, options);
  return readPicks(profileId, day);
}
