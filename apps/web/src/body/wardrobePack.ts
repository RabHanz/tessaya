/**
 * Makes a garment pack (wardrobe.ts `readPack`) from an outfit's recipe and its donor VRMs, in a browser (the ops pack
 * script runs it headless). A donor is a whole model (15-20 MB); its pack keeps only the garments, their humanoid
 * weights, the donor body's measurements the fit needs, and textures at phone size, dyed once here.
 */
import { MToonMaterial } from "@pixiv/three-vrm";
import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";

import {
  PACK_MAGIC,
  humanNamer,
  REGIONS,
  survey,
  type MaterialRec,
  type MeasureRec,
  type PackPieceRec,
  type PackPrimRec,
  type PackRange,
  type ProcPiece,
} from "./wardrobe";

/** A sourced piece as the outfit list writes it: which donor primitives to take (by material name), and its colour. */
export interface SourcedRecipe {
  readonly type: "sourced";
  readonly donor: string;
  readonly take: string;
  readonly skip?: string;
  readonly mesh?: string;
  readonly dye?: string;
  readonly tint?: string;
  readonly name?: string;
  readonly hideHair?: boolean;
  readonly cloth?: "legs";
  readonly lift?: number;
  readonly cap?: number;
}
export interface OutfitRecipe {
  readonly id: string;
  readonly pieces: ReadonlyArray<ProcPiece | SourcedRecipe>;
}

/** Textures at most this many pixels a side: a phone's share of a 2048 donor atlas. */
const MAX_TEX = 1024;

type Img = CanvasImageSource & { readonly width: number; readonly height: number };
const imageOf = (t: THREE.Texture | null) => (t?.image ?? null) as Img | null;

// the fabric's own light and shade, recoloured: luminance times the colour, alpha kept
function dyed(mat: MToonMaterial, hex: string) {
  const img = imageOf(mat.map);
  if (img === null || mat.map === null) return;
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height);
  const px = d.data;
  const sr = new THREE.Color(hex).convertLinearToSRGB();
  const lum = (i: number) => (0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!) / 255;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < px.length; i += 4)
    if (px[i + 3]! > 128) {
      sum += lum(i);
      cnt++;
    }
  const mean = Math.max(0.05, sum / Math.max(1, cnt));
  // shading and folds kept in full: each texel's brightness relative to the fabric's average carries over
  for (let i = 0; i < px.length; i += 4) {
    const k = Math.min(1.7, lum(i) / mean);
    px[i] = Math.min(255, sr.r * 255 * k);
    px[i + 1] = Math.min(255, sr.g * 255 * k);
    px[i + 2] = Math.min(255, sr.b * 255 * k);
  }
  g.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.flipY = mat.map.flipY;
  t.colorSpace = mat.map.colorSpace;
  const shadeToo = mat.shadeMultiplyTexture !== null;
  mat.map = t;
  if (shadeToo) mat.shadeMultiplyTexture = t;
  // keep the donor's own light-to-shade depth (that is where the folds read), at least a 30% step into shade
  const l = (x: THREE.Color) => 0.2126 * x.r + 0.7152 * x.g + 0.0722 * x.b;
  const depth = Math.min(
    0.7,
    Math.max(0.35, l(mat.shadeColorFactor) / Math.max(0.05, l(mat.color))),
  );
  mat.color.setRGB(1, 1, 1);
  mat.shadeColorFactor.setRGB(depth * 0.92, depth * 0.9, depth);
}

async function encode(img: Img): Promise<{ bytes: Uint8Array; type: string }> {
  const k = Math.min(1, MAX_TEX / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/webp", 0.9));
  if (blob === null) throw new Error("This browser cannot write webp.");
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: "image/webp" };
}

