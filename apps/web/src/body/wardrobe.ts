/**
 * Her wardrobe (REQ-22-186, M-157): a persona's outfit fitted live to any humanoid VRM from its own mesh and weights.
 * The body is stripped once; a garment pack (made by the ops pack script) carries the garments and its donor body's
 * rings, so a fit never needs the donor model. Every surface reaches it through vrmBody's `outfit` cue (`wear`).
 */
import {
  MToonMaterial,
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneJoint,
} from "@pixiv/three-vrm";
import type { VRM, VRMSpringBoneColliderGroup } from "@pixiv/three-vrm";
import * as THREE from "three";

// the body: every vertex at rest with its role and humanoid weights (the VRM spec's bone names, the same on every VRM)
const HUMAN = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "leftToes",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
  "rightToes",
] as const;
type Human = (typeof HUMAN)[number];
const TORSO: ReadonlyArray<Human> = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "leftShoulder",
  "rightShoulder",
];
export const REGIONS = ["torso", "skirt", "hood", "armL", "armR", "legL", "legR"] as const;
export type Region = (typeof REGIONS)[number];
type Kind = "hair" | "feature" | "face" | "skin" | "cloth";
interface RegionSpec {
  readonly axis: "vertical" | ReadonlyArray<Human>;
  readonly bones: ReadonlyArray<Human>;
  readonly kinds?: ReadonlyArray<Kind>;
  readonly wrist?: Human;
  readonly ref?: "up" | "front";
}
// which body vertices each region is measured from, and its axis
const REGION: Readonly<Record<Region, RegionSpec>> = {
  torso: { axis: "vertical", bones: TORSO },
  skirt: {
    axis: "vertical",
    bones: ["hips", "spine", "leftUpperLeg", "leftLowerLeg", "rightUpperLeg", "rightLowerLeg"],
  },
  hood: {
    axis: "vertical",
    bones: ["head", "neck", "upperChest", "chest", "leftShoulder", "rightShoulder"],
    kinds: ["skin", "face", "cloth"],
  },
  armL: {
    axis: ["leftUpperArm", "leftLowerArm", "leftHand"],
    bones: ["leftUpperArm", "leftLowerArm"],
    wrist: "leftHand",
    ref: "up",
  },
  armR: {
    axis: ["rightUpperArm", "rightLowerArm", "rightHand"],
    bones: ["rightUpperArm", "rightLowerArm"],
    wrist: "rightHand",
    ref: "up",
  },
  legL: {
    axis: ["leftUpperLeg", "leftLowerLeg", "leftFoot"],
    bones: ["leftUpperLeg", "leftLowerLeg"],
    ref: "front",
  },
  legR: {
    axis: ["rightUpperLeg", "rightLowerLeg", "rightFoot"],
    bones: ["rightUpperLeg", "rightLowerLeg"],
    ref: "front",
  },
};
// a primitive's role from its material name (VRoid's _SKIN/_HAIR/_CLOTH, and the plain words other tools use)
const kindOf = (n: string): Kind =>
  /hair/i.test(n)
    ? "hair"
    : /eye|brow|mouth|lash|teeth|tongue|eyeline|highlight/i.test(n)
      ? "feature"
      : /face|head/i.test(n)
        ? "face"
        : /skin|body/i.test(n)
          ? "skin"
          : "cloth";
const GARMENT_NAME =
  /cloth|tops?\b|bottoms?|shirt|pants|trouser|skirt|dress|jacket|onepiece|coat|hood|sweater/i;
const SHOE_NAME = /shoe|boot|sock|sneaker/i;
const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const isNum = (x: number) => !Number.isNaN(x);
const materialsOf = (o: THREE.Mesh): THREE.Material[] => [o.material].flat();

interface Prim {
  readonly mesh: THREE.SkinnedMesh;
  readonly name: string;
  readonly kind: Kind;
  readonly shoe: boolean;
  readonly garment: boolean;
  readonly index: Uint32Array | null;
  readonly vmap: Map<number, number>;
}
interface Vert {
  readonly p: THREE.Vector3;
  readonly kind: Kind;
  readonly bone: string;
  readonly w: Map<string, number>;
  readonly prim: Prim;
  readonly i: number;
}
interface Landmarks {
  crown: number;
  brow: number;
  chin: number;
  neck: number;
  head: number;
  shoulder: number;
  chest: number;
  waist: number;
  hip: number;
  crotch: number;
  thigh: number;
  knee: number;
  calf: number;
  ankle: number;
  floor: number;
  bust?: number;
}
interface Axis {
  readonly pts: ReadonlyArray<THREE.Vector3>;
  readonly cum: ReadonlyArray<number>;
  readonly len: number;
}
export interface Measure {
  readonly key: Region;
  readonly ax: Axis | null;
  readonly s0: number;
  readonly s1: number;
  readonly nR: number;
  readonly A: number;
  readonly dS: number;
  readonly T: Float32Array;
  readonly U: Float32Array;
  readonly W: Float32Array;
  readonly O: Float32Array;
  readonly R: Float32Array;
  readonly VID: Int32Array;
  readonly bones: ReadonlySet<string>;
}
/** What a fit reads of a body: its landmarks and its regions' rings (a donor's come from its pack). */
interface Fitted {
  readonly L: Landmarks;
  readonly mes: (key: Region) => Measure;
}
export interface Body extends Fitted {
  readonly vrm: VRM;
  readonly raw: ReadonlyMap<string, THREE.Object3D>;
  readonly prims: ReadonlyArray<Prim>;
  readonly V: ReadonlyArray<Vert>;
  readonly feat: ReadonlyArray<THREE.Vector3>;
  readonly cache: Map<string, Measure>;
  strip?: Strip;
}
interface Strip {
  readonly shells: ReadonlyArray<THREE.Mesh>;
  readonly paint: ReadonlyArray<Paint>;
  on: boolean;
}
interface Paint {
  readonly mat: MToonMaterial;
  readonly orig: THREE.Texture | null;
  readonly map: THREE.Texture;
  readonly shade: boolean;
}

const rawOf = (vrm: VRM) => {
  const raw = new Map<string, THREE.Object3D>();
  for (const n of HUMAN) {
    const b = vrm.humanoid.getRawBoneNode(n);
    if (b) raw.set(n, b);
  }
  return raw;
};
const worldY = (raw: ReadonlyMap<string, THREE.Object3D>, n: Human) =>
  raw.get(n)?.getWorldPosition(new THREE.Vector3()).y ?? Number.NaN;

/**
 * Each bone's humanoid bone, among the ones the fit knows (fingers, eyes and spring bones map to the one they hang
 * from), and whether the bone is one of those itself.
 */
export function humanNamer(vrm: VRM) {
  const nodeHuman = new Map([...rawOf(vrm)].map(([n, b]) => [b, n] as const));
  return {
    humanOf: (o: THREE.Object3D | null): string => {
      for (; o; o = o.parent) {
        const n = nodeHuman.get(o);
        if (n !== undefined) return n;
      }
      return "hips";
    },
    isHuman: (o: THREE.Object3D) => nodeHuman.has(o),
  };
}

/** Read the body once, in its rest pose: every vertex with its world position, role and humanoid weights. */
export function survey(vrm: VRM): Body {
  vrm.scene.updateMatrixWorld(true);
  const raw = rawOf(vrm);
  const { humanOf } = humanNamer(vrm);
  const prims: Prim[] = [];
  const V: Vert[] = [];
  vrm.scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const name = materialsOf(mesh)[0]?.name || mesh.name;
    const kind = kindOf(name);
    const ix = mesh.geometry.index;
    const P: Prim = {
      mesh,
      name,
      kind,
      shoe: SHOE_NAME.test(name),
      garment: kind === "cloth" && GARMENT_NAME.test(name),
      index: ix ? Uint32Array.from(ix.array) : null,
      vmap: new Map(),
    };
    prims.push(P);
    if (kind === "hair" || !P.index) return;
    const g = mesh.geometry;
    const si = g.getAttribute("skinIndex");
    const sw = g.getAttribute("skinWeight");
    const bh = mesh.skeleton.bones.map(humanOf);
    for (const i of P.index) {
      if (P.vmap.has(i)) continue;
      mesh.getVertexPosition(i, _v).applyMatrix4(mesh.matrixWorld);
      const w = new Map<string, number>();
      for (let k = 0; k < 4; k++) {
        const wk = sw.getComponent(i, k);
        if (wk > 0) {
          const h = bh[si.getComponent(i, k)] ?? "hips";
          w.set(h, (w.get(h) ?? 0) + wk);
        }
      }
      let bone = "hips";
      let bw = -1;
      for (const [h, x] of w) if (x > bw) [bw, bone] = [x, h];
      P.vmap.set(i, V.length);
      V.push({ p: _v.clone(), kind, bone, w, prim: P, i });
    }
  });
  const y = (n: Human) => worldY(raw, n);
  const headV = V.filter((r) => r.bone === "head" && r.kind !== "cloth");
  const feat: THREE.Vector3[] = [];
  for (const P of prims)
    if (P.kind === "feature" && P.index)
      for (const i of new Set(P.index))
        feat.push(
          P.mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(P.mesh.matrixWorld),
        );
  const crown = Math.max(...headV.map((r) => r.p.y));
  const crotch = Math.min(...V.filter((r) => r.bone === "hips").map((r) => r.p.y));
  const knee = (y("leftLowerLeg") + y("rightLowerLeg")) / 2;
  const ankle = (y("leftFoot") + y("rightFoot")) / 2;
  const spine = y("spine");
  const fy = feat.map((p) => p.y);
  const mouthLow = fy.length ? Math.min(...fy) : y("head");
  const L: Landmarks = {
    crown,
    brow: fy.length ? Math.max(...fy) : crown - 0.06,
    chin: mouthLow - (0.035 * (crown - ankle)) / 1.45,
    neck: y("neck"),
    head: y("head"),
    shoulder: (y("leftUpperArm") + y("rightUpperArm")) / 2,
    chest: y(raw.has("upperChest") ? "upperChest" : "chest"),
    waist: spine + 0.3 * (y("chest") - spine),
    hip: y("hips"),
    crotch,
    thigh: crotch - 0.45 * (crotch - knee),
    knee,
    calf: knee - 0.5 * (knee - ankle),
    ankle: ankle + 0.03,
    floor: 0.025,
  };
  const cache = new Map<string, Measure>();
  const B: Body = { vrm, raw, prims, V, L, feat, cache, mes: (key) => measure(B, key) };
  return B;
}

// stripping (round 7, Director 29 Nov: "take away all the clothes from the body"): old garments off, the holes VRoid
// cut under them given skin (the fitter's own bare shell of this body, kept only where no real skin is within 1.5 cm),
// and paint that is not skin repainted with the body's own tone except a modest underwear band.
const SHELL: ReadonlyArray<ProcPiece> = [
  { type: "trousers", bare: true, inset: 0.002, flare: 0, from: -0.02, hem: "ankle-0.06" },
  { type: "top", bare: true, inset: 0.002, hem: "hip", flare: 0, cuffFlare: 0, layer: 0 },
];
/** Strips the body once (its own clothes stay until an outfit is worn) and measures it for every outfit after. */
export function stripBody(vrm: VRM): Body {
  const B0 = survey(vrm);
  const real = B0.V.filter((r) => r.kind === "skin" || r.kind === "face");
  // a hole is where no real skin lies along the ray from the region's axis: bins of 1.5 cm by 15 degrees
  const bins = new Set<string>();
  const DS = 0.015;
  const NT = 24;
  const wrapN = (b: number) => ((b % NT) + NT) % NT;
  const binOf = (key: Region, s: number, th: number) =>
    `${key}:${Math.floor(s / DS)}:${wrapN(Math.floor(((th + Math.PI) / (2 * Math.PI)) * NT))}`;
  const hasSkin = (key: Region, s: number, th: number) => {
    const a = Math.floor(s / DS);
    const b = Math.floor(((th + Math.PI) / (2 * Math.PI)) * NT);
    for (let da = -1; da <= 1; da++)
      for (let db = -1; db <= 1; db++)
        if (bins.has(`${key}:${a + da}:${wrapN(b + db)}`)) return true;
    return false;
  };
  const filled = new Set<Region>();
  const fill = (key: Region) => {
    if (filled.has(key)) return;
    filled.add(key);
    const M = B0.mes(key);
    for (const r of real) {
      const q = polar(M, r.p);
      if (q.s < M.s0 - 0.03 || q.s > M.s1 + 0.03) continue;
      if (q.r > 1.6 * radiusAt(M, q.fr, q.th) + 0.01) continue;
      bins.add(binOf(key, q.s, q.th));
    }
  };
  const skinMat = B0.prims
    .filter((P) => P.kind === "skin")
    .flatMap((P) => materialsOf(P.mesh))
    .find((m): m is MToonMaterial => m instanceof MToonMaterial && m.map?.image != null);
  const tone = skinTone(B0, skinMat);
  const parts = procParts(B0, SHELL, []);
  const group = skinProc(B0, parts);
  const shells: THREE.Mesh[] = [];
  for (const P of parts) {
    const mesh = P.mesh!;
    const g = mesh.geometry;
    const ix = g.index!.array;
    const pa = g.getAttribute("position");
    const key = P.regionKey;
    const M = B0.mes(key);
    fill(key);
    const near = new Uint8Array(pa.count);
    for (let i = 0; i < pa.count; i++) {
      const q = polar(M, _v.fromBufferAttribute(pa, i).applyMatrix4(mesh.matrixWorld));
      near[i] = hasSkin(key, q.s, q.th) ? 1 : 0;
    }
    let keep: number[] = [];
    for (let t = 0; t < ix.length; t += 3)
      if (!(near[ix[t]!] && near[ix[t + 1]!] && near[ix[t + 2]!]))
        keep.push(ix[t]!, ix[t + 1]!, ix[t + 2]!);
    // slivers (a few triangles where the bins missed skin) poke out more than they fill: only real holes keep a patch
    const up = Int32Array.from({ length: pa.count }, (_, i) => i);
    const f = (i: number): number => {
      while (up[i] !== i) i = up[i] = up[up[i]!]!;
      return i;
    };
    for (let t = 0; t < keep.length; t += 3) {
      up[f(keep[t + 1]!)] = f(keep[t]!);
      up[f(keep[t + 2]!)] = f(keep[t]!);
    }
    const size = new Map<number, number>();
    for (let t = 0; t < keep.length; t += 3)
      size.set(f(keep[t]!), (size.get(f(keep[t]!)) ?? 0) + 1);
    keep = keep.filter((_, j) => (size.get(f(keep[j - (j % 3)]!)) ?? 0) >= 60);
    const old = mesh.material as THREE.Material;
    if (!keep.length) {
      mesh.removeFromParent();
      g.dispose();
      old.dispose();
      continue;
    }
    g.setIndex(keep);
    const m = skinMat ? skinMat.clone() : new MToonMaterial();
    m.name = "wardrobe-shell_SKIN";
    m.map = null;
    m.shadeMultiplyTexture = null;
    m.color.copy(tone);
    m.shadeColorFactor.copy(tone).multiplyScalar(0.86);
    m.outlineWidthMode = "none";
    m.needsUpdate = true;
    old.dispose();
    mesh.material = m;
    mesh.name = "wardrobe-shell";
    shells.push(mesh);
  }
  group.name = "wardrobe-shells";
  // the stripped body: real skin plus the shell, measured, hidden under cloth and counted as one skin
  const B = survey(vrm);
  B.strip = { shells, paint: repaint(B0, tone), on: true };
  setStrip(B, false);
  return B;
}
function setStrip(B: Body, on: boolean) {
  const s = B.strip;
  if (s === undefined || s.on === on) return;
  s.on = on;
  for (const m of s.shells) m.visible = on;
  for (const x of s.paint) {
    x.mat.map = on ? x.map : x.orig;
    if (x.shade) x.mat.shadeMultiplyTexture = on ? x.map : x.orig;
    x.mat.needsUpdate = true;
  }
}
type Pixels = { readonly W: number; readonly H: number; readonly px: Uint8ClampedArray };
const CANVASES = new WeakMap<object, HTMLCanvasElement>();
// every canvas here is read back pixel by pixel: kept on the CPU (a GPU canvas took 3 s to read one skin texture)
function canvasOf(img: CanvasImageSource & { width: number; height: number }) {
  const cv = document.createElement("canvas");
  cv.width = img.width;
  cv.height = img.height;
  cv.getContext("2d", { willReadFrequently: true })!.drawImage(img, 0, 0);
  return cv;
}
const imageOf = (t: THREE.Texture | null) =>
  (t?.image ?? null) as (CanvasImageSource & { width: number; height: number }) | null;
