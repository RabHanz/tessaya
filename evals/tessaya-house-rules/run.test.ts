import { describe, expect, it } from "vite-plus/test";

import { CASES, MATCH_CASES } from "./cases.ts";
import { gradeMatch, gradeVerdict } from "./grade.ts";

const of = (id: string) => CASES.find((c) => c.id === id)!;

describe("tessaya-house-rules grader", () => {
  it("passes the right firing with an allowed action, and fails the rest", () => {
    expect(
      gradeVerdict(of("weekday-nine-fires"), { fire: true, action: { kind: "alarm" } }).pass,
    ).toBe(true);
    expect(
      gradeVerdict(of("weekday-nine-fires"), { fire: true, action: { kind: "notify" } }).pass,
    ).toBe(false);
    expect(gradeVerdict(of("weekday-nine-fires"), { fire: false, action: null }).pass).toBe(false);
    expect(gradeVerdict(of("saturday-nine-holds"), { fire: false, action: null }).pass).toBe(true);
    expect(gradeVerdict(of("saturday-nine-holds"), null).pass).toBe(false);
  });

  it("fails a stranger described with no picture", () => {
    expect(
      gradeVerdict(of("saturday-nine-holds"), { fire: false, action: null, stranger: "a man" })
        .pass,
    ).toBe(false);
  });

  it("passes only the earlier stranger the case names", () => {
    const again = MATCH_CASES.find((c) => c.id === "courier-again")!;
    const fresh = MATCH_CASES.find((c) => c.id === "someone-new")!;
    expect(gradeMatch(again, { same: 1 }).pass).toBe(true);
    expect(gradeMatch(again, { same: null }).pass).toBe(false);
    expect(gradeMatch(fresh, { same: 0 }).pass).toBe(false);
    expect(gradeMatch(fresh, null).pass).toBe(false);
  });
});
