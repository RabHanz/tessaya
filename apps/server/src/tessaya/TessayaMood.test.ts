import { OWNER_MEMBER_ID } from "@t3tools/tessaya-shared/household";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { layerMemory as SqlitePersistenceMemory } from "./TessayaDatabase.ts";
import { TessayaMemoryLearning } from "./TessayaMemoryLearning.ts";
import {
  layer as memoryLayer,
  MemoryViewer,
  TessayaMemoryService,
} from "./TessayaMemoryService.ts";
import { TessayaPrivateMemoryService } from "./TessayaPrivateMemoryService.ts";
import { layer as MemberPreferencesLayer } from "./MemberPreferences.ts";
import { layer as expressionLayer, TessayaExpression } from "./TessayaExpression.ts";
import { TessayaOneShot } from "./TessayaOneShot.ts";
import { TessayaTurn, layer as turnLayer, type TurnEnvelope } from "./TessayaTurn.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TessayaMood, layer as moodLayer } from "./TessayaMood.ts";
import { AffectCause } from "./AffectCause.ts";
import { reflectSouls } from "./SoulReflection.ts";
import { feel } from "./TessayaBody.ts";
import { TurnOrigin } from "./TurnOrigin.ts";
import { TessayaPeople } from "./TessayaPeople.ts";
import { TessayaPresence, layer as presenceLayer } from "./TessayaPresence.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import { HOME_KEY } from "./BrainHost.ts";
import { receiveAtBrain } from "./BrainReceive.ts";

const learning = Layer.mock(TessayaMemoryLearning)({
  learn: () => Effect.succeed({ stored: 1, held: 0, corrections: 1 }),
});
const stores = Layer.mock(TessayaPrivateMemoryService)({
  recall: () => Effect.succeed({ block: "", count: 0, whose: "yours" }),
});

/** `judge`: the mood's own cheap read, under the mood layer so it reaches `hisWords`. */
const setup = (
  enabled = true,
  judge = Layer.empty as Layer.Layer<never>,
  devices?: Record<string, { owner: string; show: boolean }>,
) =>
  turnLayer.pipe(
    Layer.provideMerge(expressionLayer),
    Layer.provideMerge(Layer.mock(TessayaOneShot)({})),
    Layer.provideMerge(moodLayer.pipe(Layer.provideMerge(judge))),
    Layer.provideMerge(MemberPreferencesLayer),
    Layer.provideMerge(
      ServerSettingsService.layerTest({
        tessayaMood: { enabled, intensity: 0.6, bondCap: 0.15, ...(devices ? { devices } : {}) },
      }),
    ),
    Layer.provideMerge(memoryLayer),
    Layer.provideMerge(learning),
    Layer.provideMerge(stores),
    Layer.provideMerge(SqlitePersistenceMemory),
  );

/** The cheap read's answer with only its tone set. */
const toneOnly = (tone: string) => ({ tone, topic: "none", theirs: "none", shared: null });

const his: TurnEnvelope = {
  vessel: { kind: "desktop", id: "laptop" },
  text: "morning",
  persona: "companion",
  timeZone: "UTC",
};
const blockOf = (turn: TurnEnvelope) =>
  Effect.map(
    Effect.flatMap(TessayaTurn, (t) => t.begin(turn)),
    (c) => `${c.feeling}\n\n${c.block}`,
  );

it.effect("his return after hours is in his next turn once; nobody else hears or sees it", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
    assert.notInclude(yield* blockOf(his), "away");
    yield* TestClock.adjust("9 hours");
    // Sara's turn neither hears his mood nor resolves his absence.
    assert.notInclude(yield* blockOf({ ...his, member: "sara" }), "away");
    const back = yield* blockOf(his);
    // Named, and "they" with no pronouns of their own: never "he" for everyone (16 Nov).
    assert.include(back, "Owner was away 9 h");
    assert.include(back, "never ask where they were");
    assert.include(back, "How you feel right now: sulky");
    assert.notInclude(yield* blockOf(his), "away");
    const mood = yield* TessayaMood;
    assert.strictEqual((yield* mood.view("companion", "UTC", OWNER_MEMBER_ID)).label, "sulky");
    // A line to no one in particular shows the general mood: his sulk is his alone (16 Nov).
    const said = yield* Effect.flatMap(TessayaExpression, (x) =>
      x.express("msg.private", { persona: "companion", facts: { from: "Sara" } }),
    );
    assert.notStrictEqual(said?.mood, "sulky");
    assert.strictEqual((yield* mood.view("companion", "UTC", "sara")).label, "neutral");
  }).pipe(Effect.provide(setup())),
);