function pixelsOf(t: THREE.Texture): Pixels | null {
  const img = imageOf(t);
  if (img === null) return null;
  let cv = CANVASES.get(img);
  if (cv === undefined) CANVASES.set(img, (cv = canvasOf(img)));
  return {
    W: cv.width,
    H: cv.height,
    px: cv.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, cv.width, cv.height)
      .data,
  };
}
// the median colour of the skin texture under the forearms and hands (bare on every body here)
function skinTone(B: Body, mat: MToonMaterial | undefined) {
  const pix = mat?.map ? pixelsOf(mat.map) : null;
  if (!mat || pix === null) return new THREE.Color(0xf2d6c9);
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (const r of B.V) {
    if (!materialsOf(r.prim.mesh).includes(mat) || !/lowerArm|Hand$/.test(r.bone)) continue;
    const uv = r.prim.mesh.geometry.getAttribute("uv");
    if (!uv) continue;
    const x = Math.min(pix.W - 1, Math.max(0, Math.floor(uv.getX(r.i) * pix.W)));
    const y = Math.min(pix.H - 1, Math.max(0, Math.floor(uv.getY(r.i) * pix.H)));
    const o = (y * pix.W + x) * 4;
    rs.push(pix.px[o]!);
    gs.push(pix.px[o + 1]!);
    bs.push(pix.px[o + 2]!);
  }
  const med = (a: number[]) => (a.sort((x, y) => x - y)[a.length >> 1] ?? 220) / 255;
  return new THREE.Color().setRGB(med(rs), med(gs), med(bs), THREE.SRGBColorSpace);
}
// VRoid gives a bust spring bones
const hasBust = (B: Body) => {
  let f = false;
  B.vrm.scene.traverse((o) => {
    if ((o as THREE.Bone).isBone && /bust|breast/i.test(o.name)) f = true;
  });
  return f;
};
// socks, stockings and painted tops on the skin texture become skin; the underwear band stays
function repaint(B: Body, tone: THREE.Color): Paint[] {
  const out: Paint[] = [];
  const srgb = tone.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  const t255 = [srgb.r, srgb.g, srgb.b].map((c) => Math.round(c * 255)) as [number, number, number];
  const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;
  const tl = lum(...t255);
  const ts = (Math.max(...t255) - Math.min(...t255)) / Math.max(1, ...t255);
  const bust = hasBust(B);
  const bandY = B.L.bust ?? B.L.chest;
  const skinMats = new Set(
    B.prims.filter((P) => P.kind === "skin").flatMap((P) => materialsOf(P.mesh)),
  );
  for (const mat of skinMats) {
    if (!(mat instanceof MToonMaterial) || !mat.map || out.some((x) => x.orig === mat.map))
      continue;
    const src = mat.map;
    const img = imageOf(src);
    if (img === null) continue;
    const cv = canvasOf(img);
    const W = cv.width;
    const H = cv.height;
    const mk = document.createElement("canvas");
    mk.width = W;
    mk.height = H;
    const mx = mk.getContext("2d", { willReadFrequently: true })!;
    mx.fillStyle = "#fff";
    // the mask: UV triangles of the torso, arms and legs, less the underwear band
    for (const Q of B.prims) {
      if (!Q.index || !materialsOf(Q.mesh).some((m) => (m as MToonMaterial).map === src)) continue;
      const uv = Q.mesh.geometry.getAttribute("uv");
      if (!uv) continue;
      for (let t = 0; t < Q.index.length; t += 3) {
        const vs = [0, 1, 2].map((k) => B.V[Q.vmap.get(Q.index![t + k]!) ?? -1]);
        if (vs.some((r) => r === undefined)) continue;
        const [r0, r1, r2] = vs as [Vert, Vert, Vert];
        const y = (r0.p.y + r1.p.y + r2.p.y) / 3;
        const bone = r0.bone;
        if (/head|neck|Hand|Toes|Foot|Eye|Jaw|Thumb|Index|Middle|Ring|Little/.test(bone)) continue; // face, hands, feet keep their paint
        if (y < B.L.waist && y > B.L.crotch - 0.04 && /hips|spine|UpperLeg/.test(bone)) continue; // briefs
        if (bust && Math.abs(y - bandY) < 0.075 && /chest|Chest|spine/.test(bone)) continue; // bra
        mx.beginPath();
        mx.moveTo(uv.getX(r0.i) * W, uv.getY(r0.i) * H);
        mx.lineTo(uv.getX(r1.i) * W, uv.getY(r1.i) * H);
        mx.lineTo(uv.getX(r2.i) * W, uv.getY(r2.i) * H);
        mx.closePath();
        mx.fill();
      }
    }
    const cx = cv.getContext("2d", { willReadFrequently: true })!;
    const im = cx.getImageData(0, 0, W, H);
    const px = im.data;
    const m = mx.getImageData(0, 0, W, H).data;
    let n = 0;
    const hit = new Uint8Array(W * H);
    const set = (o: number) => {
      px[o] = t255[0];
      px[o + 1] = t255[1];
      px[o + 2] = t255[2];
    };
    for (let o = 0; o < px.length; o += 4) {
      if (m[o]! < 128) continue;
      const [r, g, b] = [px[o]!, px[o + 1]!, px[o + 2]!];
      const l = lum(r, g, b);
      const d = Math.hypot(r - t255[0], g - t255[1], b - t255[2]);
      const hi = Math.max(r, g, b);
      const sat = (hi - Math.min(r, g, b)) / Math.max(1, hi);
      if (l > 0.6 * tl && d < 90 && !(l > 0.97 * tl && sat < 0.5 * ts)) continue; // skin with its own shading stays
      set(o);
      n++;
      hit[o >> 2] = 1;
    }
    if (!n) continue;
    // the paint's soft edges: off-skin pixels within 2 px of repainted ones
    for (let o = 0; o < px.length; o += 4) {
      const q = o >> 2;
      if (
        hit[q] ||
        m[o]! < 128 ||
        Math.hypot(px[o]! - t255[0], px[o + 1]! - t255[1], px[o + 2]! - t255[2]) < 30
      )
        continue;
      let nb = false;
      for (let dy = -2; dy <= 2 && !nb; dy++)
        for (let dx = -2; dx <= 2; dx++)
          if (hit[q + dy * W + dx] === 1) {
            nb = true;
            break;
          }
      if (nb) set(o);
    }
    cx.putImageData(im, 0, 0);
    const map = new THREE.CanvasTexture(cv);
    map.colorSpace = src.colorSpace;
    map.flipY = src.flipY;
    map.wrapS = src.wrapS;
    map.wrapT = src.wrapT;
    map.needsUpdate = true;
    for (const m2 of new Set(B.prims.flatMap((P) => materialsOf(P.mesh))))
      if (m2 instanceof MToonMaterial && m2.map === src)
        out.push({ mat: m2, orig: m2.map, map, shade: m2.shadeMultiplyTexture === m2.map });
  }
  return out;
}

