import { LOOK_GRANT, stands, standingKey } from "@t3tools/tessaya-shared/consent";
import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import { it } from "@effect/vitest";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import {
  Consent,
  CONSENT_KEY,
  hisOwnTurn,
  holds,
  KNOWN_FOR_MS,
  layer as consentLayer,
  readGrants,
  readScoped,
  setGrant,
} from "./consent.ts";
import { HOME_KEY } from "./BrainHost.ts";
import { receiveAtBrain } from "./BrainReceive.ts";
import { layerMemory } from "./TessayaDatabase.ts";

/** A brain and one worker linked to it, whose link can go silent. */
const brainAndWorker = Effect.gen(function* () {
  const brain = yield* Layer.build(layerMemory);
  const link = { reachable: true };
  const worker = yield* Layer.build(
    Layer.mergeAll(
      layerMemory,
      Layer.succeed(PeerLinks.PeerLinks, {
        list: Effect.succeed([
          { ...descriptorOf("env-brain", "brain"), label: "brain", status: "ok" } as never,
        ]),
      } as never),
      Layer.succeed(
        PeerMcpClient.PeerMcpClient,
        PeerMcpClient.PeerMcpClient.of({
          call: (input) =>
            Effect.suspend(() =>
              link.reachable
                ? (receiveAtBrain(input.arguments["op"] as never, input.arguments["payload"]).pipe(
                    Effect.provideContext(brain),
                  ) as never)
                : Effect.fail(
                    new OrchestratorMcpFailure({ code: "orchestration_error", message: "away" }),
                  ),
            ),
        }),
      ),
    ),
  );
  const sql = Context.get(worker, SqlClient.SqlClient);
  yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'brain')`;
  return {
    link,
    atBrain: <A, E>(act: Effect.Effect<A, E>) => act.pipe(Effect.provideContext(brain)),
    atDesk: <A, E>(act: Effect.Effect<A, E>) => act.pipe(Effect.provideContext(worker)),
  };
});

describe("the brain goes silent", () => {
  const owner = { kind: "desktop", member: OWNER_MEMBER_ID };
  const job = standingKey("job_schedule", "It runs by itself later.");

  it.effect("a worker goes on with the last answer for a bounded time, then asks", () =>
    Effect.gen(function* () {
      const { link, atBrain, atDesk } = yield* brainAndWorker;
      yield* atBrain(setGrant(LOOK_GRANT, true));
      link.reachable = false;
      // Never answered since this server started: not allowed.
      expect(yield* atDesk(readGrants)).toEqual([]);
      expect(yield* atDesk(holds(LOOK_GRANT, owner))).toBe(false);
      link.reachable = true;
      expect(yield* atDesk(readGrants)).toEqual([LOOK_GRANT]);
      link.reachable = false;
      yield* TestClock.adjust(KNOWN_FOR_MS);
      expect(yield* atDesk(holds(LOOK_GRANT, owner))).toBe(true);
      // It covers nobody it did not cover before.
      expect(yield* atDesk(holds(LOOK_GRANT, { kind: "mcp", member: OWNER_MEMBER_ID }))).toBe(
        false,
      );
      yield* TestClock.adjust(1);
      expect(yield* atDesk(holds(LOOK_GRANT, owner))).toBe(false);
      expect(yield* atDesk(readGrants)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a scoped yes stands for nobody else and no other machine while the brain is silent",
    () =>
      Effect.gen(function* () {
        const { link, atBrain, atDesk } = yield* brainAndWorker;
        const other = yield* brainAndWorker;
        yield* atBrain(setGrant(job, true, { device: "laptop", persona: "companion" }));
        expect(yield* atDesk(readGrants)).toEqual([job]);
        link.reachable = false;
        other.link.reachable = false;
        const freya = { ...owner, id: "laptop", persona: "companion" };
        expect(yield* atDesk(holds(job, freya))).toBe(true);
        expect(yield* atDesk(holds(job, { ...freya, persona: "butler" }))).toBe(false);
        expect(yield* atDesk(holds(job, { ...freya, id: "phone" }))).toBe(false);
        expect(yield* atDesk(holds(job, { ...freya, member: "guest-1", kind: "mcp" }))).toBe(false);
        expect(yield* atDesk(holds(job, { ...freya, kind: "mcp" }))).toBe(false);
        // Another machine that never had the brain's answer gets nothing from this one's.
        expect(yield* other.atDesk(readGrants)).toEqual([]);
        expect(yield* other.atDesk(holds(job, freya))).toBe(false);
        // Linked to another brain, the first one's answer no longer counts.
        yield* atDesk(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`UPDATE fabric_settings SET value = 'elsewhere' WHERE key = ${HOME_KEY}`,
          ),
        );
        expect(yield* atDesk(readGrants)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("a yes with an end still ends while the brain is silent", () =>
    Effect.gen(function* () {
      const { link, atBrain, atDesk } = yield* brainAndWorker;
      yield* atBrain(setGrant(job, true, { until: 60_000 }));
      expect(yield* atDesk(readGrants)).toEqual([job]);
      link.reachable = false;
      yield* TestClock.adjust(60_000);
      expect(yield* atDesk(readGrants)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("a withdrawal counts at once, wherever it was made", () =>
    Effect.gen(function* () {
      const { link, atBrain, atDesk } = yield* brainAndWorker;
      yield* atBrain(setGrant(LOOK_GRANT, true));
      yield* atBrain(setGrant(job, true));
      expect(yield* atDesk(readGrants)).toEqual([LOOK_GRANT, job]);
      // On the brain or another device: the next look there finds it gone, and the silence after it brings nothing back.
      yield* atBrain(setGrant(job, false));
      expect(yield* atDesk(readGrants)).toEqual([LOOK_GRANT]);
      link.reachable = false;
      expect(yield* atDesk(readGrants)).toEqual([LOOK_GRANT]);
      // Here, while the brain is silent.
      expect(yield* atDesk(setGrant(LOOK_GRANT, false))).toEqual([]);
      expect(yield* atDesk(holds(LOOK_GRANT, owner))).toBe(false);
      // The brain is back but has not taken the queued withdrawal yet: its old list does not count.
      link.reachable = true;
      expect(yield* atBrain(readGrants)).toEqual([LOOK_GRANT]);
      expect(yield* atDesk(readGrants)).toEqual([]);
      link.reachable = false;
      expect(yield* atDesk(readGrants)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("a withdrawal the brain took leaves nothing to fall back on", () =>
    Effect.gen(function* () {
      const { link, atBrain, atDesk } = yield* brainAndWorker;
      yield* atBrain(setGrant(LOOK_GRANT, true));
      expect(yield* atDesk(readGrants)).toEqual([LOOK_GRANT]);
      expect(yield* atDesk(setGrant(LOOK_GRANT, false))).toEqual([]);
      link.reachable = false;
      expect(yield* atDesk(readGrants)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("a new yes waits for the brain, and the ones it confirmed still stand", () =>
    Effect.gen(function* () {
      const { link, atBrain, atDesk } = yield* brainAndWorker;
      yield* atBrain(setGrant(LOOK_GRANT, true));
      expect(yield* atDesk(readGrants)).toEqual([LOOK_GRANT]);
      link.reachable = false;
      expect(yield* atDesk(setGrant(job, true))).toEqual([LOOK_GRANT]);
      expect(yield* atDesk(holds(job, owner))).toBe(false);
    }).pipe(Effect.scoped),
  );
});

describe("one consent store", () => {
  it.effect("an Always allow given once holds on every vessel for him, never for a guest", () =>
    Effect.gen(function* () {
      const key = standingKey("job_schedule", "It runs by itself later.");
      yield* setGrant(key, true);
      const keys = yield* readGrants;
      const owner = { member: OWNER_MEMBER_ID };
      const verified = { kind: "owner", personId: "owner", verified: true };
      // His Tessel turn with his voice verified (or held for the session), and his own desktop, phone and web.
      for (const origin of [
        { kind: "device", hisVoice: true, speaker: verified, ...owner },
        { kind: "desktop", ...owner },
        { kind: "phone", ...owner },
        { kind: "web", ...owner },
      ])
        expect(stands(keys, key, { his: hisOwnTurn(origin) })).toBe(true);
      // A guest on the Tessel, his own voice unverified at his desk, and an agent are asked.
      for (const origin of [
        { kind: "device", hisVoice: false, speaker: { kind: "guest" }, member: null },
        { kind: "desktop", hisVoice: false, speaker: { ...verified, verified: false }, ...owner },
        { kind: "mcp", ...owner },
      ])
        expect(stands(keys, key, { his: hisOwnTurn(origin) })).toBe(false);
      // Revoked in Settings: asked again.
      expect(yield* setGrant(key, false)).toEqual([]);
      expect(yield* readGrants).toEqual([]);
    }).pipe(Effect.provide(layerMemory)),
  );

  it.effect(
    "his look allowed once on the Tessel holds for every later ask that knows him, never a guest's or an unverified voice",
    () =>
      Effect.gen(function* () {
        // His voice held from earlier in the talk (A1): Voice ID knows him, but not on this turn's audio.
        const tessel = {
          kind: "device",
          id: "r1-desk",
          hisVoice: false,
          speaker: { kind: "owner", personId: "owner", verified: true, inherited: true },
          member: OWNER_MEMBER_ID,
          assurance: 1,
        };
        expect(yield* holds(LOOK_GRANT, tessel)).toBe(false);
        // He answers Always allow on the first ask.
        yield* setGrant(LOOK_GRANT, true, { member: OWNER_MEMBER_ID });
        for (let ask = 0; ask < 3; ask++) expect(yield* holds(LOOK_GRANT, tessel)).toBe(true);
        // A guest's voice, his own unverified (A0), and a turn that read outside content are still asked.
        expect(
          yield* holds(LOOK_GRANT, { ...tessel, speaker: { kind: "guest" }, member: null }),
        ).toBe(false);
        expect(yield* holds(LOOK_GRANT, { ...tessel, assurance: 0 })).toBe(false);
        expect(yield* holds(LOOK_GRANT, { ...tessel, tainted: true })).toBe(false);
        // Revoked (Settings, or "stop letting you look at my screen"): asked again.
        yield* setGrant(LOOK_GRANT, false);
        expect(yield* holds(LOOK_GRANT, tessel)).toBe(false);
      }).pipe(Effect.provide(layerMemory)),
  );

  it.effect("a grant scoped to one device or with an end holds only there and until then", () =>
    Effect.gen(function* () {
      const key = standingKey("job_schedule", "It runs by itself later.");
      const desk = { kind: "device", id: "r1-desk", member: OWNER_MEMBER_ID, assurance: 2 };
      yield* setGrant(key, true, { device: "r1-desk", until: 60_000 });
      expect(yield* holds(key, desk)).toBe(true);
      expect(yield* holds(key, { ...desk, id: "r1-kitchen" })).toBe(false);
      yield* TestClock.adjust("2 minutes");
      expect(yield* holds(key, desk)).toBe(false);
      expect(yield* readGrants).toEqual([]);
      // An older store's bare keys (the desktop's migrated Always allows) are his, everywhere.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE fabric_settings SET value = ${JSON.stringify([LOOK_GRANT])} WHERE key = ${CONSENT_KEY}`;
      expect(yield* readScoped).toEqual([{ key: LOOK_GRANT, member: OWNER_MEMBER_ID }]);
      expect(yield* holds(LOOK_GRANT, { ...desk, id: "r1-kitchen" })).toBe(true);
    }).pipe(Effect.provide(layerMemory)),
  );

  it.effect(
    "a worker's own yeses move up to the brain once, nothing dropped, and none stand on a worker cut off from it",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const deskYes = standingKey("project_add", "It would add a project to this computer.");
        const brainYes = standingKey("job_schedule", "It runs by itself later.");
        // 21 Nov: the laptop's server kept a yes the brain never had
        yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${CONSENT_KEY}, ${JSON.stringify([deskYes])})`;
        yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'Tessaya')`;
        expect(yield* readGrants).toEqual([]);
        const queued = yield* sql<{ id: string; op: string; payload: string }>`
          SELECT id, op, payload FROM tessaya_brain_outbox`;
        expect(queued.map((q) => q.op)).toEqual(["consent"]);
        expect(yield* sql`SELECT value FROM fabric_settings WHERE key = ${CONSENT_KEY}`).toEqual([
          { value: "[]" },
        ]);
        // The same database as the brain now: it has a yes of its own, then the worker's queued copy lands, once.
        yield* sql`DELETE FROM fabric_settings WHERE key = ${HOME_KEY}`;
        yield* setGrant(brainYes, true);
        const box = { id: queued[0]!.id, op: "consent", payload: JSON.parse(queued[0]!.payload) };
        expect((yield* receiveAtBrain("outbox", box)).ok).toBe(true);
        expect((yield* receiveAtBrain("outbox", box)).ok).toBe(true);
        expect([...(yield* readGrants)].toSorted()).toEqual([brainYes, deskYes].toSorted());
        // A worker's revoke reaches the brain's one copy.
        expect(
          (yield* receiveAtBrain("consent", { a: "set", key: deskYes, allow: false })).ok,
        ).toBe(true);
        expect(yield* readGrants).toEqual([brainYes]);
      }).pipe(Effect.provide(layerMemory)),
  );

  it.effect(
    "reads and writes his yeses on Tessaya's database beside upstream's SqlClient (the room's runners)",
    () =>
      Effect.gen(function* () {
        const consent = yield* Consent;
        const key = standingKey("project_add", "It would add a project to this computer.");
        // Upstream's database is the ambient SqlClient here, and has no fabric_settings table.
        const upstream = Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }));
        expect(yield* upstream(consent.set(key, true))).toEqual([key]);
        expect(yield* upstream(consent.read)).toEqual([key]);
        expect(
          yield* upstream(
            Effect.flatMap(SqlClient.SqlClient, (sql) =>
              Effect.exit(sql`SELECT 1 FROM fabric_settings`),
            ),
          ),
        ).toMatchObject({ _tag: "Failure" });
      }).pipe(Effect.provide(Layer.provideMerge(consentLayer, layerMemory))),
  );
});
