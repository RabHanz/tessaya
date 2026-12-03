import { describe, expect, it } from "vite-plus/test";

import { rng, speechLike } from "./echoSim.ts";
import { createTalkOver, overHerVerdict } from "./talkOver.ts";

const i16 = (f: Float32Array, gain: number) =>
  Int16Array.from(f, (v) => Math.round(v * gain * 32768));

describe("talking over her", () => {
  it("keeps the room it learned across sessions, ignores her echo and hears him over it", () => {
    const her = i16(speechLike(4, 1, 200), 1);
    const him = i16(speechLike(1.5, 9, 120), 0.3);
    const talk = createTalkOver({ searchMs: 96 });
    const session = (withHim: boolean) => {
      let heard = false;
      for (let at = 0; at + 960 <= her.length; at += 960) {
        const mic = new Int16Array(960);
        for (let i = 0; i < 960; i += 1) {
          const e = at + i - 400;
          mic[i] =
            (e >= 0 ? her[e]! * 0.03 : 0) +
            (withHim && at >= 32_000 ? (him[at + i - 32_000] ?? 0) : 0);
        }
        talk.reference(her.subarray(at, at + 960), at);
        if (talk.process(mic, at).some((v) => v.ready && v.speech) && at >= 16_000) heard = true;
      }
      return heard;
    };
    expect(session(false)).toBe(false);
    // The next session counts its frames from zero again: the learned room still holds.
    expect(talk.state().learned).toBeGreaterThan(60);
    expect(session(true)).toBe(true);
    expect(session(false)).toBe(false);
  });

  it("hears him over her on headphones, where none of her comes back", () => {
    const her = i16(speechLike(4, 1, 200), 1);
    const him = i16(speechLike(1.5, 9, 120), 0.3);
    const hiss = rng(5);
    const session = (withHim: boolean) => {
      const talk = createTalkOver({ searchMs: 96 });
      let first: number | null = null;
      for (let at = 0; at + 960 <= her.length; at += 960) {
        const mic = new Int16Array(960);
        for (let i = 0; i < 960; i += 1)
          mic[i] =
            Math.round((hiss() - 0.5) * 20) +
            (withHim && at >= 32_000 ? (him[at + i - 32_000] ?? 0) : 0);
        talk.reference(her.subarray(at, at + 960), at);
        if (talk.process(mic, at).some((v) => v.ready && v.speech) && first === null) first = at;
      }
      return first;
    };
    expect(session(false)).toBeNull();
    // Within half a second of his first word.
    expect(session(true)).toBeGreaterThanOrEqual(32_000);
    expect(session(true)!).toBeLessThan(32_000 + 8_000);
  });
});

describe("a pause for a voice over hers", () => {
  // One verdict per 60 ms uplink frame, as the room loop gets them: [heard, the device has played out her sound].
  const run = (frames: ReadonlyArray<readonly [boolean, boolean]>) => {
    const h = { since: 0, silentSince: null, quietSince: null };
    for (const [i, [heard, drained]] of frames.entries()) {
      const v = overHerVerdict(h, heard, drained, (i + 1) * 60);
      if (v !== "waiting") return { v, ms: (i + 1) * 60 };
    }
    return { v: "waiting" as const, ms: frames.length * 60 };
  };
  const frames = (n: number, heard: boolean, drained: boolean) =>
    Array.from({ length: n }, () => [heard, drained] as const);

  it("stops her for anyone still talking once her sound is gone, whoever it is (3 Dec, 12:21:02 GMT+5)", () => {
    // His overlap: the R1 played ~1.1 s it held, then he went on talking. Voice ID scored him 0.12-0.22 in the mix and
    // she went on over him; no voice score decides this any more.
    expect(run([...frames(18, true, false), ...frames(10, true, true)])).toEqual({
      v: "voice",
      ms: 18 * 60 + 6 * 60,
    });
  });

  it("goes on when it was her own echo: it falls quiet once the device stops playing her", () => {
    expect(run([...frames(18, true, false), ...frames(12, false, true)]).v).toBe("echo");
    // Quiet before her sound is even gone is her echo too (or a cough).
    expect(run(frames(12, false, false)).v).toBe("echo");
  });

  it("never waits on a device that says nothing: 3 s of speech over her stops her", () => {
    expect(run(frames(60, true, false))).toEqual({ v: "voice", ms: 3_000 });
  });
});
