// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { PersonaLayers, type PersonaLayer } from "./PersonaLayers.ts";
import { playgroundCall } from "./PlaygroundRoutes.ts";

const userdata = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "playground-"));
  NodeFS.mkdirSync(NodePath.join(dir, "tessaya", "bodies"), { recursive: true });
  process.env.TESSAYA_BODIES_DIR = NodePath.join(dir, "tessaya", "bodies");
  for (const f of ["selvedge.glb", "tweed.glb", "notes.txt"])
    NodeFS.writeFileSync(NodePath.join(dir, "tessaya", "bodies", f), "glb");
  NodeFS.mkdirSync(NodePath.join(dir, "tessaya", "forms"), { recursive: true });
  process.env.TESSAYA_FORMS_DIR = NodePath.join(dir, "tessaya", "forms");
  for (const f of ["felt.json", "cat.glb", "../x.glb.txt", "Notes.md"])
    NodeFS.writeFileSync(NodePath.join(dir, "tessaya", "forms", NodePath.basename(f)), "{}");
  NodeFS.mkdirSync(NodePath.join(dir, "tessaya", "outfits"), { recursive: true });
  process.env.TESSAYA_OUTFITS_DIR = NodePath.join(dir, "tessaya", "outfits");
  for (const f of ["tessaya-abaya.bin", "felt.glb", "Bad Name.bin"])
    NodeFS.writeFileSync(NodePath.join(dir, "tessaya", "outfits", f), "TSW1");
  return dir;
};
const who = (dir: string) => ({ owner: "o", member: null, userdata: dir });
const ids = (r: unknown) =>
  (r as { models: ReadonlyArray<{ id: string }> }).models.map((m) => m.id);

describe("playground hello", () => {
  it.effect("offers each character's public body this server keeps, with no layer", () =>
    Effect.gen(function* () {
      const r = yield* playgroundCall("hello", {}, who(userdata()));
      expect(ids(r)).toEqual(["body:selvedge", "body:tweed"]);
      // each dressed as its persona: Tessaya in her black abaya until he picks, Alfred in his own clothes
      expect((r as { models: ReadonlyArray<{ wear?: string }> }).models.map((m) => m.wear)).toEqual(
        ["tessaya-abaya", "own"],
      );
    }),
  );

  it.effect("his layer's own looks come first", () =>
    Effect.gen(function* () {
      const layer = {
        playgroundModels: () => [{ id: "her:tessaya", name: "Hers", url: "/layer/tessaya" }],
      } as unknown as PersonaLayer;
      const r = yield* playgroundCall("hello", {}, who(userdata())).pipe(
        Effect.provideService(PersonaLayers, { all: [layer] }),
      );
      expect(ids(r)).toEqual(["her:tessaya", "body:selvedge", "body:tweed"]);
      expect((r as { models: ReadonlyArray<{ url: string }> }).models[0]!.url).toBe(
        "/layer/tessaya",
      );
    }),
  );

  it.effect(
    "offers the cartoon and animal files this server keeps, each at an address that changes with it",
    () =>
      Effect.gen(function* () {
        const r = (yield* playgroundCall("hello", {}, who(userdata()))) as {
          forms: ReadonlyArray<{ file: string; url: string }>;
        };
        expect(r.forms.map((f) => f.file)).toEqual(["cat.glb", "felt.json"]);
        expect(r.forms[1]!.url).toMatch(/^\/tessaya\/playground\/form\/felt\.json\?v=\d+$/);
      }),
  );

  it.effect("offers the outfits' garment packs this server keeps, by outfit id", () =>
    Effect.gen(function* () {
      const r = (yield* playgroundCall("hello", {}, who(userdata()))) as {
        outfits: ReadonlyArray<{ id: string; url: string }>;
      };
      expect(r.outfits.map((o) => o.id)).toEqual(["tessaya-abaya"]);
      expect(r.outfits[0]!.url).toMatch(
        /^\/tessaya\/playground\/outfit\/tessaya-abaya\.bin\?v=\d+$/,
      );
    }),
  );
});
