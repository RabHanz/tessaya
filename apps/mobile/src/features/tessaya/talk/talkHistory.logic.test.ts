import { describe, expect, it } from "vite-plus/test";

import { lastExchange, mergeLines, talkRows, type TalkLine } from "./talkHistory.logic";

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime();
const line = (when: number, role: "them" | "her", text: string, vessel = "tumble"): TalkLine => ({
  at: when,
  vessel,
  role,
  text,
  private: false,
});

describe("Talk's history", () => {
  it("heads each day and keeps a private moment content-free", () => {
    const rows = talkRows(
      [
        line(at(20, 22, 48), "her", "Night."),
        line(at(21, 7, 2), "them", "Morning."),
        { ...line(at(21, 8, 0), "her", "(a private moment)"), private: true },
      ],
      at(21, 9, 41),
    );
    expect(rows.map((r) => (r.kind === "day" ? r.label : r.text))).toEqual([
      "Yesterday",
      "Night.",
      "Today",
      "Morning.",
      "A private moment",
    ]);
  });

  it("merges an earlier page without repeating the lines on its edge", () => {
    const a = line(at(21, 7), "them", "Morning.");
    const b = line(at(21, 8), "her", "Hello.");
    expect(mergeLines([a, b], [b, line(at(21, 9), "them", "Bye.")]).map((l) => l.text)).toEqual([
      "Morning.",
      "Hello.",
      "Bye.",
    ]);
  });

  it("shows a line he sent here once when the brain's copy of it is read in (real phone, 5 Dec)", () => {
    const sent = { ...line(at(21, 9, 0), "them", "Change back.", "phone"), local: true };
    const answer = { ...line(at(21, 9, 0) + 3_000, "her", "I'm back.", "phone"), local: true };
    const brain = [
      line(at(21, 9, 0) + 400, "them", "Change back.", "phone"),
      line(at(21, 9, 0) + 2_500, "her", "I'm back.", "phone"),
    ];
    expect(mergeLines(brain, [sent, answer]).map((l) => l.text)).toEqual([
      "Change back.",
      "I'm back.",
    ]);
    // the same words said again later are their own line
    const again = { ...line(at(21, 9, 10), "them", "Change back.", "phone"), local: true };
    expect(mergeLines(brain, [again])).toHaveLength(3);
  });

  it("peeks at the latest exchange only: his last words and her answer after them", () => {
    const lines = [
      line(at(21, 7, 0), "them", "Morning."),
      line(at(21, 7, 1), "her", "Morning to you."),
      line(at(21, 8, 0), "them", "Become a cat."),
      line(at(21, 8, 1), "her", "Done."),
    ];
    expect(lastExchange(lines).map((l) => l.text)).toEqual(["Become a cat.", "Done."]);
    expect(lastExchange(lines.slice(0, 3)).map((l) => l.text)).toEqual(["Become a cat."]);
    expect(lastExchange([line(at(21, 7, 1), "her", "Hi.")]).map((l) => l.text)).toEqual(["Hi."]);
    expect(lastExchange([])).toEqual([]);
  });
});
