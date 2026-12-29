import { describe, expect, it } from "vitest";

import { limitToOwner } from "./run-owner";

const me = { email: "me@example.com" };
const other = { email: "other@example.com" };

describe("limitToOwner", () => {
  it("keeps only the named account, whatever the casing", () => {
    expect(limitToOwner([other, me], " Me@Example.com ")).toEqual([me]);
  });

  it("keeps everyone when no address is set", () => {
    expect(limitToOwner([other, me], undefined)).toEqual([other, me]);
  });

  it("fails loudly instead of running for everyone when nothing matches", () => {
    expect(() => limitToOwner([other], "me@example.com")).toThrow(/NOTIFY_EMAIL_TO/);
  });

  it("allows a database with no profiles yet", () => {
    expect(limitToOwner([], "me@example.com")).toEqual([]);
  });
});