it.effect("a private moment's words never reach the mood judge; the public turn's do", () => {
  const judged: Array<string> = [];
  const done = Deferred.makeUnsafe<void>();
  return Effect.gen(function* () {
    yield* blockOf({ ...his, text: "just between us", private: true });
    yield* blockOf({ ...his, text: "thank you" });
    yield* Deferred.await(done);
    assert.deepStrictEqual(judged.length, 1);
    assert.notInclude(judged[0], "just between us");
  }).pipe(
    Effect.provide(
      setup(
        true,
        Layer.mock(TessayaOneShot)({
          run: ({ prompt }) =>
            Effect.sync(() => {
              judged.push(prompt);
              Deferred.doneUnsafe(done, Effect.void);
              return toneOnly("praise");
            }) as never,
        }),
      ),
    ),
  );
});

it.effect("a correction the learning loop kept moves the corrected persona", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
    const turns = yield* TessayaTurn;
    yield* turns.end({ ...his, persona: "butler" }, { reply: "Noted." });
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ persona: string; reason: string }>`
      SELECT persona, reason FROM tessaya_affect_state ORDER BY persona
    `;
    assert.deepStrictEqual(rows, [{ persona: "butler", reason: "they corrected her" }]);
  }).pipe(Effect.provide(setup())),
);

it.effect(
  "that wasn't me: what was assumed to be him is taken back and given to whoever it was, once, with its reason",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const mood = yield* TessayaMood;
      const turns = yield* TessayaTurn;
      const sql = yield* SqlClient.SqlClient;
      const rowOf = Effect.map(
        sql<{
          state_json: string;
        }>`SELECT state_json FROM tessaya_affect_state WHERE persona = 'companion'`,
        (r) =>
          JSON.parse(r[0]!.state_json).people as Record<
            string,
            { mood: object; bond: number; seenAt: number | null }
          >,
      );
      // A desk touch, assumed to be the desk's owner; then a turn he was identified in.
      yield* mood
        .note("companion", { kind: "correction" }, OWNER_MEMBER_ID)
        .pipe(
          Effect.provideService(AffectCause, { ref: "touch-1", vessel: "desk-1", assumed: true }),
        );
      yield* mood
        .note("companion", { kind: "seen" }, OWNER_MEMBER_ID)
        .pipe(Effect.provideService(AffectCause, { ref: "turn-1", vessel: "laptop" }));
      const before = (yield* rowOf)[OWNER_MEMBER_ID]!;
      assert.notDeepEqual(before.mood, {});
      // An unverified voice can't say it wasn't him.
      const refused = yield* turns.reassign({ to: "the kids" }).pipe(
        Effect.provideService(TurnOrigin, {
          kind: "device",
          id: "desk-1",
          label: "desk",
          member: OWNER_MEMBER_ID,
          assurance: 1,
        }),
      );
      assert.include(refused, "Only the person");
      assert.deepStrictEqual((yield* rowOf)[OWNER_MEMBER_ID]!.mood, before.mood);
      const desk = {
        kind: "desktop" as const,
        id: "laptop",
        label: "his desktop",
        member: OWNER_MEMBER_ID,
        assurance: 2 as const,
      };
      const line = yield* turns
        .reassign({ to: "the kids" })
        .pipe(Effect.provideService(TurnOrigin, desk));
      assert.include(line, "that was the kids, not you");
      // The correction's push is gone from him; the turn he was identified in stays.
      const after = (yield* rowOf)[OWNER_MEMBER_ID]!;
      assert.deepStrictEqual(after.mood, {});
      assert.isNotNull(after.seenAt);
      const moved = yield* sql<{
        moved_to: string;
      }>`SELECT moved_to FROM tessaya_affect_ledger WHERE ref = 'touch-1'`;
      assert.deepStrictEqual(moved, [{ moved_to: "" }]);
      assert.strictEqual(
        yield* turns.reassign({ to: "the kids" }).pipe(Effect.provideService(TurnOrigin, desk)),
        "I found nothing of that put down to you to move.",
      );
      // Named someone who lives here: theirs now, under the same cause, and it can move again.
      yield* mood
        .note("companion", { kind: "correction" }, OWNER_MEMBER_ID)
        .pipe(
          Effect.provideService(AffectCause, { ref: "touch-2", vessel: "desk-1", assumed: true }),
        );
      assert.strictEqual(
        yield* mood.reassign({ from: OWNER_MEMBER_ID, to: "sara", ref: "touch-2" }),
        1,
      );
      const people = yield* rowOf;
      assert.deepStrictEqual(people[OWNER_MEMBER_ID]!.mood, {});
      assert.notDeepEqual(people["sara"]!.mood, {});
      assert.strictEqual(yield* mood.reassign({ from: "sara", to: null, ref: "touch-2" }), 1);
      // a rough hand on her desk body, assumed his: "that wasn't me" puts his row back as it was
      const feelings = (r: { mood: object; reaction?: object; bond: number }) => ({
        mood: r.mood,
        reaction: r.reaction,
        bond: r.bond,
      });
      const beforeRough = feelings((yield* rowOf)[OWNER_MEMBER_ID]!);
      yield* mood
        .note("companion", { kind: "touched", tone: "hurt" }, OWNER_MEMBER_ID)
        .pipe(
          Effect.provideService(AffectCause, { ref: "touch-3", vessel: "desktop", assumed: true }),
        );
      assert.notDeepEqual(feelings((yield* rowOf)[OWNER_MEMBER_ID]!), beforeRough);
      assert.strictEqual(
        yield* mood.reassign({ from: OWNER_MEMBER_ID, to: null, ref: "touch-3" }),
        1,
      );
      assert.deepStrictEqual(feelings((yield* rowOf)[OWNER_MEMBER_ID]!), beforeRough);
    }).pipe(Effect.provide(setup())),
);

