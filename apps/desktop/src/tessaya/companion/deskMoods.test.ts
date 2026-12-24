import type { JobSnapshot } from "@t3tools/tessaya-shared/companion";
import { describe, expect, it } from "vite-plus/test";

import { feltOf, reactToJobs, wearMood } from "./deskMoods.ts";

const body = () => {
  const log: Array<unknown> = [];
  return {
    log,
    mood: (...a: ReadonlyArray<unknown>) => void log.push(["mood", ...a]),
    react: (...a: ReadonlyArray<unknown>) => void log.push(["react", ...a]),
  };
};

const job = (id: string, state: JobSnapshot["state"], lead?: string): JobSnapshot => ({
  id,
  title: `Job ${id}`,
  state,
  ...(lead === undefined ? {} : { lead }),
});

describe("each soul on the desk is itself", () => {
  it("wears its own mood, read for its own persona, by the one path the lead uses", async () => {
    const moods: Record<string, unknown> = {
      tessaya: { value: { label: "happy", intensity: 0.7, props: { hour: 9 } } },
      alfred: { value: { label: "tired", intensity: 0.5 } },
    };
    const bodies = { tessaya: body(), alfred: body(), freya: body() };
    for (const [id, b] of Object.entries(bodies))
      await wearMood(b, () => Promise.resolve(moods[id] ?? { value: null }));
    expect(bodies.tessaya.log).toEqual([["mood", "happy", 0.7, { hour: 9 }]]);
    expect(bodies.alfred.log).toEqual([["mood", "tired", 0.5, undefined]]);
    // no answer leaves the face it has
    expect(bodies.freya.log).toEqual([]);
  });

  it("reads only a whole answer", () => {
    expect(feltOf(null)).toBeNull();
    expect(feltOf({ value: { label: "happy" } })).toBeNull();
    expect(feltOf({ value: { label: "happy", intensity: 0.4, brows: true } })).toEqual({
      label: "happy",
      intensity: 0.4,
      brows: true,
    });
  });

  it("shows a job's end on the soul who led it, and on the lead when nobody here did", () => {
    const lead = body();
    const alfred = body();
    const bodyOf = (id: string | undefined) => (id === "alfred" ? alfred : lead);
    const before = [job("1", "working", "alfred"), job("2", "working")];
    reactToJobs(null, before, bodyOf);
    expect([lead.log, alfred.log]).toEqual([[], []]);
    reactToJobs(before, [job("1", "failed", "alfred"), job("2", "failed")], bodyOf);
    expect(alfred.log).toHaveLength(1);
    expect(lead.log).toHaveLength(1);
    expect(alfred.log[0]).toEqual(lead.log[0]);
  });
});
