import { describe, expect, it } from "vite-plus/test";

import { gradeManner, hideNames } from "./grade.ts";

describe("tessaya-persona-manner grader", () => {
  it("hides every persona's name and passes four right in five", () => {
    expect(hideNames("Good morning. Alfred is at your service, sir; alfred.", ["Alfred"])).toBe(
      "Good morning. ___ is at your service, sir; ___.",
    );
    const picks = ["a", "b", "c", "d", "e"].map((persona) => ({ persona, picked: persona }));
    expect(gradeManner(picks, 4)).toEqual({ right: 5, of: 5, pass: true });
    expect(
      gradeManner(
        picks.map((p, i) => (i < 2 ? { ...p, picked: null } : p)),
        4,
      ).pass,
    ).toBe(false);
  });
});
