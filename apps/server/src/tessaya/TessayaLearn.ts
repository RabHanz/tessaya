// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off globalJsonInEffect:off
/**
 * Learning Tessaya's progress for the person this server serves, in `<userdata>/tessaya-learn.json`, so a tip seen
 * on the phone is not shown again on the desktop. The rules are `@t3tools/tessaya-shared/learn`'s.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { TessayaLearnCallInput, TessayaLearnCallResult } from "@t3tools/tessaya-contracts";
import { FEATURE_PROOFS, featuresProvenBy } from "@t3tools/tessaya-shared/docs";
import {
  applyLearnOp,
  readLearnProgress,
  type LearnOp,
  type LearnProgress,
} from "@t3tools/tessaya-shared/learn";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import { ActionLog, onAction } from "../provenance/ActionLog.ts";

const read = (file: string): LearnProgress => {
  try {
    return readLearnProgress(JSON.parse(NodeFS.readFileSync(file, "utf8")));
  } catch {
    return readLearnProgress(null);
  }
};

const write = (file: string, progress: LearnProgress) => {
  const part = `${file}.${process.pid}.part`;
  NodeFS.writeFileSync(part, JSON.stringify(progress));
  NodeFS.renameSync(part, file);
};

/** Read and write happen in one synchronous step, so two devices' changes never overwrite each other. */
export const serveLearnCall = Effect.fn("BatonLearn.call")(function* (
  input: TessayaLearnCallInput,
) {
  const config = yield* ServerConfig.ServerConfig;
  const file = NodePath.join(config.stateDir, "tessaya-learn.json");
  return yield* Effect.try({
    try: (): TessayaLearnCallResult => {
      const now = read(file);
      if (input.kind === "read")
        return input.op === "get" ? { ok: true, value: now } : { ok: false, error: "Not known." };
      const next = applyLearnOp(now, { ...input.args, op: input.op } as LearnOp);
      if (next !== now) write(file, next);
      return { ok: true, value: next };
    },
    catch: () => "unsaved",
  }).pipe(
    Effect.orElseSucceed((): TessayaLearnCallResult => ({
      ok: false,
      error: "Tips could not be saved.",
    })),
  );
});

const BACKFILL_DAYS = 30;

/**
 * Lesson steps tick on use (D-036): each action the log records that proves a Help feature (docs.ts FEATURE_PROOFS)
 * adds it to `proven`, whichever vessel it came from. Once proven, a feature's later actions cost one Set lookup.
 * The first start also reads the last month of the log, so what he already did is not asked of him again.
 */
export const proofsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const file = NodePath.join(config.stateDir, "tessaya-learn.json");
    const proven = new Set(read(file).proven);
    const prove = (features: ReadonlyArray<string>) => {
      const fresh = features.filter((f) => !proven.has(f));
      if (fresh.length === 0) return;
      for (const f of fresh) proven.add(f);
      try {
        const now = read(file);
        write(file, { ...now, proven: [...new Set([...now.proven, ...fresh])] });
      } catch {
        // Unsaved now; the next action that proves it tries again.
        for (const f of fresh) proven.delete(f);
      }
    };
    // A test playing his cloned voice into the room wakes the Tessel; that is not him.
    const testing = new Set<string>();
    const stop = onAction((e) => {
      if (e.kind === "room.test.playback") {
        if (e.outcome === "open") testing.add(e.subject);
        else testing.delete(e.subject);
        return;
      }
      if (e.kind.startsWith("room.") && testing.has(e.subject)) return;
      prove(featuresProvenBy(e));
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));

    const log = yield* Effect.serviceOption(ActionLog);
    const marker = `${file}.backfilled`;
    if (Option.isNone(log) || NodeFS.existsSync(marker)) return;
    const since = (yield* Clock.currentTimeMillis) - BACKFILL_DAYS * 86_400_000;
    yield* Effect.gen(function* () {
      for (const [feature, proofs] of Object.entries(FEATURE_PROOFS))
        for (const p of proofs) {
          if (proven.has(feature)) break;
          const rows = yield* log.value.list({
            since,
            kindPrefix: p.kind,
            text: p.subject,
            outcome: p.outcome,
            limit: 200,
          });
          for (const e of rows) prove(featuresProvenBy(e));
        }
      NodeFS.writeFileSync(marker, "");
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("learn: backfill of proofs failed", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);
