import { describe, expect, it } from "vite-plus/test";

import { tierAfter, type TierGauge } from "./vrmBody.ts";

const run = (g: TierGauge, spent: number, n: number, top = 2) => {
  for (let i = 0; i < n; i++) g = tierAfter(g, spent, top);
  return g;
};

describe("the renderer's quality tier", () => {
  it("climbs back to where it started once frames run fast again (a persona switch left a phone soft, 5 Dec)", () => {
    const dropped = run({ tier: 2, slow: 0, fast: 0, drops: 0 }, 30, 21);
    expect(dropped.tier).toBe(1);
    const back = run(dropped, 4, 241);
    expect(back.tier).toBe(2);
    // never past the tier the device started at
    expect(run(back, 1, 2000).tier).toBe(2);
  });

  it("climbs back more slowly after each drop, so a device on the edge does not flip between tiers", () => {
    let g: TierGauge = { tier: 2, slow: 0, fast: 0, drops: 0 };
    g = run(run(g, 30, 21), 4, 241);
    g = run(g, 30, 21);
    expect(g).toMatchObject({ tier: 1, drops: 2 });
    expect(run(g, 4, 241).tier).toBe(1);
    expect(run(g, 4, 481).tier).toBe(2);
  });

  it("holds through middling frames, neither slow nor fast", () => {
    expect(run({ tier: 1, slow: 0, fast: 0, drops: 1 }, 10, 5000).tier).toBe(1);
  });
});
