// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import {
  alignVisemes,
  createVisemeTrack,
  holdClosures,
  speechUnits,
  visemeAt,
  wordUnits,
  type SoundFrame,
} from "./visemes.ts";

const run = (n: number, rms: number, zcr = 0.06): SoundFrame[] =>
  Array.from({ length: n }, () => ({ rms, zcr }));
const silence = (n: number) => run(n, 0.0001, 0.01);
const vowel = (n: number) => run(n, 0.3, 0.07);
const hiss = (n: number) => run(n, 0.03, 0.45);

describe("the mouth shapes a word asks for", () => {
  it.each([
    // the lips close for M, B and P, and the e of "maybe" is said, not silent
    ["maybe", ["mbp", "aa", "ee", "mbp", "ee"]],
    ["Bob", ["mbp", "oh", "mbp"]],
    // a silent e after one vowel and one consonant
    ["five", ["fv", "ee", "fv"]],
    ["thin", ["th", "ee", "etc"]],
    // a soft c is an s, a silent gh and k say nothing
    ["nice", ["etc", "ee", "etc"]],
    ["know", ["etc", "oh", "oo"]],
    ["wow", ["oo", "oh", "oo"]],
    // hums keep the lips shut however long they last: as written, and as the voice is given them
    ["Mmm,", ["mbp"]],
    ["Hmm", ["mbp"]],
    ["Mhm", ["mbp"]],
    ["Umm", ["uh", "mbp"]],
    // the pronoun and "hi" open into the "eye" glide; other words spelled with an i keep it
    ["I", ["aa", "ee"]],
    ["I'm", ["aa", "ee", "mbp"]],
    ["I’ll", ["aa", "ee", "l"]],
    ["Hi,", ["aa", "ee"]],
    ["ill", ["ee", "l"]],
    ["him", ["ee", "mbp"]],
    // "moves" rounds to "oo" with no spread "ee" from its silent e; "my" and "why" open into the "eye" glide
    ["moves", ["mbp", "oo", "fv", "etc"]],
    ["proven", ["mbp", "er", "oo", "fv", "etc"]],
    ["love", ["l", "oh", "fv"]],
    ["my", ["mbp", "aa", "ee"]],
    ["why", ["oo", "aa", "ee"]],
    // "one" and "once" start on a rounded w; "phone" and "done" do not
    ["one", ["oo", "uh", "etc"]],
    ["once", ["oo", "uh", "etc", "etc"]],
    ["anyone", ["aa", "etc", "ee", "oo", "uh", "etc"]],
    ["phone", ["fv", "oh", "etc"]],
    ["happy", ["aa", "mbp", "ee"]],
  ])("%s", (word, visemes) => {
    expect(wordUnits(word).map((u) => u.viseme)).toEqual(visemes);
  });

  // a hum holds the lips shut as long as it sounds; an M inside a word opens again for the next sound
  it.each([
    ["Mmm,", ["H"]],
    ["Hmmm.", ["H"]],
    ["Mm-hmm.", ["H"]],
    ["Mmhm", ["H"]],
    ["Mmmh…", ["H"]],
    ["Erm", ["V", "H"]],
    // a lone M (an initial) is the nasal of a word, not a hum
    ["M.", ["N"]],
  ])("%s holds its hum", (word, kinds) => {
    expect(wordUnits(word).map((u) => u.kind)).toEqual(kinds);
  });

  it("puts a pause between words, one costly to leave out at a full stop", () => {
    const pauses = speechUnits("Oh, wow. Bob").filter((u) => u.kind === "P");
    expect(pauses.map((u) => u.skip)).toEqual([0, 3, 8, 0]);
  });
});

describe("when each shape happens, from the sound", () => {
  it("closes the lips in the silence between two vowels, and opens them for each vowel", () => {
    // "Bob": a closure, a vowel, a closure
    const frames = [...silence(10), ...vowel(20), ...silence(6), ...vowel(20), ...silence(10)];
    const track = alignVisemes(speechUnits("ah bob"), frames, true);
    expect(visemeAt(track, 150)).toBe("aa");
    expect(visemeAt(track, 350)).toBe("mbp");
    expect(visemeAt(track, 450)).toBe("oh");
  });

  it("puts a hiss on the S and a sentence's end on its long silence", () => {
    const frames = [
      ...silence(5),
      ...vowel(15),
      ...hiss(10),
      ...silence(40),
      ...vowel(25),
      ...silence(5),
    ];
    const track = alignVisemes(speechUnits("ass. oh"), frames, true);
    expect(visemeAt(track, 250)).toBe("etc");
    expect(visemeAt(track, 450)).toBe("rest");
    expect(visemeAt(track, 800)).toBe("oh");
  });

  it("holds closed lips long enough to see, taking the time from the shape before", () => {
    const held = holdClosures([
      { at: 0, end: 200, viseme: "aa" },
      { at: 200, end: 220, viseme: "mbp" },
      { at: 220, end: 400, viseme: "oh" },
    ]);
    expect(held).toEqual([
      { at: 0, end: 140, viseme: "aa" },
      { at: 140, end: 220, viseme: "mbp" },
      { at: 220, end: 400, viseme: "oh" },
    ]);
  });
});

