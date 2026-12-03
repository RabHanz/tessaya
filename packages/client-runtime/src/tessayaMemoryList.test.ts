import { describe, expect, it } from "vite-plus/test";

import { memoryRow } from "./tessayaMemoryList.ts";

describe("memoryRow", () => {
  const team = [{ id: "keeper", name: "Wren" }];

  it("names whose each memory is by the persona's own name, never its role id", () => {
    expect(
      memoryRow({ id: "a", text: "x", persona: "keeper", visibility: "persona" }, team).whose,
    ).toBe("Only Wren knows this");
    expect(
      memoryRow({ id: "b", text: "x", persona: "keeper", visibility: "shared" }, team).whose,
    ).toBe("Learned by Wren");
    expect(memoryRow({ id: "c", text: "x" }, team).whose).toBe("Shared by all of them");
    expect(
      memoryRow({ id: "e", text: "x", persona: "wren", visibility: "persona" }, team).whose,
    ).toBe("Only Wren knows this");
  });

  it("shows an id no longer in the persona list as itself, as the Team board does", () => {
    expect(
      memoryRow({ id: "d", text: "x", persona: "helper", visibility: "persona" }, team).whose,
    ).toBe("Only helper knows this");
  });
});
