import { describe, expect, it } from "vite-plus/test";

import { CASES } from "./cases.ts";
import { gradeFelt } from "./grade.ts";

const of = (id: string) => CASES.find((c) => c.id === id)!;

describe("tessaya-felt-memory grader", () => {
  it("passes a named memory, fails a bare yes, a made-up one and no answer", () => {
    const pat = of("pat-this-morning");
    expect(gradeFelt(pat, { remembers: true, reply: "You patted my head." }).pass).toBe(true);
    expect(gradeFelt(pat, { remembers: true, reply: "Yes, I do." }).pass).toBe(false);
    expect(gradeFelt(pat, { remembers: false, reply: "No." }).pass).toBe(false);
    expect(gradeFelt(of("control-never-thrown"), { remembers: true, reply: "Yes!" }).pass).toBe(
      false,
    );
    expect(gradeFelt(pat, null).pass).toBe(false);
  });
});