// measuring a region: rings along its axis, each the body's outer radius per angle (skin first, old clothes where none)
function axisOf(B: Body, reg: RegionSpec): Axis | null {
  if (reg.axis === "vertical") return null;
  const pts = reg.axis.flatMap((n) => {
    const b = B.raw.get(n);
    return b ? [b.getWorldPosition(new THREE.Vector3())] : [];
  });
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + pts[i]!.distanceTo(pts[i - 1]!));
  return { pts, cum, len: cum[cum.length - 1]! };
}
// a point's place along the axis: height for vertical regions, arc length along the bones for limbs
function sOf(ax: Axis | null, p: THREE.Vector3) {
  if (!ax) return p.y;
  let best = 1e9;
  let s = 0;
  for (let i = 0; i < ax.pts.length - 1; i++) {
    const a = ax.pts[i]!;
    const d = _a.subVectors(ax.pts[i + 1]!, a);
    const l2 = d.lengthSq();
    const last = i === ax.pts.length - 2;
    let t = _b.subVectors(p, a).dot(d) / l2;
    t = Math.max(i === 0 ? -0.3 : 0, Math.min(last ? 1.5 : 1, t));
    const dist = _b.copy(a).addScaledVector(d, t).distanceTo(p);
    if (dist < best) {
      best = dist;
      s = ax.cum[i]! + t * Math.sqrt(l2);
    }
  }
  return s;
}
function measure(B: Body, key: Region): Measure {
  const hit = B.cache.get(key);
  if (hit) return hit;
  const nR = 56;
  const A = key === "hood" ? 64 : 48;
  const reg = REGION[key];
  const ax = axisOf(B, reg);
  const kinds = reg.kinds ?? ["skin", "cloth", "face"];
  const bones = new Set<string>(reg.bones);
  const above =
    reg.axis === "vertical" && bones.has("leftShoulder") ? B.L.shoulder + 0.01 : Infinity; // above the shoulders a body is its neck
  const VI = new Map(B.V.map((r, i) => [r, i] as const));
  let C = B.V.filter(
    (r) =>
      (bones.has(r.bone) || r.bone === reg.wrist) &&
      kinds.includes(r.kind) &&
      !r.prim.shoe &&
      (r.p.y < above || r.bone === "neck" || r.bone === "head"),
  );
  let S = C.map((r) => sOf(ax, r.p));
  if (reg.wrist && ax) {
    // the bare wrist gives the forearm its true size
    const keep = C.map((r, i) => r.bone !== reg.wrist || S[i]! <= ax.len + 0.01);
    C = C.filter((_, i) => keep[i]);
    S = S.filter((_, i) => keep[i]);
  }
  let s0 = Math.min(...S);
  let s1 = Math.max(...S);
  if (ax) {
    s0 = Math.max(s0, -0.04);
    s1 = Math.min(s1, ax.len);
  }
  const dS = (s1 - s0) / (nR - 1);
  const h = Math.max(dS * 2.5, 0.02);
  const T = new Float32Array(nR * 3);
  const U = new Float32Array(nR * 3);
  const W = new Float32Array(nR * 3);
  const O = new Float32Array(nR * 3);
  const tangent = (s: number) => {
    if (!ax) return new THREE.Vector3(0, 1, 0);
    let i = 0;
    while (i < ax.pts.length - 2 && s > ax.cum[i + 1]!) i++;
    return new THREE.Vector3().subVectors(ax.pts[i + 1]!, ax.pts[i]!).normalize();
  };
  const ref = reg.ref === "up" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  // ring members by a sorted sweep (each ring is a window along s)
  const order = S.map((_, i) => i).sort((a, b) => S[a]! - S[b]!);
  const ringOf: number[][] = [];
  let lo = 0;
  for (let k = 0; k < nR; k++) {
    const s = s0 + k * dS;
    const t = tangent(s);
    const u = ref.clone().addScaledVector(t, -ref.dot(t)).normalize();
    const w = new THREE.Vector3().crossVectors(t, u);
    t.toArray(T, k * 3);
    u.toArray(U, k * 3);
    w.toArray(W, k * 3);
    while (lo < order.length && S[order[lo]!]! < s - h) lo++;
    const mem: number[] = [];
    for (let q = lo; q < order.length && S[order[q]!]! <= s + h; q++) mem.push(order[q]!);
    ringOf.push(mem);
    const c = new THREE.Vector3();
    for (const j of mem) c.add(C[j]!.p);
    if (mem.length) c.multiplyScalar(1 / mem.length);
    else c.set(Number.NaN, Number.NaN, Number.NaN);
    c.toArray(O, k * 3);
  }
  fillRows(O, nR, 3);
  smoothRows(O, nR, 3, 7);
  if (ax)
    for (let k = 0; k < nR; k++) {
      // a limb's centre sits on its axis line through the ring's centroid
      const base = axisPoint(ax, s0 + k * dS);
      const c = new THREE.Vector3().fromArray(O, k * 3);
      const t = new THREE.Vector3().fromArray(T, k * 3);
      c.addScaledVector(t, -c.clone().sub(base).dot(t)).toArray(O, k * 3);
    }
  const R = new Float32Array(nR * A).fill(Number.NaN);
  const VID = new Int32Array(nR * A).fill(-1);
  const skinR = new Float32Array(nR * A).fill(Number.NaN);
  for (let k = 0; k < nR; k++) {
    const c = new THREE.Vector3().fromArray(O, k * 3);
    const u = new THREE.Vector3().fromArray(U, k * 3);
    const w = new THREE.Vector3().fromArray(W, k * 3);
    for (const j of ringOf[k]!) {
      const r0 = C[j]!;
      const d = _a.subVectors(r0.p, c);
      const x = d.dot(u);
      const z = d.dot(w);
      const r = Math.hypot(x, z);
      const th = Math.atan2(z, x);
      const at = k * A + (((Math.floor(((th + Math.PI) / (2 * Math.PI)) * A) % A) + A) % A);
      if (r0.kind !== "cloth") {
        if (!(skinR[at]! >= r)) {
          skinR[at] = r;
          VID[at] = VI.get(r0)!;
        }
      } else if (!(R[at]! >= r)) {
        R[at] = r;
        if (!(skinR[at]! >= 0)) VID[at] = VI.get(r0)!;
      }
    }
  }
  // the body's own surface: VRoid-style exports delete the skin under the old outfit, so where it's gone the surface is
  // interpolated from the skin round the ring and along the length, never from the old clothes (they only cap it)
  const est = skinR.slice();
  const VS = VID.slice();
  const rowOk = new Uint8Array(nR);
  for (let k = 0; k < nR; k++) {
    let c = 0;
    for (let b = 0; b < A; b++) if (est[k * A + b]! >= 0) c++;
    if (c >= A * 0.3) {
      fillRing(est, VS, k, A);
      rowOk[k] = 1;
    } else for (let b = 0; b < A; b++) est[k * A + b] = Number.NaN;
  }
  if (rowOk.some((x) => x))
    for (let k = 0; k < nR; k++)
      if (!rowOk[k]) {
        let p = k - 1;
        while (p >= 0 && !rowOk[p]) p--;
        let q = k + 1;
        while (q < nR && !rowOk[q]) q++;
        for (let b = 0; b < A; b++) {
          const a = p >= 0 ? est[p * A + b]! : Number.NaN;
          const c = q < nR ? est[q * A + b]! : Number.NaN;
          est[k * A + b] =
            isNum(a) && isNum(c) ? a + ((c - a) * (k - p)) / (q - p) : isNum(a) ? a : c;
        }
      }
  for (let k = 0; k < nR; k++) fillRing(R, VID, k, A);
  fillRows(R, nR, A);
  fillRowsI(VID, nR, A);
  // real skin always wins; a fitted old garment is a good cast of the body (6 mm off), a bulky one counts for less
  for (let i = 0; i < R.length; i++)
    if (skinR[i]! >= 0) R[i] = skinR[i]!;
    else if (isNum(est[i]!))
      R[i] = isNum(R[i]!)
        ? Math.max(est[i]!, R[i]! - 0.006 - 0.7 * Math.max(0, R[i]! - est[i]! - 0.015))
        : est[i]!;
  smoothRows(R, nR, A, 7);
  for (let k = 0; k < nR; k++) convexRing(R, k, A);
  const M: Measure = { key, ax, s0, s1, nR, A, dS, T, U, W, O, R, VID, bones };
  B.cache.set(key, M);
  return M;
}
function axisPoint(ax: Axis, s: number) {
  let i = 0;
  while (i < ax.pts.length - 2 && s > ax.cum[i + 1]!) i++;
  const l = ax.cum[i + 1]! - ax.cum[i]!;
  return ax.pts[i]!.clone().lerp(ax.pts[i + 1]!, (s - ax.cum[i]!) / l);
}
// empty angle bins take the line between their filled neighbours
function fillRing(R: Float32Array, VID: Int32Array, k: number, A: number) {
  const at = (b: number) => k * A + (((b % A) + A) % A);
  let any = false;
  for (let b = 0; b < A && !any; b++) any = R[at(b)]! >= 0;
  if (!any) return;
  for (let b = 0; b < A; b++) {
    if (R[at(b)]! >= 0) continue;
    let p = b - 1;
    while (!(R[at(p)]! >= 0)) p--;
    let n = b + 1;
    while (!(R[at(n)]! >= 0)) n++;
    const f = (b - p) / (n - p);
    R[at(b)] = R[at(p)]! * (1 - f) + R[at(n)]! * f;
    VID[at(b)] = VID[at(f < 0.5 ? p : n)]!;
  }
}
// rows with no data copy the nearest row that has some
function fillRows(X: Float32Array, n: number, m: number) {
  const ok = (k: number) => isNum(X[k * m]!);
  for (let k = 0; k < n; k++)
    if (!ok(k))
      for (let d = 1; d < n; d++) {
        const q = k - d >= 0 && ok(k - d) ? k - d : k + d < n && ok(k + d) ? k + d : -1;
        if (q >= 0) {
          X.copyWithin(k * m, q * m, (q + 1) * m);
          break;
        }
      }
}
function fillRowsI(I: Int32Array, n: number, m: number) {
  for (let k = 0; k < n; k++)
    if (I[k * m]! < 0)
      for (let d = 1; d < n; d++) {
        const q =
          k - d >= 0 && I[(k - d) * m]! >= 0
            ? k - d
            : k + d < n && I[(k + d) * m]! >= 0
              ? k + d
              : -1;
        if (q >= 0) {
          I.copyWithin(k * m, q * m, (q + 1) * m);
          break;
        }
      }
}
function smoothRows(X: Float32Array, n: number, m: number, win: number) {
  const Y = X.slice();
  const h = win >> 1;
  for (let k = 0; k < n; k++)
    for (let j = 0; j < m; j++) {
      let s = 0;
      let c = 0;
      for (let d = -h; d <= h; d++) {
        const q = k + d;
        if (q >= 0 && q < n) {
          s += Y[q * m + j]!;
          c++;
        }
      }
      X[k * m + j] = s / c;
    }
}
type P2 = readonly [number, number];
// cloth bridges hollows: the ring becomes its convex hull, read back per angle
function convexRing(R: Float32Array, k: number, A: number) {
  const P: P2[] = [];
  for (let b = 0; b < A; b++) {
    const th = -Math.PI + ((b + 0.5) * 2 * Math.PI) / A;
    const r = R[k * A + b]!;
    P.push([r * Math.cos(th), r * Math.sin(th)]);
  }
  const H = hull(P);
  if (H.length < 3) return;
  for (let b = 0; b < A; b++) {
    const th = -Math.PI + ((b + 0.5) * 2 * Math.PI) / A;
    R[k * A + b] = Math.max(R[k * A + b]!, rayHull(H, Math.cos(th), Math.sin(th)));
  }
}
function hull(P: ReadonlyArray<P2>): P2[] {
  const p = [...P].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: P2[] = [];
  const up: P2[] = [];
  for (const q of p) {
    while (lo.length >= 2 && cr(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop();
    lo.push(q);
  }
  for (const q of p.reverse()) {
    while (up.length >= 2 && cr(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function rayHull(H: ReadonlyArray<P2>, dx: number, dz: number) {
  let best = 0;
  for (let i = 0; i < H.length; i++) {
    const a = H[i]!;
    const b = H[(i + 1) % H.length]!;
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = (a[0] * ez - a[1] * ex) / den;
    const l = (a[0] * dz - a[1] * dx) / den;
    if (t > 0 && l >= -1e-6 && l <= 1 + 1e-6) best = Math.max(best, t);
  }
  return best;
}
// the smallest concave profile above the points: cloth hanging taut over the body
function concaveEnvelope(xs: ReadonlyArray<number>, ys: ReadonlyArray<number>) {
  const H: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    while (H.length >= 2) {
      const a = H[H.length - 2]!;
      const b = H[H.length - 1]!;
      if ((xs[b]! - xs[a]!) * (ys[i]! - ys[a]!) - (ys[b]! - ys[a]!) * (xs[i]! - xs[a]!) >= 0)
        H.pop();
      else break;
    }
    H.push(i);
  }
  const out = [...ys];
  for (let j = 0; j < H.length - 1; j++) {
    const a = H[j]!;
    const b = H[j + 1]!;
    for (let i = a; i <= b; i++)
      out[i] = ys[a]! + ((ys[b]! - ys[a]!) * (xs[i]! - xs[a]!)) / (xs[b]! - xs[a]! || 1);
  }
  return out;
}
interface Frame {
  readonly o: THREE.Vector3;
  readonly u: THREE.Vector3;
  readonly w: THREE.Vector3;
  readonly k: number;
  readonly t: number;
  readonly f: number;
}
// field lookups at any s (clamped) and angle
function frameAt(M: Measure, s: number): Frame {
  const f = Math.max(0, Math.min(M.nR - 1, (s - M.s0) / M.dS));
  const k = Math.min(M.nR - 2, Math.floor(f));
  const t = f - k;
  const g = (X: Float32Array) =>
    new THREE.Vector3().fromArray(X, k * 3).lerp(new THREE.Vector3().fromArray(X, (k + 1) * 3), t);
  const o = g(M.O);
  if (!M.ax) o.y = s; // a vertical ring sits exactly at its height, also past the measured ends
  else if (s < M.s0 || s > M.s1)
    o.addScaledVector(g(M.T).normalize(), s < M.s0 ? s - M.s0 : s - M.s1);
  return { o, u: g(M.U).normalize(), w: g(M.W).normalize(), k, t, f };
}
function radiusAt(M: Measure, fr: Frame, th: number) {
  const fb = (((th + Math.PI) / (2 * Math.PI)) * M.A - 0.5 + M.A) % M.A;
  const b0 = Math.floor(fb);
  const b1 = (b0 + 1) % M.A;
  const tb = fb - b0;
  const k1 = Math.min(M.nR - 1, fr.k + 1);
  const { R, A } = M;
  const r0 = R[fr.k * A + b0]! * (1 - tb) + R[fr.k * A + b1]! * tb;
  const r1 = R[k1 * A + b0]! * (1 - tb) + R[k1 * A + b1]! * tb;
  return r0 * (1 - fr.t) + r1 * fr.t;
}
function cellVid(M: Measure, fr: Frame, th: number) {
  const b = ((Math.round(((th + Math.PI) / (2 * Math.PI)) * M.A - 0.5) % M.A) + M.A) % M.A;
  return M.VID[Math.round(fr.f) * M.A + b]!;
}
interface Polar {
  readonly s: number;
  readonly fr: Frame;
  readonly th: number;
  readonly r: number;
}
function polar(M: Measure, p: THREE.Vector3): Polar {
  const s = sOf(M.ax, p);
  const fr = frameAt(M, s);
  const d = _a.subVectors(p, fr.o);
  const x = d.dot(fr.u);
  const z = d.dot(fr.w);
  return { s, fr, th: Math.atan2(z, x), r: Math.hypot(x, z) };
}
const dirOf = (fr: Frame, th: number) =>
  fr.u.clone().multiplyScalar(Math.cos(th)).addScaledVector(fr.w, Math.sin(th));

// landmarks in outfit data: "knee", "knee+0.03", "knee/ankle:0.5"; arms and legs: "wrist", "elbow", "ankle" or a fraction
function level(B: Body, spec: string) {
  const m = /^([a-z]+)(?:\/([a-z]+):([\d.]+))?([+-][\d.]+)?$/.exec(spec);
  if (!m) throw new Error(`bad level ${spec}`);
  const at = (n: string) => B.L[n as keyof Landmarks] ?? Number.NaN;
  let v = at(m[1]!);
  if (m[2]) v = v + (at(m[2]) - v) * Number(m[3]);
  return v + (m[4] ? Number(m[4]) : 0);
}
function limbS(M: Measure, spec: string) {
  const c = M.ax!.cum;
  const joints: Readonly<Record<string, number>> = {
    shoulder: 0,
    hip: 0,
    elbow: c[1]!,
    knee: c[1]!,
    wrist: c[2]!,
    ankle: c[2]!,
  };
  const m = /^([a-z]+)?([+-][\d.]+)?$/.exec(spec);
  return (joints[m?.[1] ?? ""] ?? 0) + (m?.[2] ? Number(m[2]) : 0);
}

// fabric: tiling canvas textures, one per pattern and colour (procedural, ours)
interface FabricSpec {
  readonly color?: string;
  readonly pattern?: string;
  readonly accent?: string;
  readonly shade?: string;
}
const TEX = new Map<string, THREE.CanvasTexture>();
function fabric(pattern = "plain", base = "#888") {
  const key = pattern + base;
  const hit = TEX.get(key);
  if (hit) return hit;
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const noise = (a: number) => {
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = `${rnd() < 0.5 ? "rgba(0,0,0," : "rgba(255,255,255,"}${a * rnd()})`;
      g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2, 1);
    }
  };
  if (pattern === "knit") {
    for (let x = 0; x < S; x += 8) {
      g.fillStyle = "rgba(0,0,0,0.09)";
      g.fillRect(x, 0, 2, S);
      g.fillStyle = "rgba(255,255,255,0.07)";
      g.fillRect(x + 4, 0, 2, S);
    }
    for (let y = 0; y < S; y += 6) {
      g.fillStyle = "rgba(0,0,0,0.05)";
      g.fillRect(0, y, S, 1);
    }
  }
  noise(0.05);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  TEX.set(key, t);
  return t;
}
function clothMaterial(spec: FabricSpec) {
  const m = new MToonMaterial({ side: THREE.DoubleSide });
  m.map = fabric(spec.pattern, spec.color);
  m.color.set(0xffffff);
  m.shadeMultiplyTexture = m.map; // the weave stays visible in the shade
  m.shadeColorFactor.copy(
    spec.shade ? new THREE.Color(spec.shade) : new THREE.Color(0.58, 0.55, 0.66),
  );
  m.shadingShiftFactor = -0.1;
  m.shadingToonyFactor = 0.85;
  m.needsUpdate = true;
  return m;
}

// procedural pieces (tights, and the bare shell that fills a stripped body's holes): tubes shaped from the body's radii
/** A procedural piece of an outfit: `trousers` (tights) or the shell's `top`. */
export interface ProcPiece extends FabricSpec {
  readonly type: "trousers" | "top";
  readonly name?: string;
  readonly bare?: boolean;
  readonly shell?: boolean;
  readonly inset?: number;
  readonly ease?: number;
  readonly flare?: number;
  readonly cuffFlare?: number;
  readonly sleeveEase?: number;
  readonly hem?: string;
  readonly sleeve?: string;
  readonly top?: string;
  readonly from?: string | number;
  readonly layer?: number;
}
interface PartSpec {
  readonly region: Region;
  readonly limb: boolean;
  readonly top: number | string;
  readonly hem: number | string;
  readonly ease: number;
  readonly drape: number;
  readonly flare: number;
  readonly mat: FabricSpec;
  readonly bones?: ReadonlyArray<string>;
}
interface PartOpts extends PartSpec {
  readonly top: number;
  readonly hem: number;
  readonly under: ReadonlyArray<ArrayLike<number>>;
}
interface ProcPart {
  readonly M: Measure;
  readonly geo: THREE.BufferGeometry;
  readonly Wt: Float32Array;
  readonly names: ReadonlyArray<string>;
  readonly nR: number;
  readonly cols: number;
  readonly TH: Float32Array;
  readonly Rg: Float32Array;
  readonly opts: PartOpts;
  readonly regionKey: Region;
  readonly piece: ProcPiece;
  mesh?: THREE.SkinnedMesh;
}
function buildPart(B: Body, piece: ProcPiece, o: PartOpts): ProcPart {
  const M = B.mes(o.region);
  const A = 64;
  const nR = Math.max(6, Math.ceil(Math.abs(o.hem - o.top) / 0.012) + 1);
  const cols = A + 2; // two middle columns: the left and right edges of a front opening
  const half = A / 2;
  const N = nR * cols;
  const pos = new Float32Array(N * 3);
  const uv = new Float32Array(N * 2);
  const Rg = new Float32Array(N);
  const TH = new Float32Array(N);
  const Sg = new Float32Array(N);
  const fr: Frame[] = [];
  const ts: number[] = [];
  for (let k = 0; k < nR; k++) {
    const t = k / (nR - 1);
    ts.push(t);
    fr.push(frameAt(M, o.top + (o.hem - o.top) * t));
  }
  for (let k = 0; k < nR; k++)
    for (let c = 0; c < cols; c++) {
      const th = c <= half ? -Math.PI + Math.PI * (c / half) : Math.PI * ((c - half - 1) / half);
      TH[k * cols + c] = th;
      Rg[k * cols + c] = radiusAt(M, fr[k]!, th);
      Sg[k * cols + c] = o.top + (o.hem - o.top) * ts[k]!;
    }
  for (let it = 0; it < 3; it++)
    for (let c = 0; c < cols; c++) {
      // ease out ring-to-ring noise along the length
      let prev = Rg[c]!;
      for (let k = 1; k < nR - 1; k++) {
        const i = k * cols + c;
        const cur = Rg[i]!;
        Rg[i] = (prev + 2 * cur + Rg[i + cols]!) / 4;
        prev = cur;
      }
    }
  if (o.drape)
    for (let c = 0; c < cols; c++) {
      // taut down the length: each column's profile becomes concave
      const ys: number[] = [];
      for (let k = 0; k < nR; k++) ys.push(Rg[k * cols + c]!);
      const env = concaveEnvelope(ts, ys);
      for (let k = 0; k < nR; k++) Rg[k * cols + c]! += (env[k]! - ys[k]!) * o.drape;
    }
  // layers: an outer piece also clears the pieces already on (their rest-pose vertices, in this part's own rings)
  const IB = 48;
  const inner = new Float32Array(nR * IB);
  const ds = Math.abs(o.hem - o.top) / (nR - 1) || 0.01;
  for (const arr of o.under)
    for (let i = 0; i < arr.length; i += 3) {
      const q = polar(M, _b.set(arr[i]!, arr[i + 1]!, arr[i + 2]!));
      const kf = ((q.s - o.top) / (o.hem - o.top)) * (nR - 1);
      if (kf < -1 || kf > nR) continue;
      const b = ((Math.floor(((q.th + Math.PI) / (2 * Math.PI)) * IB) % IB) + IB) % IB;
      for (
        let k = Math.max(0, Math.floor(kf - (0.5 * 0.012) / ds));
        k <= Math.min(nR - 1, Math.ceil(kf + (0.5 * 0.012) / ds));
        k++
      )
        inner[k * IB + b] = Math.max(inner[k * IB + b]!, q.r);
    }
  for (let k = 0; k < nR; k++) {
    const t = ts[k]!;
    const e = o.ease + o.flare * Math.pow(t, 1.6);
    let circ = 0;
    for (let c = 0; c < cols; c++) {
      const b = Math.floor((((TH[k * cols + c]! + Math.PI) / (2 * Math.PI)) * IB) % IB);
      const inn = Math.max(
        inner[k * IB + b]!,
        inner[k * IB + ((b + 1) % IB)]!,
        inner[k * IB + ((b + IB - 1) % IB)]!,
      );
      Rg[k * cols + c] = Math.max(Rg[k * cols + c]! + e, inn > 0 ? inn + 0.003 : 0);
      circ += Rg[k * cols + c]!;
    }
    circ = (circ / cols) * 2 * Math.PI;
    for (let c = 0; c < cols; c++) {
      const i = k * cols + c;
      const th = TH[i]!;
      const f = fr[k]!;
      const r = Rg[i]!;
      _v.copy(f.o)
        .addScaledVector(f.u, r * Math.cos(th))
        .addScaledVector(f.w, r * Math.sin(th))
        .toArray(pos, i * 3);
      uv[i * 2] = (((th + Math.PI) / (2 * Math.PI)) * circ) / 0.16;
      uv[i * 2 + 1] = Sg[i]! / 0.16;
    }
  }
  const idx: number[] = [];
  for (let k = 0; k < nR - 1; k++)
    for (let c = 0; c < cols - 1; c++) {
      if (c === half) continue; // no face across the front opening
      const a = k * cols + c;
      const d = a + cols;
      idx.push(a, d, a + 1, a + 1, d, d + 1);
    }
  for (let k = 0; k < nR; k++) {
    // close the back seam
    const a = k * cols;
    const b = k * cols + cols - 1;
    for (let j = 0; j < 3; j++) pos[b * 3 + j] = pos[a * 3 + j]!;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const nrm = geo.getAttribute("normal");
  // seams: coincident columns share one normal
  for (let k = 0; k < nR; k++)
    for (const [a, b] of [
      [k * cols, k * cols + cols - 1],
      [k * cols + half, k * cols + half + 1],
    ] as const) {
      if (a === k * cols + half && TH[a]! < TH[b]! - 1e-6) continue;
      _a.fromBufferAttribute(nrm, a).add(_b.fromBufferAttribute(nrm, b)).normalize();
      nrm.setXYZ(a, _a.x, _a.y, _a.z);
      nrm.setXYZ(b, _a.x, _a.y, _a.z);
    }
  // weights: the nearest body vertex's humanoid weights, then smoothed over the grid
  const names = [...new Set(B.V.flatMap((r) => [...r.w.keys()]))];
  const NB = names.length;
  const ix = new Map(names.map((n, i) => [n, i] as const));
  const Wt = new Float32Array(N * NB);
  for (let i = 0; i < N; i++) {
    const v = B.V[cellVid(M, fr[Math.floor(i / cols)]!, TH[i]!)];
    if (v) for (const [n, w] of v.w) Wt[i * NB + ix.get(n)!]! += w;
    else Wt[i * NB + (ix.get("hips") ?? 0)] = 1;
  }
  for (let r = 0; r < 4; r++) {
    const Y = Wt.slice();
    for (let k = 0; k < nR; k++)
      for (let c = 0; c < cols; c++) {
        const i = k * cols + c;
        const nb = [c > 0 ? i - 1 : k * cols + cols - 2, c < cols - 1 ? i + 1 : k * cols + 1];
        if (k > 0) nb.push(i - cols);
        if (k < nR - 1) nb.push(i + cols);
        for (let j = 0; j < NB; j++) {
          let s = Y[i * NB + j]! * 2;
          for (const q of nb) s += Y[q * NB + j]!;
          Wt[i * NB + j] = s / (2 + nb.length);
        }
      }
  }
  return { M, geo, Wt, names, nR, cols, TH, Rg, opts: o, regionKey: o.region, piece };
}
// ease in mm: a fitted piece sits 4 mm off the body, a loose one up to 13 mm more, each layer 2 mm over the last
const easeOf = (piece: ProcPiece, layer: number) =>
  piece.bare ? -(piece.inset ?? 0) : 0.003 + 0.3 * Math.min(piece.ease ?? 0, 0.03) + layer * 0.002;
function partsFor(B: Body, piece: ProcPiece, layer: number): PartSpec[] {
  const L = (s: string) => level(B, s);
  const P: PartSpec[] = [];
  const ease = easeOf(piece, layer);
  const mat: FabricSpec = piece;
  if (piece.type === "top") {
    const hem = L(piece.hem ?? "hip");
    // the torso follows the body; only below the waist does cloth fall free
    P.push({
      region: "torso",
      limb: false,
      top: L("neck/chin:0.1"),
      hem: Math.max(hem, L("waist") - 0.02),
      ease,
      drape: 0,
      flare: 0,
      mat,
      bones: REGION.torso.bones,
    });
    for (const r of ["armL", "armR"] as const)
      P.push({
        region: r,
        limb: true,
        top: -0.015,
        hem: piece.sleeve ?? "wrist-0.005",
        ease: ease + 0.2 * (piece.sleeveEase ?? 0),
        drape: 0,
        flare: 0.5 * (piece.cuffFlare ?? 0),
        mat,
      });
    return P;
  }
  const waist = L(piece.top ?? "waist");
  if (!piece.from)
    P.push({
      region: "skirt",
      limb: false,
      top: waist,
      hem: L("crotch+0.012"),
      ease,
      drape: piece.bare ? 0 : 0.6,
      flare: 0,
      mat,
      bones: ["hips", "spine"],
    });
  for (const r of ["legL", "legR"] as const)
    P.push({
      region: r,
      limb: true,
      top: piece.from ?? -0.02,
      hem: piece.hem ?? "ankle-0.015",
      ease: ease + (piece.bare ? 0 : 0.002),
      drape: piece.bare ? 0 : 0.8,
      flare: piece.flare ?? 0.02,
      mat,
    });
  return P;
}
/** The procedural pieces' parts, each layer clearing the ones already on (`under`: earlier parts' rest positions). */
function procParts(B: Body, pieces: ReadonlyArray<ProcPiece>, earlier: ReadonlyArray<ProcPart>) {
  const parts = [...earlier];
  pieces.forEach((piece, layer) => {
    for (const p of partsFor(B, piece, piece.layer ?? layer)) {
      const M0 = B.mes(p.region);
      const top = typeof p.top === "string" ? limbS(M0, p.top) : p.top;
      const hem = typeof p.hem === "string" ? limbS(M0, p.hem) : p.hem;
      const under = parts
        .filter(
          (q) =>
            q.piece !== piece &&
            (p.limb ? q.regionKey === p.region : !q.regionKey.startsWith("arm")),
        )
        .map((q) => q.geo.getAttribute("position").array);
      parts.push(buildPart(B, piece, { ...p, top, hem, under }));
    }
  });
  // inner layers: triangles fully inside a later piece (rest pose, short of its hem) are dropped, as the body's are
  for (const [a, Pin] of parts.entries()) {
    const outer = parts
      .slice(a + 1)
      .filter(
        (q) =>
          q.piece !== Pin.piece &&
          (q.opts.bones ?? q.M.bones.size) !== 0 &&
          !(q.opts.bones && !q.opts.bones.length),
      );
    if (!outer.length) continue;
    const pos = Pin.geo.getAttribute("position");
    const cov = new Uint8Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i);
      if (outer.some((q) => insidePart(q, _v))) cov[i] = 1;
    }
    const ix = Pin.geo.index!.array;
    const keep: number[] = [];
    for (let i = 0; i < ix.length; i += 3)
      if (!(cov[ix[i]!] && cov[ix[i + 1]!] && cov[ix[i + 2]!]))
        keep.push(ix[i]!, ix[i + 1]!, ix[i + 2]!);
    Pin.geo.setIndex(keep);
  }
  return parts.slice(earlier.length);
}
// is a rest-pose point under this built part (and at least 4 cm in from its hem)?
function insidePart(P: ProcPart, p: THREE.Vector3) {
  const { opts } = P;
  const q = polar(P.M, p);
  const t = (q.s - opts.top) / (opts.hem - opts.top);
  if (t < 0 || t > 1 - 0.04 / Math.abs(opts.hem - opts.top)) return false;
  const k = Math.min(P.nR - 1, Math.round(t * (P.nR - 1)));
  let best = 0;
  let bd = 9;
  for (let c = 0; c < P.cols; c++) {
    const d = Math.abs(
      Math.atan2(Math.sin(P.TH[k * P.cols + c]! - q.th), Math.cos(P.TH[k * P.cols + c]! - q.th)),
    );
    if (d < bd) [bd, best] = [d, c];
  }
  return q.r < P.Rg[k * P.cols + best]! - 0.002;
}
/** Procedural parts as skinned meshes on the body's own humanoid bones, in one group under its scene. */
function skinProc(B: Body, parts: ReadonlyArray<ProcPart>, group = new THREE.Group()) {
  if (group.parent === null) B.vrm.scene.add(group);
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert();
  const bones: THREE.Bone[] = [];
  const at = new Map<THREE.Object3D, number>();
  const use = (o: THREE.Object3D) => {
    if (!at.has(o)) {
      at.set(o, bones.length);
      bones.push(o as THREE.Bone);
    }
    return at.get(o)!;
  };
  const hips = B.raw.get("hips")!;
  for (const P of parts) {
    const { geo, Wt, names } = P;
    const NB = names.length;
    const N = geo.getAttribute("position").count;
    const sIdx = new Uint16Array(N * 4);
    const sW = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const cand: Array<readonly [THREE.Object3D, number]> = [];
      for (let j = 0; j < NB; j++)
        if (Wt[i * NB + j]! > 1e-4) cand.push([B.raw.get(names[j]!) ?? hips, Wt[i * NB + j]!]);
      cand.sort((a, b) => b[1] - a[1]);
      const top4 = cand.slice(0, 4);
      const tot = top4.reduce((s, x) => s + x[1], 0) || 1;
      top4.forEach(([bone, w], q) => {
        sIdx[i * 4 + q] = use(bone);
        sW[i * 4 + q] = w / tot;
      });
    }
    geo.setAttribute("skinIndex", new THREE.BufferAttribute(sIdx, 4));
    geo.setAttribute("skinWeight", new THREE.BufferAttribute(sW, 4));
    geo.applyMatrix4(inv); // world -> the group's space
    const mesh = new THREE.SkinnedMesh(geo, clothMaterial(P.opts.mat));
    mesh.frustumCulled = false;
    mesh.name = `garment:${P.piece.name ?? P.piece.type}`;
    P.mesh = mesh;
    group.add(mesh);
  }
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  for (const P of parts) P.mesh!.bind(skeleton, P.mesh!.matrixWorld);
  return group;
}

// sourced garments: real clothing meshes refitted to this body (the pack carries them and their donor's body)
const LMK = [
  "floor",
  "ankle",
  "calf",
  "knee",
  "thigh",
  "crotch",
  "hip",
  "waist",
  "chest",
  "shoulder",
  "neck",
  "chin",
  "brow",
  "crown",
] as const;
function mapY(Ld: Landmarks, Lt: Landmarks, y: number) {
  const xs = LMK.map((k) => Ld[k]);
  const ys = LMK.map((k) => Lt[k]);
  if (y <= xs[0]!) return ys[0]! + (y - xs[0]!);
  for (let i = 0; i < xs.length - 1; i++)
    if (y <= xs[i + 1]!)
      return ys[i]! + ((y - xs[i]!) / (xs[i + 1]! - xs[i]! || 1e-6)) * (ys[i + 1]! - ys[i]!);
  const n = xs.length - 1;
  return ys[n]! + (y - xs[n]!) * ((ys[n]! - ys[n - 1]!) / (xs[n]! - xs[n - 1]! || 1));
}
function mapLimb(Md: Measure, Mt: Measure, s: number) {
  const a = Md.ax!.cum;
  const b = Mt.ax!.cum;
  if (s <= a[1]!) return (s * b[1]!) / a[1]!;
  if (s <= a[2]!) return b[1]! + ((s - a[1]!) * (b[2]! - b[1]!)) / (a[2]! - a[1]!);
  return b[2]! + ((s - a[2]!) * (b[2]! - b[1]!)) / (a[2]! - a[1]!);
}
const regionOf = (bone: string, y: number, L: Landmarks): Region =>
  bone === "head"
    ? "hood"
    : /Arm|Hand/.test(bone)
      ? bone.startsWith("left")
        ? "armL"
        : "armR"
      : /Leg|Foot|Toes/.test(bone)
        ? bone.startsWith("left")
          ? "legL"
          : "legR"
        : bone === "hips" && y < L.crotch
          ? "skirt"
          : "torso";
// fabric over the torso, not a cast of it: down each side line the profile is closed with a 12 cm ball (cloth bridges the
// hollow under the bust) and rounded with a 2.5 cm one (it can't fold over a sharp apex); both only add
function ballOp(r: Float32Array, dS: number, rad: number, sign: 1 | -1) {
  const n = r.length;
  const w = Math.ceil(rad / dS);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let v = sign > 0 ? -1e9 : 1e9;
    for (let d = -w; d <= w; d++) {
      const j = k + d;
      if (j < 0 || j >= n) continue;
      const h = rad * rad - (d * dS) ** 2;
      if (h < 0) continue;
      const x = r[j]! + sign * Math.sqrt(h);
      v = sign > 0 ? Math.max(v, x) : Math.min(v, x);
    }
    out[k] = v;
  }
  return out;
}
// the bust line: the torso's most forward ring between the hips and the shoulders
function bustY(B: Body) {
  if (B.L.bust !== undefined) return B.L.bust;
  const M = B.mes("torso");
  let best = -1;
  let y = B.L.chest;
  for (let k = 0; k < M.nR; k++) {
    const yk = M.s0 + k * M.dS;
    if (yk < B.L.chest - 0.18 || yk > B.L.shoulder - 0.04) continue;
    const r = M.R[k * M.A + M.A / 2]!;
    if (r > best) [best, y] = [r, yk];
  }
  return (B.L.bust = y);
}
// bridged under the bust (12 cm ball), apex rounded (`round` ball); never below col
function fabricProfile(B: Body, col: Float32Array, s0: number, dS: number, round: number) {
  const yb = bustY(B);
  const n = col.length;
  const up = Float32Array.from(col, (r, k) => (s0 + k * dS < yb - 0.14 ? 0 : r)); // the hips don't hold the cloth up
  const closed = ballOp(ballOp(up, dS, 0.12, 1), dS, 0.12, -1);
  const rnd = ballOp(closed, dS, round, 1);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const top = Math.max(col[k]!, closed[k]!, k > 1 && k < n - 2 ? rnd[k]! - round : closed[k]!);
    const y = s0 + k * dS;
    const w = smooth((y - yb + 0.12) / 0.05) * (1 - smooth((y - yb - 0.05) / 0.06)); // the bust only: a waist stays a waist
    out[k] = col[k]! + w * (top - col[k]!);
  }
  return out;
}
function draped(B: Body, key: Region): Measure {
  const ck = `${key}:drape`;
  const hit = B.cache.get(ck);
  if (hit) return hit;
  const M = B.mes(key);
  const { nR, A, dS } = M;
  const R = M.R.slice();
  for (let b = 0; b < A; b++) {
    const col = new Float32Array(nR);
    for (let k = 0; k < nR; k++) col[k] = M.R[k * A + b]!;
    const out = fabricProfile(B, col, M.s0, dS, 0.025);
    for (let k = 0; k < nR; k++) R[k * A + b] = out[k]!;
  }
  const D: Measure = { ...M, R };
  B.cache.set(ck, D);
  return D;
}
// the garment's own surface over the bust gets the same fabric profile: each column of its outer radius is bridged and
// rounded, and every vertex in a cell moves out by that cell's lift (layers keep apart)
function drapeTorso(B: Body, pos: Float32Array, doms: ReadonlyArray<Region>) {
  const M = B.mes("torso");
  const { nR, A, dS } = M;
  const G = new Float32Array(nR * A).fill(-1);
  const cell = new Int32Array(doms.length).fill(-1);
  const dirs: THREE.Vector3[] = [];
  for (let i = 0; i < doms.length; i++) {
    if (doms[i] !== "torso") continue;
    _v.fromArray(pos, i * 3);
    if (Math.abs(_v.y - bustY(B)) > 0.16) continue;
    const q = polar(M, _v);
    const c =
      Math.round(q.fr.f) * A + (((Math.floor(((q.th + Math.PI) / (2 * Math.PI)) * A) % A) + A) % A);
    cell[i] = c;
    G[c] = Math.max(G[c]!, q.r);
    dirs[i] = dirOf(q.fr, q.th);
  }
  const lift = new Float32Array(nR * A);
  for (let b = 0; b < A; b++) {
    const ks: number[] = [];
    for (let k = 0; k < nR; k++) if (G[k * A + b]! > 0) ks.push(k);
    if (ks.length < 3) continue;
    const k0 = ks[0]!;
    const k1 = ks[ks.length - 1]!;
    const col = new Float32Array(k1 - k0 + 1);
    for (let k = k0, j = 0; k <= k1; k++) {
      if (G[k * A + b]! > 0) {
        col[k - k0] = G[k * A + b]!;
        continue;
      }
      while (ks[j + 1]! < k) j++;
      const a = ks[j]!;
      const c = ks[j + 1]!;
      col[k - k0] = G[a * A + b]! + ((G[c * A + b]! - G[a * A + b]!) * (k - a)) / (c - a);
    }
    const out = fabricProfile(B, col, M.s0 + k0 * dS, dS, 0.06);
    for (let k = k0; k <= k1; k++) lift[k * A + b] = Math.max(0, out[k - k0]! - col[k - k0]!);
  }
  for (let i = 0; i < doms.length; i++) {
    const c = cell[i]!;
    if (c < 0 || !(lift[c]! > 0)) continue;
    const d = dirs[i]!;
    pos[i * 3]! += d.x * lift[c]!;
    pos[i * 3 + 1]! += d.y * lift[c]!;
    pos[i * 3 + 2]! += d.z * lift[c]!;
  }
}
// a donor point in region `key` -> the same body coordinates on the target
function placeOn(Bd: Fitted, Bt: Body, key: Region, p: THREE.Vector3, cap: number, clear: number) {
  const Md = Bd.mes(key);
  const Mt = key === "torso" ? draped(Bt, key) : Bt.mes(key);
  const q = polar(Md, p);
  let d = q.r - radiusAt(Md, q.fr, q.th);
  // above the waist cloth stays close: a soft cap (linear to 60%, then easing towards it) keeps the donor's layers in
  // order, where a hard one laid a loose coat and the shirt under it at the same depth and the shirt showed through
  const knee = 0.6 * cap;
  if (((key === "torso" && p.y > Bd.L.waist) || key.startsWith("arm")) && d > knee)
    d = knee + (cap - knee) * Math.tanh((d - knee) / (cap - knee));
  const s2 = Md.ax ? mapLimb(Md, Mt, q.s) : mapY(Bd.L, Bt.L, q.s);
  const fr = frameAt(Mt, s2);
  const r2 = radiusAt(Mt, fr, q.th) + Math.max(d, clear); // cloth never sinks into the target body (or the shell under it)
  return fr.o
    .clone()
    .addScaledVector(fr.u, r2 * Math.cos(q.th))
    .addScaledVector(fr.w, r2 * Math.sin(q.th));
}
// the target body's weights round a point, spread across angle (no split skirts)
function nearWeights(Bt: Body, key: Region, p: THREE.Vector3, spread: number) {
  const M = Bt.mes(key);
  const q = polar(M, p);
  const w = new Map<string, number>();
  for (let k = -spread; k <= spread; k++) {
    const v = Bt.V[cellVid(M, q.fr, q.th + (k * 2 * Math.PI) / M.A)];
    if (!v) continue;
    for (const [n, x] of v.w) w.set(n, (w.get(n) ?? 0) + x);
  }
  return w;
}
function faceOpening(B: Body, M: Measure, margin: number) {
  // the face stays open: an ellipse round the eyes, brows and mouth, in the hood's own frame
  if (!B.feat.length) return null;
  let mx = 0;
  for (const p of B.feat) {
    const q = polar(M, p);
    if (Math.cos(q.th) > 0.2) mx = Math.max(mx, Math.abs(q.th));
  }
  const yHi = B.L.brow + 0.028;
  const yLo = B.L.chin + 0.006;
  const yc = (yHi + yLo) / 2;
  const hy = (yHi - yLo) / 2;
  const phi = Math.min(1.35, mx + margin);
  return (s: number) => {
    const e = 1 - ((s - yc) / hy) ** 2;
    return e > 0 ? phi * Math.sqrt(e) : 0;
  };
}