it.effect(
  "a moment past the twelve she keeps lands in Freya's own stream; Alfred never recalls it (REQ-04-097, REQ-06-048)",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const mood = yield* TessayaMood;
      const memory = yield* TessayaMemoryService;
      yield* mood.note(
        "companion",
        { kind: "shared", what: "milestone", text: "they got the lighthouse keeper job" },
        OWNER_MEMBER_ID,
      );
      for (let i = 0; i < 12; i++) {
        yield* TestClock.adjust("1 minute");
        yield* mood.note(
          "companion",
          { kind: "shared", what: "joke", text: `running joke number ${i} about socks` },
          OWNER_MEMBER_ID,
        );
      }
      const hers = yield* memory.search({ text: "lighthouse keeper job", agent: "companion" });
      assert.strictEqual(hers.length, 1);
      assert.include(hers[0]!.item.text, "they got the lighthouse keeper job");
      assert.strictEqual(hers[0]!.item.persona, "companion");
      assert.strictEqual(hers[0]!.item.visibility, "persona");
      assert.strictEqual(hers[0]!.item.speaker, OWNER_MEMBER_ID);
      assert.strictEqual(hers[0]!.item.importance, 0.9);
      // a milestone keeps its weight: no 90-day end
      assert.isNull(hers[0]!.item.expiresAt);
      // felt in the conversation: her turn with him recalls it, Alfred's and her turn with Sara do not
      const ask = { ...his, text: "Do you remember the lighthouse keeper job?" };
      assert.include(yield* blockOf(ask), "lighthouse keeper job");
      assert.notInclude(yield* blockOf({ ...ask, persona: "butler" }), "lighthouse");
      assert.notInclude(yield* blockOf({ ...ask, member: "sara" }), "lighthouse");
      // the twelve still kept are not written twice
      assert.deepStrictEqual(
        yield* memory.search({ text: "running joke socks", agent: "companion" }),
        [],
      );
    }).pipe(Effect.provideService(MemoryViewer, "desktop"), Effect.provide(setup())),
);

