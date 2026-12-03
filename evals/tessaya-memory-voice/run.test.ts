import { describe, expect, it } from "vite-plus/test";

import { gradeVoice } from "./grade.ts";

describe("tessaya-memory-voice grader", () => {
  it("passes her own voice and nothing kept, fails a label and no answer", () => {
    expect(gradeVoice({ items: [{ text: "I am Freya. I look after his sleep." }] }).pass).toBe(
      true,
    );
    expect(gradeVoice({ items: [{ text: "He keeps Home Assistant on the laptop." }] }).pass).toBe(
      true,
    );
    expect(gradeVoice({ items: [] }).pass).toBe(true);
    expect(
      gradeVoice({ items: [{ text: "He wants this assistant to be a digital soul." }] }).pass,
    ).toBe(false);
    expect(
      gradeVoice({ items: [{ text: "This persona is called Freya. Its role is sleep." }] }).pass,
    ).toBe(false);
    expect(gradeVoice({ items: [{ text: "He corrected the assistant's reading." }] }).pass).toBe(
      false,
    );
    expect(gradeVoice(null).pass).toBe(false);
  });
});