/** Packs one outfit. `donors` are loaded VRMs (rotateVRM0 done), each in its own untransformed scene, at rest. */
export async function packOutfit(
  recipe: OutfitRecipe,
  donors: ReadonlyMap<string, VRM>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const put = (a: ArrayBufferView): PackRange => {
    const at = size;
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const pad = (4 - (bytes.length % 4)) % 4;
    chunks.push(bytes, new Uint8Array(pad));
    size += bytes.length + pad;
    return [at, bytes.length];
  };
  const textures: Array<{ at: PackRange; type: string }> = [];
  const texIx = new Map<THREE.Texture, number>();
  const tex = async (t: THREE.Texture | null) => {
    const img = imageOf(t);
    if (t === null || img === null) return null;
    const hit = texIx.get(t);
    if (hit !== undefined) return hit;
    const e = await encode(img);
    texIx.set(t, textures.length);
    textures.push({ at: put(e.bytes), type: e.type });
    return textures.length - 1;
  };
  const pieces: PackPieceRec[] = [];
  for (const piece of recipe.pieces) {
    if (piece.type !== "sourced") {
      pieces.push(piece);
      continue;
    }
    const vrm = donors.get(piece.donor);
    if (vrm === undefined) throw new Error(`donor not loaded: ${piece.donor}`);
    const Bd = survey(vrm);
    const measures = Object.fromEntries(
      REGIONS.map((key): readonly [string, MeasureRec] => {
        const M = Bd.mes(key);
        return [
          key,
          {
            ax:
              M.ax === null
                ? null
                : { pts: M.ax.pts.flatMap((p) => [p.x, p.y, p.z]), cum: [...M.ax.cum] },
            s0: M.s0,
            s1: M.s1,
            nR: M.nR,
            A: M.A,
            dS: M.dS,
            T: put(M.T),
            U: put(M.U),
            W: put(M.W),
            O: put(M.O),
            R: put(M.R),
          },
        ];
      }),
    ) as Record<(typeof REGIONS)[number], MeasureRec>;
    const raw = (n: "leftUpperLeg" | "rightUpperLeg") =>
      vrm.humanoid.getRawBoneNode(n)!.getWorldPosition(new THREE.Vector3()).x;
    const { humanOf, isHuman } = humanNamer(vrm);
    const take = new RegExp(piece.take, "i");
    const skip = piece.skip ? new RegExp(piece.skip, "i") : null;
    const prims: PackPrimRec[] = [];
    for (const P of Bd.prims) {
      if (!P.index || !take.test(P.name) || skip?.test(P.name)) continue;
      if (
        piece.mesh &&
        !new RegExp(piece.mesh, "i").test(`${P.mesh.name} ${P.mesh.parent?.name ?? ""}`)
      )
        continue;
      const o = P.mesh;
      const g = o.geometry;
      const si = g.getAttribute("skinIndex");
      const sw = g.getAttribute("skinWeight");
      const nAttr = g.getAttribute("normal");
      const uvAttr = g.getAttribute("uv");
      const uniq = [...new Set(P.index)];
      const remap = new Map(uniq.map((v, i) => [v, i] as const));
      const n = uniq.length;
      const pos = new Float32Array(n * 3);
      const nrm = nAttr ? new Float32Array(n * 3) : null;
      const uv = uvAttr ? new Float32Array(n * 2) : null;
      const wn = new Uint8Array(n * 4);
      const ww = new Float32Array(n * 4);
      const sec = new Float32Array(n);
      const names: string[] = [];
      const nameIx = (h: string) => {
        let i = names.indexOf(h);
        if (i < 0) i = names.push(h) - 1;
        return i;
      };
      const v = new THREE.Vector3();
      for (let j = 0; j < n; j++) {
        const i = uniq[j]!;
        o.getVertexPosition(i, v)
          .applyMatrix4(o.matrixWorld)
          .toArray(pos, j * 3);
        if (nrm && nAttr)
          v.fromBufferAttribute(nAttr, i)
            .transformDirection(o.matrixWorld)
            .toArray(nrm, j * 3);
        if (uv && uvAttr) {
          uv[j * 2] = uvAttr.getX(i);
          uv[j * 2 + 1] = uvAttr.getY(i);
        }
        const w = new Map<string, number>();
        for (let k = 0; k < 4; k++) {
          const x = sw.getComponent(i, k);
          if (x <= 0) continue;
          const b = o.skeleton.bones[si.getComponent(i, k)] ?? null;
          if (b === null || !isHuman(b)) sec[j]! += x;
          const h = humanOf(b);
          w.set(h, (w.get(h) ?? 0) + x);
        }
        [...w].slice(0, 4).forEach(([h, x], k) => {
          wn[j * 4 + k] = nameIx(h);
          ww[j * 4 + k] = x;
        });
      }
      const own = [o.material].flat()[0];
      if (!(own instanceof MToonMaterial))
        throw new Error(`donor ${piece.donor}: ${P.name} is not MToon`);
      const mat = own.clone();
      if (piece.dye) dyed(mat, piece.dye);
      else if (piece.tint) {
        const c = new THREE.Color(piece.tint);
        mat.color.multiply(c);
        mat.shadeColorFactor.multiply(c);
      }
      const rec: MaterialRec = {
        name: mat.name,
        map: await tex(mat.map),
        shadeMap: await tex(mat.shadeMultiplyTexture),
        color: [mat.color.r, mat.color.g, mat.color.b, mat.opacity],
        shade: [mat.shadeColorFactor.r, mat.shadeColorFactor.g, mat.shadeColorFactor.b],
        shift: mat.shadingShiftFactor,
        toony: mat.shadingToonyFactor,
        gi: mat.giEqualizationFactor,
        rim: [
          mat.parametricRimColorFactor.r,
          mat.parametricRimColorFactor.g,
          mat.parametricRimColorFactor.b,
        ],
        rimMix: mat.rimLightingMixFactor,
        rimPower: mat.parametricRimFresnelPowerFactor,
        rimLift: mat.parametricRimLiftFactor,
        emissive: [mat.emissive.r, mat.emissive.g, mat.emissive.b],
        alphaTest: mat.alphaTest,
        transparent: mat.transparent,
        depthWrite: mat.depthWrite,
        side: mat.side,
      };
      prims.push({
        name: P.name,
        pos: put(pos),
        nrm: nrm ? put(nrm) : null,
        uv: uv ? put(uv) : null,
        index: put(Uint32Array.from(P.index, (x) => remap.get(x)!)),
        wn: put(wn),
        ww: put(ww),
        sec: put(sec),
        names,
        material: rec,
      });
    }
    if (!prims.length) throw new Error(`donor ${piece.donor}: nothing matches ${piece.take}`);
    pieces.push({
      type: "sourced",
      ...(piece.name === undefined ? {} : { name: piece.name }),
      ...(piece.hideHair === undefined ? {} : { hideHair: piece.hideHair }),
      ...(piece.cloth === undefined ? {} : { cloth: piece.cloth }),
      ...(piece.lift === undefined ? {} : { lift: piece.lift }),
      ...(piece.cap === undefined ? {} : { cap: piece.cap }),
      donor: { L: { ...Bd.L }, legX: [raw("leftUpperLeg"), raw("rightUpperLeg")], measures },
      prims,
    });
  }
  const json = new TextEncoder().encode(JSON.stringify({ id: recipe.id, pieces, textures }));
  const headLen = 8 + json.length;
  const pad = (4 - (headLen % 4)) % 4;
  const out = new Uint8Array(headLen + pad + size);
  out.set(new TextEncoder().encode(PACK_MAGIC), 0);
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(json, 8);
  let at = headLen + pad;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