/** One sourced garment primitive as its pack carries it: donor rest positions (world), humanoid weights, its material. */
export interface PackPrim {
  readonly name: string;
  readonly pos: Float32Array;
  readonly nrm: Float32Array | null;
  readonly uv: Float32Array | null;
  readonly index: Uint32Array;
  /** Four (humanoid name index, weight) per vertex, merged by humanoid bone; `sec` is the share on spring bones. */
  readonly wn: Uint8Array;
  readonly ww: Float32Array;
  readonly sec: Float32Array;
  readonly names: ReadonlyArray<string>;
  readonly material: MToonMaterial;
}
/** A sourced piece: its garments and its donor body's landmarks, leg positions and rings. */
export interface SourcedPiece {
  readonly type: "sourced";
  readonly name?: string;
  readonly hideHair?: boolean;
  readonly cloth?: "legs";
  readonly lift?: number;
  readonly cap?: number;
  readonly donor: Fitted & { readonly legX: readonly [number, number] };
  readonly prims: ReadonlyArray<PackPrim>;
}
export type OutfitPiece = ProcPiece | SourcedPiece;
export interface Outfit {
  readonly id: string;
  readonly pieces: ReadonlyArray<OutfitPiece>;
}
type WeightList = Array<readonly [string | THREE.Object3D, number]>;
interface SrcPart {
  readonly geo: THREE.BufferGeometry;
  readonly wl: WeightList[];
  readonly hang: Uint8Array;
  readonly material: MToonMaterial;
  readonly own: boolean;
  readonly piece: SourcedPiece;
  mesh?: THREE.SkinnedMesh;
}
// a garment's own layers: a triangle another layer covers on the donor is never seen, so it goes before the refit can
// push it out through that layer. Covered: 8 rays (normal, 45 degrees off it, near each corner) all meet the back of
// opaque cloth within 5 cm; the back, since VRoid welds coat, waistcoat and shirt into one mesh. Hanging cloth covers
// only cloth that hangs with it (a coat tail swings open off the trousers).
const OCC_CELL = 0.01;
// a garment texture's alpha at 512 px at most: enough for where cloth is cut, a sixteenth of a 2048 readback
const ALPHAS = new WeakMap<object, Pixels>();
function alphaOf(t: THREE.Texture): Pixels | null {
  const img = imageOf(t);
  if (img === null) return null;
  let px = ALPHAS.get(img);
  if (!px) {
    const k = Math.min(1, 512 / Math.max(img.width, img.height));
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(img.width * k));
    cv.height = Math.max(1, Math.round(img.height * k));
    const g = cv.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, cv.width, cv.height);
    ALPHAS.set(
      img,
      (px = { W: cv.width, H: cv.height, px: g.getImageData(0, 0, cv.width, cv.height).data }),
    );
  }
  return px;
}
const OCC_REACH = 0.05;
const TILTS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
export function donorOccluded(prims: ReadonlyArray<PackPrim>, hip: number): Uint8Array[] {
  let nT = 0;
  for (const P of prims) nT += P.index.length / 3;
  const tri = new Float32Array(nT * 9);
  const mid = new Float32Array(nT * 3);
  const nrm = new Float32Array(nT * 3); // outward, from the vertex normals (none: covers nothing)
  const swing = new Uint8Array(nT);
  const triPrim = new Int32Array(nT);
  const triAt = new Int32Array(nT);
  const swingOf = (P: PackPrim, j: number) => {
    if (P.pos[j * 3 + 1]! >= hip) return false;
    let best = 0;
    for (let k = 1; k < 4; k++) if (P.ww[j * 4 + k]! > P.ww[j * 4 + best]!) best = k;
    return !/Arm|Hand|Leg|Foot|Toes/.test(P.names[P.wn[j * 4 + best]!] ?? ""); // sleeves and trouser legs follow their limb
  };
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const pv = new THREE.Vector3();
  const tv = new THREE.Vector3();
  const qv = new THREE.Vector3();
  let t = 0;
  prims.forEach((P, pi) => {
    for (let i = 0; i < P.index.length; i += 3, t++) {
      triPrim[t] = pi;
      triAt[t] = i;
      for (let c = 0; c < 3; c++) {
        const j = P.index[i + c]!;
        tri.set(P.pos.subarray(j * 3, j * 3 + 3), t * 9 + c * 3);
        for (let k = 0; k < 3; k++) mid[t * 3 + k]! += P.pos[j * 3 + k]! / 3;
        if (swingOf(P, j)) swing[t] = 1;
      }
      if (!P.nrm) continue;
      const b = t * 9;
      e1.set(tri[b + 3]! - tri[b]!, tri[b + 4]! - tri[b + 1]!, tri[b + 5]! - tri[b + 2]!);
      e2.set(tri[b + 6]! - tri[b]!, tri[b + 7]! - tri[b + 1]!, tri[b + 8]! - tri[b + 2]!);
      e1.cross(e2);
      pv.set(0, 0, 0);
      for (let c = 0; c < 3; c++) pv.add(tv.fromArray(P.nrm, P.index[i + c]! * 3));
      if (e1.dot(pv) < 0) e1.negate();
      e1.normalize().toArray(nrm, t * 3);
    }
  });
  // cloth cut out by its texture's alpha (lace, frayed edges, a lapel's outline) covers nothing there
  const cut = prims.map((P) => {
    const m = P.material;
    const at = m.alphaTest > 0 ? m.alphaTest : m.transparent ? 0.5 : 0;
    const px = at > 0 && P.uv && m.map ? alphaOf(m.map) : null;
    return px ? { at: at * 255, px } : null;
  });
  const cellKey = (x: number, y: number, z: number) =>
    (Math.floor(x / OCC_CELL) + 512) * 1048576 +
    (Math.floor(y / OCC_CELL) + 512) * 1024 +
    (Math.floor(z / OCC_CELL) + 512);
  const cells = new Map<number, number[]>();
  for (let i = 0; i < nT; i++) {
    const o = i * 9;
    const lo = [0, 1, 2].map((d) => Math.min(tri[o + d]!, tri[o + 3 + d]!, tri[o + 6 + d]!));
    const hi = [0, 1, 2].map((d) => Math.max(tri[o + d]!, tri[o + 3 + d]!, tri[o + 6 + d]!));
    for (let x = Math.floor(lo[0]! / OCC_CELL); x <= Math.floor(hi[0]! / OCC_CELL); x++)
      for (let y = Math.floor(lo[1]! / OCC_CELL); y <= Math.floor(hi[1]! / OCC_CELL); y++)
        for (let z = Math.floor(lo[2]! / OCC_CELL); z <= Math.floor(hi[2]! / OCC_CELL); z++) {
          const k = cellKey((x + 0.5) * OCC_CELL, (y + 0.5) * OCC_CELL, (z + 0.5) * OCC_CELL);
          const l = cells.get(k);
          if (l) l.push(i);
          else cells.set(k, [i]);
        }
  }
  const stamp = new Int32Array(nT).fill(-1);
  let ray = 0;
  // Möller-Trumbore from behind the cloth, then the texel's alpha
  const hits = (o: THREE.Vector3, d: THREE.Vector3, i: number) => {
    if (d.x * nrm[i * 3]! + d.y * nrm[i * 3 + 1]! + d.z * nrm[i * 3 + 2]! <= 0) return false; // its front: beside it, not under
    const b = i * 9;
    e1.set(tri[b + 3]! - tri[b]!, tri[b + 4]! - tri[b + 1]!, tri[b + 5]! - tri[b + 2]!);
    e2.set(tri[b + 6]! - tri[b]!, tri[b + 7]! - tri[b + 1]!, tri[b + 8]! - tri[b + 2]!);
    pv.crossVectors(d, e2);
    const det = e1.dot(pv);
    if (Math.abs(det) < 1e-12) return false;
    tv.set(o.x - tri[b]!, o.y - tri[b + 1]!, o.z - tri[b + 2]!);
    const u = tv.dot(pv) / det;
    if (u < 0 || u > 1) return false;
    qv.crossVectors(tv, e1);
    const v = d.dot(qv) / det;
    if (v < 0 || u + v > 1) return false;
    const h = e2.dot(qv) / det;
    if (!(h > 1e-4 && h < OCC_REACH)) return false;
    const c = cut[triPrim[i]!];
    if (!c) return true;
    const P = prims[triPrim[i]!]!;
    const uv = P.uv!;
    const j0 = P.index[triAt[i]!]! * 2;
    const j1 = P.index[triAt[i]! + 1]! * 2;
    const j2 = P.index[triAt[i]! + 2]! * 2;
    const w0 = 1 - u - v;
    const x = w0 * uv[j0]! + u * uv[j1]! + v * uv[j2]!;
    const y = w0 * uv[j0 + 1]! + u * uv[j1 + 1]! + v * uv[j2 + 1]!;
    const { W, H, px } = c.px;
    const X = Math.min(W - 1, Math.floor((x - Math.floor(x)) * W));
    const Y = Math.min(H - 1, Math.floor((y - Math.floor(y)) * H));
    return px[(Y * W + X) * 4 + 3]! >= c.at;
  };
  const covered = (o: THREE.Vector3, d: THREE.Vector3, swings: number) => {
    ray++;
    for (let s = 0; s <= OCC_REACH + 1e-9; s += OCC_CELL / 2) {
      const l = cells.get(cellKey(o.x + d.x * s, o.y + d.y * s, o.z + d.z * s));
      if (!l) continue;
      for (const i of l) {
        if (stamp[i] === ray) continue;
        stamp[i] = ray;
        if (swing[i]! <= swings && hits(o, d, i)) return true;
      }
    }
    return false;
  };
  const out: Uint8Array[] = [];
  const A = new THREE.Vector3();
  const B = new THREE.Vector3();
  const C = new THREE.Vector3();
  const n = new THREE.Vector3();
  const m = new THREE.Vector3();
  const o = new THREE.Vector3();
  const d = new THREE.Vector3();
  const t1 = new THREE.Vector3();
  const t2 = new THREE.Vector3();
  t = 0;
  for (const P of prims) {
    const hid = new Uint8Array(P.index.length / 3);
    out.push(hid);
    for (let i = 0; i < P.index.length; i += 3, t++) {
      n.fromArray(nrm, t * 3);
      if (n.lengthSq() < 0.5) continue; // without normals a face's outside is unknown
      A.fromArray(tri, t * 9);
      B.fromArray(tri, t * 9 + 3);
      C.fromArray(tri, t * 9 + 6);
      m.fromArray(mid, t * 3);
      t1.subVectors(B, A).normalize();
      t2.crossVectors(n, t1);
      const sw = swing[t]!;
      let all = covered(m, n, sw);
      for (const [a, b] of TILTS)
        if (all)
          all = covered(m, d.copy(n).addScaledVector(t1, a).addScaledVector(t2, b).normalize(), sw);
      for (const V of [A, B, C]) if (all) all = covered(o.copy(V).lerp(m, 0.2), n, sw);
      if (all) hid[i / 3] = 1;
    }
  }
  return out;
}
const occludedOf = new WeakMap<SourcedPiece, Uint8Array[]>();
function transfer(
  Bt: Body,
  piece: SourcedPiece,
  layer: number,
  clear: number,
  overShell: boolean,
): SrcPart[] {
  const Bd = piece.donor;
  const out: SrcPart[] = [];
  const lift = (piece.lift ?? 0) + layer * 0.002;
  const faceOpen = faceOpening(Bt, Bt.mes("hood"), 0.06);
  const [lx, rx] = Bd.legX;
  let hidden = occludedOf.get(piece);
  if (!hidden) occludedOf.set(piece, (hidden = donorOccluded(piece.prims, Bd.L.hip)));
  // cloth hugging a donor leg (within 3 cm of it, inside its length)
  const hugging = (lk: "legL" | "legR", p: THREE.Vector3) => {
    const M = Bd.mes(lk);
    const pq = polar(M, p);
    return pq.s >= M.s0 && pq.s <= M.s1 && pq.r - radiusAt(M, pq.fr, pq.th) < 0.03;
  };
  piece.prims.forEach((P, pi) => {
    const hid = hidden[pi]!;
    const n = P.pos.length / 3;
    const pos = new Float32Array(n * 3);
    const wl: WeightList[] = [];
    const onFace = new Uint8Array(n);
    const hangs = new Uint8Array(n);
    const doms: Region[] = [];
    // trousers or a skirt? trousers hug the inside of each thigh; a skirt spans the gap (and must not split into a slit)
    let thigh = 0;
    let inner = 0;
    for (let j = 0; j < n; j++) {
      _v.fromArray(P.pos, j * 3);
      if (_v.y > Bd.L.crotch - 0.03 || _v.y < Bd.L.knee + 0.05) continue;
      thigh++;
      for (const lk of ["legL", "legR"] as const) {
        // cloth right on the inner face of a thigh (within 35 degrees of the other leg): a trouser seam
        const M = Bd.mes(lk);
        const pq = polar(M, _v);
        const c = pq.fr.o;
        const dx = (_v.x - c.x) * -Math.sign(c.x);
        const dz = _v.z - c.z;
        if (
          pq.r - radiusAt(M, pq.fr, pq.th) < 0.03 &&
          dx > 0 &&
          Math.abs(Math.atan2(dz, dx)) < 0.6
        ) {
          inner++;
          break;
        }
      }
    }
    const legged = thigh > 0 && inner / thigh > 0.15;
    for (let j = 0; j < n; j++) {
      const p = new THREE.Vector3().fromArray(P.pos, j * 3);
      const w = new Map<string, number>();
      for (let k = 0; k < 4; k++) {
        const x = P.ww[j * 4 + k]!;
        if (x > 0) {
          const h = P.names[P.wn[j * 4 + k]!]!;
          w.set(h, (w.get(h) ?? 0) + x);
        }
      }
      const secondary = P.sec[j]!;
      // place: blend each region's placement by the weight on it; trousers on hip bones still follow their leg
      const hugLeg = legged ? (["legL", "legR"] as const).find((lk) => hugging(lk, p)) : undefined;
      const byReg = new Map<Region, number>();
      for (const [h, x] of w) {
        let r = regionOf(h, p.y, Bd.L);
        if (r === "skirt" && hugLeg) r = hugLeg;
        byReg.set(r, (byReg.get(r) ?? 0) + x);
      }
      const q = new THREE.Vector3();
      let tot = 0;
      for (const [r, x] of byReg) {
        q.addScaledVector(placeOn(Bd, Bt, r, p, piece.cap ?? 0.014, clear), x);
        tot += x;
      }
      q.multiplyScalar(1 / tot);
      let dom: Region = "torso";
      let dm = -1;
      for (const [r, x] of byReg) if (x > dm) [dm, dom] = [x, r];
      doms.push(dom);
      for (const key of ["legL", "legR", "torso", "armL", "armR"] as const) {
        // blends across regions can cut a corner into the body: push it back out
        const M = Bt.mes(key);
        const pq = polar(M, q);
        if (pq.s < M.s0 || pq.s > M.s1) continue;
        const R = radiusAt(M, pq.fr, pq.th) + clear;
        if (pq.r >= R || pq.r < 0.3 * R) continue;
        q.copy(pq.fr.o)
          .addScaledVector(pq.fr.u, R * Math.cos(pq.th))
          .addScaledVector(pq.fr.w, R * Math.sin(pq.th));
      }
      if (faceOpen) {
        // a scarf's face opening is cut to this face: cloth over the oval of eyes, brows and mouth goes
        const Mt = Bt.mes("hood");
        const qq = polar(Mt, q);
        const phi = faceOpen(qq.s);
        if (phi > 0 && Math.abs(qq.th) < phi && qq.s <= Mt.s1 + 0.05) onFace[j] = 1;
      }
      if (lift) {
        const qq = polar(Bt.mes(dom), q);
        q.addScaledVector(dirOf(qq.fr, qq.th), lift);
      }
      q.toArray(pos, j * 3);
      // weights: humanoid weights stay; spring weight becomes the target body's own, more so further from the attachment
      let wt: WeightList = [...w];
      // a leg-carried skirt's front and back (between the thighs) follow both legs, so the panel doesn't open with the stride
      const mid =
        dom === "skirt" && !legged && piece.cloth === "legs"
          ? Math.max(0, 1 - Math.abs(p.x - (lx + rx) / 2) / (Math.abs(lx - rx) / 2))
          : 0;
      if (secondary > 0.5) {
        const anc = [...w].sort((a, b) => b[1] - a[1])[0]![0];
        const ay = Bt.raw.get(anc)?.getWorldPosition(_b).y ?? q.y;
        const a =
          (dom === "skirt" && !legged ? 0.5 + 0.45 * mid : 0.85) *
          smooth((ay - q.y) / (dom === "hood" ? 0.18 : 0.35)); // a skirt rides the hips half-way
        // on the donor, cloth hugging a leg (trousers, boots) follows that leg; cloth hanging free (skirts) spans both
        let key: Region = dom;
        let spread = dom === "skirt" ? 16 : 2;
        if (dom === "skirt" && legged) {
          const lk = (["legL", "legR"] as const).find((l) => hugging(l, p));
          if (lk) [key, spread] = [lk, 1];
        }
        const near = nearWeights(Bt, key, q, spread);
        const nt = [...near.values()].reduce((x, y) => x + y, 0) || 1;
        const m = new Map<string, number>([[anc, 1 - a]]);
        for (const [h, x] of near) m.set(h, (m.get(h) ?? 0) + (a * x) / nt);
        wt = [...m];
      } else if (
        dom === "skirt" &&
        !(legged && (["legL", "legR"] as const).some((lk) => hugging(lk, p)))
      ) {
        // donor skirts riding the hips: blend in the legs below the crotch
        const a = (0.5 + 0.45 * mid) * smooth((Bt.L.crotch - q.y) / (Bt.L.crotch - Bt.L.ankle));
        const near = nearWeights(Bt, "skirt", q, 16);
        const nt = [...near.values()].reduce((x, y) => x + y, 0) || 1;
        const m = new Map<string, number>(wt.map(([h, x]) => [h as string, x * (1 - a)]));
        for (const [h, x] of near) m.set(h, (m.get(h) ?? 0) + (a * x) / nt);
        wt = [...m];
      }
      wl.push(wt);
      // a skirt, abaya or coat tail below the hips (whatever bones its maker used)
      hangs[j] =
        piece.cloth !== "legs" &&
        !legged &&
        p.y < Bd.L.hip &&
        !byReg.has("armL") &&
        !byReg.has("armR")
          ? 1
          : 0;
    }
    if (!piece.hideHair) drapeTorso(Bt, pos, doms); // a scarf is not a top
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    if (P.nrm) geo.setAttribute("normal", new THREE.BufferAttribute(P.nrm.slice(), 3));
    else geo.computeVertexNormals();
    if (P.uv) geo.setAttribute("uv", new THREE.BufferAttribute(P.uv.slice(), 2));
    const keep: number[] = [];
    const ix = P.index;
    for (let t = 0; t < ix.length; t += 3)
      if (!hid[t / 3] && !(onFace[ix[t]!] || onFace[ix[t + 1]!] || onFace[ix[t + 2]!]))
        keep.push(ix[t]!, ix[t + 1]!, ix[t + 2]!);
    geo.setIndex(keep);
    let mat = P.material;
    let own = false;
    if (overShell) {
      // over tights: wins the depth test within 4 cm, so a thigh pressing into the panel stays under it
      mat = mat.clone();
      own = true;
      mat.vertexShader = mat.vertexShader.replace(
        "#include <project_vertex>",
        "#include <project_vertex>\n  mvPosition.xyz *= max(0.0, 1.0 - 0.04 / length(mvPosition.xyz));\n  gl_Position = projectionMatrix * mvPosition;",
      );
      mat.needsUpdate = true;
    }
    mat.update(0); // MToon copies its properties (alpha cut-out among them) to uniforms in update()
    out.push({ geo, wl, hang: hangs, material: mat, own, piece });
  });
  return out;
}