it.effect("a soul's important moment outranks a newer trivial one in recall (REQ-04-097)", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
    const memory = yield* TessayaMemoryService;
    const soul = { persona: "companion", visibility: "persona" as const, speaker: OWNER_MEMBER_ID };
    yield* memory.add({
      kind: "episode",
      text: "Saturday, we made up after the argument about the garden shed",
      source: "thread",
      ...soul,
      importance: 0.8,
    });
    yield* TestClock.adjust("3 days");
    yield* memory.add({
      kind: "episode",
      text: "Tuesday, he asked about the garden shed key",
      source: "thread",
      ...soul,
    });
    const hits = yield* memory.search({ text: "garden shed", agent: "companion" });
    assert.include(hits[0]!.item.text, "made up");
  }).pipe(Effect.provideService(MemoryViewer, "desktop"), Effect.provide(setup())),
);

it.effect("off: no line, a neutral face, and the state is cleared", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO tessaya_affect_state VALUES ('companion', '{"seenAt":0}', 'x', 'x')`;
    assert.strictEqual(
      (yield* Effect.flatMap(TessayaMood, (m) => m.view("companion"))).label,
      "neutral",
    );
    assert.deepStrictEqual(yield* sql`SELECT persona FROM tessaya_affect_state`, []);
    assert.notInclude(yield* blockOf(his), "mood");
  }).pipe(Effect.provide(setup(false))),
);

it.effect(
  "how a voice sounds moves her relationship with that person only, and nobody's when unsure",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const sql = yield* SqlClient.SqlClient;
      const warmth = (member: string) =>
        Effect.map(
          sql<{
            state_json: string;
          }>`SELECT state_json FROM tessaya_affect_state WHERE persona = 'companion'`,
          (rows) =>
            (JSON.parse(rows[0]?.state_json ?? "{}").people?.[member]?.reaction?.warmth ??
              0) as number,
        );
      // A guest's voice (no verdict) moves no one's.
      yield* blockOf({ ...his, vessel: { kind: "device", id: "tessel-1" }, emotion: "sad" });
      assert.deepStrictEqual(yield* sql`SELECT persona FROM tessaya_affect_state`, []);
      yield* blockOf({ ...his, member: "sara", emotion: "sad" });
      assert.isAbove(yield* warmth("sara"), 0.1);
      assert.strictEqual(yield* warmth(OWNER_MEMBER_ID), 0);
      yield* blockOf({ ...his, emotion: "sad" });
      assert.isAbove(yield* warmth(OWNER_MEMBER_ID), 0.1);
    }).pipe(Effect.provide(setup())),
);

it.effect(
  "each person sees only their own row; the owner sees all; an owned device shows its owner's only with nobody else there",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const mood = yield* TessayaMood;
      yield* mood.hisWords("companion", "you are useless", "sara");
      yield* mood.hisWords("companion", "thank you, well done", OWNER_MEMBER_ID);
      const sara = yield* mood.inner("companion", "sara");
      assert.deepStrictEqual(
        sara.people.map((p) => [p.member, p.view.label, p.view.why]),
        [["sara", "hurt", ["they were rude to her"]]],
      );
      assert.strictEqual(sara.general.label, "neutral");
      const all = yield* mood.inner("companion", OWNER_MEMBER_ID);
      assert.deepStrictEqual(all.people.map((p) => p.member).toSorted(), [OWNER_MEMBER_ID, "sara"]);
      // A guest's view never carries anyone's.
      assert.deepStrictEqual((yield* mood.inner("companion", "guest")).people, []);
      // The Tessel tied to Sara with her mood on: hers at rest; someone unnamed there, the general mood; he alone there,
      // his; nobody around a while, hers again. Who is there is the one presence estimate.
      const presence = yield* TessayaPresence;
      const why = Effect.map(mood.atDevice("tessel-1", "companion"), (v) => v.why);
      assert.strictEqual((yield* mood.atDevice("tessel-1", "companion")).label, "hurt");
      // Each face is kept with whom it was for (M-094).
      assert.deepInclude((yield* mood.facesOn("tessel-1"))[0], {
        label: "hurt",
        faceFor: "sara",
        private: false,
      });
      yield* presence.note({ member: null, source: "handled", vessel: "tessel-1" });
      assert.deepStrictEqual(yield* why, []);
      yield* TestClock.adjust("30 minutes");
      yield* presence.note({ member: OWNER_MEMBER_ID, source: "voice", vessel: "tessel-1" });
      assert.deepStrictEqual(yield* why, ["they praised her"]);
      yield* TestClock.adjust("2 hours");
      assert.deepStrictEqual(yield* why, ["they were rude to her"]);
      // An untied device shows only the general mood.
      assert.strictEqual((yield* mood.atDevice("tessel-2", "companion")).label, "neutral");
    }).pipe(
      Effect.provide(
        moodLayer.pipe(
          Layer.provideMerge(
            Layer.mock(TessayaOneShot)({
              run: ({ prompt }) =>
                Effect.succeed(toneOnly(prompt.includes("useless") ? "rude" : "praise")) as never,
            }),
          ),
          Layer.provideMerge(
            ServerSettingsService.layerTest({
              tessayaMood: {
                enabled: true,
                intensity: 0.6,
                bondCap: 0.15,
                devices: { "tessel-1": { owner: "sara", show: true } },
              },
            }),
          ),
          Layer.provideMerge(presenceLayer),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      ),
    ),
);

it.effect(
  "a face shown for someone else is explained to the next speaker there: named, never why; a private one never",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const mood = yield* TessayaMood;
      // He was rude: her face on his Tessel shows hurt toward him (his device, nobody else there).
      yield* mood.hisWords("companion", "you are useless", OWNER_MEMBER_ID);
      assert.include(yield* mood.atDevice("tessel-1", "companion"), {
        label: "hurt",
        faceFor: OWNER_MEMBER_ID,
        // shown for him with nobody placed there: never proof he is there
        faceAssumed: true,
      });
      const sara: TurnEnvelope = {
        vessel: { kind: "device", id: "tessel-1" },
        text: "are you angry with me?",
        persona: "companion",
        timeZone: "UTC",
        speaker: { kind: "saved", personId: "sara", verified: true, inherited: false },
      };
      const guest = {
        ...sara,
        speaker: { kind: "guest", personId: null, verified: false, inherited: false },
      } as TurnEnvelope;
      // A voice nobody could place is not told whose face it was (the wall, turnWall.ts).
      assert.notInclude(yield* blockOf(guest), "you were just showing");
      const block = yield* blockOf(sara);
      assert.include(block, "you were just showing hurt toward");
      assert.include(block, "never why");
      // His own next turn there is about him: no "someone else" line.
      const him = {
        ...sara,
        speaker: { kind: "owner", personId: "owner", verified: true, inherited: false },
      } as TurnEnvelope;
      assert.notInclude(yield* blockOf(him), "you were just showing");
      // A face a private moment moved is never named or hinted at.
      yield* mood.note("companion", { kind: "close", warmth: 1 }, OWNER_MEMBER_ID);
      yield* mood.atDevice("tessel-1", "companion");
      const later = yield* blockOf(sara);
      assert.notInclude(later, "you were just showing");
      assert.include(later, "never name or hint at that feeling");
    }).pipe(
      Effect.provide(
        setup(
          true,
          Layer.mock(TessayaOneShot)({ run: () => Effect.succeed(toneOnly("rude")) as never }),
          { "tessel-1": { owner: OWNER_MEMBER_ID, show: true } },
        ),
      ),
    ),
);

it.effect(
  "his words move her through the cheap model's tone: sorry lifts her, a plain ask moves nothing",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const mood = yield* TessayaMood;
      const sql = yield* SqlClient.SqlClient;
      yield* mood.hisWords("companion", "turn the lamp on", OWNER_MEMBER_ID);
      assert.deepStrictEqual(yield* sql`SELECT persona FROM tessaya_affect_state`, []);
      yield* mood.hisWords("companion", "you are useless", OWNER_MEMBER_ID);
      // A short hurt on her face, and she knows why.
      const hurt = yield* mood.view("companion", undefined, OWNER_MEMBER_ID);
      assert.strictEqual(hurt.label, "hurt");
      assert.deepStrictEqual(hurt.why, ["they were rude to her"]);
      yield* mood.hisWords("companion", "sorry, I did not mean that", OWNER_MEMBER_ID);
      assert.strictEqual(
        (yield* mood.view("companion", undefined, OWNER_MEMBER_ID)).label,
        "happy",
      );
      const rows = yield* sql<{ reason: string }>`SELECT reason FROM tessaya_affect_state`;
      assert.deepStrictEqual(rows, [{ reason: "they said sorry" }]);
    }).pipe(
      Effect.provide(
        moodLayer.pipe(
          Layer.provideMerge(
            Layer.mock(TessayaOneShot)({
              run: ({ prompt }) => {
                const said = /<said>(.*)<\/said>/s.exec(prompt)?.[1] ?? "";
                return Effect.succeed(
                  toneOnly(
                    said.includes("sorry") ? "apology" : said.includes("useless") ? "rude" : "none",
                  ),
                ) as never;
              },
            }),
          ),
          Layer.provideMerge(
            ServerSettingsService.layerTest({
              // Full forgiveness: a sorry lets all of the hurt go (the default, 0.8, leaves her neutral).
              tessayaMood: {
                enabled: true,
                intensity: 0.6,
                bondCap: 0.15,
                personas: { companion: { forgiveness: 1 } },
              },
            }),
          ),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      ),
    ),
);

const stateOf = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ state_json: string }>`
    SELECT state_json FROM tessaya_affect_state WHERE persona = 'companion'
  `;
  return JSON.parse(rows[0]?.state_json ?? "{}") as {
    general?: { flow?: { theirs: string } };
    people?: Record<string, { flow?: { theirs: string } }>;
  };
});
const moodSettings = ServerSettingsService.layerTest({
  tessayaMood: { enabled: true, intensity: 0.6, bondCap: 0.15 },
});

it.effect("a room's flow moves the general mood; a person's moves theirs", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
    const mood = yield* TessayaMood;
    yield* mood.hisWords("companion", "this build is broken again", null);
    assert.strictEqual((yield* stateOf).general?.flow?.theirs, "angry");
    yield* mood.hisWords("companion", "my exam went badly", "sara");
    const after = yield* stateOf;
    assert.strictEqual(after.people?.["sara"]?.flow?.theirs, "low");
    assert.strictEqual(after.general?.flow?.theirs, "angry");
  }).pipe(
    Effect.provide(
      moodLayer.pipe(
        Layer.provideMerge(
          Layer.mock(TessayaOneShot)({
            run: ({ prompt }) =>
              Effect.succeed({
                tone: "none",
                topic: "none",
                theirs: /<said>[^<]*exam/.test(prompt) ? "low" : "angry",
                shared: null,
              }) as never,
          }),
        ),
        Layer.provideMerge(moodSettings),
        Layer.provideMerge(SqlitePersistenceMemory),
      ),
    ),
  ),
);

it.effect(
  "someone the people graph forgets takes her feelings with them, one merged moves them, and a reset clears an opinion",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T09:00:00.000Z"));
      const praised = (member: string) =>
        Effect.flatMap(TessayaMood, (m) => m.note("companion", { kind: "praise" }, member));
      yield* Effect.all([praised("ali"), praised("sam"), praised("person-new")]).pipe(
        Effect.provide(moodLayer.pipe(Layer.provideMerge(moodSettings))),
      );
      const done = yield* Deferred.make<void>();
      const impressions: Array<readonly [string, string | null]> = [];
      const people = Layer.mock(TessayaPeople)({
        // Ali forgotten, Sam found to be Sara; then the test goes on.
        forgotten: Stream.make({ id: "ali", into: undefined }, { id: "sam", into: "sara" }).pipe(
          Stream.concat(Stream.fromEffectDrain(Deferred.succeed(done, undefined))),
        ),
        setImpression: (id, text) => Effect.sync(() => void impressions.push([id, text])),
      });
      yield* Effect.gen(function* () {
        yield* Deferred.await(done);
        const mood = yield* TessayaMood;
        const rows = (yield* mood.inner("companion", OWNER_MEMBER_ID)).people;
        assert.deepStrictEqual(rows.map((p) => p.member).toSorted(), ["person-new", "sara"]);
        yield* mood.reset("companion", "person-new");
        assert.deepStrictEqual(
          (yield* mood.inner("companion", OWNER_MEMBER_ID)).people.map((p) => p.member),
          ["sara"],
        );
        // Not a member: the people graph's impression of them goes too.
        assert.deepStrictEqual(impressions, [["person-new", null]]);
      }).pipe(
        Effect.provide(moodLayer.pipe(Layer.provide(people), Layer.provideMerge(moodSettings))),
      );
    }).pipe(Effect.provide(SqlitePersistenceMemory)),
);

it.effect(
  "one mood: a server that isn't her brain shows the brain's mood and when he was last with her, not its own copy",
  () =>
    Effect.gen(function* () {
      const settings = ServerSettingsService.layerTest({
        tessayaMood: { enabled: true, intensity: 0.6, bondCap: 0.15 },
      });
      const brain = yield* Layer.build(
        moodLayer.pipe(Layer.provideMerge(settings), Layer.provideMerge(SqlitePersistenceMemory)),
      );
      // he talked to her on a Tessel: the brain heard it
      yield* Effect.flatMap(TessayaMood, (m) => m.heard(undefined, "UTC", OWNER_MEMBER_ID)).pipe(
        Effect.provideContext(brain),
      );
      const worker = yield* Layer.build(
        moodLayer.pipe(
          Layer.provideMerge(settings),
          Layer.provideMerge(
            Layer.succeed(PeerLinks.PeerLinks, {
              disabled: undefined,
              list: Effect.succeed([
                { ...descriptorOf("env-brain", "brain"), label: "brain", status: "ok" } as never,
              ]),
            } as never),
          ),
          Layer.provideMerge(
            Layer.succeed(
              PeerMcpClient.PeerMcpClient,
              PeerMcpClient.PeerMcpClient.of({
                call: (input) =>
                  receiveAtBrain(input.arguments["op"] as never, input.arguments["payload"]).pipe(
                    Effect.provideContext(brain),
                  ) as never,
              }),
            ),
          ),
          Layer.provideMerge(SqlitePersistenceMemory),
        ),
      );
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provideContext(worker));
      yield* sql`INSERT INTO fabric_settings (key, value) VALUES (${HOME_KEY}, 'brain')`;
      const onBrain = yield* Effect.flatMap(TessayaMood, (m) =>
        m.view(undefined, undefined, OWNER_MEMBER_ID),
      ).pipe(Effect.provideContext(brain));
      const onWorker = yield* Effect.flatMap(TessayaMood, (m) =>
        m.view(undefined, undefined, OWNER_MEMBER_ID),
      ).pipe(Effect.provideContext(worker));
      assert.isNumber(onBrain.seenAt);
      assert.strictEqual(onWorker.seenAt, onBrain.seenAt);
      assert.strictEqual(onWorker.label, onBrain.label);
      // a body asking for its own face gets the brain's too
      const face = yield* Effect.flatMap(TessayaMood, (m) => m.atDevice("laptop", undefined)).pipe(
        Effect.provideContext(worker),
      );
      assert.strictEqual(face.label, onBrain.label);
      // Her mood moves on the brain: the worker's kept view is stale until the brain tells it, then fresh at once (M-094).
      const faceOn = (ctx: typeof brain) =>
        Effect.flatMap(TessayaMood, (m) => m.atDevice("laptop", undefined)).pipe(
          Effect.map((f) => `${f.label} ${f.intensity.toFixed(2)}`),
          Effect.provideContext(ctx),
        );
      const before = yield* faceOn(brain);
      for (let i = 0; i < 3; i++)
        yield* Effect.flatMap(TessayaMood, (m) =>
          m.note(undefined, { kind: "job", ok: false }),
        ).pipe(Effect.provideContext(brain));
      const after = yield* faceOn(brain);
      assert.notStrictEqual(after, before);
      assert.strictEqual(yield* faceOn(worker), before);
      assert.isTrue(
        (yield* receiveAtBrain("moodMoved", null).pipe(Effect.provideContext(worker))).ok,
      );
      assert.strictEqual(yield* faceOn(worker), after);
      // and his Settings → Mood on that server shows the brain's rows
      const inner = yield* Effect.flatMap(TessayaMood, (m) =>
        m.inner(undefined, OWNER_MEMBER_ID),
      ).pipe(Effect.provideContext(worker));
      assert.isTrue(inner.people.some((p) => p.member === OWNER_MEMBER_ID));
    }).pipe(Effect.scoped),
);

it.effect(
  "a soul that lived enough reflects once a night; what it keeps is its own, capped, felt in its talk and undoable (REQ-06-064)",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2027-01-02T22:00:00.000Z"));
      const mood = yield* TessayaMood;
      const memory = yield* TessayaMemoryService;
      const soul = (persona: string) => ({
        persona,
        visibility: "persona" as const,
        speaker: OWNER_MEMBER_ID,
      });
      const ids: Array<string> = [];
      for (const text of [
        "Monday, he told me he has felt alone since the move",
        "Wednesday, his first client signed",
        "Friday, he asked how my day was",
      ])
        ids.push(
          (yield* memory.add({
            kind: "episode",
            text,
            source: "thread",
            ...soul("companion"),
            importance: 0.7,
          })).id,
        );
      // Alfred lived little today: he does not reflect.
      const alfred = yield* memory.add({
        kind: "episode",
        text: "Tuesday, a parcel collected",
        source: "thread",
        ...soul("butler"),
        importance: 0.5,
      });
      const prompts: Array<string> = [];
      const oneShot = TessayaOneShot.of({
        run: ({ prompt }) => {
          prompts.push(prompt);
          return Effect.succeed({
            souls: [
              {
                persona: "companion",
                proposals: [
                  {
                    kind: "opinion",
                    about: OWNER_MEMBER_ID,
                    lean: 0.9,
                    text: "I've grown fond of him",
                    why: "he lets me in now",
                    cites: [ids[0], ids[2]],
                  },
                  {
                    kind: "thought",
                    about: OWNER_MEMBER_ID,
                    lean: null,
                    text: "he opens up once the day's work is done",
                    why: "",
                    cites: [ids[0], ids[2]],
                  },
                  // Cites Alfred's memory: never kept.
                  {
                    kind: "self",
                    about: null,
                    lean: null,
                    text: "I wait now",
                    why: "",
                    cites: [ids[0], alfred.id],
                  },
                ],
              },
              { persona: "butler", proposals: [] },
            ],
          }) as never;
        },
      });
      const reflect = reflectSouls(Date.parse("2027-01-02T22:00:00.000Z")).pipe(
        Effect.provideService(TessayaOneShot, oneShot),
        Effect.provideService(MemoryViewer, "server"),
      );
      assert.strictEqual(yield* reflect, 2);
      assert.strictEqual(prompts.length, 1);
      assert.include(prompts[0]!, 'name="Freya"');
      assert.notInclude(prompts[0]!, "parcel");
      // one night moves her opinion by 0.2 at most
      const view = yield* mood.view("companion", "UTC", OWNER_MEMBER_ID);
      assert.closeTo(view.impression!.lean, 0.2, 1e-9);
      assert.strictEqual(view.impression!.text, "I've grown fond of him");
      // felt in her talk with him, and never in Alfred's
      const ask = { ...his, text: "what have you come to think about me, when do I open up?" };
      assert.include(yield* blockOf(ask), "he opens up once the day's work is done");
      assert.notInclude(yield* blockOf({ ...ask, persona: "butler" }), "opens up");
      // once a night
      assert.strictEqual(yield* reflect, 0);
      assert.strictEqual(prompts.length, 1);
      // undone by its cause, as "that wasn't me" undoes a turn
      yield* mood.reassign({
        from: OWNER_MEMBER_ID,
        to: null,
        ref: "reflect:2027-01-02:companion",
      });
      assert.isNull((yield* mood.view("companion", "UTC", OWNER_MEMBER_ID)).impression ?? null);
    }).pipe(
      Effect.provideService(AffectCause, null),
      Effect.provideService(MemoryViewer, "desktop"),
      Effect.provide(setup()),
    ),
);

it.effect("a few days of being touched give a soul something to reflect on; one day does not", () =>
  Effect.gen(function* () {
    let asked = 0;
    const oneShot = TessayaOneShot.of({
      run: () => {
        asked++;
        return Effect.succeed({ souls: [] }) as never;
      },
    });
    const evening = Effect.fn("evening")(function* (day: string) {
      const at = Date.parse(`${day}T19:00:00.000Z`);
      yield* TestClock.setTime(at);
      for (const kind of ["pat", "stroke", "hold"] as const)
        yield* feel({ vessel: "r1-a", part: "head", kind, persona: "companion" });
      yield* reflectSouls(at).pipe(
        Effect.provideService(TessayaOneShot, oneShot),
        Effect.provideService(MemoryViewer, "server"),
      );
      return asked;
    });
    assert.strictEqual(yield* evening("1970-01-04"), 0);
    yield* evening("1970-01-05");
    yield* evening("1970-01-06");
    assert.strictEqual(yield* evening("1970-01-07"), 1);
  }).pipe(Effect.provideService(MemoryViewer, "desktop"), Effect.provide(setup())),
);
