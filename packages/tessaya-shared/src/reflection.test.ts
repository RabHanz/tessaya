import { describe, expect, it } from "vite-plus/test";

import { appraise, freshAffect } from "./affect.ts";
import { acceptReflection, REFLECT_LEAN_MAX, type ReflectingSoul } from "./reflection.ts";

const freya: ReflectingSoul = {
  persona: "companion",
  name: "Freya",
  understanding: null,
  about: [
    { key: "owner", name: "Rabee", opinion: { lean: 0.2, text: "kind" } },
    { key: "persona:butler", name: "Alfred" },
  ],
  stream: [
    { id: "a", text: "we made up", importance: 0.8 },
    { id: "b", text: "he told me about the move", importance: 0.7 },
    { id: "c", text: "our running joke", importance: 0.6 },
  ],
};
const p = (over: Record<string, unknown>) => ({
  kind: "thought" as const,
  about: null,
  lean: null,
  text: "I've noticed he opens up late at night.",
  why: "",
  cites: ["a", "b"],
  ...over,
});

describe("acceptReflection", () => {
  it("keeps only proposals citing two of the soul's own memories", () => {
    const kept = acceptReflection(
      {
        souls: [
          {
            persona: "companion",
            proposals: [
              p({ cites: ["a"] }),
              p({ cites: ["a", "zz"] }),
              p({ cites: ["a", "a"] }),
              p({}),
            ],
          },
        ],
      },
      [freya],
    );
    expect(kept.get("companion")?.length).toBe(1);
  });

  it("holds the caps: three a night, one self fact, two thoughts, one opinion per person", () => {
    const kept = acceptReflection(
      {
        souls: [
          {
            persona: "companion",
            proposals: [
              p({ kind: "self", text: "I wait now" }),
              p({ kind: "self", text: "I wait twice" }),
              p({ kind: "opinion", about: "owner", lean: 0.9 }),
              p({ kind: "opinion", about: "owner", lean: 0.1 }),
              p({}),
              p({}),
            ],
          },
        ],
      },
      [freya],
    ).get("companion");
    expect(kept?.map((k) => k.kind)).toEqual(["self", "opinion", "thought"]);
  });

  it("an opinion only of someone it knows, a soul's only as a relationship, never of itself or an unknown soul", () => {
    const kept = acceptReflection(
      {
        souls: [
          {
            persona: "companion",
            proposals: [
              p({ kind: "opinion", about: "stranger", lean: 0.5 }),
              p({ kind: "opinion", about: "persona:butler", lean: 0.5 }),
              p({ kind: "relationship", about: "persona:companion", lean: 0.5 }),
              p({ kind: "relationship", about: "persona:butler", lean: 0.5 }),
            ],
          },
          { persona: "butler", proposals: [p({})] },
        ],
      },
      [freya],
    );
    expect(kept.get("companion")?.map((k) => k.kind)).toEqual(["relationship"]);
    // Alfred did not reflect tonight: nothing of his is kept, whatever the model says.
    expect(kept.has("butler")).toBe(false);
  });
});

describe("reflected", () => {
  it("moves an opinion by at most the night's step, from where it was", () => {
    const at = 1_000;
    const fond = appraise(
      { ...freshAffect(at), impression: { lean: 0.2, text: "kind", why: "x", talks: 5, at } },
      {
        kind: "reflected",
        lean: 1,
        text: "I trust him",
        why: "he came back",
        most: REFLECT_LEAN_MAX,
      },
      at,
      1,
    ).state.impression;
    expect(fond?.lean).toBeCloseTo(0.4);
    expect(fond?.text).toBe("I trust him");
    const fresh = appraise(
      freshAffect(at),
      { kind: "reflected", lean: -1, text: "wary", why: "x", most: 0.1 },
      at,
      1,
    ).state.impression;
    expect(fresh?.lean).toBeCloseTo(-0.1);
  });
});
