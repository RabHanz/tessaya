import { describe, expect, it } from "vite-plus/test";

import { bodyOf } from "./companion.ts";
import {
  drawnAs,
  formSteps,
  formsOf,
  isOwnFormFile,
  MORPH,
  morphAt,
  morphSeconds,
  owlAt,
  riseAt,
  riseSeconds,
  swapAt,
  swapSeconds,
  wPart,
} from "./formMorph.ts";
import { DEFAULT_OS_PACK } from "./osPack.ts";

const frames = (dir: "in" | "out") => Math.round(morphSeconds(dir) * MORPH.FPS * 2) / 2;

describe("formMorph clock", () => {
  it("keeps v4's passed windows: 30.5 frames into her body, 31.5 back to the cartoon", () => {
    expect(frames("in")).toBe(30.5);
    expect(frames("out")).toBe(31.5);
  });

  it("runs every part from the first form to the second, in both directions", () => {
    for (const dir of ["in", "out"] as const) {
      const start = morphAt(dir, 0);
      const end = morphAt(dir, morphSeconds(dir));
      const [a, b] = dir === "in" ? [0, 1] : [1, 0];
      for (const key of ["plain", "wipe", "pp"] as const) {
        expect(start[key]).toBeCloseTo(a, 3);
        expect(end[key]).toBeCloseTo(b, 3);
      }
      expect(start.prog).toBeCloseTo(0, 3);
      expect(end.prog).toBeCloseTo(1, 3);
      expect(end.done).toBe(true);
    }
  });

  it("hugs her crown first going in, and lets go of her crown first coming out", () => {
    const mid = morphAt("in", 0.45);
    expect(mid.hug(1)).toBeGreaterThan(mid.hug(0));
    const back = morphAt("out", 0.9);
    expect(back.hug(1)).toBeLessThan(back.hug(0));
  });

  it("melts the drawn face into the skin before her own face resolves", () => {
    // her face shows once the wipe passes her head (about a fifth of the way down)
    const dir = "in" as const;
    let faceGoneAt = Infinity;
    let headShownAt = Infinity;
    for (let t = 0; t <= morphSeconds(dir); t += 1 / 96) {
      const f = morphAt(dir, t);
      if (f.face < 0.01) faceGoneAt = Math.min(faceGoneAt, t);
      if (f.wipe > 0.2) headShownAt = Math.min(headShownAt, t);
    }
    expect(faceGoneAt).toBeLessThan(headShownAt);
  });

  it("starts the water look's reveal sooner (no held column) and clears its last piece sooner", () => {
    const firstReveal = (look: "original" | "water") => {
      for (let t = 0; ; t += 1 / 96) if (morphAt("in", t, look).wipe > 0.05) return t;
    };
    expect(firstReveal("water")).toBeLessThan(firstReveal("original"));
    const late = morphSeconds("in") * 0.9;
    expect(morphAt("in", late, "water").wipe).toBeGreaterThan(morphAt("in", late, "original").wipe);
  });

  it("hands one form to another while both halves are still moving, with no still column between", () => {
    const { COVER, IN0 } = MORPH.M2M;
    // the first form is all but covered as "out" stops, and the skin was still closing over it
    expect(wPart(MORPH.LEAD.wipe, MORPH.DURS.wipe, COVER, "out")).toBeLessThan(0.1);
    expect(wPart(MORPH.LEAD.wipe, MORPH.DURS.wipe, COVER - 1, "out")).toBeGreaterThan(
      wPart(MORPH.LEAD.wipe, MORPH.DURS.wipe, COVER, "out"),
    );
    // "in" starts with the skin already on its way to the second form
    const hug = (u: number) => wPart(MORPH.LEAD.hug, MORPH.DURS.hug, u, "in");
    expect(hug(IN0)).toBeGreaterThan(0);
    expect(hug(IN0 + 1)).toBeGreaterThan(hug(IN0));
  });

  it("swaps one form for another with no jump at the hand-over, the skin closed between", () => {
    const end = swapAt("cover", swapSeconds("cover"));
    const start = swapAt("reveal", 0);
    expect(end.prog).toBeCloseTo(0.5, 3);
    expect(start.prog).toBeCloseTo(0.5, 3);
    expect(end.wipe).toBeLessThan(0.1);
    expect(start.wipe).toBe(0);
    expect(swapAt("reveal", swapSeconds("reveal")).wipe).toBeCloseTo(1, 3);
    expect(swapAt("cover", 0).wipe).toBeCloseTo(1, 3);
  });

  it("flies the owl up, around and down to land within its span", () => {
    const span = 5;
    expect(owlAt(0, span).air).toBe(0);
    expect(owlAt(span / 2, span).air).toBeGreaterThan(0.9);
    expect(owlAt(span, span)).toMatchObject({ air: 0, done: true });
  });

  it("matches v4's w_part at its ends", () => {
    expect(wPart(0, 14, 0, "in")).toBe(0);
    expect(wPart(0, 14, 14, "in")).toBe(1);
    expect(wPart(0, 14, 0, "out")).toBe(1);
  });

  it("raises her plain silhouette before her colours, all within the desk character's change and half a second", () => {
    expect(riseAt(0)).toMatchObject({ grow: 0, colour: 0, done: false });
    // standing at her height while still plain, so her colours never come through a half-grown figure
    expect(riseAt(0.3).grow).toBeGreaterThan(0.97);
    expect(riseAt(0.3).colour).toBe(0);
    expect(riseAt(riseSeconds())).toMatchObject({ grow: 1, colour: 1, done: true });
    expect(riseSeconds()).toBeLessThanOrEqual(0.8);
  });
});