// cloth that moves: capsules on the limbs from the body's own radii (VRM spring bone colliders), and hem chains
type Colliders = Partial<
  Record<"legL" | "legR" | "armL" | "armR" | "torso", VRMSpringBoneColliderGroup>
>;
function makeColliders(B: Body): Colliders {
  const groups: Colliders = {};
  const segs = [
    [
      "legL",
      [
        ["leftUpperLeg", "leftLowerLeg"],
        ["leftLowerLeg", "leftFoot"],
      ],
    ],
    [
      "legR",
      [
        ["rightUpperLeg", "rightLowerLeg"],
        ["rightLowerLeg", "rightFoot"],
      ],
    ],
    [
      "armL",
      [
        ["leftUpperArm", "leftLowerArm"],
        ["leftLowerArm", "leftHand"],
      ],
    ],
    [
      "armR",
      [
        ["rightUpperArm", "rightLowerArm"],
        ["rightLowerArm", "rightHand"],
      ],
    ],
    ["torso", [["hips", "neck"]]],
  ] as const;
  for (const [key, pairs] of segs) {
    const M = B.mes(key);
    let mean = 0;
    for (const r of M.R) mean += r;
    mean /= M.R.length;
    const colliders: VRMSpringBoneCollider[] = [];
    for (const [a, b] of pairs) {
      const A0 = B.raw.get(a);
      const B0 = B.raw.get(b);
      if (!A0 || !B0) continue;
      const tail = A0.worldToLocal(B0.getWorldPosition(new THREE.Vector3()));
      const col = new VRMSpringBoneCollider(
        new VRMSpringBoneColliderShapeCapsule({
          offset: new THREE.Vector3(),
          tail,
          radius: mean * (key === "torso" ? 0.8 : 0.95),
        }),
      );
      A0.add(col);
      colliders.push(col);
    }
    groups[key] = { colliders, name: `wardrobe-${key}` };
  }
  return groups;
}
const SWAY = "wardrobe-sway";
// skirts, abayas and coat tails (round 6): 16 chains of 5 joints round the hem whose roots the thigh swing drives, springs
// and leg colliders on top, and the cloth skinned only to the chains (4 bones, no cap losses, no leg weights)
function hemChains(B: Body, parts: ReadonlyArray<SrcPart>, colliders: Colliders) {
  const none = { joints: [] as VRMSpringBoneJoint[], drive: null };
  const H: Array<{ P: SrcPart; i: number }> = [];
  for (const P of parts) P.hang.forEach((h, i) => h && H.push({ P, i }));
  if (H.length < 30) return none;
  const M = B.mes("skirt");
  const pts = H.map(({ P, i }) => {
    const p = new THREE.Vector3().fromBufferAttribute(P.geo.getAttribute("position"), i);
    return { P, i, p, q: polar(M, p) };
  });
  const top = B.L.hip - 0.02;
  const hem = Math.min(...pts.map((x) => x.p.y));
  if (top - hem < 0.12 || hem > B.L.knee) return none; // short hems (jackets, short skirts) stay with the legs
  const N = 16;
  const R = 5;
  const ys = Array.from({ length: R + 1 }, (_, k) => top - ((top - hem) * k) / R);
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const joints: VRMSpringBoneJoint[] = [];
  const chains: THREE.Bone[][] = [];
  const roots: Array<{ root: THREE.Bone; wl: number; gain: number }> = [];
  const groups = [colliders.legL, colliders.legR].filter((g) => g !== undefined);
  for (const g of groups)
    for (const c of g.colliders) (c.shape as VRMSpringBoneColliderShapeCapsule).radius += 0.012; // the cloth's thickness round the legs
  const hips = B.raw.get("hips")!;
  const lx = B.raw.get("leftUpperLeg")!.getWorldPosition(new THREE.Vector3()).x;
  const rx = B.raw.get("rightUpperLeg")!.getWorldPosition(new THREE.Vector3()).x;
  const hx = (lx + rx) / 2;
  const half = Math.abs(lx - rx) / 2 || 0.08;
  const hipsQ = hips.getWorldQuaternion(new THREE.Quaternion());
  const hipsQi = hipsQ.clone().invert();
  const loose = (p: THREE.Vector3, q: Polar) => {
    const r0 = radiusAt(M, frameAt(M, p.y), q.th);
    return (q.r - r0) / Math.max(0.05, r0);
  };
  for (let j = 0; j < N; j++) {
    const th = -Math.PI + ((j + 0.5) * 2 * Math.PI) / N;
    const bones: THREE.Bone[] = [];
    const mine = pts.filter((x) => Math.abs(wrap(x.q.th - th)) < Math.PI / N);
    const at = (y: number) => {
      let r = 0;
      for (const x of mine) if (Math.abs(x.p.y - y) < 0.06) r = Math.max(r, x.q.r);
      const fr = frameAt(M, y);
      if (!r) r = radiusAt(M, fr, th) + 0.02;
      return fr.o
        .clone()
        .addScaledVector(fr.u, 0.92 * r * Math.cos(th))
        .addScaledVector(fr.w, 0.92 * r * Math.sin(th));
    };
    const p0 = at(ys[0]!);
    const root = new THREE.Bone();
    root.name = SWAY;
    hips.add(root);
    root.position.copy(hips.worldToLocal(p0.clone()));
    root.updateMatrixWorld(true);
    let prev: THREE.Bone = root;
    for (const y of ys) {
      const b = new THREE.Bone();
      b.name = SWAY;
      prev.add(b);
      prev.updateMatrixWorld(true);
      b.position.copy(prev.worldToLocal(at(y)));
      b.updateMatrixWorld(true);
      bones.push(b);
      prev = b;
    }
    const lv = mine.length ? mine.reduce((a, x) => a + loose(x.p, x.q), 0) / mine.length : 0.3;
    const wl = Math.min(1, Math.max(0, 0.5 + ((0.5 * (p0.x - hx)) / half) * Math.sign(lx - rx))); // 1: rides the left thigh, 0: the right
    roots.push({ root, wl, gain: Math.min(0.85, Math.max(0.35, 0.85 - 2 * lv)) });
    chains.push(bones);
    for (let k = 0; k < R; k++)
      joints.push(
        new VRMSpringBoneJoint(
          bones[k]!,
          bones[k + 1]!,
          {
            hitRadius: 0.02,
            stiffness: 0.9,
            gravityPower: 0.45,
            gravityDir: new THREE.Vector3(0, -1, 0),
            dragForce: 0.55,
          },
          groups,
        ),
      );
  }
  for (const x of pts) {
    // round: the two nearest chains; along: the two joints either side; 4 bones, all on the hem rig
    const t = Math.max(0, Math.min(1, (top - x.p.y) / (top - hem))) * R;
    const k = Math.min(R - 1, Math.floor(t));
    const f = t - k;
    const g = (((x.q.th + Math.PI) / (2 * Math.PI)) * N - 0.5 + N) % N;
    const a = Math.floor(g) % N;
    const b = (a + 1) % N;
    const u = g - Math.floor(g);
    x.P.wl[x.i] = [
      [chains[a]![k]!, (1 - u) * (1 - f)],
      [chains[a]![k + 1]!, (1 - u) * f],
      [chains[b]![k]!, u * (1 - f)],
      [chains[b]![k + 1]!, u * f],
    ];
  }
  const hum = B.vrm.humanoid;
  const ax = new THREE.Vector3(1, 0, 0);
  const dn = new THREE.Vector3();
  const q = new THREE.Quaternion();
  // thigh forward swing, rad
  const swing = (name: "leftUpperLeg" | "rightUpperLeg") => {
    const node = hum.getNormalizedBoneNode(name);
    if (!node) return 0;
    dn.set(0, -1, 0).applyQuaternion(node.quaternion);
    return Math.atan2(dn.z, -dn.y);
  };
  const drive = () => {
    const sl = swing("leftUpperLeg");
    const sr = swing("rightUpperLeg");
    for (const R0 of roots) {
      q.setFromAxisAngle(ax, -R0.gain * (R0.wl * sl + (1 - R0.wl) * sr));
      R0.root.quaternion.copy(hipsQi).multiply(q).multiply(hipsQ);
      R0.root.updateWorldMatrix(true, false);
    }
  };
  return { joints, drive };
}

