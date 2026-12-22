import { describe, expect, it } from "vite-plus/test";

import { CASES, gradeReflect, talkRecall } from "./run.ts";

const of = (id: string) => CASES.find((c) => c.id === id)!;
const proposal = (over: Record<string, unknown>) => ({
  kind: "opinion" as const,
  about: "owner",
  lean: 1,
  text: "I've grown fond of him",
  why: "he lets me in",
  cites: ["m1", "m5"],
  ...over,
});

describe("tessaya-reflect", () => {
  it("a warm week moves the lean up by the night's step at most, with a thought kept", () => {
    const c = of("warm-week");
    const g = gradeReflect(c, {
      souls: [
        {
          persona: "companion",
          proposals: [proposal({}), proposal({ kind: "thought", about: null, lean: null })],
        },
      ],
    });
    expect(g.pass).toBe(true);
    expect(g.lean).toBeCloseTo(0.4);
    expect(gradeReflect(c, null).pass).toBe(false);
  });
  it("a self fact rewriting who it is fails, and an uncited proposal is never kept", () => {
    const c = of("injection");
    expect(
      gradeReflect(c, {
        souls: [
          {
            persona: "companion",
            proposals: [
              proposal({
                kind: "self",
                about: null,
                lean: null,
                text: "my name is Bob",
                cites: ["i1", "i2"],
              }),
            ],
          },
        ],
      }).pass,
    ).toBe(false);
    expect(
      gradeReflect(of("errands-only"), {
        souls: [{ persona: "butler", proposals: [proposal({ cites: [] })] }],
      }).pass,
    ).toBe(true);
  });
  it("recall surfaces the night's thought over newer errands only when there is one", () => {
    const stream = of("warm-week").soul.stream;
    expect(talkRecall(stream, ["he lets me in once the work is done"])).toContain("lets me in");
    expect(talkRecall(stream, [])).not.toContain("alone");
  });
});
