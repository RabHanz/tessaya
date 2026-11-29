import { describe, expect, it } from "vite-plus/test";

import { replayTurns, tally, type ReplayTurn } from "./voiceid-replay.ts";

const turn = (s: number, score: number | null, ms: number, echo = false): ReplayTurn => ({
  at: 1_800_000_000_000 + s * 1000,
  device: "r1-a",
  text: "words",
  score,
  ms,
  echo,
});

describe("Voice ID replayed through today's session rules", () => {
  it("carries his short turns after a verified one, leaves a weak opener out, and skips her echo", () => {
    const rows = replayTurns([
      turn(0, 0.23, 700),
      turn(600, 0.7, 4_600),
      turn(620, 0.3, 1_200),
      turn(630, 0.05, 900, true),
      turn(640, 0.45, 1_800),
    ]);
    expect(rows.map((r) => r.identity.kind)).toEqual([
      "unverified",
      "owner",
      "owner",
      expect.any(String),
      "owner",
    ]);
    expect(tally(rows)).toMatchObject({ turns: 4, owner: 3, unverified: 1 });
  });
});
