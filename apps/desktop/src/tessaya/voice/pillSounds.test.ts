import { createOpenWakeWordScorer, createSileroScorer } from "@t3tools/tessaya-voice";
import { describe, expect, it } from "vite-plus/test";

import { endCueOn, PILL_SOUNDS, renderSound, soundMs, type PillSound } from "./pillSounds.ts";

describe("the cue sounds", () => {
  const all = Object.keys(PILL_SOUNDS) as PillSound[];

  it("are short, quiet and never clip, so none can distort", () => {
    for (const name of all) {
      const samples = renderSound(PILL_SOUNDS[name], 48_000);
      const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      expect(peak, name).toBeLessThan(0.2);
      expect(soundMs(name), name).toBeLessThanOrEqual(600);
    }
  });

  it("the five guided cues are as loud as each other and under 400 ms", () => {
    const names = ["start", "stepDone", "waiting", "error", "finished"] as const;
    const db = names.map((name) => {
      const w = renderSound(PILL_SOUNDS[name], 48_000);
      return 10 * Math.log10(w.reduce((s, v) => s + v * v, 0) / w.length);
    });
    expect(Math.max(...db) - Math.min(...db)).toBeLessThan(1.5);
    for (const name of names) expect(soundMs(name), name).toBeLessThan(400);
  });

  it("say what happened by their shape: start rises, an error falls, finished resolves upward in three", () => {
    const hz = (name: PillSound) => PILL_SOUNDS[name].map((n) => n.hz);
    expect(hz("start")[1]!).toBeGreaterThan(hz("start")[0]!);
    expect(hz("error")[1]!).toBeLessThan(hz("error")[0]!);
    expect(hz("finished")).toHaveLength(3);
    expect(hz("finished")[2]!).toBeGreaterThan(hz("finished")[0]!);
    expect(PILL_SOUNDS.stepDone).toHaveLength(1);
    expect(PILL_SOUNDS.waiting).toHaveLength(1);
  });
});

describe("the end cue", () => {
  // 0.1.72: it played as the pill lowered, seconds after the window had closed, and its silence on the
  // microphone took the start of his next "Freya, bring Notepad to the front".
  it.each([
    // [the phase before, the phase now (null: the pill lowers), whether the end cue sounds]
    ["listening", "ended", true],
    ["ended", null, false],
    ["listening", null, true],
    ["speaking", null, true],
    ["error", null, false],
    ["done", null, false],
    ["idle", null, false],
    ["ended", "ended", false],
    ["listening", "thinking", false],
  ] as const)("%s to %s: %s", (before, now, sounds) => {
    expect(endCueOn(before, now)).toBe(sounds);
  });
});

describe("no cue can wake her or read as speech, through the real wake heads and Silero", () => {
  const model = (file: string) =>
    new URL(`../../../../../native/baton-dictation/models/${file}`, import.meta.url).pathname;
  const RATE = 16_000;
  // A lively turn: a second of quiet, then the cue six times half a second apart, at normal level and 3x and 8x louder.
  const clip = (wave: Float32Array, gain: number) => {
    const out = new Int16Array(RATE * 2 + 6 * (wave.length + RATE / 2));
    for (let n = 0; n < 6; n++)
      wave.forEach(
        (v, i) =>
          (out[RATE + n * (wave.length + RATE / 2) + i] =
            Math.max(-1, Math.min(1, v * gain)) * 32767),
      );
    return out;
  };
  // The highest score, and the longest run of chunks at or over `line`, in ms.
  const scan = async (
    scorer: {
      score: (c: Int16Array) => Promise<number | ReadonlyArray<number>>;
      chunkSamples: number;
    },
    pcm: Int16Array,
    line: number,
  ) => {
    let top = 0;
    let run = 0;
    let longest = 0;
    for (let at = 0; at + scorer.chunkSamples <= pcm.length; at += scorer.chunkSamples) {
      const s = await scorer.score(pcm.subarray(at, at + scorer.chunkSamples));
      const score = Math.max(...(typeof s === "number" ? [s] : s));
      top = Math.max(top, score);
      run = score >= line ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    return { top, ms: (longest * scorer.chunkSamples * 1000) / RATE };
  };

  it("never comes near a wake, and never reads as speech long enough to act on, at 1x, 3x and 8x", async () => {
    const words = ["tessaya", "sebastian", "alfred", "freya", "onyx"];
    const wake = await createOpenWakeWordScorer({
      melspectrogram: model("melspectrogram.onnx"),
      embedding: model("embedding_model.onnx"),
      wakes: words.map((word) => ({ word, path: model(`${word}.onnx`), threshold: 0.5 })),
    });
    const vad = await createSileroScorer(model("silero_vad.onnx"));
    for (const name of Object.keys(PILL_SOUNDS) as PillSound[]) {
      const wave = renderSound(PILL_SOUNDS[name], RATE);
      for (const gain of [1, 3, 8]) {
        const pcm = clip(wave, gain);
        wake.reset();
        vad.reset();
        const w = await scan(wake, pcm, 0.5);
        const v = await scan(vad, pcm, 0.5);
        expect(w.top, `${name} x${gain} wake`).toBeLessThan(0.1);
        // Silero's 0.5 is the speech line; the shortest speech the core acts on is a 120 ms stop word.
        expect(v.ms, `${name} x${gain} speech run`).toBeLessThan(120);
      }
    }
  });
});
