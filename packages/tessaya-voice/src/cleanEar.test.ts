import { describe, expect, it } from "vite-plus/test";

import { createCleanEar } from "./cleanEar.ts";
import type { VadProvider } from "./types.ts";

const FRAME = 512;
/** A detector that calls any frame with a non-zero first sample speech, and counts its resets. */
const fakeVad = () => {
  const vad = { resets: 0 };
  const provider: VadProvider = {
    name: "fake",
    isSpeech: (frame) => frame[0] !== 0,
    reset: () => {
      vad.resets += 1;
    },
  };
  return { vad, provider };
};
const voice = (v: number) => new Int16Array(FRAME).fill(v);
const raw = new Int16Array(FRAME);

describe("the clean ear", () => {
  it("trusts nothing before its stream has run a second, then flags speech on the clean copy", () => {
    const { provider } = fakeVad();
    const ear = createCleanEar(provider);
    expect(ear.process(raw, 0)).toMatchObject({ ready: false, nearEnd: false });
    for (let t = 0; t <= 960; t += 32) ear.hear(voice(0), t);
    ear.hear(voice(900), 992);
    // Her first words leak while the canceller settles: speech, but not yet trusted.
    expect(ear.process(raw, 992)).toMatchObject({ ready: false, nearEnd: false });
    ear.hear(voice(900), 1024);
    expect(ear.process(raw, 1024)).toMatchObject({ ready: true, nearEnd: true });
    ear.hear(voice(0), 1056);
    expect(ear.process(raw, 1056)).toMatchObject({ ready: true, nearEnd: false });
  });

  it("goes untrusted when the stream stops, and starts afresh when it comes back", () => {
    const { vad, provider } = fakeVad();
    const ear = createCleanEar(provider);
    for (let t = 0; t <= 1_200; t += 32) ear.hear(voice(900), t);
    expect(ear.process(raw, 1_200).nearEnd).toBe(true);
    // The page closed: a stale "speech" must not cut her off.
    expect(ear.process(raw, 1_500)).toMatchObject({ ready: false, nearEnd: false });
    const before = vad.resets;
    ear.hear(voice(900), 5_000);
    expect(vad.resets).toBe(before + 1);
    expect(ear.process(raw, 5_000).ready).toBe(false);
  });

  it("hands Voice ID only the clean audio since he started", () => {
    const { provider } = fakeVad();
    const ear = createCleanEar(provider);
    expect(ear.since?.(0)).toBeNull();
    ear.hear(voice(1), 100);
    ear.hear(voice(2), 132);
    ear.hear(voice(3), 164);
    const pcm = ear.since?.(132);
    expect(pcm?.length).toBe(2 * FRAME);
    expect([pcm?.[0], pcm?.[FRAME]]).toEqual([2, 3]);
  });
});
