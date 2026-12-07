import { describe, expect, it } from "vite-plus/test";

import { FRAME_SAMPLES, isLoud, mixMinus } from "./callMix.ts";

/** A tone at `hz` and `amp` (of full scale), as one frame. */
const tone = (hz: number, amp: number) =>
  Int16Array.from({ length: FRAME_SAMPLES }, (_, i) =>
    Math.round(Math.sin((2 * Math.PI * hz * i) / 16_000) * amp * 32767),
  );
const silence = () => new Int16Array(FRAME_SAMPLES);
const peak = (f: Int16Array) => Math.max(...Array.from(f, Math.abs));
/** How much of `probe` is in `mix`, by correlation: 1 means all of it. */
const share = (mix: Int16Array, probe: Int16Array) => {
  let dot = 0;
  let pp = 0;
  for (let i = 0; i < mix.length; i++) {
    dot += mix[i]! * probe[i]!;
    pp += probe[i]! * probe[i]!;
  }
  return dot / pp;
};

describe("mixMinus", () => {
  it("gives each leg everyone but itself", () => {
    const a = tone(300, 0.2);
    const b = tone(500, 0.2);
    const c = tone(700, 0.2);
    const out = mixMinus(
      new Map([
        ["a", a],
        ["b", b],
        ["c", c],
      ]),
    );
    expect(share(out.get("a")!, a)).toBeCloseTo(0, 1);
    expect(share(out.get("a")!, b)).toBeCloseTo(1, 1);
    expect(share(out.get("a")!, c)).toBeCloseTo(1, 1);
    expect(share(out.get("b")!, b)).toBeCloseTo(0, 1);
  });

  it("hears a late joiner from its first frame", () => {
    const out = mixMinus(
      new Map([
        ["a", silence()],
        ["late", tone(400, 0.3)],
      ]),
    );
    expect(share(out.get("a")!, tone(400, 0.3))).toBeCloseTo(1, 1);
  });

  it("never clips with eight loud legs", () => {
    const legs = new Map(Array.from({ length: 8 }, (_, i) => [`l${i}`, tone(200 + i * 7, 0.9)]));
    for (const mix of mixMinus(legs).values())
      expect(peak(mix)).toBeLessThanOrEqual(32767 * 0.89 + 1);
  });

  it("gates quiet legs so background hiss doesn't add up", () => {
    const hiss = tone(3000, 0.002);
    expect(isLoud(hiss)).toBe(false);
    const out = mixMinus(
      new Map([
        ["a", tone(300, 0.2)],
        ["h1", hiss],
        ["h2", hiss],
      ]),
    );
    expect(peak(out.get("a")!)).toBe(0);
  });
});
