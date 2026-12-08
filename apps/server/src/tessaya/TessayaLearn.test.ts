import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { emitActionSync } from "../provenance/ActionLog.ts";
import { proofsLayer, serveLearnCall } from "./TessayaLearn.ts";

const config = ServerConfig.layerTest(process.cwd(), { prefix: "t3-learn-" }).pipe(
  Layer.provide(NodeServices.layer),
);

describe("BatonLearn", () => {
  it.effect("keeps one progress for every device, and refuses what it does not know", () =>
    Effect.gen(function* () {
      yield* serveLearnCall({ kind: "act", op: "use", args: { place: "snippets" } });
      yield* serveLearnCall({ kind: "act", op: "seen", args: { id: "wake", at: 7 } });
      const read = yield* serveLearnCall({ kind: "read", op: "get" });
      expect(read.value).toMatchObject({ used: ["snippets"], seen: { wake: 1 }, lastTipAt: 7 });
      expect((yield* serveLearnCall({ kind: "read", op: "drop" })).ok).toBe(false);
      const odd = yield* serveLearnCall({ kind: "act", op: "use", args: { place: 42 } });
      expect(odd.value).toMatchObject({ used: ["snippets"] });
    }).pipe(Effect.provide(config)),
  );

  it.effect(
    "ticks a feature when the log shows he used it, never a rehearsal or a test in the room",
    () =>
      Effect.gen(function* () {
        const owner = { kind: "owner" as const, certainty: 1 };
        const tessel = { kind: "device" as const, id: "r1-1", certainty: 1 };
        // a test playing his voice into the room, and a rehearsal's pretend desktop: not him
        emitActionSync({
          kind: "room.test.playback",
          actor: tessel,
          subject: "r1-1",
          outcome: "open",
        });
        emitActionSync({ kind: "room.wake.kws", actor: tessel, subject: "r1-1" });
        emitActionSync({
          kind: "tool.call",
          actor: owner,
          subject: "job_start",
          outcome: "ok",
          evidence: [{ kind: "device", ref: "replay-desktop" }],
        });
        const before = yield* serveLearnCall({ kind: "read", op: "get" });
        expect(before.value).toMatchObject({ proven: [] });
        emitActionSync({
          kind: "room.test.playback",
          actor: tessel,
          subject: "r1-1",
          outcome: "closed",
        });
        emitActionSync({ kind: "room.wake.kws", actor: tessel, subject: "r1-1" });
        emitActionSync({ kind: "tool.call", actor: owner, subject: "job_start", outcome: "ok" });
        emitActionSync({ kind: "desk.use", actor: owner, subject: "dictation" });
        // a reset of the tips keeps what he really did
        yield* serveLearnCall({ kind: "act", op: "reset" });
        const after = yield* serveLearnCall({ kind: "read", op: "get" });
        expect(after.value).toMatchObject({ proven: ["wake", "jobs", "dictation"] });
      }).pipe(Effect.provide(proofsLayer.pipe(Layer.provideMerge(config)))),
  );
});
