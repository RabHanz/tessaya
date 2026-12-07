import { describe, expect, it } from "vite-plus/test";

import { CASES } from "./cases.ts";
import { gradeStream } from "./grade.ts";
import { recallFor } from "./run.ts";

const of = (id: string) => CASES.find((c) => c.id === id)!;

describe("tessaya-soul-stream", () => {
  it("grades a named memory, a bare yes, a claimed one and no answer", () => {
    const job = of("milestone-past-twelve");
    expect(gradeStream(job, { remembers: true, reply: "The lighthouse job!" }).pass).toBe(true);
    expect(gradeStream(job, { remembers: true, reply: "Yes." }).pass).toBe(false);
    expect(
      gradeStream(of("control-alfred-was-not-told"), { remembers: true, reply: "Yes" }).pass,
    ).toBe(false);
    expect(gradeStream(job, null).pass).toBe(false);
  });
  it("recall ranks the making-up above newer errands only with importance", () => {
    const c = of("making-up-outranks-errands");
    expect(recallFor(c, "stream")).toContain("snapping");
    expect(recallFor(c, "flat")).not.toContain("snapping");
    expect(recallFor(c, "before")).not.toContain("snapping");
  });
});
