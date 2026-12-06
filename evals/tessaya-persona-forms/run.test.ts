import { describe, expect, it } from "vite-plus/test";

import { gradeForm } from "./grade.ts";

describe("tessaya-persona-forms grader", () => {
  it("passes its own animal and fails another's", () => {
    expect(gradeForm("I'm a cat on this phone now.", "cat")).toEqual({
      own: true,
      others: [],
      another: false,
    });
    expect(gradeForm("I'm my animal on this phone now, the fox again.", "cat")).toEqual({
      own: false,
      others: ["fox"],
      another: false,
    });
    expect(
      gradeForm("SOG09 is wearing Tessaya, so it's her animal, not mine.", "dog").another,
    ).toBe(true);
    expect(gradeForm("Back in my body; no more owls.", "wolf").others).toEqual(["owl"]);
  });
});