describe("form route", () => {
  it("changes straight from any form to any other in one change, and not at all to the same one", () => {
    expect(formSteps("cartoon", "animal")).toEqual([{ kind: "morph", dir: "in", with: "animal" }]);
    expect(formSteps("animal", "cartoon")).toEqual([{ kind: "morph", dir: "out", with: "animal" }]);
    expect(formSteps("human", "animal")).toEqual([{ kind: "shift", to: "animal" }]);
    expect(formSteps("animal", "human")).toEqual([{ kind: "shift", to: "body" }]);
    expect(formSteps("cartoon", "human")).toEqual([{ kind: "morph", dir: "in" }]);
    expect(formSteps("human", "cartoon")).toEqual([{ kind: "morph", dir: "out" }]);
    expect(formSteps("animal", "animal")).toEqual([]);
  });

  it("gives each character its own cartoon and animal, and none it does not know", () => {
    expect(formsOf("felt")).toEqual({ cartoon: "felt", animal: "cat" });
    expect(formsOf("selvedge")?.cartoon).toBe("tessaya");
    // a persona with no forms of its own gets none, never the lead's
    expect(formsOf("someone-new")).toBeNull();
    expect(formsOf(undefined)).toBeNull();
  });

  it("gives each soul one look: its 2D cartoon is the one its forms name", () => {
    const personas = DEFAULT_OS_PACK.personas;
    const looks = personas.map((p) => [p.name, bodyOf(personas, p.name).character]);
    expect(Object.fromEntries(looks)).toEqual({
      Tessaya: "selvedge",
      Alfred: "tweed",
      Onyx: "pebble",
      Sebastian: "spool",
      Freya: "felt",
    });
    for (const p of personas) {
      const drawn = drawnAs(p.character!);
      // named by either, the same forms
      expect(formsOf(drawn)).toEqual(formsOf(p.character));
    }
    expect(drawnAs("someone-new")).toBe("someone-new");
  });

  it("takes only a character's own form files from a server's forms", () => {
    const kept = ["felt.json", "felt-parts.bin", "cat.glb", "tweed.bin", "dog.glb", "feltish.bin"];
    expect(kept.filter((f) => isOwnFormFile("felt", f))).toEqual([
      "felt.json",
      "felt-parts.bin",
      "cat.glb",
    ]);
    expect(kept.filter((f) => isOwnFormFile("someone-new", f))).toEqual([]);
  });
});
