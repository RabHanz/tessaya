import { describe, expect, it } from "vite-plus/test";

import { PACK_MAGIC, readPack, REGIONS } from "./wardrobe.ts";

describe("readPack", () => {
  it("reads a sourced piece's garment and its donor's rings at their offsets, past an odd-length header", async () => {
    const ring = Float32Array.from({ length: 6 }, (_, i) => i / 10);
    const pos = Float32Array.from([0, 1, 0, 0.1, 1, 0, 0, 1.1, 0]);
    const index = Uint32Array.from([0, 1, 2]);
    const wn = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    const ww = Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0, 0, 0]);
    const sec = Float32Array.from([0, 0, 0.6]);
    const data = [ring, pos, index, wn, ww, sec];
    let at = 0;
    const r = data.map((a) => {
      const range = [at, a.byteLength] as const;
      at += a.byteLength + ((4 - (a.byteLength % 4)) % 4);
      return range;
    });
    const measure = {
      ax: null,
      s0: 0,
      s1: 1,
      nR: 2,
      A: 1,
      dS: 1,
      T: r[0],
      U: r[0],
      W: r[0],
      O: r[0],
      R: r[0],
    };
    const material = {
      name: "robe",
      map: null,
      shadeMap: null,
      color: [1, 1, 1, 1],
      shade: [0.5, 0.5, 0.5],
      shift: 0,
      toony: 0.9,
      gi: 0.9,
      rim: [0, 0, 0],
      rimMix: 1,
      rimPower: 5,
      rimLift: 0,
      emissive: [0, 0, 0],
      alphaTest: 0.5,
      transparent: false,
      depthWrite: true,
      side: 2,
    };
    const json = {
      id: "test-robe",
      textures: [],
      pieces: [
        { type: "trousers", shell: true, color: "#222", hem: "ankle" },
        {
          type: "sourced",
          hideHair: true,
          donor: {
            L: { crown: 1.5 },
            legX: [0.1, -0.1],
            measures: Object.fromEntries(REGIONS.map((k) => [k, measure])),
          },
          prims: [
            {
              name: "Robe_CLOTH",
              pos: r[1],
              nrm: null,
              uv: null,
              index: r[2],
              wn: r[3],
              ww: r[4],
              sec: r[5],
              names: ["hips", "spine"],
              material,
            },
          ],
        },
      ],
    };
    // a header whose length is not a multiple of four: the data starts at the next aligned byte
    const head = new TextEncoder().encode(`${JSON.stringify(json)} `);
    const base = 8 + head.length + ((4 - ((8 + head.length) % 4)) % 4);
    const bytes = new Uint8Array(base + at);
    bytes.set(new TextEncoder().encode(PACK_MAGIC));
    new DataView(bytes.buffer).setUint32(4, head.length, true);
    bytes.set(head, 8);
    data.forEach((a, i) => bytes.set(new Uint8Array(a.buffer), base + r[i]![0]));

    const outfit = await readPack(bytes.buffer);
    expect(outfit.id).toBe("test-robe");
    expect(outfit.pieces[0]).toMatchObject({ type: "trousers", shell: true });
    const robe = outfit.pieces[1]!;
    if (robe.type !== "sourced") throw new Error("sourced");
    expect(robe.hideHair).toBe(true);
    expect([...robe.prims[0]!.pos]).toEqual([...pos]);
    expect([...robe.prims[0]!.index]).toEqual([0, 1, 2]);
    expect([...robe.prims[0]!.sec]).toEqual([...sec]);
    expect(robe.prims[0]!.material.alphaTest).toBe(0.5);
    expect([...robe.donor.mes("legL").R]).toEqual([...ring]);
    expect(robe.donor.legX).toEqual([0.1, -0.1]);
  });

  it("refuses bytes that are not a garment pack", async () => {
    await expect(readPack(new TextEncoder().encode("glTF....").buffer)).rejects.toThrow(
      "Not a garment pack.",
    );
  });
});
