import { describe, expect, it } from "vite-plus/test";

import type { MToonMaterial } from "@pixiv/three-vrm";

import { donorOccluded, PACK_MAGIC, type PackPrim, readPack, REGIONS } from "./wardrobe.ts";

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

// an open tube round the y axis (a sleeve or a body), normals outward, weighted wholly to `bone`
function tube(r: number, y0: number, y1: number, bone = "spine"): PackPrim {
  const A = 24;
  const R = 12;
  const pos: number[] = [];
  const nrm: number[] = [];
  const index: number[] = [];
  for (let k = 0; k <= R; k++)
    for (let a = 0; a < A; a++) {
      const th = (a / A) * 2 * Math.PI;
      pos.push(r * Math.cos(th), y0 + ((y1 - y0) * k) / R, r * Math.sin(th));
      nrm.push(Math.cos(th), 0, Math.sin(th));
    }
  for (let k = 0; k < R; k++)
    for (let a = 0; a < A; a++) {
      const i = k * A + a;
      const j = k * A + ((a + 1) % A);
      index.push(i, i + A, j, j, i + A, j + A);
    }
  const n = pos.length / 3;
  return {
    name: bone,
    pos: Float32Array.from(pos),
    nrm: Float32Array.from(nrm),
    uv: null,
    index: Uint32Array.from(index),
    wn: new Uint8Array(n * 4),
    ww: Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)),
    sec: new Float32Array(n),
    names: [bone],
    material: { alphaTest: 0, transparent: false, map: null } as unknown as MToonMaterial,
  };
}
// a triangle's band (0 = lowest) from its first corner's height
const bands = (P: PackPrim, hid: Uint8Array) =>
  [...hid].map(
    (h, t) =>
      [
        Math.round(
          ((P.pos[P.index[t * 3]! * 3 + 1]! - P.pos[1]!) / (P.pos[P.pos.length - 2]! - P.pos[1]!)) *
            12,
        ),
        h,
      ] as const,
  );

describe("donorOccluded", () => {
  it("drops the shirt under the coat, keeps the shirt past the coat's edge and the coat itself", () => {
    const shirt = tube(0.1, 1.2, 1.5);
    const coat = tube(0.115, 1.25, 1.45);
    const [hs, hc] = donorOccluded([shirt, coat], 1);
    expect(hc!.every((h) => h === 0)).toBe(true);
    const b = bands(shirt, hs!);
    expect(b.filter(([k]) => k >= 5 && k <= 6).every(([, h]) => h === 1)).toBe(true); // well inside the coat
    expect(b.filter(([k]) => k <= 1 || k >= 11).every(([, h]) => h === 0)).toBe(true); // past its hem and collar
  });

  it("keeps cloth under a hanging tail that swings off it, and drops it under cloth that hangs with it", () => {
    const trousers = tube(0.1, 0.7, 0.95, "leftUpperLeg");
    const tail = tube(0.115, 0.6, 1.05, "hips");
    expect(donorOccluded([trousers, tail], 1.1)[0]!.every((h) => h === 0)).toBe(true);
    const lining = tube(0.1, 0.7, 0.95, "hips");
    expect(donorOccluded([lining, tail], 1.1)[0]!.some((h) => h === 1)).toBe(true);
  });
});