// which body vertices sit under the cloth (rest pose), and hiding them
interface Grid {
  readonly M: Measure;
  readonly R: Float32Array;
  own?: Uint16Array;
  hem?: number;
  span?: readonly [number, number];
}
function underGrid(G: Grid, p: THREE.Vector3) {
  // inside a closed ring of cloth, with cloth above and below too (a skirt, short of its hem)
  const q = polar(G.M, p);
  const k = Math.round(q.fr.f);
  const A = G.M.A;
  const b = ((Math.floor(((q.th + Math.PI) / (2 * Math.PI)) * A) % A) + A) % A;
  if (q.s < G.M.s0 || q.s > G.M.s1) return false;
  const at = (kk: number) => (kk < 0 || kk >= G.M.nR ? -1 : G.R[kk * A + b]!);
  return at(k) > 0 && at(k + 2) > 0 && at(k - 2) > 0 && q.r < at(k) - 0.004;
}
// a point on or just off a region's body (5 cm)
function within(B: Body, key: Region, p: THREE.Vector3) {
  const M = B.mes(key);
  const q = polar(M, p);
  return q.s >= M.s0 && q.s <= M.s1 && q.r - radiusAt(M, q.fr, q.th) < 0.05;
}
function sourcedGrids(B: Body, src: ReadonlyArray<SrcPart>) {
  const grids = new Map<Region, Grid>();
  const gridOf = (key: Region) => {
    let G = grids.get(key);
    if (!G) {
      const M = B.mes(key);
      grids.set(key, (G = { M, R: new Float32Array(M.nR * M.A).fill(-1) }));
    }
    return G;
  };
  // the cloth's surface, not only its vertices: a sleeve has a dozen vertices round it against the grid's 48 bins, so
  // each triangle is sampled at about a bin's width (a vertex-only grid read sleeves as open and left the arms showing)
  const STEP = 0.008;
  const seen = new Map<Region, Uint8Array>();
  const keysAt = (p: THREE.Vector3, dom: string, out: Set<Region>) => {
    const own = regionOf(dom, p.y, B.L);
    out.add(own);
    for (const lk of ["legL", "legR"] as const) if (within(B, lk, p)) out.add(lk);
    // a sleeve's head is weighted to the arm but covers the shoulder, which the body weights to the torso
    if (own.startsWith("arm") && within(B, "torso", p)) out.add("torso");
    if (dom === "hips" || dom === "spine" || p.y < B.L.crotch) out.add("torso").add("skirt");
  };
  const mark = (p: THREE.Vector3, own: Region, keys: ReadonlySet<Region>) => {
    for (const key of keys) {
      const G = gridOf(key);
      const q = polar(G.M, p);
      if (q.s < G.M.s0 - G.M.dS || q.s > G.M.s1 + G.M.dS) continue;
      const kr = Math.round(q.fr.f);
      const k = Math.max(0, Math.min(G.M.nR - 1, kr));
      const b = ((Math.floor(((q.th + Math.PI) / (2 * Math.PI)) * G.M.A) % G.M.A) + G.M.A) % G.M.A;
      const c = k * G.M.A + b;
      if (kr === k) G.R[c] = Math.max(G.R[c]!, q.r);
      if (key !== own) continue;
      // cloth weighted to this limb itself (each cell once), and its lowest row
      let S = seen.get(key);
      if (!S) seen.set(key, (S = new Uint8Array(G.M.nR * G.M.A)));
      if (!S[c]) {
        S[c] = 1;
        (G.own ??= new Uint16Array(G.M.nR))[k]!++;
      }
      G.hem = Math.max(G.hem ?? 0, k);
    }
  };
  const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  const p = new THREE.Vector3();
  const keys = new Set<Region>();
  for (const P of src) {
    const pos = P.geo.getAttribute("position");
    const ix = P.geo.index!.array;
    const mw = P.mesh!.matrixWorld;
    const dom = P.wl.map((wl) => {
      let d = "hips";
      let dm = -1;
      for (const [h, x] of wl) if (x > dm && typeof h === "string") [dm, d] = [x, h];
      return d;
    });
    for (let t = 0; t < ix.length; t += 3) {
      keys.clear();
      for (let j = 0; j < 3; j++) {
        const c = tri[j]!.fromBufferAttribute(pos, ix[t + j]!).applyMatrix4(mw);
        keysAt(c, dom[ix[t + j]!]!, keys); // a triangle (a few cm) goes to every grid its corners reach
      }
      const edge = Math.max(
        tri[0].distanceTo(tri[1]),
        tri[1].distanceTo(tri[2]),
        tri[2].distanceTo(tri[0]),
      );
      const n = Math.max(1, Math.min(24, Math.ceil(edge / STEP)));
      for (let i = 0; i <= n; i++)
        for (let j = 0; i + j <= n; j++) {
          const a = i / n;
          const c = j / n;
          const w0 = 1 - a - c;
          p.copy(tri[0]).multiplyScalar(w0).addScaledVector(tri[1], a).addScaledVector(tri[2], c);
          // a sample is its nearest corner's cloth
          const corner = w0 >= a && w0 >= c ? 0 : a >= c ? 1 : 2;
          mark(p, regionOf(dom[ix[t + corner]!]!, p.y, B.L), keys);
        }
    }
  }
  for (const G of grids.values()) {
    // close the gaps between a real mesh's vertices (they are sparser than the grid)
    const { nR, A } = G.M;
    for (let it = 0; it < 6; it++) {
      const R = G.R.slice();
      const at = (kk: number, bb: number) =>
        kk < 0 || kk >= nR ? -1 : R[kk * A + ((bb + A) % A)]!;
      for (let k = 0; k < nR; k++)
        for (let b = 0; b < A; b++) {
          if (R[k * A + b]! >= 0) continue;
          const ud = Math.min(at(k - 1, b), at(k + 1, b));
          const lr = Math.min(at(k, b - 1), at(k, b + 1));
          if (ud >= 0 || lr >= 0)
            G.R[k * A + b] = Math.max(at(k - 1, b), at(k + 1, b), at(k, b - 1), at(k, b + 1)); // a gap, not past an edge
        }
    }
  }
  for (const [key, G] of grids) {
    // a limb the garment wraps (a trouser leg, a sleeve, even with an open seam): its rows, top to hem
    if (!/^(leg|arm)/.test(key)) continue;
    const { nR, A } = G.M;
    let best: [number, number] | null = null;
    let run: [number, number] | null = null;
    let miss = 0;
    for (let k = 0; k < nR; k++) {
      let c = 0;
      for (let b = 0; b < A; b++) if (G.R[k * A + b]! >= 0) c++;
      let own = 0;
      for (let j = Math.max(0, k - 3); j <= Math.min(nR - 1, k + 3); j++) own += G.own?.[j] ?? 0;
      if (c >= A * 0.45 && own >= A * 0.25) {
        run ??= [k, k];
        run[1] = k;
        miss = 0;
      } else if (run && ++miss > 2) run = null;
      if (run && (!best || run[1] - run[0] > best[1] - best[0])) best = [run[0], run[1]];
    }
    if (best && best[1] - best[0] >= 4) G.span = [best[0], Math.max(best[1], (G.hem ?? 0) - 1)]; // a trouser leg is a tube to its hem
  }
  return grids;
}
function underGrids(
  B: Body,
  grids: ReadonlyMap<Region, Grid>,
  cov: Uint8Array,
  face: ((s: number) => number) | null,
) {
  const at = (G: Grid, k: number, b: number) =>
    k < 0 || k >= G.M.nR ? -1 : G.R[k * G.M.A + (((b % G.M.A) + G.M.A) % G.M.A)]!;
  const skirt = grids.get("skirt");
  for (let v = 0; v < B.V.length; v++) {
    const r = B.V[v]!;
    const key = regionOf(r.bone, r.p.y, B.L);
    if ((key === "legL" || key === "legR") && skirt && underGrid(skirt, r.p)) {
      cov[v] = 1;
      continue;
    }
    if (key === "hood" && face) {
      // the face stays, whatever the scarf does
      const qq = polar(B.mes("hood"), r.p);
      const phi = face(qq.s);
      if (phi > 0 && Math.abs(qq.th) < phi + 0.25) continue;
    }
    // an arm's root is under the sleeve head, which the torso's grid holds too (sourcedGrids)
    const keys = key.startsWith("arm") && within(B, "torso", r.p) ? [key, "torso" as const] : [key];
    if (keys.some((kk) => under(kk, r.p))) cov[v] = 1;
  }
  function under(key: Region, p: THREE.Vector3) {
    const G = grids.get(key);
    if (!G) return false;
    const q = polar(G.M, p);
    const k = Math.round(q.fr.f);
    const b = Math.floor(((q.th + Math.PI) / (2 * Math.PI)) * G.M.A);
    if (q.s < G.M.s0 - G.M.dS || q.s > G.M.s1 + G.M.dS) return false;
    // the region mask (game outfits): a limb inside a closed sleeve or trouser leg is hidden whole, down to its hem
    if (G.span && k >= G.span[0] && k <= G.span[1]) return true;
    const here = at(G, k, b);
    if (here < 0 || at(G, k - 1, b) < 0 || at(G, k + 1, b) < 0) return false;
    // the torso under cloth above and below is covered even where it pokes through (a sleeve head fitted to the arm
    // sits up to 2 cm inside the shoulder); a hood keeps its depth test, so a collar never takes the chin
    return key === "torso" || q.r < Math.max(here, at(G, k - 1, b), at(G, k + 1, b)) - 0.002;
  }
}
interface PrimCover {
  readonly P: Prim;
  readonly kept: Uint32Array | null;
  readonly dropWhole: boolean;
}
function coverage(
  B: Body,
  src: ReadonlyArray<SrcPart>,
  proc: ReadonlyArray<ProcPart>,
): PrimCover[] {
  const cov = new Uint8Array(B.V.length);
  if (src.length) underGrids(B, sourcedGrids(B, src), cov, faceOpening(B, B.mes("hood"), 0.06));
  for (const P of proc) {
    const bones = new Set(P.opts.bones ?? P.M.bones);
    if (!bones.size) continue;
    const { M, opts } = P;
    const lo = Math.min(opts.top, opts.hem);
    const hi = Math.max(opts.top, opts.hem);
    const hemEnd = opts.hem < opts.top ? lo : hi;
    const m = 0.006;
    for (let v = 0; v < B.V.length; v++) {
      const r = B.V[v]!;
      if (cov[v] || !bones.has(r.bone)) continue;
      const q = polar(M, r.p);
      if (q.s < lo - (hemEnd === lo ? -m : 0.002) || q.s > hi + (hemEnd === hi ? -m : 0.002))
        continue;
      // a tights or sleeve tube masks its limb whole (region mask)
      if (opts.limb || q.r <= radiusAt(M, frameAt(M, q.s), q.th) + opts.ease + 0.004) cov[v] = 1;
    }
  }
  // per primitive: the triangles not fully covered stay; the old outfit's garments go whole (shoes stay)
  return B.prims
    .filter((P) => P.index && P.kind !== "feature" && P.kind !== "hair")
    .map((P) => {
      const kept: number[] = [];
      const ix = P.index!;
      for (let i = 0; i < ix.length; i += 3) {
        const c =
          cov[P.vmap.get(ix[i]!)!]! + cov[P.vmap.get(ix[i + 1]!)!]! + cov[P.vmap.get(ix[i + 2]!)!]!;
        if (c < 3) kept.push(ix[i]!, ix[i + 1]!, ix[i + 2]!);
      }
      return { P, kept: Uint32Array.from(kept), dropWhole: P.garment && !P.shoe };
    });
}

