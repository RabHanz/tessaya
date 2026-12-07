// @effect-diagnostics nodeBuiltinImport:off
/**
 * Each soul thinks over its own days, once a night (REQ-04-098, REQ-06-064; souls design §2.4): only a soul whose own
 * stream gathered enough weight since it last did, all such souls in one cheap call. What it keeps goes through the
 * paths that already own it, each against the run as its cause so it can be taken back: an opinion through the mood
 * ledger (`TessayaMood.reassign`), a self fact as understanding evidence (its bin), a thought into its own stream.
 */
import * as NodePath from "node:path";

import { episodeText } from "@t3tools/tessaya-shared/memoryLearning";
import { DEFAULT_OS_PACK } from "@t3tools/tessaya-shared/osPack";
import {
  acceptReflection,
  REFLECT_IMPORTANCE,
  REFLECT_LEAN_MAX,
  ReflectionAnswer,
  reflectPrompt,
  type ReflectingSoul,
} from "@t3tools/tessaya-shared/reflection";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { AffectCause } from "./AffectCause.ts";
import { readPack } from "./OperatingSystemPack.ts";
import { dayOf } from "./TessayaMemoryEpisode.ts";
import { MemoryViewer, TessayaMemoryService } from "./TessayaMemoryService.ts";
import { TessayaMood } from "./TessayaMood.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import { TessayaUnderstanding } from "./TessayaUnderstanding.ts";
import { emitAction } from "./turnActions.ts";

/** A soul's newest stream items it reads at night: the input's size is capped, whatever the day held. */
const STREAM_READ = 24;
const lastKey = (persona: string) => `reflect:last:${persona}`;

/** The night's reflection for `nowMs`'s day, once: a restart or a second tick that day adds nothing. */
export const reflectSouls = Effect.fn("SoulReflection.reflectSouls")(function* (nowMs: number) {
  const memory = yield* TessayaMemoryService;
  const day = dayOf(nowMs);
  const done = `reflect:${day}`;
  if (yield* memory.flag(done)) return 0;
  const oneShot = yield* Effect.serviceOption(TessayaOneShot);
  const mood = yield* Effect.serviceOption(TessayaMood);
  if (Option.isNone(oneShot) || Option.isNone(mood)) return 0;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const { personas } = Option.isNone(config)
    ? DEFAULT_OS_PACK
    : readPack(NodePath.dirname(config.value.dbPath));
  const sql = yield* SqlClient.SqlClient;
  const zone = (yield* memory.meta("timeZone")) ?? undefined;
  const nameOf = Effect.fn("SoulReflection.nameOf")(function* (member: string) {
    const rows = yield* sql<{ name: string }>`
      SELECT name FROM tessaya_household_members WHERE id = ${member} AND removed_at IS NULL
    `.pipe(Effect.orElseSucceed(() => []));
    return rows[0]?.name ?? null;
  });

  // Upkeep's view: every soul's own walled stream, each read only for itself below.
  const stream = (yield* memory
    .list({ kinds: ["episode"], limit: 100_000 })
    .pipe(Effect.provideService(MemoryViewer, "server"))).filter(
    (i) => i.visibility === "persona" && i.persona != null && i.source !== "reflection",
  );
  const souls: Array<ReflectingSoul & { readonly since: string }> = [];
  for (const p of personas) {
    const since = (yield* memory.meta(lastKey(p.id))) ?? "";
    const fresh = stream
      .filter((i) => i.persona === p.id && i.createdAt > since)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-STREAM_READ);
    if (fresh.reduce((n, i) => n + (i.importance ?? 0), 0) < REFLECT_IMPORTANCE) continue;
    const about: Array<ReflectingSoul["about"][number]> = [];
    for (const member of new Set(fresh.flatMap((i) => (i.speaker == null ? [] : [i.speaker])))) {
      const name = yield* nameOf(member);
      if (name === null) continue;
      const view = yield* mood.value.view(p.id, zone, member);
      about.push({
        key: member,
        name,
        ...(view.impression == null
          ? {}
          : { opinion: { lean: view.impression.lean, text: view.impression.text } }),
      });
    }
    for (const other of personas.filter((o) => o.id !== p.id)) {
      const view = yield* mood.value.view(p.id, zone, `persona:${other.id}`);
      about.push({
        key: `persona:${other.id}`,
        name: other.name,
        ...(view.impression == null
          ? {}
          : { opinion: { lean: view.impression.lean, text: view.impression.text } }),
      });
    }
    souls.push({
      persona: p.id,
      name: p.name,
      self: p.self,
      understanding: yield* Effect.serviceOption(TessayaUnderstanding).pipe(
        Effect.flatMap((u) =>
          Option.isNone(u)
            ? Effect.succeed(null)
            : u.value.current({ about: "self", persona: p.id }),
        ),
      ),
      about,
      stream: fresh.map((i) => ({ id: i.id, text: i.text, importance: i.importance ?? 0 })),
      since: fresh.at(-1)!.createdAt,
    });
  }
  if (souls.length === 0) return yield* memory.setFlag(done, true).pipe(Effect.as(0));

  const answer = yield* oneShot.value
    .run({
      prompt: reflectPrompt(souls),
      outputSchema: ReflectionAnswer,
      role: "background",
      feature: "soul-reflect",
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("reflection: no answer", { why: String(cause) }).pipe(Effect.as(null)),
      ),
    );
  // Tried again on the next tick when the call failed.
  if (answer === null) return 0;
  const understanding = yield* Effect.serviceOption(TessayaUnderstanding);
  const accepted = acceptReflection(answer, souls);
  let kept = 0;
  for (const soul of souls) {
    const ref = `reflect:${day}:${soul.persona}`;
    for (const r of accepted.get(soul.persona) ?? []) {
      if (r.kind === "opinion" || r.kind === "relationship")
        yield* mood.value
          .note(
            soul.persona,
            { kind: "reflected", lean: r.lean, text: r.text, why: r.why, most: REFLECT_LEAN_MAX },
            r.about,
          )
          .pipe(Effect.provideService(AffectCause, { ref }));
      else if (r.kind === "self") {
        if (Option.isNone(understanding)) continue;
        yield* understanding.value.evidence({ about: "self", persona: soul.persona }, r.text, ref);
      } else
        yield* memory
          .add({
            kind: "episode",
            text: episodeText(nowMs, "what I've come to think", r.text, zone),
            source: "reflection",
            sourceRef: ref,
            confidence: 0.7,
            persona: soul.persona,
            visibility: "persona",
            speaker: r.about?.startsWith("persona:") === false ? r.about : null,
            importance: 0.7,
          })
          .pipe(Effect.ignoreCause({ log: true }));
      kept++;
      yield* emitAction({
        kind: "soul.reflect",
        actor: { kind: "persona", id: soul.persona, certainty: 1 },
        persona: soul.persona,
        evidence: r.cites.map((id) => ({ kind: "memory", ref: id })),
        subject: r.text,
        outcome: r.kind,
        data: {
          ref,
          ...(r.kind === "thought" || r.kind === "self" ? {} : { about: r.about, lean: r.lean }),
        },
      });
    }
    yield* memory.setMeta(lastKey(soul.persona), soul.since);
  }
  yield* memory.setFlag(done, true);
  return kept;
});
