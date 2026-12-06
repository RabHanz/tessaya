import { describe, expect, it } from "vite-plus/test";

import { dropOf, partsJoiner, partsOf } from "./largeMessage";

describe("large messages to her page", () => {
  it("arrive whole after their last part, two sends interleaved, and a replaced one is forgotten", () => {
    const got: unknown[] = [];
    const join = partsJoiner((t) => got.push(t));
    const model = JSON.stringify({ type: "model", base64: "A".repeat(1_000) });
    const forms = JSON.stringify({ type: "forms", files: { "cat.glb": "B".repeat(300) } });
    const a = partsOf(1, model, 128);
    const b = partsOf(2, forms, 128);
    expect(a).toHaveLength(Math.ceil(model.length / 128));
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i]) join(a[i]);
      if (b[i]) join(b[i]);
    }
    expect(got).toEqual([forms, model]);
    const stale = partsOf(3, model, 128);
    join(stale[0]);
    join(dropOf(3));
    join('{"type":"visible","on":true}');
    expect(got.at(-1)).toBe('{"type":"visible","on":true}');
    expect(got).toHaveLength(3);
  });

  it("sends a small message as one part", () => {
    expect(partsOf(7, "{}")).toEqual(["part:7:0:1:{}"]);
  });
});
