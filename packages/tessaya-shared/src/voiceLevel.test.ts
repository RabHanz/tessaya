import { describe, expect, it } from "vite-plus/test";

import { makeVoiceLevels, pcmLevel } from "./voiceLevel.ts";

/** `ms` of 16 kHz mono PCM16LE at a steady amplitude. */
const tone = (ms: number, amp: number) => {
  const n = (16_000 * ms) / 1000;
  const out = new Uint8Array(n * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < n; i++) view.setInt16(i * 2, Math.round(amp * 32767 * Math.sin(i / 3)), true);
  return out;
};

describe("her voice's level", () => {
  it("is silent for silence and full for a loud voice", () => {
    expect(pcmLevel(new Uint8Array(64))).toBe(0);
    expect(pcmLevel(tone(40, 0.9))).toBeGreaterThan(0.9);
  });

  it("follows the sound as the phone's player plays it, in order, until it is over", () => {
    const levels = makeVoiceLevels();
    // two 60 ms chunks arrive together: the second is heard after the first
    levels.push(tone(60, 0.9), 1000);
    levels.push(tone(60, 0), 1000);
    expect(levels.at(1010)).toBeGreaterThan(0.9);
    expect(levels.at(1090)).toBe(0);
    expect(levels.at(1119)).toBe(0);
    expect(levels.at(1121)).toBeNull();
  });

  it("stops at once when she is cut off", () => {
    const levels = makeVoiceLevels();
    levels.push(tone(600, 0.9), 0);
    levels.flush();
    expect(levels.at(10)).toBeNull();
  });
});