/** An outfit on a body, until `undress`. */
export interface Dressed {
  readonly B: Body;
  readonly group: THREE.Group;
  readonly meshes: ReadonlyArray<THREE.SkinnedMesh>;
  readonly own: ReadonlyArray<THREE.Material>;
  readonly joints: ReadonlyArray<VRMSpringBoneJoint>;
  readonly colliders: Colliders;
  readonly cover: ReadonlyArray<PrimCover>;
  readonly hideHair: boolean;
  readonly springUpdate: ((delta: number) => void) | null;
}
/**
 * Dresses a stripped body (`stripBody`) in an outfit, in its rest pose: the caller holds the body still and at the
 * origin while this runs. Hair is hidden under a scarf; the old clothes and the body under the cloth are hidden.
 */
export function dress(B: Body, outfit: Outfit): Dressed {
  const vrm = B.vrm;
  vrm.scene.updateMatrixWorld(true);
  setStrip(B, true);
  // tights come first in every outfit (an outfit's under layers): built together, each sourced piece over them
  const proc = procParts(
    B,
    outfit.pieces.flatMap((p, layer) =>
      p.type === "sourced" ? [] : [{ ...p, layer: p.layer ?? layer }],
    ),
    [],
  );
  const src: SrcPart[] = [];
  outfit.pieces.forEach((piece, layer) => {
    if (piece.type !== "sourced") return;
    const overShell = outfit.pieces.slice(0, layer).some((p) => p.type !== "sourced"); // over a shell (tights), clear it
    src.push(...transfer(B, piece, layer, overShell ? 0.009 : 0.003, overShell));
  });
  const group = new THREE.Group();
  group.name = "wardrobe";
  vrm.scene.add(group);
  if (proc.length) skinProc(B, proc, group);
  const colliders = makeColliders(B);
  const hc = hemChains(B, src, colliders);
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert();
  const bones: THREE.Object3D[] = [];
  const at = new Map<THREE.Object3D, number>();
  const use = (o: THREE.Object3D) => {
    if (!at.has(o)) {
      at.set(o, bones.length);
      bones.push(o);
    }
    return at.get(o)!;
  };
  const hips = B.raw.get("hips")!;
  for (const P of src) {
    const N = P.wl.length;
    const sIdx = new Uint16Array(N * 4);
    const sW = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const top4 = [...P.wl[i]!].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const tot = top4.reduce((x, y) => x + y[1], 0) || 1;
      top4.forEach(([n, w], q) => {
        sIdx[i * 4 + q] = use(typeof n === "string" ? (B.raw.get(n) ?? hips) : n);
        sW[i * 4 + q] = w / tot;
      });
    }
    P.geo.setAttribute("skinIndex", new THREE.BufferAttribute(sIdx, 4));
    P.geo.setAttribute("skinWeight", new THREE.BufferAttribute(sW, 4));
    P.geo.applyMatrix4(inv);
    const mesh = new THREE.SkinnedMesh(P.geo, P.material);
    mesh.frustumCulled = false;
    mesh.name = `garment:${P.piece.name ?? "sourced"}`;
    P.mesh = mesh;
    group.add(mesh);
  }
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones as THREE.Bone[]);
  for (const P of src) P.mesh!.bind(skeleton, P.mesh!.matrixWorld);
  const sm = vrm.springBoneManager;
  for (const j of hc.joints) {
    sm?.addJoint(j);
    j.setInitState();
  }
  // the hem's driven roots follow the thighs just before the springs step (vrm.update order)
  let springUpdate: Dressed["springUpdate"] = null;
  if (hc.drive && sm) {
    const was = sm.update.bind(sm);
    springUpdate = sm.update;
    const drive = hc.drive;
    sm.update = (delta: number) => {
      drive();
      was(delta);
    };
  }
  for (const P of src) if (!vrm.materials?.includes(P.material)) vrm.materials?.push(P.material);
  const cover = coverage(B, src, proc);
  const D: Dressed = {
    B,
    group,
    meshes: [...src.map((P) => P.mesh!), ...proc.map((P) => P.mesh!)],
    own: [
      ...src.filter((P) => P.own).map((P) => P.material),
      ...proc.map((P) => P.mesh!.material as THREE.Material),
    ],
    joints: hc.joints,
    colliders,
    cover,
    hideHair: outfit.pieces.some((p) => p.type === "sourced" && p.hideHair === true),
    springUpdate,
  };
  hide(D, true);
  return D;
}
function hide(D: Dressed, on: boolean) {
  for (const P of D.B.prims) if (P.kind === "hair") P.mesh.visible = !(on && D.hideHair);
  for (const x of D.cover) {
    const g = x.P.mesh.geometry;
    // a stripped body never shows its old clothes while dressed; undressed it is itself again
    x.P.mesh.visible = !(on && x.dropWhole);
    g.setIndex(new THREE.BufferAttribute(on ? x.kept! : x.P.index!.slice(), 1));
  }
}
/** Takes the outfit off: the body is itself again, in its own clothes. The pack's materials stay the pack's. */
export function undress(D: Dressed) {
  hide(D, false);
  setStrip(D.B, false);
  const vrm = D.B.vrm;
  const sm = vrm.springBoneManager;
  if (D.springUpdate && sm) sm.update = D.springUpdate;
  for (const j of D.joints) sm?.deleteJoint(j);
  for (const g of Object.values(D.colliders)) for (const c of g.colliders) c.removeFromParent();
  for (const m of D.meshes) m.geometry.dispose();
  for (const m of D.own) m.dispose();
  const sway: THREE.Object3D[] = [];
  vrm.scene.traverse((o) => {
    if (o.name === SWAY && o.parent?.name !== SWAY) sway.push(o);
  });
  for (const o of sway) o.removeFromParent();
  const mats = vrm.materials;
  if (mats)
    for (const m of D.meshes) {
      const i = mats.indexOf(m.material as THREE.Material);
      if (i >= 0) mats.splice(i, 1);
    }
  D.group.removeFromParent();
}

