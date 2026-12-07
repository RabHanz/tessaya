import { describe, expect, it } from "vite-plus/test";

import { CASES } from "./cases.ts";
import { gradeVerdict } from "./grade.ts";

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
});
