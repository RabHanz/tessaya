import type { TessayaPersona } from "@t3tools/tessaya-contracts";
import { restFaceOf } from "@t3tools/tessaya-shared/companion";
import { describe, expect, it } from "vite-plus/test";

import {
  askOutcome,
  askRefused,
  bodyCacheName,
  pronounsOf,
  talkPersona,
  stageMoment,
  stageSoul,
  wavLevels,
  wavMs,
} from "./talk.logic";

const persona = (id: string, extra: object = {}) => ({
  id,
  name: id,
  wake: null,
  voice: "eve",
  role: "",
  lead: false,
  ...extra,
});

describe("the Talk tab", () => {
  it("answers as the persona this phone wears while it is on the team, never a private persona, else the lead", () => {
    const team = [
      persona("tessaya", { lead: true }),
      persona("freya"),
      persona("luna", { private: true }),
    ];
    expect(talkPersona(team, "freya")?.id).toBe("freya");
    expect(talkPersona(team, "luna")?.id).toBe("tessaya");
    expect(talkPersona(team, "gone")?.id).toBe("tessaya");
    expect(talkPersona([], null)).toBeNull();
  });

  it("keeps polling until her answer, a failure or an expiry, and says when the ask was lost", () => {
    expect(askOutcome({ status: "queued", line: "On it." })).toEqual({
      done: false,
      line: "On it.",
    });
    expect(askOutcome({ status: "answered", line: "It's sunny." })).toEqual({
      done: true,
      line: "It's sunny.",
    });
    expect(askOutcome(null).done).toBe(true);
  });

  it("says why an ask was turned away at once, instead of waiting for it and calling it lost", () => {
    expect(askRefused({ ok: false, line: "Your computer isn't connected." })).toBe(
      "Your computer isn't connected.",
    );
    expect(askRefused({ ok: false })).toBe("");
    expect(askRefused({ ok: true, status: "queued" })).toBeNull();
    expect(askRefused(null)).toBeNull();
  });

  it("keeps one cached file per model address, and a new address is fetched anew", () => {
    expect(bodyCacheName("https://home.example:3773/tessaya/playground/everyday.vrm")).toBe(
      "tessaya-body-_tessaya_playground_everyday.vrm.vrm",
    );
    expect(bodyCacheName("/tessaya/playground/model/abc123")).not.toBe(
      bodyCacheName("/tessaya/playground/model/def456"),
    );
  });
});

describe("pronounsOf", () => {
  it("speaks of each persona with its own pronouns", () => {
    expect(pronounsOf({ pronouns: "he/him" }).their).toBe("his");
    expect(pronounsOf({ pronouns: "They/Them" }).them).toBe("them");
    expect(pronounsOf({ pronouns: "she/her" }).their).toBe("her");
    expect(pronounsOf(null).them).toBe("her");
  });
});

describe("her face on her stage", () => {
  it("draws each soul as its own character, with no drawn hands, as the desk does", () => {
    const onyx = {
      id: "engineering",
      name: "Onyx",
      character: "shuttle",
      traits: { warmth: 0.3 },
    } as unknown as TessayaPersona;
    expect(stageSoul(onyx)).toEqual({
      type: "persona",
      body: { persona: "custom", character: "pebble", traits: { warmth: 0.3 } },
      hands: "none",
    });
  });
  it("rests and speaks in her own mood with what it has her hold, and still listens as herself", () => {
    const sad = restFaceOf("sad", 0.8);
    for (const phase of ["idle", "speaking"] as const)
      expect(stageMoment(phase, sad)).toEqual({
        type: "moment",
        cue: { expression: "sad", intensity: 0.9, prop: "tissue" },
      });
    expect(stageMoment("listening", sad)?.cue.expression).toBe("attentive");
    // no mood read yet: plain, holding nothing
    expect(stageMoment("idle", null)?.cue).toEqual({ expression: "neutral", prop: null });
    expect(stageMoment("dictating", sad)).toBeNull();
  });
});

describe("her clip's sound", () => {
  const wav = (rate: number, samples: number) => {
    const out = new DataView(new ArrayBuffer(44 + samples * 2));
    const put = (at: number, s: string) =>
      [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
    put(0, "RIFF");
    out.setUint32(4, 36 + samples * 2, true);
    put(8, "WAVE");
    put(12, "fmt ");
    out.setUint32(16, 16, true);
    out.setUint16(20, 1, true);
    out.setUint16(22, 1, true);
    out.setUint32(24, rate, true);
    out.setUint32(28, rate * 2, true);
    out.setUint16(32, 2, true);
    out.setUint16(34, 16, true);
    put(36, "data");
    out.setUint32(40, samples * 2, true);
    // the second half of the clip is loud, the first silent
    for (let i = Math.floor(samples / 2); i < samples; i++)
      out.setInt16(44 + i * 2, i % 32 < 16 ? 12_000 : -12_000, true);
    return btoa(String.fromCharCode(...new Uint8Array(out.buffer)));
  };
  it("reads how long a WAV plays from its header, and nothing from what is not one", () => {
    expect(wavMs(wav(24_000, 12_000))).toBe(500);
    expect(wavMs(btoa("not a wav at all"))).toBeNull();
  });
  it("opens her mouth on the sound of the line, where it is loud", () => {
    const level = wavLevels(wav(24_000, 12_000))!;
    expect([level(0), level(200)]).toEqual([0, 0]);
    expect(level(300)).toBeGreaterThan(0.5);
    expect(level(480)).toBeGreaterThan(0.5);
    // past its end her mouth is shut
    expect(level(600)).toBe(0);
    expect(wavLevels(btoa("not a wav at all"))).toBeNull();
  });
});
