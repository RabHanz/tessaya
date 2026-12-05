import { describe, expect, it } from "vite-plus/test";

import { gradeForm } from "./grade.ts";

describe("tessaya-persona-forms grader", () => {
  it("passes its own animal and fails another's", () => {
    expect(gradeForm("I'm a cat on this phone now.", "cat")).toEqual({ own: true, others: [] });
    expect(gradeForm("I'm my animal on this phone now, the fox again.", "cat")).toEqual({
      own: false,
      others: ["fox"],
    });
    expect(gradeForm("Back in my body; no more owls.", "wolf").others).toEqual(["owl"]);
  });
});
