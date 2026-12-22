// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { DEFAULT_OS_PACK } from "@t3tools/tessaya-shared/osPack";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { planningFrame, readPack, setPersonaAddress } from "./OperatingSystemPack.ts";

describe("reading the user's own pack", () => {
  it("is the neutral default with no folder, and the user's files win by name when there is one", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baton-pack-"));
    expect(readPack(dir)).toEqual(DEFAULT_OS_PACK);
    const pack = NodePath.join(dir, "operating-system");
    NodeFS.mkdirSync(NodePath.join(pack, "roles"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(pack, "executive.md"), "Their way.");
    NodeFS.writeFileSync(NodePath.join(pack, "roles", "research.md"), "Their researcher.");
    NodeFS.writeFileSync(NodePath.join(pack, "roles", "notes.txt"), "ignored");
    const read = readPack(dir);
    expect(read.executive).toBe("Their way.");
    expect(read.roles["research"]).toBe("Their researcher.");
    expect(read.roles["engineering"]).toBe(DEFAULT_OS_PACK.roles["engineering"]);
    expect(planningFrame(dir)).toContain("Their way.");
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });
});

const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "baton-address-"));
effectIt.layer(
  ServerConfig.layerTest(process.cwd(), base).pipe(Layer.provideMerge(NodeServices.layer)),
)("one persona's address", (it) => {
  it.effect(
    "is kept in that persona's own file, and leaves the others and the household name alone",
    () =>
      Effect.gen(function* () {
        const userdata = NodePath.dirname((yield* ServerConfig.ServerConfig).dbPath);
        // 13 Dec 18:28 UTC: "call me sir" to Alfred became the name every persona used.
        expect(yield* setPersonaAddress("Alfred", "sir")).toEqual({
          name: "Alfred",
          address: "sir",
        });
        const pack = readPack(userdata);
        expect(pack.personas.find((p) => p.id === "butler")?.address).toBe("sir");
        expect(pack.personas.filter((p) => p.address !== undefined).map((p) => p.id)).toEqual([
          "butler",
        ]);
        expect(yield* setPersonaAddress("butler", null)).toEqual({ name: "Alfred", address: null });
        expect(readPack(userdata).personas.find((p) => p.id === "butler")?.address).toBeUndefined();
        expect(yield* setPersonaAddress("Nobody", "sir")).toBeNull();
      }),
  );
});
