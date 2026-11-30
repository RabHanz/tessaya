import { PROMPT_EXPIRED, type PhonePrompt } from "@t3tools/tessaya-shared/phoneRelay";
import { describe, expect, it } from "vite-plus/test";

import {
  minutesLeft,
  needsStepUp,
  otherButtons,
  outcomeOf,
  vanishedOutcome,
} from "./approvals.logic";

const card: PhonePrompt = {
  id: "stepup-1",
  title: "Tessaya wants your yes",
  detail: "Can she turn on the hall lamp?",
  buttons: ["Yes, do it", "No", "Always"],
  yes: 0,
  cancel: 1,
  needs: "cloud-approve",
  expiresAt: 600_000,
};

describe("phone approvals", () => {
  it("asks for his Face ID or PIN before a risky yes, never before a no", () => {
    expect(needsStepUp(card, 0)).toBe(true);
    expect(needsStepUp(card, 2)).toBe(true);
    expect(needsStepUp(card, 1)).toBe(false);
    const { needs: _, ...plain } = card;
    expect(needsStepUp(plain, 0)).toBe(false);
  });

  it("reads the server's reply as the card's outcome", () => {
    expect(outcomeOf(card, 0, true)).toEqual({ kind: "approved" });
    expect(outcomeOf(card, 2, true)).toEqual({ kind: "approved" });
    expect(outcomeOf(card, 1, true)).toEqual({ kind: "declined" });
    expect(outcomeOf(card, 0, PROMPT_EXPIRED)).toEqual({ kind: "expired" });
    expect(outcomeOf(card, 0, false)).toEqual({ kind: "gone" });
    expect(outcomeOf(card, 0, "This needs a yes on your own device.")).toEqual({
      kind: "refused",
      line: "This needs a yes on your own device.",
    });
  });

  it("tells a card that ran out of time from one answered elsewhere", () => {
    expect(vanishedOutcome(card, 600_000)).toEqual({ kind: "expired" });
    expect(vanishedOutcome(card, 599_999)).toEqual({ kind: "gone" });
    expect(minutesLeft(card, 0)).toBe(10);
    expect(minutesLeft(card, 599_000)).toBe(1);
    expect(otherButtons(card)).toEqual([{ label: "Always", index: 2 }]);
  });
});