describe("a sentence's shapes as its audio streams in", () => {
  const samples = (frames: SoundFrame[], rate: number) => {
    const step = (rate * 10) / 1000;
    const out = new Int16Array(frames.length * step);
    frames.forEach((f, i) => {
      // a square wave at the frame's level, crossing zero at the frame's rate
      const half = Math.max(1, Math.round(1 / (2 * f.zcr)));
      for (let k = 0; k < step; k++)
        out[i * step + k] = (Math.floor(k / half) % 2 === 0 ? 1 : -1) * f.rms * 32767;
    });
    return out;
  };

  it("keeps the lips shut through a hum from its first frame, before the rest of the line has arrived", () => {
    const rate = 16_000;
    const pcm = samples(
      [...silence(10), ...run(150, 0.3, 0.015), ...vowel(20), ...silence(10)],
      rate,
    );
    const track = createVisemeTrack("Mmm, ah", rate);
    // 300 ms arrived: 200 ms of hum, and nothing of what follows it
    track.push(pcm.subarray(0, rate * 0.3));
    expect(track.at(30)).toBe("rest");
    for (const ms of [110, 200, 280]) expect(track.at(ms)).toBe("mbp");
  });

  it("says nothing until the sound is far enough ahead to trust, and everything once it ends", () => {
    const rate = 16_000;
    const pcm = samples(
      [...silence(10), ...vowel(20), ...silence(6), ...vowel(20), ...silence(10)],
      rate,
    );
    const track = createVisemeTrack("ah bob", rate);
    track.push(pcm.subarray(0, rate * 0.25));
    expect(track.at(50)).toBe("rest");
    // 250 ms arrived: the last 150 ms is not trusted yet, nor which word it is (the private layer's cue, VOXTA I4)
    expect(track.at(150)).toBeUndefined();
    expect(track.wordAt(150)).toBeUndefined();
    // trusted, but before the first word: a pause, where a spliced sound would play
    expect(track.wordAt(50)).toBeNull();
    track.push(pcm.subarray(rate * 0.25));
    track.end();
    expect(track.wordAt(200)).toBe(0);
    expect(track.wordAt(450)).toBe(1);
    // the lips close ahead of the closure, and the rounding shows before its vowel but never over the closure
    expect(track.at(270)).toBe("mbp");
    expect(track.at(310)).toBe("mbp");
    expect(track.at(345)).toBe("oh");
    expect(track.at(450)).toBe("oh");
  });

  it("gives the same shapes whatever the sample rate, within one hop", () => {
    // the same line at each rate, as tones in Hz. A low voice's vowel (480 Hz) crosses zero half as often per sample at
    // 48 kHz: read per sample, it was a hum, and the n and m were held over the vowels after them.
    const parts: Array<[ms: number, hz: number, level: number]> = [
      [100, 0, 0],
      [300, 180, 0.3],
      [150, 0, 0],
      [80, 180, 0.15],
      [250, 480, 0.3],
      [100, 0, 0],
      [80, 180, 0.15],
      [250, 480, 0.3],
      [100, 180, 0.15],
      [150, 0, 0],
    ];
    const shapes = (rate: number) => {
      const pcm = new Int16Array((rate * 1560) / 1000);
      let at = 0;
      for (const [ms, hz, level] of parts) {
        const n = Math.round((rate * ms) / 1000);
        for (let i = 0; i < n; i++)
          pcm[at + i] = level * 32767 * Math.sin((2 * Math.PI * hz * (at + i)) / rate);
        at += n;
      }
      const track = createVisemeTrack("Mmm, no man", rate);
      // pieces that are not whole frames at any of the rates
      const piece = Math.round(rate * 0.0437);
      for (let i = 0; i < pcm.length; i += piece) track.push(pcm.subarray(i, i + piece));
      track.end();
      return Array.from({ length: 150 }, (_, f) => track.at(f * 10));
    };
    const reference = shapes(24_000);
    expect(new Set(reference)).toEqual(new Set(["rest", "mbp", "etc", "oh", "aa"]));
    for (const rate of [16_000, 22_050, 48_000]) {
      const at = shapes(rate);
      const off = at.flatMap((shape, f) =>
        shape === reference[f] || shape === reference[f - 1] || shape === reference[f + 1]
          ? []
          : [`${f * 10} ms: ${shape} for ${reference[f]}`],
      );
      expect(off, `${rate} Hz`).toEqual([]);
    }
  });
});

describe("the Studio's TCS.g2v (apps/web/public/companion/speech.js)", () => {
  it("gives the same shapes as wordUnits, hums and digits included: one table, generated", () => {
    const speech = NodeFS.readFileSync(
      new URL("../../../apps/web/public/companion/speech.js", import.meta.url),
      "utf8",
    );
    const g: { TCS: { g2v?: (w: string) => string[] } } = { TCS: {} };
    NodeVM.runInNewContext(speech, { window: g, globalThis: g, ...g });
    for (const word of ["Tessaya", "mmm", "nation", "thought", "make", "2", "brightly"])
      expect(g.TCS.g2v!(word), word).toEqual(wordUnits(word).map((u) => u.viseme));
  });
});
