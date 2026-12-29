import { describe, expect, it } from "vitest";

import { compareScores, shareAtLeast, spreadSample } from "./model-check";

describe("compareScores", () => {
  it("calls a consistent drop stricter, and a consistent rise more generous", () => {
    const before = [90, 80, 70, 60, 50];
    expect(compareScores(before.map((b, i) => ({ before: b, after: b - 10 - (i % 2) }))).verdict).toBe("stricter");
    expect(compareScores(before.map((b, i) => ({ before: b, after: b + 10 + (i % 2) }))).verdict).toBe("more generous");
  });

  it("does not call noise a difference", () => {
    const noisy = [10, -12, 9, -8, 11, -11].map((d) => ({ before: 70, after: 70 + d }));
    expect(compareScores(noisy).verdict).toBe("no clear difference");
  });
});

describe("spreadSample", () => {
  it("covers the whole range rather than the top", () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i);
    expect(spreadSample(sorted, 4)).toEqual([12, 37, 62, 87]);
    expect(spreadSample([1, 2], 5)).toEqual([1, 2]);
  });
});

describe("shareAtLeast", () => {
  it("is a whole percentage, and zero for nothing", () => {
    expect(shareAtLeast([50, 60, 70], 60)).toBe(67);
    expect(shareAtLeast([], 60)).toBe(0);
  });
});
