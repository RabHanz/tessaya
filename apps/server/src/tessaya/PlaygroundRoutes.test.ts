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
  for (const f of ["tessaya.glb", "alfred.glb", "notes.txt"])
    NodeFS.writeFileSync(NodePath.join(dir, "tessaya", "bodies", f), "glb");
  return dir;
};
const who = (dir: string) => ({ owner: "o", member: null, userdata: dir });
const ids = (r: unknown) =>
  (r as { models: ReadonlyArray<{ id: string }> }).models.map((m) => m.id);

describe("playground hello", () => {
  it.effect("offers each persona's public body this server keeps, with no layer", () =>
    Effect.gen(function* () {
      const r = yield* playgroundCall("hello", {}, who(userdata()));
      expect(ids(r)).toEqual(["her:alfred", "her:tessaya"]);
    }),
  );

  it.effect("his layer's look for a persona wins over the public body", () =>
    Effect.gen(function* () {
      const layer = {
        playgroundModels: () => [{ id: "her:tessaya", name: "Hers", url: "/layer/tessaya" }],
      } as unknown as PersonaLayer;
      const r = yield* playgroundCall("hello", {}, who(userdata())).pipe(
        Effect.provideService(PersonaLayers, { all: [layer] }),
      );
      expect(ids(r)).toEqual(["her:tessaya", "her:alfred"]);
      expect((r as { models: ReadonlyArray<{ url: string }> }).models[0]!.url).toBe(
        "/layer/tessaya",
      );
    }),
  );
});
