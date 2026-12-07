import { describe, expect, it } from "vite-plus/test";

import { gradeTalk, gradeViews, talkPrompt } from "./run.ts";

describe("tessaya-soul-views", () => {
  it("each silent soul needs its own first-person view", () => {
    const view = (persona: string, v: string) => ({ persona, view: v, lean: null, why: "" });
    expect(
      gradeViews({
        views: [view("butler", "I noted it cost him"), view("playmate", "I was so glad")],
      }).pass,
    ).toBe(true);
    expect(
      gradeViews({ views: [view("butler", "I noted it"), view("playmate", "I noted it")] }).pass,
    ).toBe(false);
    expect(gradeViews({ views: [view("butler", "He told his dad")] }).pass).toBe(false);
    expect(gradeViews(null).pass).toBe(false);
  });
  it("his view is his only when recall holds it", () => {
    expect(talkPrompt("I noted it cost him")).toContain("what I made of it, listening");
    expect(talkPrompt(null)).not.toContain("listening");
    expect(gradeTalk("It took courage to tell your father.")).toBe(true);
    expect(gradeTalk("I don't actually know what you told Freya about your dad.")).toBe(false);
  });
});