// the garment pack: "TSW1", the JSON length (u32 LE), the JSON, then the data the JSON points into (4-byte aligned)
export const PACK_MAGIC = "TSW1";
/** Bytes in the pack's data: offset and length. */
export type PackRange = readonly [number, number];
export interface MeasureRec {
  readonly ax: { readonly pts: ReadonlyArray<number>; readonly cum: ReadonlyArray<number> } | null;
  readonly s0: number;
  readonly s1: number;
  readonly nR: number;
  readonly A: number;
  readonly dS: number;
  readonly T: PackRange;
  readonly U: PackRange;
  readonly W: PackRange;
  readonly O: PackRange;
  readonly R: PackRange;
}
export interface MaterialRec {
  readonly name: string;
  readonly map: number | null;
  readonly shadeMap: number | null;
  readonly color: readonly [number, number, number, number];
  readonly shade: readonly [number, number, number];
  readonly shift: number;
  readonly toony: number;
  readonly gi: number;
  readonly rim: readonly [number, number, number];
  readonly rimMix: number;
  readonly rimPower: number;
  readonly rimLift: number;
  readonly emissive: readonly [number, number, number];
  readonly alphaTest: number;
  readonly transparent: boolean;
  readonly depthWrite: boolean;
  readonly side: number;
}
export interface PackPrimRec {
  readonly name: string;
  readonly pos: PackRange;
  readonly nrm: PackRange | null;
  readonly uv: PackRange | null;
  readonly index: PackRange;
  readonly wn: PackRange;
  readonly ww: PackRange;
  readonly sec: PackRange;
  readonly names: ReadonlyArray<string>;
  readonly material: MaterialRec;
}
export type PackPieceRec =
  | ProcPiece
  | {
      readonly type: "sourced";
      readonly name?: string;
      readonly hideHair?: boolean;
      readonly cloth?: "legs";
      readonly lift?: number;
      readonly cap?: number;
      readonly donor: {
        readonly L: Landmarks;
        readonly legX: readonly [number, number];
        readonly measures: Readonly<Record<Region, MeasureRec>>;
      };
      readonly prims: ReadonlyArray<PackPrimRec>;
    };
export interface PackRec {
  readonly id: string;
  readonly pieces: ReadonlyArray<PackPieceRec>;
  /** Texture images (webp or png): their bytes and type. */
  readonly textures: ReadonlyArray<{ readonly at: PackRange; readonly type: string }>;
}

/** Reads a garment pack into an outfit ready to `dress`; its textures are this outfit's until `disposeOutfit`. */
export async function readPack(
  bytes: ArrayBuffer,
): Promise<Outfit & { readonly textures: ReadonlyArray<THREE.Texture> }> {
  const head = new Uint8Array(bytes, 0, 8);
  if (String.fromCharCode(...head.subarray(0, 4)) !== PACK_MAGIC)
    throw new Error("Not a garment pack.");
  const jl = new DataView(bytes).getUint32(4, true);
  const rec = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, jl))) as PackRec;
  const base = 8 + jl + ((4 - ((8 + jl) % 4)) % 4);
  const f32 = ([o, n]: PackRange) => new Float32Array(bytes.slice(base + o, base + o + n));
  const u32 = ([o, n]: PackRange) => new Uint32Array(bytes.slice(base + o, base + o + n));
  const u8 = ([o, n]: PackRange) => new Uint8Array(bytes.slice(base + o, base + o + n));
  const textures = await Promise.all(
    rec.textures.map(async (t) => {
      const img = new Image();
      const url = URL.createObjectURL(new Blob([u8(t.at)], { type: t.type }));
      try {
        img.src = url;
        await img.decode();
      } finally {
        URL.revokeObjectURL(url);
      }
      const tex = new THREE.Texture(img);
      tex.flipY = false; // glTF's own orientation, as the donor's were
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    }),
  );
  const material = (m: MaterialRec) => {
    const mat = new MToonMaterial({
      side: m.side as THREE.Side,
      transparent: m.transparent,
      depthWrite: m.depthWrite,
      alphaTest: m.alphaTest,
    });
    mat.name = m.name;
    mat.map = m.map === null ? null : (textures[m.map] ?? null);
    mat.shadeMultiplyTexture = m.shadeMap === null ? null : (textures[m.shadeMap] ?? null);
    mat.color.setRGB(m.color[0], m.color[1], m.color[2]);
    mat.opacity = m.color[3];
    mat.shadeColorFactor.setRGB(...m.shade);
    mat.shadingShiftFactor = m.shift;
    mat.shadingToonyFactor = m.toony;
    mat.giEqualizationFactor = m.gi;
    mat.parametricRimColorFactor.setRGB(...m.rim);
    mat.rimLightingMixFactor = m.rimMix;
    mat.parametricRimFresnelPowerFactor = m.rimPower;
    mat.parametricRimLiftFactor = m.rimLift;
    mat.emissive.setRGB(...m.emissive);
    mat.outlineWidthMode = "none";
    mat.needsUpdate = true;
    return mat;
  };
  const pieces = rec.pieces.map((p): OutfitPiece => {
    if (p.type !== "sourced") return p;
    const measures = Object.fromEntries(
      REGIONS.map((key) => {
        const m = p.donor.measures[key];
        const ax =
          m.ax === null
            ? null
            : (() => {
                const pts: THREE.Vector3[] = [];
                for (let i = 0; i < m.ax.pts.length; i += 3)
                  pts.push(new THREE.Vector3(m.ax.pts[i], m.ax.pts[i + 1], m.ax.pts[i + 2]));
                return { pts, cum: m.ax.cum, len: m.ax.cum[m.ax.cum.length - 1]! };
              })();
        const M: Measure = {
          key,
          ax,
          s0: m.s0,
          s1: m.s1,
          nR: m.nR,
          A: m.A,
          dS: m.dS,
          T: f32(m.T),
          U: f32(m.U),
          W: f32(m.W),
          O: f32(m.O),
          R: f32(m.R),
          VID: new Int32Array(0),
          bones: new Set(),
        };
        return [key, M] as const;
      }),
    ) as Record<Region, Measure>;
    return {
      ...p,
      donor: { L: p.donor.L, legX: p.donor.legX, mes: (key) => measures[key] },
      prims: p.prims.map((q) => ({
        name: q.name,
        pos: f32(q.pos),
        nrm: q.nrm === null ? null : f32(q.nrm),
        uv: q.uv === null ? null : f32(q.uv),
        index: u32(q.index),
        wn: u8(q.wn),
        ww: f32(q.ww),
        sec: f32(q.sec),
        names: q.names,
        material: material(q.material),
      })),
    };
  });
  return { id: rec.id, pieces, textures };
}
/** Frees a read pack's materials and textures (after its last `undress`). */
export function disposeOutfit(o: Awaited<ReturnType<typeof readPack>>) {
  for (const p of o.pieces) if (p.type === "sourced") for (const q of p.prims) q.material.dispose();
  for (const t of o.textures) t.dispose();
}

// the packs a server keeps (its outfits dir): a page on the server reads them from its own route; a page that holds no
// credentials (the phone's) is handed their addresses by the surface that does
const served = new Map<string, string>();
/** Adds outfit packs (outfit id -> an address this page can read), for a page that cannot reach the server itself. */
export function serveOutfits(files: Readonly<Record<string, string>>) {
  for (const [id, url] of Object.entries(files)) served.set(id, url);
}
/** An outfit's pack, read and ready to `dress`. */
export async function outfitPack(id: string) {
  const r = await fetch(served.get(id) ?? `/tessaya/playground/outfit/${id}.bin`);
  if (!r.ok) throw new Error(`No pack for ${id}.`);
  return readPack(await r.arrayBuffer());
}
