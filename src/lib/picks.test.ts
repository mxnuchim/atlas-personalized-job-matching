import { describe, expect, it } from "vitest";

import { hasHardNo, isNearDuplicate, isPickable, pickFunnel, pickScore, refreshPicks, selectPicks, type PickCandidate } from "./picks";

const NOW = new Date("2026-10-11T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

let seq = 0;
function c(over: Partial<PickCandidate> & { loc?: number; sen?: number; role?: number } = {}): PickCandidate {
  const { loc = 95, sen = 90, role = 90, ...rest } = over;
  return {
    id: String(++seq),
    company: "Acme",
    title: "Senior Backend Engineer",
    location: "Remote",
    overall: 88,
    dimensions: { role_fit: role, seniority_fit: sen, location_fit: loc },
    redFlags: [],
    postedAt: daysAgo(30),
    ...rest,
  };
}

describe("isPickable", () => {
  it("drops roles you likely can't get — the real Vercel case: fit 89, location 60", () => {
    expect(isPickable(c({ overall: 89, loc: 60 }))).toBe(false);
    expect(isPickable(c({ sen: 60 }))).toBe(false);
    expect(isPickable(c({ role: 60 }))).toBe(false);
    expect(isPickable(c())).toBe(true);
  });
});

describe("hasHardNo", () => {
  it("excludes sponsorship stated as unavailable", () => {
    expect(hasHardNo(["The company does not sponsor visas for this role."])).toBe(true);
    expect(hasHardNo(["No visa sponsorship is available."])).toBe(true);
    expect(hasHardNo(["Candidates must already have the right to work in the UK."])).toBe(true);
  });

  it("keeps uncertainty — the model writes 'dealbreaker' for 45% of roles, mostly hedged", () => {
    expect(hasHardNo(["Visa sponsorship not stated — possible dealbreaker."])).toBe(false);
    expect(
      hasHardNo(["Relocation role with no visa sponsorship: Dashlane's posting doesn't state sponsorship"]),
    ).toBe(false);
  });
});

describe("pickScore", () => {
  it("prefers an achievable 88 over a long-shot 89", () => {
    expect(pickScore(c({ overall: 88, loc: 100 }), NOW)).toBeGreaterThan(pickScore(c({ overall: 89, loc: 70 }), NOW));
  });

  it("nudges fresh postings up and long-open ones down", () => {
    const base = pickScore(c({ postedAt: daysAgo(30) }), NOW);
    expect(pickScore(c({ postedAt: daysAgo(3) }), NOW)).toBe(base + 2);
    expect(pickScore(c({ postedAt: daysAgo(200) }), NOW)).toBe(base - 3);
  });
});

describe("isNearDuplicate", () => {
  it("collapses level variants of one role at one employer — the real Wheely trio", () => {
    const a = c({ company: "Wheely", title: "Senior Backend Engineer" });
    expect(isNearDuplicate(a, c({ company: "Wheely", title: "Backend Engineer" }))).toBe(true);
    expect(isNearDuplicate(a, c({ company: "Wheely", title: "Backend Engineer (Mid/Senior), Marketplace" }))).toBe(true);
  });

  it("keeps genuinely different roles, and the same title at different employers", () => {
    expect(isNearDuplicate(c({ title: "Backend Engineer, Core Technology" }), c({ title: "Frontend Engineer, Expansion" }))).toBe(false);
    expect(isNearDuplicate(c({ company: "Stripe" }), c({ company: "Wheely" }))).toBe(false);
  });
});

describe("selectPicks", () => {
  it("gates, ranks, collapses duplicates and caps at two per employer", () => {
    const pool = [
      c({ company: "Wheely", title: "Senior Backend Engineer", overall: 88 }),
      c({ company: "Wheely", title: "Backend Engineer", overall: 88 }),
      c({ company: "Stripe", title: "Backend Engineer, Core Technology", overall: 89 }),
      c({ company: "Stripe", title: "Frontend Engineer, Expansion", overall: 89 }),
      c({ company: "Stripe", title: "Full Stack Engineer, Web Presence", overall: 89 }),
      c({ company: "Vercel", title: "Software Engineer, AI Gateway", overall: 89, loc: 60 }),
    ];
    const picked = selectPicks(pool, 10, 2, NOW);
    const companies = picked.map((p) => p.company);
    expect(companies.filter((x) => x === "Wheely")).toHaveLength(1);
    expect(companies.filter((x) => x === "Stripe")).toHaveLength(2);
    expect(companies).not.toContain("Vercel");
    expect(picked).toHaveLength(3);
  });

  it("leaves out postings older than 30 days, however well they score", () => {
    const pool = [
      c({ company: "Old", overall: 99, postedAt: daysAgo(31) }),
      c({ company: "Edge", overall: 85, postedAt: daysAgo(30) }),
      c({ company: "Undated", overall: 84, postedAt: null }),
    ];
    expect(selectPicks(pool, 10, 2, NOW).map((p) => p.company)).toEqual(["Edge", "Undated"]);
  });

  it("is one list wherever the role is — a Lagos role competes on the same score", () => {
    const pool = [
      c({ company: "Moniepoint", title: "Platform Engineer", location: "Lagos, Nigeria", overall: 90 }),
      c({ company: "Monzo", title: "Platform Engineer", location: "Remote, UK", overall: 87 }),
    ];
    expect(selectPicks(pool, 10, 2, NOW).map((p) => p.company)).toEqual(["Moniepoint", "Monzo"]);
  });
});

describe("refreshPicks", () => {
  const row = (company: string, over: Partial<PickCandidate> = {}) => c({ company, postedAt: daysAgo(5), ...over });
  const cur = (pick: PickCandidate, acted = false, closed = false) => ({ pick, acted, closed });
  const names = (picks: PickCandidate[]) => picks.map((p) => p.company);

  it("replaces unacted picks that are too old or closed", () => {
    const current = [cur(row("Old", { postedAt: daysAgo(40) })), cur(row("Closed"), false, true), cur(row("Good"))];
    expect(names(refreshPicks(current, [row("New", { overall: 80 })], 3, 2, NOW))).toEqual(["Good", "New"]);
  });

  it("does not refill a slot you finished", () => {
    const current = [cur(row("Done"), true), cur(row("Good"))];
    expect(names(refreshPicks(current, [row("New")], 2, 2, NOW))).toEqual(["Good"]);
  });

  it("counts kept and finished roles towards the employer cap, and skips near-duplicates", () => {
    const current = [cur(row("Acme", { title: "Backend Engineer" }), true), cur(row("Acme", { title: "Data Analyst" }))];
    const pool = [row("Acme", { title: "Product Designer" }), row("Acme", { title: "Senior Backend Engineer" }), row("Beta")];
    expect(names(refreshPicks(current, pool, 10, 2, NOW))).toEqual(["Acme", "Beta"]);
  });

  it("ranks the result best first, and picks a fresh day like selectPicks", () => {
    const pool = [row("Low", { overall: 80 }), row("High", { overall: 95 })];
    expect(names(refreshPicks([], pool, 10, 2, NOW))).toEqual(["High", "Low"]);
    expect(names(refreshPicks([cur(pool[0])], [pool[1]], 10, 2, NOW))).toEqual(["High", "Low"]);
  });
});

describe("pickFunnel", () => {
  it("counts every candidate once, at the first rule that drops it", () => {
    const pool = [
      c({ company: "A", postedAt: daysAgo(40), role: 10 }),
      c({ company: "B", role: 60, loc: 10 }),
      c({ company: "C", sen: 60 }),
      c({ company: "D", loc: 60 }),
      c({ company: "E", redFlags: ["No visa sponsorship is available."] }),
      c({ company: "F" }),
      c({ company: "F" }),
    ];
    expect(pickFunnel(pool, 2, NOW)).toEqual({
      candidates: 7, tooOld: 1, lowRole: 1, lowSeniority: 1, lowLocation: 1, noSponsorship: 1, duplicateOrCap: 1, eligible: 1,
    });
  });
});
