import { describe, expect, it } from "vite-plus/test";

import {
  cueFor,
  islandFaceShows,
  jobLeadMoves,
  jobMoments,
  momentOf,
  restFaceOf,
  wanders,
  type JobSnapshot,
} from "./companion.ts";

describe("companion cues", () => {
  it("leaves dictation to him: her face does not change while he dictates", () => {
    expect(momentOf("dictating")).toBeNull();
    expect(momentOf("done")).toBeNull();
    expect(momentOf("working")).toBe("thinking");
  });

  it("scales reactions with his motion level", () => {
    expect(cueFor("listening", "lively")).toEqual({ expression: "attentive", clip: "leanIn" });
    expect(cueFor("listening", "calm")).toEqual({ expression: "attentive" });
    expect(cueFor("listening", "important")).toBeNull();
    expect(cueFor("thinking", "important")).toBeNull();
    expect(cueFor("done", "important")).toEqual({
      expression: "proud",
      clip: "hop",
      fx: "sparkle",
    });
    expect(cueFor("failed", "calm")).toEqual({ expression: "concerned", fx: "sweat" });
    expect(cueFor("failed", "important")).toEqual({ expression: "concerned" });
    expect([wanders("lively"), wanders("calm"), wanders("important")]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("speaks and rests with the face of her real mood, never a smile of its own", () => {
    const sad = restFaceOf("sad", 0.8);
    for (const motion of ["lively", "calm", "important"] as const)
      for (const moment of ["speaking", "rest"] as const) {
        expect(cueFor(moment, motion, sad)).toEqual({
          expression: "sad",
          intensity: 0.9,
          prop: "tissue",
        });
        // no mood to show: plain, and a mood's prop goes away
        expect(cueFor(moment, motion)).toEqual({ expression: "neutral", prop: null });
      }
    // what is happening still shows on its own: she listens and thinks as herself, whatever her mood
    expect(cueFor("listening", "calm", sad)).toEqual({ expression: "attentive" });
  });

  it("shows her face in the pill only while he talks to her and the mascot is off", () => {
    const shows = (phase: Parameters<typeof islandFaceShows>[0]["phase"], mascotOn = false) =>
      islandFaceShows({ phase, faceOn: true, mascotOn });
    expect(["listening", "thinking", "speaking"].map((p) => shows(p as "listening"))).toEqual([
      true,
      true,
      true,
    ]);
    expect(shows("dictating")).toBe(false);
    expect(shows("idle")).toBe(false);
    expect(shows("speaking", true)).toBe(false);
    expect(islandFaceShows({ phase: "speaking", faceOn: false, mascotOn: false })).toBe(false);
  });
});

describe("jobMoments", () => {
  const job = (id: string, state: JobSnapshot["state"]): JobSnapshot => ({
    id,
    title: `Job ${id}`,
    state,
  });

  it("says nothing about what was already there on the first read", () => {
    expect(jobMoments(null, [job("a", "failed")])).toEqual([]);
  });

  it("reacts once to a job that finishes, fails or starts waiting for him", () => {
    const prev = [
      job("a", "working"),
      job("b", "working"),
      job("c", "working"),
      job("d", "failed"),
    ];
    const next = [
      job("a", "done_unseen"),
      job("b", "failed"),
      job("c", "needs_input"),
      job("d", "failed"),
    ];
    expect(jobMoments(prev, next)).toEqual([
      { moment: "done", title: "Job a" },
      { moment: "failed", title: "Job b" },
      { moment: "needs", title: "Job c" },
    ]);
    expect(jobMoments(next, next)).toEqual([]);
  });

  it("treats a job that waits for approval and then for input as one wait", () => {
    expect(jobMoments([job("a", "needs_approval")], [job("a", "needs_input")])).toEqual([]);
    expect(jobMoments([], [job("n", "done_unseen")])).toEqual([{ moment: "done", title: "Job n" }]);
  });
});

describe("jobLeadMoves", () => {
  const job = (id: string, lead?: string): JobSnapshot => ({
    id,
    title: `Job ${id}`,
    state: "working",
    ...(lead === undefined ? {} : { lead }),
  });

  it("names the personas a job passed between, and nothing on a first read or an unknown lead", () => {
    expect(jobLeadMoves(null, [job("a", "executive")])).toEqual([]);
    expect(
      jobLeadMoves(
        [job("a", "executive"), job("b", "butler"), job("c")],
        [job("a", "butler"), job("b", "butler"), job("c", "executive"), job("d", "executive")],
      ),
    ).toEqual([{ from: "executive", to: "butler", title: "Job a" }]);
  });
});

describe("restFaceOf", () => {
  it("wears her spine mood at rest, a mild one mild, and a faint or neutral one as her plain rest", () => {
    expect(restFaceOf("sleepy", 1)).toEqual({
      expression: "sleepy",
      intensity: 1,
      prop: "nightcap",
    });
    expect(restFaceOf("sad", 0.3)).toEqual({ expression: "sad", intensity: 0.6, prop: null });
    // a small drift between turns is the same face
    expect(restFaceOf("happy", 0.52)).toEqual(restFaceOf("happy", 0.5));
    expect(restFaceOf("steady", 0.6)).toEqual({ expression: "calm", intensity: 0.8, prop: null });
    expect(restFaceOf("happy", 0.1)).toBeNull();
    expect(restFaceOf("neutral", 1)).toBeNull();
    expect(restFaceOf("x);alert(1", 1)).toBeNull();
    // what's going on brings a prop to any face, her plain rest too
    expect(restFaceOf("neutral", 1, { building: true })).toEqual({
      expression: "neutral",
      intensity: 0.85,
      prop: "hardhat",
    });
    expect(restFaceOf("sleepy", 1, { building: true })?.prop).toBe("hardhat");
  });
});
