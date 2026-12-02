import { describe, expect, it } from "vite-plus/test";

import { memoryRow } from "./tessayaMemoryList.ts";

describe("memoryRow", () => {
  it("names whose each memory is", () => {
    expect(memoryRow({ id: "a", text: "x", persona: "borin", visibility: "persona" }).whose).toBe(
      "Only Borin knows this",
    );
    expect(memoryRow({ id: "b", text: "x", persona: "borin", visibility: "shared" }).whose).toBe(
      "Learned by Borin",
    );
    expect(memoryRow({ id: "c", text: "x" }).whose).toBe("Shared by all of them");
  });
});
