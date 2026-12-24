import { describe, expect, it } from "vite-plus/test";

import { deskActsOf } from "./deskActs.ts";
import { WANTS, wantMove } from "./motives.ts";

describe("what her desk character draws of a move", () => {
  it("carries out all six of her own wishes", () => {
    expect(Object.fromEntries(WANTS.map((w) => [w, deskActsOf(wantMove(w))]))).toEqual({
      rest: ["sit"],
      sulk: ["turnAway"],
      curious: ["lean"],
      seekHim: ["walk"],
      play: ["dance"],
      bored: ["yawn"],
    });
  });

  it("still draws what it did, and nothing of what needs her full body", () => {
    expect(deskActsOf({ gesture: "wave", then: [{ afterMs: 900, gesture: "nodSoft" }] })).toEqual([
      "wave",
      "nod",
    ]);
    expect(deskActsOf({ posture: "lie" })).toEqual([]);
    expect(
      deskActsOf({ walk: { to: { kind: "away" }, speed: 0, style: "stroll", stop: 0 } }),
    ).toEqual([]);
  });
});
